import { BLOCKSPACE_CONTEXT_ANY } from "@artgod/shared/config/blockspace";
import {
    API_CSRF_COOKIE_NAME,
    API_CSRF_HEADER_NAME,
    API_CSRF_ROUTE_PATH,
} from "@artgod/shared/http/api-security";
import { setImmediate } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@artgod/shared/database";
import { PUBLIC_WEB_FIXTURE as Fixture } from "@artgod/shared/testing/public-web";
import { NFT111K_EXTENSION_KEY } from "@artgod/shared/extensions/111k";
import { buildCollectionViewsPath } from "@artgod/shared/http/collection-routes";
import { createPublicWebFixture } from "./testing/public-web-fixture.js";
import { createBackendApp } from "./index.js";
import { TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY } from "./http/common/userland-content-security.js";
import { ViemBackendRpcClient } from "./infra/rpc/viem-backend-rpc.js";
import { SqlitePublicBlockspaceCoverage } from "./infra/sync-backfill/sqlite-public-blockspace-coverage.js";
import {
    QUERY_CACHE_DEBUG_HEADER_NAME,
    QUERY_CACHE_DEBUG_STATUSES,
} from "./utils/query-cache-debug.js";

let fixture: Awaited<ReturnType<typeof createPublicWebFixture>>;
let app: FastifyInstance;
const collectionPath = (slug: string) => `/api/${Fixture.chainRef}/${slug}`;
const blockspacePath = (slug: string) =>
    `/api/${Fixture.chainRef}/blockspace?collection=${slug}`;

beforeEach(async () => {
    fixture = await createPublicWebFixture();
    vi.spyOn(
        ViemBackendRpcClient.prototype,
        "getCurrentBlockNumber",
    ).mockResolvedValue(200_000);
    vi.spyOn(
        ViemBackendRpcClient.prototype,
        "getBlockTimestamp",
    ).mockImplementation(async (block) => block * 12);
});
afterEach(async () => {
    await app?.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
    fixture.close();
});

