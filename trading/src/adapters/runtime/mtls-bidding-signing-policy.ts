import { request } from "node:https";
import {
    BiddingPolicyConflictError,
    type AcknowledgeBiddingPolicyInput,
    type AcquireSigningLeaseInput,
    type BiddingLeasePageInput,
    type BiddingPolicyJob,
    type BiddingPolicyPage,
    type BiddingPolicySummary,
    type BiddingPolicyVersion,
    type CanonicalBiddingJob,
    type CompleteSigningLeaseInput,
    type SigningLease,
    type ReconcileSigningLeaseInput,
    type UnresolvedSigningLease,
} from "@artgod/shared/security/bidding-policy";
import { TRADING_JOB_STATUS } from "@artgod/shared/types";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    runtimeClientTls,
    type RuntimeBootstrap,
} from "@artgod/shared/security/runtime-bootstrap";
import type { BiddingSigningPolicyPort } from "../../application/use-cases/bidding/bidding-signing-authority.js";
import type {
    CanonicalBiddingJobIdentity,
    CanonicalBiddingWorkload,
} from "../../domain/canonical-bidding-policy.js";

const query = RUNTIME_SECURITY.biddingPolicyQuery;

function sameVersion(
    left: BiddingPolicyVersion,
    right: BiddingPolicyVersion,
): boolean {
    return (
        left.requestedRevision === right.requestedRevision &&
        left.contentDigest === right.contentDigest
    );
}

function checkPage<T>(
    page: BiddingPolicyPage<T>,
    cursor: string | undefined,
    limit: number,
    key: (item: T) => string,
): void {
    if (!Array.isArray(page.items) || page.items.length > limit)
        throw new Error("Invalid bidding policy page size");
    let previous = cursor ?? "";
    for (const item of page.items) {
        const id = key(item);
        if (typeof id !== "string" || id <= previous)
            throw new Error("Bidding policy page is out of order");
        previous = id;
    }
    if (
        page.nextCursor !== null &&
        (!page.items.length || page.nextCursor !== previous)
    )
        throw new Error("Invalid bidding policy continuation");
}

/** Uses only the native epoch credential; browser sessions cannot acquire signing leases. */
export class MtlsBiddingSigningPolicy implements BiddingSigningPolicyPort {
    private workload?: CanonicalBiddingWorkload;

    constructor(private readonly bootstrap: RuntimeBootstrap) {
        if (bootstrap.role !== RUNTIME_SECURITY.roles.tradingBidding)
            throw new Error(
                "Bidding policy requires the bidding service identity",
            );
    }

    async readSummary(): Promise<BiddingPolicySummary> {
        const summary = (await this.call(
            RUNTIME_SECURITY.routes.biddingPolicy,
        )) as BiddingPolicySummary;
        if (
            !Number.isSafeInteger(summary.enabledJobCount) ||
            summary.enabledJobCount < 0 ||
            !Number.isSafeInteger(summary.unresolvedLeaseCount) ||
            summary.unresolvedLeaseCount < 0
        )
            throw new Error("Invalid bidding policy counts");
        return summary;
    }

    async readJob(jobId: string): Promise<BiddingPolicyJob> {
        const params = new URLSearchParams({ [query.jobId]: jobId });
        const policy = (await this.call(
            `${RUNTIME_SECURITY.routes.biddingPolicyJob}?${params}`,
        )) as BiddingPolicyJob;
        if (policy.job !== null && policy.job.jobId !== jobId)
            throw new Error("Bidding policy returned the wrong job");
        return policy;
    }

    async readWorkload(
        summary?: BiddingPolicySummary,
    ): Promise<CanonicalBiddingWorkload> {
        if (summary) return this.loadWorkload(summary);
        // A concurrent edit during startup invalidates the entire paged read.
        // Retry once with a new pin. Callers supplying a pin must see the conflict.
        try {
            return await this.loadWorkload(await this.readSummary());
        } catch (error) {
            if (!(error instanceof BiddingPolicyConflictError)) throw error;
            return this.loadWorkload(await this.readSummary());
        }
    }

    private async loadWorkload(
        summary: BiddingPolicySummary,
    ): Promise<CanonicalBiddingWorkload> {
        const { chain, requestedRevision, contentDigest, enabledJobCount } =
            summary;
        // Only the enabled identity index survives a read. Refreshes revalidate
        // the version and signing always reads a fresh, complete job.
        if (
            this.workload?.chain.chainId === chain.chainId &&
            sameVersion(this.workload, summary) &&
            this.workload.jobs.size === enabledJobCount
        )
            return this.workload;
        const jobs = new Map<string, CanonicalBiddingJobIdentity>();
        let cursor: string | undefined;
        while (jobs.size < enabledJobCount) {
            const params = new URLSearchParams({
                [query.requestedRevision]: String(requestedRevision),
                [query.contentDigest]: contentDigest,
            });
            if (cursor) params.set(query.cursor, cursor);
            const page = (await this.call(
                `${RUNTIME_SECURITY.routes.biddingPolicyJobs}?${params}`,
            )) as BiddingPolicyPage<CanonicalBiddingJob>;
            if (!sameVersion(page, summary))
                throw new BiddingPolicyConflictError(
                    "Bidding policy changed during pagination",
                );
            checkPage(
                page,
                cursor,
                RUNTIME_SECURITY.limits.biddingPageItems,
                (job) => job.jobId,
            );
            for (const job of page.items) {
                if (
                    job.status !== TRADING_JOB_STATUS.Enabled ||
                    !job.acceptedOperationId
                )
                    throw new Error(
                        "Bidding workload contains an unauthorized job",
                    );
                jobs.set(job.jobId, {
                    jobId: job.jobId,
                    revision: job.revision,
                    acceptedOperationId: job.acceptedOperationId,
                    status: job.status,
                    collectionId: job.collectionId,
                    contractAddress: job.contractAddress,
                    openseaSlug: job.openseaSlug,
                });
            }
            if (
                jobs.size > enabledJobCount ||
                (page.nextCursor === null) !== (jobs.size === enabledJobCount)
            )
                throw new Error(
                    "Bidding policy page count does not match the summary",
                );
            cursor = page.nextCursor ?? undefined;
        }
        this.workload = { chain, requestedRevision, contentDigest, jobs };
        return this.workload;
    }

