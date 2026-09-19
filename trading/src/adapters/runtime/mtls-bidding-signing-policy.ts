import { request } from "node:https";
import {
    BiddingPolicyConflictError,
    type AcknowledgeBiddingPolicyInput,
    type AcquireSigningLeaseInput,
    type CanonicalBiddingPolicy,
    type CompleteSigningLeaseInput,
    type SigningLease,
    type ReconcileSigningLeaseInput,
} from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    runtimeClientTls,
    type RuntimeBootstrap,
} from "@artgod/shared/security/runtime-bootstrap";
import type { BiddingSigningPolicyPort } from "../../application/use-cases/bidding/bidding-signing-authority.js";

/** Uses only the native epoch credential; browser sessions cannot acquire signing leases. */
export class MtlsBiddingSigningPolicy implements BiddingSigningPolicyPort {
    constructor(private readonly bootstrap: RuntimeBootstrap) {
        if (bootstrap.role !== RUNTIME_SECURITY.roles.tradingBidding)
            throw new Error(
                "Bidding policy requires the bidding service identity",
            );
    }

    async read(): Promise<CanonicalBiddingPolicy> {
        return (await this.call(
            RUNTIME_SECURITY.routes.biddingPolicy,
        )) as CanonicalBiddingPolicy;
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

    async acknowledge(input: AcknowledgeBiddingPolicyInput): Promise<void> {
        await this.call(
            RUNTIME_SECURITY.routes.biddingPolicyAcknowledge,
            input,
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
