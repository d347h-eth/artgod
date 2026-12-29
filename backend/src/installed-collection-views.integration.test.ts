import { newOperationId } from "@artgod/shared/security/application-authority";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { db } from "@artgod/shared/database";
import { requestTraitCatalogRebuild } from "@artgod/shared/database/trait-catalog-rebuilds";
import { APP_DEPLOYMENT_MODE } from "@artgod/shared/config/deployment";
import {
    NFT111K_EXTENSION_KEY,
    nft111kTraitCatalog,
} from "@artgod/shared/extensions/111k";
import { buildApiCsrfHeaders } from "@artgod/shared/http/api-security";
import {
    buildCollectionViewsPath,
    buildTraitCatalogRebuildsPath,
} from "@artgod/shared/http/collection-routes";
import { ApplicationAuthorizationError } from "@artgod/shared/security/application-authority";
import * as runtime from "@artgod/shared/security/runtime-bootstrap";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { PUBLIC_WEB_FIXTURE } from "@artgod/shared/testing/public-web";
import {
    TRAIT_CATALOG_QUERY,
    TRAIT_CATALOG_REBUILD_STATUS as Status,
} from "@artgod/shared/types/trait-catalog";
import { withApplicationCaller } from "./application/security/authorized-application.js";
import * as ingress from "./http/common/runtime-security.js";
import { createBackendApp } from "./index.js";
import { NativeApplicationAuthority } from "./infra/security/native-application-authority.js";
import { QUERY_CACHE_PROVIDERS } from "./ports/query-cache.js";
import { createPublicWebFixture } from "./testing/public-web-fixture.js";

const { chainRef, collectionRef } = PUBLIC_WEB_FIXTURE.sites[0];
const discovery = buildCollectionViewsPath(chainRef, collectionRef);
const rebuilds = buildTraitCatalogRebuildsPath(chainRef, collectionRef);
const view = nft111kTraitCatalog.unclassified;
const mapperVersion = nft111kTraitCatalog.availableVersion(view);
const target =
    rebuilds +
    "?" +
    new URLSearchParams({ [TRAIT_CATALOG_QUERY.View]: view.id });
const origin = "https://fixture.localhost";
const csrf = "0".repeat(32);
let fixture: Awaited<ReturnType<typeof createPublicWebFixture>>;
let app: FastifyInstance;

beforeEach(async () => {
    fixture = await createPublicWebFixture();
    const { id } = fixture.collections[0];
    db.prepare(
        "INSERT INTO collection_extension_installs(chain_id,collection_id,extension_key,enabled,config_json) VALUES(1,?,?,1,'{}')",
    ).run(id, NFT111K_EXTENSION_KEY);
    db.prepare(
        "INSERT INTO trait_catalog_views(chain_id,collection_id,view_id,descriptor_json) VALUES(1,?,?,?)",
    ).run(id, view.id, JSON.stringify(view));
    const generation = db
        .prepare(
            "INSERT INTO trait_catalog_generations(chain_id,collection_id,view_id,mapper_version) VALUES(1,?,?,?)",
        )
        .run(id, view.id, mapperVersion).lastInsertRowid;
    db.prepare(
        "UPDATE trait_catalog_views SET active_generation=? WHERE collection_id=? AND view_id=?",
    ).run(generation, id, view.id);
});

