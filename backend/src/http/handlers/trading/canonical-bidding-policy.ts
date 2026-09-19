import type { FastifyInstance } from "fastify";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import type {
    AcquireSigningLeaseInput,
    CompleteSigningLeaseInput,
    AcknowledgeBiddingPolicyInput,
    ReconcileSigningLeaseInput,
    CanonicalBiddingPolicy,
} from "@artgod/shared/security/bidding-policy";
import type { CanonicalBiddingPolicyUseCase } from "../../../application/use-cases/trading/canonical-bidding-policy.js";

/** Registered only in installed mode; the shared mTLS hook authenticates each service role. */
export function registerCanonicalBiddingPolicyRoutes(
    app: FastifyInstance,
    useCase: CanonicalBiddingPolicyUseCase,
    browserUseCase: {
        snapshot(): CanonicalBiddingPolicy | Promise<CanonicalBiddingPolicy>;
    },
): void {
    app.get(RUNTIME_SECURITY.routes.biddingPolicyStatus, async () =>
        browserUseCase.snapshot(),
    );
    app.get(RUNTIME_SECURITY.routes.biddingPolicy, async () =>
        useCase.snapshot(),
    );
    app.post<{ Body: AcquireSigningLeaseInput }>(
        RUNTIME_SECURITY.routes.biddingLeaseAcquire,
        async (request) => useCase.acquire(request.body),
    );
    app.post<{ Body: CompleteSigningLeaseInput }>(
        RUNTIME_SECURITY.routes.biddingLeaseComplete,
        async (request) => useCase.complete(request.body),
    );
    app.post<{ Body: ReconcileSigningLeaseInput }>(
        RUNTIME_SECURITY.routes.biddingLeaseReconcile,
        async (request) => useCase.reconcile(request.body),
    );
    app.post<{ Body: AcknowledgeBiddingPolicyInput }>(
        RUNTIME_SECURITY.routes.biddingPolicyAcknowledge,
        async (request) => {
            useCase.acknowledge(request.body);
            const status = useCase.snapshot();
            return {
                ok: true,
                requestedRevision: status.requestedRevision,
                effectiveRevision: status.effectiveRevision,
            };
        },
    );
}