describe("multi-site public production composition", () => {
    it("bypasses the preview cache only for the published collection with a trait mapper", async () => {
        const [ordinary, mapped, unpublished] = fixture.collections;
        db.prepare(
            "INSERT INTO collection_extension_installs(chain_id,collection_id,extension_key,enabled,config_json) VALUES(1,?,?,1,'{}')",
        ).run(mapped.id, NFT111K_EXTENSION_KEY);
        app = createBackendApp(fixture.config());
        const views = (slug: string) =>
            app.inject({
                url: buildCollectionViewsPath(Fixture.chainRef, slug),
            });
        expect((await views(ordinary.slug)).json().required).toBe(false);
        expect((await views(mapped.slug)).json().required).toBe(true);
        expect((await views(unpublished.slug)).statusCode).toBe(404);

        const previewImage = async (slug: string) => {
            const response = await app.inject({
                url: `${collectionPath(slug)}/${Fixture.tokenRef}/preview`,
            });
            expect(response.statusCode).toBe(200);
            return response.json().token.image;
        };
        // Both tokens are initially unclassified. The mapper must bypass reuse
        // even before the token has a catalogScope in its preview response.
        for (const scope of [ordinary, mapped]) {
            expect(await previewImage(scope.slug)).toBe(scope.image);
            db.prepare(
                "UPDATE token_metadata SET image=? WHERE collection_id=? AND token_id=?",
            ).run(scope.image + "?updated", scope.id, Fixture.tokenRef);
        }
        expect(await previewImage(mapped.slug)).toBe(mapped.image + "?updated");
        expect(await previewImage(ordinary.slug)).toBe(ordinary.image);
    });

    it.each(["memory", "disabled"])(
        "admits the published union and keeps reads isolated with %s caches",
        async (provider) => {
            app = createBackendApp(fixture.config(provider));
            for (const scope of fixture.collections.slice(0, 2)) {
                const response = await app.inject({
                    url: `${collectionPath(scope.slug)}?token_status=all`,
                });
                expect(response.statusCode).toBe(200);
                expect(response.json().tokens.items[0]).toMatchObject({
                    tokenId: Fixture.tokenRef,
                    name: scope.name,
                    image: scope.image,
                });
                const preview = await app.inject({
                    url: `${collectionPath(scope.slug)}/${Fixture.tokenRef}/preview`,
                });
                expect(preview.statusCode).toBe(200);
                expect(preview.json().token.image).toBe(scope.image);
                const activity = await app.inject({
                    url: `${collectionPath(scope.slug)}/activity?kind=transfers`,
                });
                expect(activity.statusCode).toBe(200);
                expect(activity.json().activities.items).toMatchObject([
                    { tokenId: Fixture.tokenRef, to: scope.owner },
                ]);
                const media = await app.inject({ url: scope.image });
                expect(media.statusCode).toBe(200);
                expect(media.body).toContain(scope.slug);
                expect(media.headers["content-security-policy"]).toBe(
                    TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY,
                );
                expect(media.headers["x-content-type-options"]).toBe("nosniff");
            }
            for (const suffix of [
                "",
                "/activity",
                "/holders",
                "/traits/catalog",
                `/${Fixture.tokenRef}`,
                `/${Fixture.tokenRef}/preview`,
                "/bidding/bids",
            ]) {
                expect(
                    (
                        await app.inject({
                            url:
                                collectionPath(Fixture.unpublishedRef) + suffix,
                        })
                    ).statusCode,
                ).toBe(404);
            }
            expect(
                (await app.inject({ url: fixture.collections[2]!.image }))
                    .statusCode,
            ).toBe(404);
            expect(
                (
                    await app.inject({
                        url: `/api/other/${Fixture.sites[0].collectionRef}`,
                    })
                ).statusCode,
            ).toBe(404);
            expect(
                (await app.inject({ url: collectionPath(Fixture.missingRef) }))
                    .statusCode,
            ).toBe(404);
            expect(
                (
                    await app.inject({
                        url: collectionPath(Fixture.sites[0].collectionRef),
                    })
                ).statusCode,
            ).toBe(200);
        },
    );

    it.each(["memory", "disabled"])(
        "requires a published blockspace selection before work with %s caches",
        async (provider) => {
            const load = vi.spyOn(
                SqlitePublicBlockspaceCoverage.prototype,
                "load",
            );
            app = createBackendApp(fixture.config(provider));
            await app.ready();
            await setImmediate();
            expect(load).not.toHaveBeenCalled();
            expect(
                (
                    await app.inject({
                        url: `/api/${Fixture.chainRef}/blockspace`,
                    })
                ).statusCode,
            ).toBe(400);
            for (const selection of [
                "any",
                "unknown",
                Fixture.unpublishedRef,
            ]) {
                expect(
                    (await app.inject({ url: blockspacePath(selection) }))
                        .statusCode,
                ).toBe(404);
            }
            expect(load).not.toHaveBeenCalled();
            const responses = await Promise.all(
                Fixture.sites.map((site) =>
                    app.inject({ url: blockspacePath(site.collectionRef) }),
                ),
            );
            expect(responses.map((response) => response.statusCode)).toEqual([
                200, 200,
            ]);
            expect(
                responses.map(
                    (response) => response.json().summary.syncedBlockCount,
                ),
            ).toEqual([3, 2]);
            for (const [index, site] of Fixture.sites.entries()) {
                const hit = await app.inject({
                    url: blockspacePath(site.collectionRef),
                });
                expect(hit.body).toBe(responses[index]!.body);
                if (provider === "memory")
                    expect(
                        hit.headers[
                            QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()
                        ],
                    ).toBe(QUERY_CACHE_DEBUG_STATUSES.Hit);
                expect(hit.json().context.collections).toHaveLength(1);
            }
            if (provider === "memory") expect(load).toHaveBeenCalledTimes(2);
        },
    );

    it("keeps other coverage available when one configured collection disappears", async () => {
        app = createBackendApp(fixture.config());
        const first = Fixture.sites[0].collectionRef;
        const second = Fixture.sites[1].collectionRef;
        const before = await app.inject({ url: blockspacePath(first) });
        db.prepare(
            "UPDATE collections SET bootstrap_anchor_block=NULL WHERE slug=?",
        ).run(second);
        expect(
            (await app.inject({ url: blockspacePath(second) })).statusCode,
        ).toBe(404);
        expect((await app.inject({ url: blockspacePath(first) })).body).toBe(
            before.body,
        );
    });

    it("omits operator routes and private bidding reads on every public site", async () => {
        app = createBackendApp(fixture.config());
        for (const url of [
            API_CSRF_ROUTE_PATH,
            `/api/${Fixture.chainRef}/collections`,
            `/api/${Fixture.chainRef}/collections/bootstrap/probe`,
            `${collectionPath(Fixture.sites[0].collectionRef)}/customization`,
        ]) {
            expect((await app.inject({ url })).statusCode).toBe(404);
        }
        for (const site of Fixture.sites) {
            for (const suffix of [
                "/bidding/price-tiers",
                `/${Fixture.tokenRef}/bidding/job`,
            ]) {
                expect(
                    (
                        await app.inject({
                            url: collectionPath(site.collectionRef) + suffix,
                        })
                    ).statusCode,
                ).toBe(404);
            }
        }
        const csrf = "0".repeat(32);
        for (const site of Fixture.sites) {
            for (const suffix of [
                "/customization",
                `/${Fixture.tokenRef}/bidding/job`,
                "/bidding/jobs/traits",
                "/bidding/jobs/collection",
                "/bidding/settings",
            ]) {
                const url = collectionPath(site.collectionRef) + suffix;
                expect(app.hasRoute({ method: "PUT", url })).toBe(false);
                // Pass the local security hook so 404 proves route omission.
                const denied = await app.inject({
                    method: "PUT",
                    url,
                    payload: {},
                    headers: {
                        host: "127.0.0.1",
                        origin: "http://127.0.0.1:42701",
                        [API_CSRF_HEADER_NAME]: csrf,
                        cookie: `${API_CSRF_COOKIE_NAME}=${csrf}`,
                    },
                });
                expect(denied.statusCode).toBe(404);
            }
            for (const query of ["own_state=active", "price_tier=manual"]) {
                expect(
                    (
                        await app.inject({
                            url: `${collectionPath(site.collectionRef)}/bidding/bids?${query}`,
                        })
                    ).statusCode,
                ).toBe(400);
            }
        }
        const descriptor = (
            await app.inject({ url: "/api/runtime/config" })
        ).json();
        expect(descriptor.deployment.publicSites).toHaveLength(4);
    });
    it("refreshes changed historical coverage in one collection while retaining the other", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        app = createBackendApp(fixture.config());
        const [first, second] = Fixture.sites;
        const initial = await Promise.all(
            [first, second].map((site) =>
                app.inject({ url: blockspacePath(site.collectionRef) }),
            ),
        );
        db.prepare(
            "DELETE FROM collection_sync_blocks WHERE collection_id=? AND block_number=18",
        ).run(fixture.collections[0]!.id);
        vi.setSystemTime(Date.now() + 60_001);
        const stale = await app.inject({
            url: blockspacePath(first.collectionRef),
        });
        expect(stale.body).toBe(initial[0]!.body);
        await vi.waitFor(async () => {
            const refreshed = await app.inject({
                url: blockspacePath(first.collectionRef),
            });
            expect(refreshed.json().summary.syncedBlockCount).toBe(2);
        });
        expect(
            (await app.inject({ url: blockspacePath(second.collectionRef) }))
                .body,
        ).toBe(initial[1]!.body);
    });

    it("cancels every in-flight collection load before Fastify waits for requests", async () => {
        const signals: AbortSignal[] = [];
        let allStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            allStarted = resolve;
        });
        vi.spyOn(
            SqlitePublicBlockspaceCoverage.prototype,
            "load",
        ).mockImplementation(
            (_scope, signal) =>
                new Promise((_resolve, reject) => {
                    signals.push(signal);
                    signal.addEventListener(
                        "abort",
                        () => reject(signal.reason),
                        { once: true },
                    );
                    if (signals.length === 2) allStarted();
                }),
        );
        app = createBackendApp(fixture.config());
        const reads = Promise.all(
            Fixture.sites.map((site) =>
                app.inject({ url: blockspacePath(site.collectionRef) }),
            ),
        );
        await started;
        await app.close();
        expect(signals.every((signal) => signal.aborted)).toBe(true);
        expect((await reads).map((response) => response.statusCode)).toEqual([
            503, 503,
        ]);
    });
    it.each(["memory", "disabled"])(
        "never admits the chain-wide selector even if it appears in bindings (%s)",
        async (provider) => {
            const config = fixture.config(provider);
            config.deployment.publicSites = [
                ...config.deployment.publicSites!,
                {
                    hostname: "reserved.localhost",
                    chainRef: Fixture.chainRef,
                    collectionRef: BLOCKSPACE_CONTEXT_ANY,
                },
            ];
            const coverage = vi.spyOn(
                SqlitePublicBlockspaceCoverage.prototype,
                "load",
            );
            app = createBackendApp(config);
            const response = await app.inject({
                url: blockspacePath(BLOCKSPACE_CONTEXT_ANY),
            });
            expect(response.statusCode).toBe(404);
            expect(coverage).not.toHaveBeenCalled();
            expect(
                (
                    await app.inject({
                        url: `${blockspacePath(BLOCKSPACE_CONTEXT_ANY)}&from_block=0&to_block=100`.replace(
                            "blockspace?",
                            "blockspace/range?",
                        ),
                    })
                ).statusCode,
            ).toBe(404);
        },
    );
});
