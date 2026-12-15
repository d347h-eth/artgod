import type { FastifyInstance } from "fastify";
import { TLSSocket } from "node:tls";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { API_CSRF_ROUTE_PATH } from "@artgod/shared/http/api-security";
import { isMutatingApiRequest } from "./security.js";
import {
    runtimePrincipal,
    type RuntimeBootstrap,
} from "@artgod/shared/security/runtime-bootstrap";
import { TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX } from "@artgod/shared/media/token-image-cache-paths";
import {
    ApplicationAuthorizationError,
    type ApplicationAuthorityPort,
} from "@artgod/shared/security/application-authority";
import {
    authorizeApplicationPort,
    currentOperationOutcome,
    withApplicationCaller,
} from "../../application/security/authorized-application.js";

/** Chain validation and exact generation/role identity precede all route handlers. */
export function registerRuntimeSecurity(
    app: FastifyInstance,
    bootstrap: RuntimeBootstrap,
    authority: ApplicationAuthorityPort,
): void {
    const gateway = `DNS:${runtimePrincipal(RUNTIME_SECURITY.roles.gateway, bootstrap.epoch)}`;
    const supervisor = `DNS:${runtimePrincipal(RUNTIME_SECURITY.roles.supervisor, bootstrap.epoch)}`;
    const bidder = `DNS:${runtimePrincipal(RUNTIME_SECURITY.roles.tradingBidding, bootstrap.epoch)}`;
    app.addHook("onRequest", (request, reply, done) => {
        const socket = request.raw.socket;
        if (!(socket instanceof TLSSocket) || !socket.authorized) {
            done(new ApplicationAuthorizationError());
            return;
        }
        const identity = socket.getPeerCertificate().subjectaltname;
        const pathname = request.url.split("?")[0];
        const { routes } = RUNTIME_SECURITY;
        const sharedPolicyRead =
            pathname === routes.biddingPolicy ||
            pathname === routes.biddingPolicyJobs ||
            pathname === routes.biddingPolicyLeases;
        const internalRead =
            request.method === "GET" &&
            ((identity === supervisor &&
                (sharedPolicyRead ||
                    pathname === routes.biddingPolicyCollections)) ||
                (identity === bidder &&
                    (sharedPolicyRead ||
                        pathname === routes.biddingPolicyJob)));
        const internalWrite =
            [
                RUNTIME_SECURITY.routes.biddingLeaseAcquire,
                RUNTIME_SECURITY.routes.biddingLeaseComplete,
                RUNTIME_SECURITY.routes.biddingLeaseReconcile,
                RUNTIME_SECURITY.routes.biddingPolicyAcknowledge,
            ].includes(
                pathname as typeof RUNTIME_SECURITY.routes.biddingLeaseAcquire,
            ) && request.method === "POST";
        if (internalRead || (internalWrite && identity === bidder)) {
            done();
            return;
        }
        if (pathname?.startsWith("/v1/internal/")) {
            done(new ApplicationAuthorizationError(403));
            return;
        }
        if (
            identity === supervisor &&
            pathname === RUNTIME_SECURITY.routes.healthRuntime &&
            request.method === "GET"
        ) {
            done();
            return;
        }
        if (identity !== gateway) {
            done(new ApplicationAuthorizationError(403));
            return;
        }
        const token = request.headers[RUNTIME_SECURITY.headers.session];
        const sessionToken = typeof token === "string" ? token : "";
        const operationId =
            request.headers[RUNTIME_SECURITY.headers.operationId];
        if (
            operationId !== undefined &&
            (typeof operationId !== "string" ||
                !/^[a-zA-Z0-9_-]{16,128}$/.test(operationId))
        ) {
            reply.code(400).send({ error: "invalid_operation_id" });
            return;
        }
        const mutation = isMutatingApiRequest(request);
        const recovery =
            request.headers[RUNTIME_SECURITY.headers.operationRecovery];
        const capabilityProbe =
            request.method === "GET" && pathname === API_CSRF_ROUTE_PATH;
        if (
            recovery !== undefined &&
            (recovery !== RUNTIME_SECURITY.operationRecovery.lookup ||
                (!mutation && !capabilityProbe))
        ) {
            reply.code(400).send({ error: "invalid_operation_recovery" });
            return;
        }
        if (mutation && !operationId) {
            reply.code(400).send({ error: "operation_id_required" });
            return;
        }
        // Echo an opt-in probe only through a gateway that forwards this header.
        // An older installed gateway dropping it must never turn a lookup into a write.
        if (capabilityProbe && sessionToken && recovery)
            reply.header(RUNTIME_SECURITY.headers.operationRecovery, recovery);
        withApplicationCaller(
            sessionToken,
            done,
            operationId as string | undefined,
            mutation && recovery === RUNTIME_SECURITY.operationRecovery.lookup,
        );
    });
    // Cached media bypasses application query ports, so protect that read explicitly.
    const media = authorizeApplicationPort(
        { read: (_path: string) => undefined },
        RUNTIME_SECURITY.scopes.catalogRead,
        authority,
        "cachedMedia",
    );
    const health = authorizeApplicationPort(
        { read: () => undefined },
        RUNTIME_SECURITY.scopes.runtimeInspect,
        authority,
        "runtimeHealth",
    );
    app.addHook("preHandler", async (request) => {
        if (request.url.startsWith(`${TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX}/`))
            await media.read(request.url);
        if (
            request.url.split("?")[0] ===
                RUNTIME_SECURITY.routes.healthRuntime &&
            (request.raw.socket as TLSSocket).getPeerCertificate()
                .subjectaltname === gateway
        )
            await health.read();
    });
    app.addHook("onSend", async (request, reply, payload) => {
        if (isMutatingApiRequest(request)) {
            const outcome = currentOperationOutcome();
            // A successful streaming response can start before the use case runs.
            // Its terminal record owns the final outcome.
            if (
                outcome &&
                (outcome !== RUNTIME_SECURITY.operationOutcomes.rejected ||
                    reply.statusCode >= 400)
            )
                reply.header(
                    RUNTIME_SECURITY.headers.operationOutcome,
                    outcome,
                );
        }
        const socket = request.raw.socket;
        if (
            request.url.split("?")[0] ===
                RUNTIME_SECURITY.routes.healthRuntime &&
            socket instanceof TLSSocket &&
            socket.getPeerCertificate().subjectaltname === supervisor &&
            typeof payload === "string"
        ) {
            return JSON.stringify({
                ...JSON.parse(payload),
                epoch: bootstrap.epoch,
                readinessNonce: bootstrap.readinessNonce,
            });
        }
        return payload;
    });
}
