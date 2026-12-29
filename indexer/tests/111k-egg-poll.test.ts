import { afterEach, describe, expect, it, vi } from "vitest";
import { zeroHash } from "viem";
import {
    BOOTSTRAP_ENUMERATION_MODE,
    BOOTSTRAP_METADATA_MODE,
    BOOTSTRAP_RUN_STATUS,
} from "@artgod/shared/bootstrap/pipeline";
import { db, setDbPath } from "@artgod/shared/database";
import { RpcBudgetDeferred } from "@artgod/shared/evm/rpc-budget";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { readCanonicalTokenTraits } from "@artgod/shared/database/canonical-traits";
import { TOKEN_METADATA_IMAGE_SOURCE_FIELD } from "@artgod/shared/media/token-metadata-image-source";
import { NFT111K_METADATA as META } from "@artgod/shared/extensions/111k";
import {
    HTTP_RETRY_AFTER_HEADER,
    HTTP_RETRYABLE_STATUS,
} from "@artgod/shared/network/http-fetch-resilience";
import { createPrometheusMetrics } from "@artgod/shared/observability/metrics";
import { COLLECTION_STATUS } from "@artgod/shared/types";
import { logger } from "@artgod/shared/utils";
import {
    NFT111K_READ_FUNCTION,
    nft111kEggPoll as policy,
} from "../src/application/collection-extensions/111k.js";
import {
    METADATA_POLL as POLL,
    METADATA_POLL_FAILURE as POLL_FAILURE,
    METADATA_POLL_RESULT as RESULT,
    startMetadataPoller,
} from "../src/application/collection-extensions/metadata-poll.js";
import { installedCatalogMapper } from "../src/application/collection-extensions/trait-catalog.js";
import { METADATA_POLL_REJECTION as REJECTION } from "../src/application/collection-extensions/types.js";
import { METADATA_PROBE_FAILURE as FAILURE } from "../src/ports/metadata.js";
import { createMetadataPollFollowups } from "../src/application/metadata/pending-followups.js";
import { METADATA_REFRESH_REASON } from "../src/domain/domain-jobs.js";
import { METADATA_PENDING_REASON } from "../src/domain/metadata-pending.js";
import { METADATA_REFRESH_RUN_STATUS } from "../src/domain/metadata-refresh-followups.js";
import { METADATA_STATS_DEDUPE_BUCKET_MS } from "../src/application/metadata/stats-recompute.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
import { SqliteCollectionExtensions } from "../src/infra/collection-extensions/sqlite.js";
import { SqliteImageCachePolicyResolver } from "../src/infra/media/sqlite-image-cache-policy.js";
import { HttpMetadataFetcher } from "../src/infra/metadata/http-fetcher.js";
import { SqliteMetadataStore } from "../src/infra/metadata/sqlite-metadata-store.js";
import { SqliteMetadataRefreshFollowups } from "../src/infra/metadata/sqlite-refresh-followups.js";
import { SqliteTraitCatalog } from "../src/infra/metadata/sqlite-trait-catalog.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import { createMetadataDomain } from "../src/runtime/create-metadata-domain.js";
import {
    nft111kTestInstall,
    NFT111K_TEST_OWNER,
} from "./fixtures/111k-bootstrap.js";
import { createTempDbPath } from "./helpers/test-helpers.js";

// Vitest's clock advances global timers but leaves Node's promise timers on wall time.
vi.mock("node:timers/promises", async (original) => ({
    ...(await original<typeof import("node:timers/promises")>()),
    setTimeout: (
        ms: number,
        _: undefined,
        { signal }: { signal: AbortSignal },
    ) =>
        new Promise<void>((resolve, reject) => {
            const cancel = () => {
                clearTimeout(timer);
                reject(signal.reason);
            };
            const timer = setTimeout(() => {
                signal.removeEventListener("abort", cancel);
                resolve();
            }, ms);
            signal.addEventListener("abort", cancel, { once: true });
        }),
}));

