import { newOperationId } from "@artgod/shared/security/application-authority";
import { TLSSocket } from "node:tls";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import {
    BOOTSTRAP_STREAM_CONTENT_TYPE,
    BOOTSTRAP_STREAM_RECORD,
} from "@artgod/shared/bootstrap/operation-output";
import { APP_DEPLOYMENT_MODE } from "@artgod/shared/config/deployment";
import { db } from "@artgod/shared/database";
import {
    OPENSEA_COLLECTION_STATUS,
    TRADING_JOB_STATUS,
} from "@artgod/shared/types";
import {
    API_CSRF_HEADER_NAME,
    API_CSRF_ROUTE_PATH,
    buildApiCsrfHeaders,
} from "@artgod/shared/http/api-security";
import {
    buildEstimateBootstrapImageCachePath,
    buildInspectBootstrapSamplePath,
    buildProbeBootstrapCollectionPath,
    buildProbeBootstrapOpenSeaSlugPath,
} from "@artgod/shared/http/bootstrap-routes";
import { IMAGE_CACHE_MODE } from "@artgod/shared/media/token-image-cache";
import { ApplicationAuthorizationError } from "@artgod/shared/security/application-authority";
import * as runtime from "@artgod/shared/security/runtime-bootstrap";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    BOOTSTRAP_TEST_ADDRESS as address,
    BOOTSTRAP_TEST_CHAIN,
} from "@artgod/shared/testing/bootstrap-probe";
import {
    isOperationRecovery,
    recordOperationOutcome,
} from "./application/security/authorized-application.js";
import { EstimateBootstrapImageCacheUseCase } from "./application/use-cases/bootstrap/estimate-bootstrap-image-cache.js";
import { InspectBootstrapSampleUseCase } from "./application/use-cases/bootstrap/inspect-bootstrap-sample.js";
import { ProbeCollectionContractUseCase } from "./application/use-cases/bootstrap/probe-collection-contract.js";
import { ProbeOpenSeaCollectionSlugUseCase } from "./application/use-cases/bootstrap/probe-opensea-collection-slug.js";
import { GetRuntimeHealthUseCase } from "./application/use-cases/health/get-runtime-health.js";
import * as ingress from "./http/common/runtime-security.js";
import { registerApiSecurityHooks } from "./http/common/security.js";
import { createBackendApp } from "./index.js";
import { NativeApplicationAuthority } from "./infra/security/native-application-authority.js";
import { NatsTradingJobCommandSignalPublisher } from "./infra/trading/nats-trading-job-command-signals.js";
import { QUERY_CACHE_PROVIDERS } from "./ports/query-cache.js";
import { createPublicWebFixture } from "./testing/public-web-fixture.js";

const { headers, scopes, roles, operationRecovery, operationOutcomes, routes } =
    RUNTIME_SECURITY;
const origin = "https://fixture.localhost";
const host = new URL(origin).host;
const writeHeaders = {
    host,
    ...buildApiCsrfHeaders(origin, "a".repeat(32)),
    [headers.operationId]: newOperationId(),
};
const methods = [
    ["POST", "/%61pi/guard"],
    ["PUT", "/ap%69/guard"],
    ["PATCH", "/a%70i/guard"],
    ["DELETE", "/%61pi/guard"],
] as const;
const chainRef = BOOTSTRAP_TEST_CHAIN.slug;
const sampleTokenId = "1";

// Exercise the actual router and hooks. The fixture supplies the TLS peer and
// scoped admission, and stubs the external work at the protected port boundary.
let installed: FastifyInstance;
const standard = Fastify();
let fixture: Awaited<ReturnType<typeof createPublicWebFixture>>;
let peer: string = roles.gateway;
const health = vi
    .spyOn(GetRuntimeHealthUseCase.prototype, "getRuntimeHealth")
    .mockResolvedValue({ ok: true, checks: [] });