    async readLeases(
        input: BiddingLeasePageInput,
    ): Promise<BiddingPolicyPage<UnresolvedSigningLease>> {
        const params = new URLSearchParams();
        if (input.cursor) params.set(query.cursor, input.cursor);
        if (input.makerAddress)
            params.set(query.makerAddress, input.makerAddress);
        const page = (await this.call(
            `${RUNTIME_SECURITY.routes.biddingPolicyLeases}?${params}`,
        )) as BiddingPolicyPage<UnresolvedSigningLease>;
        checkPage(
            page,
            input.cursor,
            RUNTIME_SECURITY.limits.biddingLeasePageItems,
            (lease) => lease.leaseId,
        );
        return page;
    }

    async acquire(input: AcquireSigningLeaseInput): Promise<SigningLease> {
        const result = (await this.call(
            RUNTIME_SECURITY.routes.biddingLeaseAcquire,
            input,
        )) as SigningLease;
        if (
            result.epoch !== this.bootstrap.epoch ||
            result.leaseId !== input.leaseId ||
            result.jobId !== input.jobId ||
            result.jobRevision !== input.jobRevision ||
            result.policyRevision !== input.policyRevision ||
            result.contentDigest !== input.contentDigest ||
            result.makerAddress.toLowerCase() !==
                input.makerAddress.toLowerCase() ||
            result.orderHash !== input.orderHash ||
            result.expiresAt !== input.expiresAt ||
            result.orderDigest !== input.orderDigest
        ) {
            throw new Error(
                "Bidding policy returned a mismatched signature lease",
            );
        }
        return result;
    }

    async complete(input: CompleteSigningLeaseInput): Promise<void> {
        await this.call(RUNTIME_SECURITY.routes.biddingLeaseComplete, input);
    }

    async acknowledge(input: AcknowledgeBiddingPolicyInput): Promise<boolean> {
        const status = (await this.call(
            RUNTIME_SECURITY.routes.biddingPolicyAcknowledge,
            input,
        )) as Pick<
            BiddingPolicySummary,
            "requestedRevision" | "effectiveRevision"
        >;
        return (
            status.requestedRevision === input.policyRevision &&
            status.effectiveRevision === input.policyRevision
        );
    }

    async reconcile(input: ReconcileSigningLeaseInput): Promise<void> {
        await this.call(RUNTIME_SECURITY.routes.biddingLeaseReconcile, input);
    }

    private async call(path: string, input?: unknown): Promise<unknown> {
        return await new Promise((resolve, reject) => {
            const body =
                input === undefined ? undefined : JSON.stringify(input);
            const req = request(
                new URL(path, this.bootstrap.backend.url),
                {
                    ...runtimeClientTls(
                        this.bootstrap,
                        this.bootstrap.backend.serverName,
                    ),
                    method: body === undefined ? "GET" : "POST",
                    agent: false,
                    timeout: 5_000,
                    headers:
                        body === undefined
                            ? {}
                            : {
                                  "content-type": "application/json",
                                  "content-length": Buffer.byteLength(body),
                              },
                },
                (res) => {
                    let size = 0;
                    const chunks: Buffer[] = [];
                    res.on("data", (chunk: Buffer) => {
                        size += chunk.length;
                        if (size > RUNTIME_SECURITY.limits.requestBodyBytes)
                            res.destroy(
                                new Error(
                                    "Bidding policy response exceeds limit",
                                ),
                            );
                        else chunks.push(chunk);
                    });
                    res.on("error", reject);
                    res.on("end", () => {
                        if (res.statusCode === 409)
                            return reject(
                                new BiddingPolicyConflictError(
                                    "Bidding policy changed; reload before signing",
                                ),
                            );
                        if (
                            !res.statusCode ||
                            res.statusCode < 200 ||
                            res.statusCode >= 300
                        )
                            return reject(
                                new Error(
                                    "Bidding policy service rejected the request",
                                ),
                            );
                        if (!size) return resolve(undefined);
                        try {
                            resolve(
                                JSON.parse(
                                    Buffer.concat(chunks).toString("utf8"),
                                ),
                            );
                        } catch {
                            reject(
                                new Error(
                                    "Bidding policy service returned invalid JSON",
                                ),
                            );
                        }
                    });
                },
            );
            req.on("timeout", () =>
                req.destroy(new Error("Bidding policy service timed out")),
            );
            req.on("error", reject);
            req.end(body);
        });
    }
}