const install = nft111kTestInstall();
const { chainId, collectionId } = install;
const scope = { ...install, contract: policy.contract, trait: policy.trait };
const base = "https://metadata.example/111k/";
const egg = {
    category: META.Egg,
    revealStatus: META.Revealed,
    image: base + "egg.png",
    attributes: [{ trait_type: META.Type, value: META.Egg }],
};
const artwork = {
    category: "animated",
    revealStatus: META.Revealed,
    image: base + "art.png",
    animation_url: base + "art.gif",
    attributes: [
        { trait_type: META.Type, value: "animated" },
        { trait_type: META.CollectionBlockAlias, value: "DROWEE" },
    ],
};
const changes = () => db.raw.prepare("SELECT total_changes()").pluck().get();
let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
    await stop?.();
    stop = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function fixture(ids: string[]) {
    setDbPath(await createTempDbPath());
    await createMigrationRunner().runMigrations();
    db.prepare(
        "INSERT INTO collections(chain_id,collection_id,slug,address,standard,status,token_scope_kind) VALUES(?,?,?,?,'erc721',?,'contract_all_tokens')",
    ).run(
        chainId,
        collectionId,
        install.extensionKey,
        policy.contract,
        COLLECTION_STATUS.Live,
    );
    const installs = new SqliteCollectionExtensions();
    installs.upsertInstall(install);
    const fetcher = new HttpMetadataFetcher();
    const domain = createMetadataDomain(
        {
            resolveTokenUri: async () =>
                "data:application/json," +
                encodeURIComponent(JSON.stringify(egg)),
        },
        fetcher,
    );
    for (const tokenId of ids) {
        db.prepare(
            "INSERT INTO nft_balances(chain_id,collection_id,contract_address,token_id,owner,amount,last_block_number,last_block_hash,last_block_timestamp,last_tx_hash,last_log_index) VALUES(?,?,?,?,?,'1',101,?,1,?,0)",
        ).run(
            chainId,
            collectionId,
            policy.contract,
            tokenId,
            NFT111K_TEST_OWNER,
            zeroHash,
            zeroHash,
        );
        await domain.handleMetadataRefresh({
            chainId,
            collectionId,
            tokenId,
            reason: METADATA_REFRESH_REASON.BootstrapSnapshot,
        });
    }
    const store = new SqliteMetadataStore(
        undefined,
        new SqliteTraitCatalog(installedCatalogMapper(installs)),
    );
    const outbox = new SqliteQueueOutbox();
    const metrics = await createPrometheusMetrics({
        collectProcessMetrics: false,
    });
    if (!metrics) throw new Error("Missing test metrics adapter");
    const read = vi.fn((_method: string) => base);
    const observed = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => Response.json(egg));
    vi.stubGlobal("fetch", observed);
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const start = () => {
        stop = startMetadataPoller({
            chainId,
            installs,
            store,
            fetcher,
            metrics,
            rpc: {
                readContract: async <T>(input: { functionName: string }) =>
                    read(input.functionName) as T,
            },
            afterWrite: createMetadataPollFollowups({
                chainId,
                extensions: installs,
                followups: new SqliteMetadataRefreshFollowups(outbox),
                imagePolicy: new SqliteImageCachePolicyResolver(installs),
                outbox,
            }),
        });
    };
    return { read, observed, start, metrics, store, installs };
}