const setupProbes = [
    {
        method: "POST",
        url: buildInspectBootstrapSamplePath(chainRef),
        payload: { address, metadataUrlOverride: "https://example.invalid" },
        call: vi.spyOn(InspectBootstrapSampleUseCase.prototype, "inspect"),
    },
    {
        method: "POST",
        url: buildEstimateBootstrapImageCachePath(chainRef),
        payload: {
            sampleTokenId,
            sourceImageUrl: "https://example.invalid",
            imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
        },
        call: vi.spyOn(
            EstimateBootstrapImageCacheUseCase.prototype,
            "estimate",
        ),
    },
    {
        method: "GET",
        url: buildProbeBootstrapCollectionPath({
            chainRef,
            address,
            standard: "erc721",
        }),
        call: vi.spyOn(ProbeCollectionContractUseCase.prototype, "probe"),
    },
    {
        method: "GET",
        url: buildProbeBootstrapOpenSeaSlugPath({
            chainRef,
            address,
            sampleTokenId,
        }),
        call: vi.spyOn(ProbeOpenSeaCollectionSlugUseCase.prototype, "probe"),
    },
] as const;
beforeAll(async () => {
    fixture = await createPublicWebFixture();
    const config = fixture.config(QUERY_CACHE_PROVIDERS.Disabled);
    const userlandUiDistDir = join(dirname(fixture.path), "userland");
    await mkdir(userlandUiDistDir);
    await writeFile(
        join(userlandUiDistDir, "index.html"),
        "<title>Fixture</title>",
    );
    vi.stubEnv(
        RUNTIME_SECURITY.env.runtimeMode,
        RUNTIME_SECURITY.modes.installed,
    );
    vi.spyOn(runtime, "getRuntimeBootstrap").mockReturnValue({
        userlandOrigin: origin,
        epoch: "fixture",
        readinessNonce: "only-for-supervisor",
        tls: { server: {} },
    } as runtime.RuntimeBootstrap);
    const register = ingress.registerRuntimeSecurity;
    vi.spyOn(ingress, "registerRuntimeSecurity").mockImplementation(
        (app, bootstrap, authority) => {
            app.addHook("onRequest", (request, _reply, done) => {
                request.raw.socket = Object.assign(
                    Object.create(TLSSocket.prototype),
                    {
                        authorized: true,
                        getPeerCertificate: () => ({
                            subjectaltname:
                                "DNS:" +
                                runtime.runtimePrincipal(peer, bootstrap.epoch),
                        }),
                    },
                );
                done();
            });
            register(app, bootstrap, authority);
        },
    );
    vi.spyOn(NativeApplicationAuthority.prototype, "accept").mockImplementation(
        async ({ sessionToken, ...input }) => {
            if (sessionToken !== input.action)
                throw new ApplicationAuthorizationError(403);
            return {
                ...input,
                principalId: "fixture",
                sessionHandle: sessionToken,
                epoch: "fixture",
                acceptedAt: new Date().toISOString(),
            };
        },
    );
    for (const { call } of setupProbes) call.mockResolvedValue({} as never);
    installed = createBackendApp({
        ...config,
        userlandUiDistDir,
        deployment: {
            mode: APP_DEPLOYMENT_MODE.Standard,
            publicCollectionScope: null,
        },
    });
    registerApiSecurityHooks(
        standard,
        {
            allowedHosts: [host],
            allowedOrigins: [origin],
            csrfCookieSecure: true,
        },
        false,
    );
    for (const app of [standard, installed]) {
        // A harmless shared handler makes a missed guard observable on every
        // write verb without performing an application mutation.
        app.route({
            method: methods.map(([method]) => method),
            url: "/api/guard",
            handler: async () => {
                const recovery = isOperationRecovery();
                recordOperationOutcome(
                    recovery
                        ? operationOutcomes.unknown
                        : operationOutcomes.committed,
                );
                return { recovery };
            },
        });
    }
});
afterAll(async () => {
    await standard.close();
    await installed?.close();
    fixture?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function read(url: string, scope?: string) {
    return installed.inject({
        url,
        headers: scope ? { [headers.session]: scope } : {},
    });
}

describe("installed bidding wakes", () => {
    it("never signals a rolled-back receipt, and signals save and archive only after commit", async () => {
        const { slug, id } = fixture.collections[0];
        db.prepare(
            "UPDATE collections SET opensea_slug=slug, opensea_status=?, opensea_ready_at=CURRENT_TIMESTAMP WHERE collection_id=?",
        ).run(OPENSEA_COLLECTION_STATUS.Ready, id);
        const wakes: { inTransaction: boolean; commands: number }[] = [];
        const publisher = vi
            .spyOn(
                NatsTradingJobCommandSignalPublisher.prototype,
                "publishBiddingJobCommandsChanged",
            )
            .mockImplementation((commands) => {
                wakes.push({
                    inTransaction: db.raw.inTransaction,
                    commands: commands.length,
                });
            });
        const url = `/api/${chainRef}/${slug}/bidding/jobs`;
        const save = () =>
            installed.inject({
                method: "PUT",
                url: url + "/collection",
                headers: {
                    ...writeHeaders,
                    [headers.session]: scopes.biddingConfigure,
                },
                payload: {
                    status: TRADING_JOB_STATUS.Enabled,
                    floorEth: "0.1",
                    ceilingEth: "0.2",
                    deltaEth: "0.01",
                },
            });
        try {
            db.exec(
                "CREATE TRIGGER reject_result BEFORE UPDATE OF result_json ON runtime_accepted_operations " +
                    "BEGIN SELECT RAISE(ABORT,'receipt storage interrupted'); END",
            );
            const rejected = await save();
            db.exec("DROP TRIGGER reject_result");
            expect(rejected.statusCode, rejected.payload).toBe(500);
            expect(rejected.headers[headers.operationOutcome]).toBe(
                operationOutcomes.rejected,
            );
            expect(
                db.prepare("SELECT * FROM trading_job_commands").get(),
            ).toBeUndefined();
            expect(wakes).toEqual([]);
            const saved = await save();
            expect(saved.statusCode, saved.payload).toBe(200);
            expect((await save()).json()).toEqual(saved.json());
            const archive = await installed.inject({
                method: "DELETE",
                url: url + "/" + saved.json().job.jobId,
                headers: {
                    ...writeHeaders,
                    "content-type": undefined,
                    [headers.session]: scopes.biddingConfigure,
                    [headers.operationId]: newOperationId(),
                },
            });
            expect(archive.statusCode, archive.payload).toBe(200);
            expect(wakes).toEqual([
                { inTransaction: false, commands: 1 },
                { inTransaction: false, commands: 2 },
            ]);
        } finally {
            publisher.mockRestore();
        }
    });
});

describe("matched route security", () => {
    it.each([
        "/%68ealth/runtime",
        "/health/runtim%65",
        "/health/runtime?probe=1",
    ])(
        "checks runtime inspection permission before health work on %s",
        async (url) => {
            health.mockClear();
            expect((await read(url)).statusCode).toBe(401);
            expect((await read(url, scopes.catalogRead)).statusCode).toBe(403);
            expect(health).not.toHaveBeenCalled();
            const response = await read(url, scopes.runtimeInspect);
            expect(response.statusCode).toBe(200);
            expect(response.json()).not.toHaveProperty("readinessNonce");
            expect(health).toHaveBeenCalledOnce();
        },
    );
    it("preserves private supervisor readiness only for runtime health", async () => {
        peer = roles.supervisor;
        try {
            const result = await read(routes.healthRuntime);
            expect(result.json()).toMatchObject({
                epoch: "fixture",
                readinessNonce: "only-for-supervisor",
            });
            expect((await read(API_CSRF_ROUTE_PATH)).statusCode).toBe(403);
        } finally {
            peer = roles.gateway;
        }
    });
    it("denies the reserved namespace regardless of static path encoding", async () => {
        for (const path of [
            "/v1/%69nternal/unknown",
            "/%761/internal/unknown?ignored=1",
            "/v1/internal/unknown",
        ]) {
            expect((await read(path)).statusCode).toBe(403);
        }
    });
    it("retains the static-page fallback while keeping encoded API and health paths out", async () => {
        const page = await read("/collections/example?name=%2Fv1%2Finternal");
        expect(page.body).toContain("Fixture");
        for (const path of ["/%61pi/missing", "/%68ealth/missing"]) {
            expect((await read(path)).statusCode).toBe(404);
        }
    });
    it("applies catalog admission to the matched media route before reading the cache", async () => {
        const cached = fixture.collections[0].image;
        const encoded = cached.replace("/media/", "/%6dedia/");
        expect((await read(encoded)).statusCode).toBe(401);
        expect((await read(encoded, scopes.biddingRead)).statusCode).toBe(403);
        expect((await read(cached, scopes.catalogRead)).statusCode).toBe(200);
    });
    it("negotiates receipt lookup only on the matched CSRF issuer", async () => {
        const signal = {
            [headers.session]: scopes.catalogRead,
            [headers.operationRecovery]: operationRecovery.lookup,
        };
        const response = await installed.inject({
            url: API_CSRF_ROUTE_PATH.replace("/api/", "/%61pi/"),
            headers: signal,
        });
        expect(response.statusCode).toBe(200);
        expect(response.headers[headers.operationRecovery]).toBe(
            operationRecovery.lookup,
        );
        expect(
            (
                await installed.inject({
                    url: routes.healthRuntime,
                    headers: signal,
                })
            ).statusCode,
        ).toBe(400);
    });
    it.each(methods)(
        "requires Origin, Host and both CSRF inputs on %s %s",
        async (method, url) => {
            for (const app of [standard, installed]) {
                const request = { method, url, payload: {} };
                for (const change of [
                    { host: "untrusted.invalid" },
                    { origin: "https://untrusted.invalid" },
                    { cookie: "" },
                    { [API_CSRF_HEADER_NAME]: "" },
                ]) {
                    const response = await app.inject({
                        ...request,
                        headers: { ...writeHeaders, ...change },
                    });
                    expect(response.statusCode).toBe(403);
                }
                const valid = await app.inject({
                    ...request,
                    headers: writeHeaders,
                });
                expect(valid.statusCode).toBe(200);
            }
        },
    );
    it.each(methods)(
        "preserves ID, lookup and outcome on %s %s",
        async (method, url) => {
            const { [headers.operationId]: _id, ...noId } = writeHeaders;
            const request = { method, url, payload: {} };
            const lookup = {
                ...writeHeaders,
                [headers.operationRecovery]: operationRecovery.lookup,
            };
            expect(
                (await installed.inject({ ...request, headers: noId })).json()
                    .error,
            ).toBe("operation_id_required");
            expect(
                (await standard.inject({ ...request, headers: lookup })).json()
                    .error,
            ).toBe("unsupported_operation_recovery");
            const recovered = await installed.inject({
                ...request,
                headers: lookup,
            });
            expect(recovered.json()).toEqual({ recovery: true });
            expect(recovered.headers[headers.operationOutcome]).toBe(
                operationOutcomes.unknown,
            );
            const normal = await installed.inject({
                ...request,
                headers: writeHeaders,
            });
            expect(normal.headers[headers.operationOutcome]).toBe(
                operationOutcomes.committed,
            );
        },
    );
    it.each(setupProbes)(
        "requires Manage collections for $method $url",
        async ({ call, ...request }) => {
            const run = (permission: string) =>
                installed.inject({
                    ...request,
                    headers: { ...writeHeaders, [headers.session]: permission },
                });
            expect((await run(scopes.catalogRead)).statusCode).toBe(403);
            // The streamed form used by Userland sends its terminal status
            // in the response body after the HTTP headers are committed.
            const streamed = await installed.inject({
                ...request,
                headers: {
                    ...writeHeaders,
                    [headers.session]: scopes.catalogRead,
                    accept: BOOTSTRAP_STREAM_CONTENT_TYPE,
                },
            });
            const last = streamed.body.trimEnd().split("\n").at(-1)!;
            expect(JSON.parse(last)).toMatchObject({
                type: BOOTSTRAP_STREAM_RECORD.Error,
                statusCode: 403,
            });
            expect(call).not.toHaveBeenCalled();
            expect((await run(scopes.catalogConfigure)).statusCode).toBe(200);
            expect(call).toHaveBeenCalledOnce();
        },
    );
});