afterEach(async () => {
    await app?.close();
    fixture.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

it("publishes the view without exposing rebuild details or control routes", async () => {
    const run = requestTraitCatalogRebuild({
        chainId: 1,
        collectionId: fixture.collections[0].id,
        viewId: view.id,
        mapperVersion,
    });
    const config = fixture.config(QUERY_CACHE_PROVIDERS.Disabled);
    app = createBackendApp(config);
    const published = (await app.inject({ url: discovery })).json().views[0];
    expect(published.id).toBe(view.id);
    expect(published).not.toHaveProperty("latestRun");
    expect(
        (await app.inject({ url: rebuilds + "/" + run.runId })).statusCode,
    ).toBe(404);
    const write = await app.inject({
        method: "POST",
        url: target,
        headers: {
            host: config.host,
            ...buildApiCsrfHeaders(config.security.allowedOrigins[0], csrf),
        },
        payload: { mapperVersion },
    });
    expect(write.statusCode).toBe(404);
});

it("requires catalog permission and commits the rebuild with its replayable result", async () => {
    // Inject the authenticated caller in process. The installed browser fixture
    // separately covers gateway TLS and native session admission.
    vi.stubEnv(
        RUNTIME_SECURITY.env.runtimeMode,
        RUNTIME_SECURITY.modes.installed,
    );
    vi.spyOn(runtime, "getRuntimeBootstrap").mockReturnValue({
        userlandOrigin: origin,
        epoch: "fixture",
        tls: { server: {} },
    } as runtime.RuntimeBootstrap);
    vi.spyOn(ingress, "registerRuntimeSecurity").mockImplementation(() => {});
    vi.spyOn(NativeApplicationAuthority.prototype, "accept").mockImplementation(
        async ({ sessionToken, ...admission }) => {
            if (admission.action !== sessionToken)
                throw new ApplicationAuthorizationError(403);
            return {
                ...admission,
                principalId: "operator",
                sessionHandle: sessionToken,
                epoch: "fixture",
                acceptedAt: new Date().toISOString(),
            };
        },
    );
    app = createBackendApp({
        ...fixture.config(QUERY_CACHE_PROVIDERS.Disabled),
        deployment: {
            mode: APP_DEPLOYMENT_MODE.Standard,
            publicCollectionScope: null,
        },
    });
    const { catalogRead, catalogConfigure } = RUNTIME_SECURITY.scopes;
    // Start Fastify's lazy injection inside the authenticated caller's context.
    const read = (url: string) =>
        withApplicationCaller(
            catalogRead,
            async () => await app.inject({ url }),
        );
    const rebuildId = newOperationId();
    const start = ({
        scope = catalogConfigure,
        lookup = false,
        url = target,
        retryRunId,
        operationId = rebuildId,
    }: {
        scope?: typeof catalogConfigure;
        lookup?: boolean;
        url?: string;
        retryRunId?: number;
        operationId?: string;
    } = {}) =>
        withApplicationCaller(
            scope,
            async () =>
                await app.inject({
                    method: "POST",
                    url,
                    headers: {
                        host: new URL(origin).host,
                        ...buildApiCsrfHeaders(origin, csrf),
                    },
                    payload: { mapperVersion, retryRunId },
                }),
            operationId,
            lookup,
        );

    expect((await app.inject({ url: discovery })).statusCode).toBe(401);
    expect((await read(discovery)).json().views[0].id).toBe(view.id);
    expect((await start({ scope: catalogRead })).statusCode).toBe(403);
    expect((await start({ lookup: true })).statusCode).toBe(404);
    db.exec(
        "CREATE TRIGGER reject_result BEFORE UPDATE OF result_json ON runtime_accepted_operations " +
            "BEGIN SELECT RAISE(ABORT,'receipt storage interrupted'); END",
    );
    expect((await start()).statusCode).toBe(500);
    expect(
        db.prepare("SELECT 1 FROM trait_catalog_rebuilds").get(),
    ).toBeUndefined();
    expect(
        db.prepare("SELECT 1 FROM runtime_accepted_operations").get(),
    ).toBeUndefined();
    db.exec("DROP TRIGGER reject_result");
    const started = (await start()).json().rebuild;
    expect(started).toMatchObject({ viewId: view.id, status: Status.Running });
    db.prepare(
        "UPDATE trait_catalog_rebuilds SET status=?,error=? WHERE generation=?",
    ).run(Status.Failed, "local failure", started.runId);
    const progress = rebuilds + "/" + started.runId;
    expect((await app.inject({ url: progress })).statusCode).toBe(401);
    expect((await read(progress)).json().rebuild.status).toBe(Status.Failed);
    expect((await start({ lookup: true })).json().rebuild).toEqual(started);
    expect((await start({ scope: catalogRead, lookup: true })).statusCode).toBe(
        403,
    );
    expect((await start({ url: target + "-other" })).statusCode).toBe(409);
    const retryRunId = started.runId;
    expect((await start({ retryRunId })).statusCode).toBe(409);
    expect(
        db.prepare("SELECT status FROM trait_catalog_rebuilds").all(),
    ).toEqual([{ status: Status.Failed }]);
    const retried = await start({
        retryRunId,
        operationId: newOperationId(),
    });
    expect(retried.json().rebuild).toMatchObject({
        runId: retryRunId,
        status: Status.Running,
    });
});