describe("111K direct egg polling", () => {
    it("seeks each matching token in the ownership and pending indexes and preserves exhausted candidates", async () => {
        const { store } = await fixture(["1", "2", "3", "4", "5"]);
        db.prepare(
            "DELETE FROM nft_balances WHERE collection_id=? AND token_id='1'",
        ).run(collectionId);
        db.prepare(
            "UPDATE nft_balances SET amount='0' WHERE collection_id=? AND token_id='2'",
        ).run(collectionId);
        db.prepare(
            "UPDATE nft_balances SET amount='-1' WHERE collection_id=? AND token_id='3'",
        ).run(collectionId);
        store.begin(store.target(chainId, collectionId, "4")!, {}, Date.now());
        db.prepare(
            "INSERT INTO metadata_pending(chain_id,collection_id,token_id,options_json,first_pending_at,due_at,exhausted_at,reason) VALUES(?,?,'5','{}',0,0,1,?)",
        ).run(chainId, collectionId, METADATA_PENDING_REASON.NotReady);
        const prepare = vi.spyOn(db, "prepare");
        const ids = store.pollTokenIds(scope);
        const sql = prepare.mock.calls[0]![0];
        prepare.mockRestore();
        expect(ids).toEqual(["5"]);
        const plan = db
            .prepare("EXPLAIN QUERY PLAN " + sql)
            .all(chainId, collectionId, scope.trait.key, scope.trait.value) as {
            detail: string;
        }[];
        const details = plan.map(({ detail }) => detail).join("\n");
        expect(details).toMatch(
            /SEARCH .*token_attributes_source_attribute_idx .*attribute_id=\?/,
        );
        expect(details).toMatch(
            /SEARCH .*nft_balances_collection_numeric_token_idx .*<expr>=\? AND token_id=\?/,
        );
        expect(details).toMatch(
            /SEARCH .*metadata_pending.*chain_id=\? AND collection_id=\? AND token_id=\?/,
        );
    });

    it("never resolves a base URI or requests metadata when every egg is ownerless or pending", async () => {
        const { store, start, read, observed } = await fixture(["1", "2"]);
        db.prepare(
            "DELETE FROM nft_balances WHERE collection_id=? AND token_id='1'",
        ).run(collectionId);
        store.begin(store.target(chainId, collectionId, "2")!, {}, Date.now());
        const before = changes();
        start();
        await vi.advanceTimersByTimeAsync(POLL.idleMs);
        expect(read).not.toHaveBeenCalled();
        expect(observed).not.toHaveBeenCalled();
        expect(changes()).toBe(before);
    });

    it("rechecks the collection after resolving the base URI", async () => {
        const { start, read, observed } = await fixture(["1"]);
        read.mockImplementationOnce(() => {
            db.prepare(
                "UPDATE collections SET status=? WHERE collection_id=?",
            ).run(COLLECTION_STATUS.Paused, collectionId);
            return base;
        });
        start();
        await vi.advanceTimersByTimeAsync(0);
        expect(read).toHaveBeenCalledOnce();
        expect(observed).not.toHaveBeenCalled();
    });

    it("skips a new pending request admitted during the initial RPC, then uses the same base for the next egg", async () => {
        const { store, start, read, observed } = await fixture(["1", "2"]);
        read.mockImplementationOnce(() => {
            store.begin(
                store.target(chainId, collectionId, "1")!,
                {},
                Date.now(),
            );
            return base;
        });
        start();
        await vi.advanceTimersByTimeAsync(POLL.intervalMs);
        expect(read).toHaveBeenCalledOnce();
        expect(observed.mock.calls.map(([url]) => url)).toEqual([
            base + "2.json",
        ]);
    });

    it.each([
        [7000, 7000],
        [Number.MAX_SAFE_INTEGER, POLL.maxCooldownMs],
    ])(
        "waits for a bounded RPC allocation deferral of %i ms without recording a provider failure",
        async (requested, delayMs) => {
            const { start, read, observed } = await fixture(["1"]);
            const debug = vi.spyOn(logger, "debug");
            const warn = vi.spyOn(logger, "warn");
            read.mockImplementationOnce(() => {
                throw new Error("RPC allocation", {
                    cause: new RpcBudgetDeferred(requested),
                });
            });
            start();
            await vi.advanceTimersByTimeAsync(delayMs - 1);
            expect(observed).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalled();
            expect(debug).toHaveBeenCalledWith(
                POLL.deferred,
                expect.objectContaining({ chainId, delayMs }),
            );
            await vi.advanceTimersByTimeAsync(1);
            expect(observed).toHaveBeenCalledOnce();
        },
    );

    it("moves past per-token read failures, throttling a persistent SQLite outage before any network request", async () => {
        const { store, start, read, observed } = await fixture([
            "1",
            "2",
            "3",
            "4",
        ]);
        const warn = vi.spyOn(logger, "warn");
        const busy = () => {
            throw Object.assign(new Error("private diagnostic text"), {
                code: "SQLITE_BUSY",
            });
        };
        const getCollection = store.activePollCollection.bind(store);
        vi.spyOn(store, "activePollCollection")
            .mockImplementationOnce(getCollection)
            .mockImplementationOnce(busy);
        vi.spyOn(store, "pollToken")
            .mockImplementationOnce(busy)
            .mockImplementationOnce(busy);
        start();
        await vi.advanceTimersByTimeAsync(POLL.cooldownMs - 1);
        expect(read).not.toHaveBeenCalled();
        expect(observed).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(3);
        expect(warn).toHaveBeenLastCalledWith(
            POLL.failed,
            expect.objectContaining({
                tokenId: "3",
                failures: 3,
                delayMs: POLL.cooldownMs,
                failure: POLL_FAILURE.Read,
                error: "SQLITE_BUSY",
            }),
        );
        await vi.advanceTimersByTimeAsync(1);
        expect(observed.mock.calls.map(([url]) => url)).toEqual([
            base + "4.json",
        ]);
    });

    it("logs an unexpected idle timer rejection and keeps shutdown awaitable", async () => {
        const { start } = await fixture([]);
        const log = vi.spyOn(logger, "error").mockImplementation(() => {});
        vi.spyOn(globalThis, "setTimeout").mockImplementationOnce(() => {
            throw new Error("timer rejected");
        });
        start();
        await vi.advanceTimersByTimeAsync(0);
        expect(log).toHaveBeenCalledWith(
            POLL.stopped,
            expect.objectContaining({ chainId, component: POLL.component }),
        );
        await expect(stop!()).resolves.toBeUndefined();
    });

    it("reads each known egg once per sweep, accepting only settled, unambiguous artwork", async () => {
        const { start, read, observed, metrics } = await fixture([
            "127",
            "128",
            "129",
            "130",
            "131",
        ]);
        const responses = [
            egg,
            { ...artwork, image: META.PlaceholderImage },
            { ...artwork, attributes: [] },
            {
                ...artwork,
                attributes: [
                    ...artwork.attributes,
                    { trait_type: META.CollectionBlock, value: "different" },
                ],
            },
            { ...artwork, category: META.Egg },
        ];
        for (const doc of responses)
            observed.mockResolvedValueOnce(Response.json(doc));
        const warn = vi.spyOn(logger, "warn");
        const before = changes();
        start();
        await vi.advanceTimersByTimeAsync(policy.minimumSweepMs - 1);
        expect(observed).toHaveBeenCalledTimes(5);
        expect(read).toHaveBeenCalledExactlyOnceWith(
            NFT111K_READ_FUNCTION.BaseUri,
        );
        expect(changes()).toBe(before);
        const scrape = await metrics.metricsText();
        expect(scrape).toContain(`result="${RESULT.Rejected}"} 4`);
        expect(scrape).toContain(`result="${RESULT.Unchanged}"} 1`);
        expect(warn).toHaveBeenCalledTimes(3);
        for (const [id, reason] of [
            ["128", REJECTION.Placeholder],
            ["129", REJECTION.Incomplete],
            ["130", REJECTION.Ambiguous],
        ])
            expect(warn).toHaveBeenCalledWith(
                POLL.rejected,
                expect.objectContaining({ tokenId: id, reason }),
            );
        observed.mockResolvedValueOnce(Response.json(artwork));
        await vi.advanceTimersByTimeAsync(1);
        expect(read).toHaveBeenCalledTimes(2);
        expect(observed).toHaveBeenCalledTimes(6);
        const [url] = observed.mock.calls[5]!;
        const id = String(url).slice(base.length, -5);
        expect(
            readCanonicalTokenTraits(chainId, collectionId, id),
        ).toContainEqual({ key: META.CollectionBlockAlias, value: "DROWEE" });
        expect(
            db.raw
                .prepare("SELECT COUNT(*) FROM metadata_pending")
                .pluck()
                .get(),
        ).toBe(0);
        expect(
            db.raw.prepare("SELECT COUNT(*) FROM queue_outbox").pluck().get(),
        ).toBe(2);
        await vi.advanceTimersByTimeAsync(policy.minimumSweepMs + 5_000);
        expect(observed.mock.calls.slice(10).map(([uri]) => uri)).not.toContain(
            url,
        );
        expect(observed).toHaveBeenCalledTimes(14);
    });

    it("settles hatches directly with one stats job per ten-second window and an image job per hatch", async () => {
        const { start, observed } = await fixture(["1", "2", "3"]);
        vi.setSystemTime(
            2 * METADATA_STATS_DEDUPE_BUCKET_MS - POLL.intervalMs * 2,
        );
        observed.mockImplementation(async () => Response.json(artwork));
        start();
        await vi.advanceTimersByTimeAsync(POLL.intervalMs * 2);
        expect(
            db
                .prepare(
                    "SELECT COUNT(*) AS n FROM metadata_refresh_runs WHERE collection_id=? AND status=?",
                )
                .get(collectionId, METADATA_REFRESH_RUN_STATUS.Finalized),
        ).toEqual({ n: 3 });
        expect(
            db
                .prepare(
                    "SELECT COUNT(*) AS n FROM metadata_refresh_extension_artifact_tasks",
                )
                .get(),
        ).toEqual({ n: 0 });
        const jobs = (queue: string) =>
            db
                .prepare(
                    "SELECT COUNT(*) AS n FROM queue_outbox WHERE queue_name=?",
                )
                .get(queue);
        expect(jobs(QUEUE_NAMES.CollectionExtensionArtifacts)).toEqual({
            n: 0,
        });
        expect(jobs(QUEUE_NAMES.MetadataStats)).toEqual({ n: 2 });
        expect(jobs(QUEUE_NAMES.TokenImageCache)).toEqual({ n: 3 });
    });

    it("keeps request starts a second apart even when SQLite delays the first check", async () => {
        const { start, observed, store } = await fixture(["1", "2"]);
        const lookup = store.pollToken.bind(store);
        vi.spyOn(store, "pollToken").mockImplementationOnce((scope, id) => {
            vi.advanceTimersByTime(1300);
            return lookup(scope, id);
        });
        const starts: number[] = [];
        observed.mockImplementation(async () => {
            starts.push(performance.now());
            return Response.json(egg);
        });
        start();
        await vi.advanceTimersByTimeAsync(3000);
        expect(starts).toHaveLength(2);
        expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(1000);
    });

    it.each([
        [HTTP_RETRYABLE_STATUS.TooManyRequests, [60, 120, 240, 300, 300]],
        [
            HTTP_RETRYABLE_STATUS.ServiceUnavailable,
            [1, 1, 60, 120, 240, 300, 300],
        ],
    ] as const)(
        "bounds consecutive HTTP %i cooldowns and resets after a valid egg",
        async (status, intervals) => {
            const { start, observed } = await fixture(
                Array.from({ length: intervals.length + 3 }, (_, i) =>
                    String(i + 1),
                ),
            );
            const fail = () => new Response(null, { status });
            for (const _ of intervals)
                observed.mockImplementationOnce(async () => fail());
            observed
                .mockResolvedValueOnce(Response.json(egg))
                .mockImplementationOnce(async () => fail());
            start();
            await vi.advanceTimersByTimeAsync(0);
            let visits = 1;
            for (const seconds of [...intervals, 1, intervals[0]]) {
                await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
                expect(observed).toHaveBeenCalledTimes(visits);
                await vi.advanceTimersByTimeAsync(1);
                expect(observed).toHaveBeenCalledTimes(++visits);
            }
        },
    );

    it.each([RESULT.Rejected, RESULT.Updated, RESULT.Superseded])(
        "resets throttling after a parsed %s candidate",
        async (result) => {
            const { start, observed, metrics, store } = await fixture([
                "1",
                "2",
                "3",
                "4",
            ]);
            if (result === RESULT.Superseded)
                vi.spyOn(store, "applyPolledMetadata").mockReturnValueOnce(
                    false,
                );
            const limited = () =>
                new Response(null, {
                    status: HTTP_RETRYABLE_STATUS.TooManyRequests,
                });
            observed
                .mockResolvedValueOnce(limited())
                .mockResolvedValueOnce(
                    Response.json(
                        result === RESULT.Rejected
                            ? { ...artwork, attributes: [] }
                            : artwork,
                    ),
                )
                .mockResolvedValueOnce(limited());
            start();
            await vi.advanceTimersByTimeAsync(
                POLL.cooldownMs * 2 + POLL.intervalMs,
            );
            expect(observed).toHaveBeenCalledTimes(4);
            expect(await metrics.metricsText()).toContain(
                `result="${result}"} 1`,
            );
        },
    );

    it("reports bad JSON without logging the rejected body and resets the failure streak on parsed candidates", async () => {
        const { start, observed, metrics } = await fixture([
            "1",
            "2",
            "3",
            "4",
            "5",
        ]);
        const warn = vi.spyOn(logger, "warn");
        const invalid = () => new Response("<private diagnostic text>");
        observed
            .mockResolvedValueOnce(invalid())
            .mockResolvedValueOnce(invalid())
            .mockResolvedValueOnce(Response.json({ ...artwork, image: null }))
            .mockResolvedValueOnce(invalid());
        start();
        await vi.advanceTimersByTimeAsync(POLL.intervalMs * 4);
        expect(observed).toHaveBeenCalledTimes(5);
        expect(warn).toHaveBeenCalledWith(
            POLL.failed,
            expect.objectContaining({
                tokenId: "1",
                failure: FAILURE.InvalidJson,
                status: 200,
                error: expect.any(String),
            }),
        );
        expect(JSON.stringify(warn.mock.calls)).not.toContain(
            "private diagnostic text",
        );
        const scrape = await metrics.metricsText();
        expect(scrape).toContain(`result="${RESULT.Failed}"} 3`);
        expect(scrape).not.toContain("tokenId");
        expect(scrape).not.toContain(base);
    });

    it("honors a short Retry-After before ordinary failures trigger local backoff", async () => {
        const { start, observed } = await fixture(["1", "2"]);
        observed.mockResolvedValueOnce(
            new Response(null, {
                status: HTTP_RETRYABLE_STATUS.ServiceUnavailable,
                headers: { [HTTP_RETRY_AFTER_HEADER]: "2" },
            }),
        );
        start();
        await vi.advanceTimersByTimeAsync(1_999);
        expect(observed).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1);
        expect(observed).toHaveBeenCalledTimes(2);
    });

    it("honors Retry-After across tokens and exposes 429s in logs and the runtime scrape", async () => {
        const { start, observed, metrics } = await fixture(["1", "2", "3"]);
        const warn = vi.spyOn(logger, "warn");
        observed.mockResolvedValueOnce(
            new Response("", {
                status: HTTP_RETRYABLE_STATUS.TooManyRequests,
                headers: { [HTTP_RETRY_AFTER_HEADER]: "85" },
            }),
        );
        const before = changes();
        start();
        await vi.advanceTimersByTimeAsync(84_999);
        expect(observed).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledWith(
            POLL.rateLimited,
            expect.objectContaining({
                status: HTTP_RETRYABLE_STATUS.TooManyRequests,
                delayMs: 85_000,
                tokenId: "1",
                failure: FAILURE.HttpError,
                error: expect.any(String),
                collectionId,
            }),
        );
        await vi.advanceTimersByTimeAsync(1000);
        expect(observed).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(observed).toHaveBeenCalledTimes(3);
        expect(new Set(observed.mock.calls.map(([url]) => url)).size).toBe(3);
        expect(changes()).toBe(before);
        const scrape = await metrics.metricsText();
        expect(scrape).toContain(
            `artgod_indexer_metadata_poll_requests_total{extension="${install.extensionKey}",result="${RESULT.RateLimited}"} 1`,
        );
    });

    it("discovers activation, honors template overrides, and stops issuing reads when paused", async () => {
        const { start, read, observed } = await fixture(["4", "5"]);
        const setStatus = db.prepare(
            "UPDATE collections SET status=?,metadata_url_override='https://mirror.example/{tokenId}' WHERE collection_id=?",
        );
        setStatus.run(COLLECTION_STATUS.Bootstrapping, collectionId);
        start();
        await vi.advanceTimersByTimeAsync(POLL.idleMs - 1);
        expect(observed).not.toHaveBeenCalled();
        setStatus.run(COLLECTION_STATUS.Live, collectionId);
        await vi.advanceTimersByTimeAsync(1);
        expect(observed.mock.calls[0]?.[0]).toBe("https://mirror.example/4");
        expect(read).not.toHaveBeenCalled();
        setStatus.run(COLLECTION_STATUS.Paused, collectionId);
        await vi.advanceTimersByTimeAsync(POLL.idleMs * 2);
        expect(observed).toHaveBeenCalledOnce();
    });

    it.each([TOKEN_METADATA_IMAGE_SOURCE_FIELD.ImageUrl, "thumbnail"])(
        "selects live media despite bootstrap %s and a null animation field, then stops after the last hatch",
        async (field) => {
            const { start, read, observed } = await fixture(["127"]);
            const mirror = "https://mirror.example/cache";
            db.prepare(
                "UPDATE collections SET metadata_url_override=? WHERE collection_id=?",
            ).run(mirror, collectionId);
            db.prepare(
                `INSERT INTO bootstrap_runs(chain_id,collection_id,request_slug,request_address,
            request_standard,request_extension_key,metadata_mode,enumeration_mode,status,
            request_image_source_field,request_animation_source_field)
            VALUES(?,?,?,?,'erc721',?,?,?,?,?,NULL)`,
            ).run(
                chainId,
                collectionId,
                install.extensionKey,
                policy.contract,
                install.extensionKey,
                BOOTSTRAP_METADATA_MODE.BestEffort,
                BOOTSTRAP_ENUMERATION_MODE.Enumerable,
                BOOTSTRAP_RUN_STATUS.Completed,
                field,
            );
            observed.mockResolvedValueOnce(
                Response.json({ ...artwork, [field]: base + "small.png" }),
            );
            start();
            await vi.advanceTimersByTimeAsync(
                policy.minimumSweepMs + POLL.idleMs,
            );
            expect(observed).toHaveBeenCalledOnce();
            expect(read).toHaveBeenCalledOnce();
            expect(
                db
                    .prepare(
                        "SELECT uri,image,animation_url FROM token_metadata WHERE collection_id=?",
                    )
                    .get(collectionId),
            ).toEqual({
                uri: mirror + "/111k/127.json",
                image: mirror + "/111k/art.png",
                animation_url: mirror + "/111k/art.gif",
            });
        },
    );

    it("avoids RPC and HTTP with no enabled install or no matching artwork IDs", async () => {
        const { start, read, observed, installs } = await fixture(["111112"]);
        installs.upsertInstall({ ...install, enabled: false });
        start();
        await vi.advanceTimersByTimeAsync(POLL.idleMs);
        installs.upsertInstall(install);
        await vi.advanceTimersByTimeAsync(POLL.idleMs);
        expect(read).not.toHaveBeenCalled();
        expect(observed).not.toHaveBeenCalled();
    });

    it("backs off a sustained outage and continues with the next token without creating retries", async () => {
        const { start, observed } = await fixture(["1", "2", "3", "4"]);
        observed
            .mockRejectedValueOnce(new Error("network unavailable"))
            .mockResolvedValueOnce(
                new Response("", {
                    status: HTTP_RETRYABLE_STATUS.ServiceUnavailable,
                }),
            )
            .mockResolvedValueOnce(new Response("invalid JSON"));
        const before = changes();
        start();
        await vi.advanceTimersByTimeAsync(2000 + POLL.cooldownMs - 1);
        expect(observed).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(1);
        expect(new Set(observed.mock.calls.map(([url]) => url)).size).toBe(4);
        expect(changes()).toBe(before);
    });

    it("does not let a failed write repeatedly restart the sweep at the same egg", async () => {
        const { start, observed, store } = await fixture(["1", "2"]);
        vi.spyOn(store, "applyPolledMetadata").mockImplementationOnce(() => {
            throw new Error("storage failure");
        });
        observed.mockImplementation(async () => Response.json(artwork));
        start();
        await vi.advanceTimersByTimeAsync(POLL.cooldownMs + 1000);
        expect(new Set(observed.mock.calls.map(([url]) => url)).size).toBe(2);
        expect(
            store.pollTokenIds({
                ...install,
                contract: policy.contract,
                trait: policy.trait,
            }),
        ).toHaveLength(1);
    });

    it("does not overlap slow requests and cancels in-flight reads at shutdown", async () => {
        const { start, observed } = await fixture(["7", "8"]);
        const cancelled = vi.fn();
        observed.mockImplementation(
            (_url, init) =>
                new Promise((_, reject) => {
                    init!.signal!.addEventListener("abort", () => {
                        cancelled();
                        reject(init!.signal!.reason);
                    });
                }),
        );
        const before = changes();
        start();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(observed).toHaveBeenCalledOnce();
        await stop!();
        expect(cancelled).toHaveBeenCalledOnce();
        expect(changes()).toBe(before);
    });
});
