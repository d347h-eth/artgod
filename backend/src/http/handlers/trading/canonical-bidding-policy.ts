import type { FastifyInstance } from "fastify";
import { ReadModelBadRequestError } from "@artgod/shared/read-models/errors";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import type {
    AcquireSigningLeaseInput,
    CompleteSigningLeaseInput,
    AcknowledgeBiddingPolicyInput,
    ReconcileSigningLeaseInput,
    BiddingPolicySummary,
    BiddingPolicyPageInput,
} from "@artgod/shared/security/bidding-policy";
import type { CanonicalBiddingPolicyUseCase } from "../../../application/use-cases/trading/canonical-bidding-policy.js";

const queryKeys = RUNTIME_SECURITY.biddingPolicyQuery;
type Query = Record<string, unknown>;
type PolicyRead = { Querystring: Query };

function readQuery(
    query: Query,
    ...allowed: string[]
): Record<string, string | undefined> {
    // A duplicated cursor, pin or filter must never silently widen the requested read.
    for (const [key, value] of Object.entries(query)) {
        if (!allowed.includes(key) || typeof value !== "string" || !value)
            throw new ReadModelBadRequestError("Invalid bidding policy query");
    }
    return query as Record<string, string | undefined>;
}

function pinnedPage(query: Query): BiddingPolicyPageInput {
    const { requestedRevision, contentDigest, cursor } = queryKeys;
    const values = readQuery(query, requestedRevision, contentDigest, cursor);
    const revision = values[requestedRevision];
    const digest = values[contentDigest];
    if (!revision || !/^(0|[1-9][0-9]*)$/.test(revision) || !digest)
        throw new ReadModelBadRequestError(
            "A policy revision and digest are required",
        );
    return {
        requestedRevision: Number(revision),
        contentDigest: digest,
        cursor: values[cursor],
    };
}

/** Registered only in installed mode; the shared mTLS hook authenticates each service role. */
export function registerCanonicalBiddingPolicyRoutes(
    app: FastifyInstance,
    useCase: CanonicalBiddingPolicyUseCase,
    browserUseCase: {
        summary(
            jobId?: string,
        ): BiddingPolicySummary | Promise<BiddingPolicySummary>;
    },
): void {
    const { routes } = RUNTIME_SECURITY;
    app.get<PolicyRead>(routes.biddingPolicyStatus, async ({ query }) =>
        browserUseCase.summary(
            readQuery(query, queryKeys.jobId)[queryKeys.jobId],
        ),
    );
    app.get<PolicyRead>(routes.biddingPolicy, async ({ query }) => {
        readQuery(query);
        return useCase.summary();
    });
    app.get<PolicyRead>(routes.biddingPolicyJob, async ({ query }) => {
        const id = readQuery(query, queryKeys.jobId)[queryKeys.jobId];
        if (!id)
            throw new ReadModelBadRequestError("A bidding job ID is required");
        return useCase.job(id);
    });
    app.get<PolicyRead>(routes.biddingPolicyJobs, async ({ query }) =>
        useCase.jobs(pinnedPage(query)),
    );
    app.get<PolicyRead>(routes.biddingPolicyCollections, async ({ query }) =>
        useCase.collections(pinnedPage(query)),
    );
    app.get<PolicyRead>(routes.biddingPolicyLeases, async ({ query }) => {
        const { cursor, makerAddress } = queryKeys;
        const values = readQuery(query, cursor, makerAddress);
        return useCase.leases({
            cursor: values[cursor],
            makerAddress: values[makerAddress],
        });
    });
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
            const status = useCase.summary();
            return {
                ok: true,
                requestedRevision: status.requestedRevision,
                effectiveRevision: status.effectiveRevision,
            };
        },
    );
}
