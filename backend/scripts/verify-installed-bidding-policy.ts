/** Exercised only by the installed runtime gate, against its own migrated SQLite store. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { get } from "node:https";
import path from "node:path";
import { db, setDbPath } from "@artgod/shared/database";
import { TRADING_JOB_STATUS } from "@artgod/shared/types";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    BiddingPolicyConflictError,
    type BiddingPolicySummary,
} from "@artgod/shared/security/bidding-policy";
import {
    parseRuntimeBootstrap,
    runtimeClientTls,
    type RuntimeBootstrap,
} from "@artgod/shared/security/runtime-bootstrap";
import {
    authorizeApplicationPort,
    withApplicationCaller,
} from "../src/application/security/authorized-application.js";
import { SqliteBiddingPolicy } from "../src/infra/security/sqlite-bidding-policy.js";
import { SqliteBiddingJobsRepository } from "../src/infra/trading/sqlite-bidding-jobs-repository.js";
import { MtlsBiddingSigningPolicy } from "../../trading/src/adapters/runtime/mtls-bidding-signing-policy.js";
import { SynchronizeBiddingPolicy } from "../../trading/src/application/use-cases/bidding/synchronize-bidding-policy.js";

const JOB_COUNT = 2_501;
const MAKER = `0x${"2".repeat(40)}`;
const EXPIRES_AT = 2_000_000_000;
const { routes, biddingPolicyQuery, limits, roles } = RUNTIME_SECURITY;

type PolicyFixture = {
    database: string;
    epoch: string;
    bidderBootstrap(): Promise<unknown>;
    browserFetch(
        path: string,
    ): Promise<{ status: number; body: BiddingPolicySummary }>;
    restart(): Promise<string>;
    check(name: string, passed: boolean): void;
};

// Measure a lower bound for the old response without building the full payload.
function enabledJobBytes(summary: BiddingPolicySummary, epoch: string): number {
    const reader = new SqliteBiddingPolicy();
    let bytes = 0;
    let cursor: string | undefined;
    let count = 0;
    do {
        const page = reader.jobs(summary.chain.chainId, epoch, {
            requestedRevision: summary.requestedRevision,
            contentDigest: summary.contentDigest,
            cursor,
        });
        for (const job of page.items)
            bytes += Buffer.byteLength(JSON.stringify(job));
        count += page.items.length;
        assert.ok(page.items.length > 0 && count <= summary.enabledJobCount);
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(count, summary.enabledJobCount);
    return bytes;
}

function collectionsStatus(
    bootstrap: RuntimeBootstrap,
    summary: BiddingPolicySummary,
) {
    const url = new URL(routes.biddingPolicyCollections, bootstrap.backend.url);
    url.searchParams.set(
        biddingPolicyQuery.requestedRevision,
        String(summary.requestedRevision),
    );
    url.searchParams.set(
        biddingPolicyQuery.contentDigest,
        summary.contentDigest,
    );
    return new Promise<number | undefined>((resolve, reject) => {
        const req = get(
            url,
            {
                ...runtimeClientTls(bootstrap, bootstrap.backend.serverName),
                agent: false,
                timeout: 5_000,
            },
            (response) => {
                response.resume();
                resolve(response.statusCode);
            },
        );
        req.on("timeout", () =>
            req.destroy(new Error("Collection read timed out")),
        );
        req.on("error", reject);
    });
}

export async function verifyInstalledBiddingPolicy(fixture: PolicyFixture) {
    const root = realpathSync(
        path.resolve(
            import.meta.dirname,
            "../../tmp/installed-runtime-security",
        ),
    );
    const database = realpathSync(fixture.database);
    assert.match(
        path.relative(root, database),
        /^run-[\w-]+\/runtime\/synthetic\.sqlite$/,
    );
    setDbPath(database);
    try {
        const bootstrap = parseRuntimeBootstrap(
            await fixture.bidderBootstrap(),
            roles.tradingBidding,
        );
        assert.equal(bootstrap.epoch, fixture.epoch);
        const client = new MtlsBiddingSigningPolicy(bootstrap);
        const initial = await client.readSummary();
        const chainId = initial.chain.chainId;
        assert.equal(initial.unresolvedLeaseCount, 0);
        const collectionId = Number(
            db
                .prepare<
                    [number]
                >("INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) " + "VALUES (?,'policy-size-fixture','0x3333333333333333333333333333333333333333','erc721','live','contract_all_tokens','policy-size-fixture')")
                .run(chainId).lastInsertRowid,
        );
        // Only fixture seeding uses a synthetic admission. All policy calls use
        // the production trading client, service certificate and compiled backend.
        const jobs = authorizeApplicationPort(
            new SqliteBiddingJobsRepository(),
            RUNTIME_SECURITY.scopes.biddingConfigure,
            {
                accept: async ({ sessionToken, ...input }) => ({
                    ...input,
                    principalId: "synthetic-operator",
                    sessionHandle: sessionToken,
                    epoch: fixture.epoch,
                    acceptedAt: new Date().toISOString(),
                }),
            },
            "policyFixture",
        );
        const seeded = await withApplicationCaller(
            "synthetic-session",
            () =>
                jobs.upsertTokenJobs(
                    Array.from({ length: JOB_COUNT }, (_, index) => ({
                        chainId,
                        collectionId,
                        tokenId: String(index + 1),
                        status: TRADING_JOB_STATUS.Enabled,
                        floorWei: "1000000000000000",
                        ceilingWei: "2000000000000000",
                        deltaWei: "100000000000000",
                    })),
                ),
            randomUUID(),
        );
        const summary = await client.readSummary();
        const bytes = enabledJobBytes(summary, fixture.epoch);
        const workload = await client.readWorkload(summary);
        fixture.check(
            "Trading loads the entire enabled workload over mTLS beyond the former response limit",
            bytes > limits.requestBodyBytes &&
                summary.enabledJobCount ===
                    initial.enabledJobCount + JOB_COUNT &&
                workload.jobs.size === summary.enabledJobCount &&
                seeded.jobs.every(
                    (job) =>
                        workload.jobs.get(job.jobId)?.revision === job.revision,
                ),
        );
        fixture.check(
            "The bidder cannot read supervisor-only collection pages",
            (await collectionsStatus(bootstrap, summary)) === 403,
        );

        const [archive, first] = seeded.jobs;
        const exact = await client.readJob(first.jobId);
        assert.equal(exact.job?.target.tokenId, first.tokenId);
        const leaseRequest = {
            leaseId: randomUUID(),
            jobId: first.jobId,
            jobRevision: first.revision,
            policyRevision: exact.requestedRevision,
            contentDigest: exact.contentDigest,
            makerAddress: MAKER,
            expiresAt: EXPIRES_AT,
            orderHash: `0x${"a".repeat(64)}`,
            orderDigest: "b".repeat(64),
        };
        await withApplicationCaller(
            "synthetic-session",
            () =>
                jobs.archiveJobById({
                    chainId,
                    collectionId,
                    jobId: archive.jobId,
                }),
            randomUUID(),
        );
        // A fresh reader forces the stale pin across the wire instead of
        // consulting the previous client's local workload identity cache.
        await assert.rejects(
            new MtlsBiddingSigningPolicy(bootstrap).readWorkload(summary),
            BiddingPolicyConflictError,
        );
        await assert.rejects(
            client.acquire(leaseRequest),
            BiddingPolicyConflictError,
        );
        const current = await client.readWorkload();
        fixture.check(
            "An archive invalidates stale job pages and signing admission for the previous policy",
            current.jobs.size === summary.enabledJobCount - 1 &&
                !current.jobs.has(archive.jobId) &&
                (await client.readJob(archive.jobId)).job?.status ===
                    TRADING_JOB_STATUS.Archived,
        );

        const version = {
            policyRevision: current.requestedRevision,
            contentDigest: current.contentDigest,
        };
        await assert.rejects(
            client.acquire({ ...leaseRequest, ...version }),
            BiddingPolicyConflictError,
        );
        await client.acknowledge(version);
        fixture.check(
            "A fresh lease requires the trading role to acknowledge the installed schedule",
            (await client.readSummary()).effectiveRevision ===
                version.policyRevision,
        );
        const accepted = await client.acquire({ ...leaseRequest, ...version });
        const receipt = {
            leaseId: accepted.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.submitted,
            unitPriceWei: "1000000000000000",
            placedAt: new Date().toISOString(),
        };
        await assert.rejects(
            client.complete({ ...receipt, unitPriceWei: "invalid" }),
            BiddingPolicyConflictError,
        );
        await client.complete(receipt);
        await client.complete(receipt);
        const leaseCount = limits.biddingLeasePageItems + 1;
        for (let index = 0; index < leaseCount; index++) {
            const job = seeded.jobs[index + 2];
            const lease = await client.acquire({
                ...leaseRequest,
                leaseId: randomUUID(),
                jobId: job.jobId,
                jobRevision: job.revision,
                policyRevision: current.requestedRevision,
                contentDigest: current.contentDigest,
                orderHash: `0x${(index + 1).toString(16).padStart(64, "0")}`,
            });
            await client.complete({
                leaseId: lease.leaseId,
                outcome: RUNTIME_SECURITY.signingLeaseOutcomes.uncertain,
            });
        }
        const browserSummary = await fixture.browserFetch(
            routes.biddingPolicyStatus,
        );
        const params = new URLSearchParams({
            [biddingPolicyQuery.jobId]: seeded.jobs[2].jobId,
        });
        const scoped = await fixture.browserFetch(
            `${routes.biddingPolicyStatus}?${params}`,
        );
        fixture.check(
            "Userland receives compact policy status and the selected job's pending count",
            [browserSummary, scoped].every(
                ({ status, body }) =>
                    status === 200 &&
                    body.enabledJobCount === current.jobs.size &&
                    !("jobs" in body) &&
                    !("collections" in body) &&
                    !("unresolvedLeases" in body),
            ) &&
                browserSummary.body.unresolvedLeaseCount === leaseCount &&
                scoped.body.unresolvedLeaseCount === 1,
        );

        const nextEpoch = await fixture.restart();
        const tracked = db
            .prepare<
                [string]
            >("SELECT active_order_id,job_revision,current_price_wei FROM trading_bidding_job_runtime_state WHERE job_id=?")
            .get(first.jobId);
        assert.deepEqual(tracked, {
            active_order_id: accepted.orderHash,
            job_revision: first.revision,
            current_price_wei: receipt.unitPriceWei,
        });
        fixture.check(
            "A confirmed offer remains trackable after restart without a subsequent bidder write",
            true,
        );
        const restarted = parseRuntimeBootstrap(
            await fixture.bidderBootstrap(),
            roles.tradingBidding,
        );
        assert.ok(restarted.epoch === nextEpoch && nextEpoch !== fixture.epoch);
        const recovery = new MtlsBiddingSigningPolicy(restarted);
        const seen = new Set<string>();
        const synchronize = new SynchronizeBiddingPolicy(
            recovery,
            {
                async read(orderHash) {
                    seen.add(orderHash);
                    return {
                        chainId,
                        blockNumber: "10",
                        blockHash: `0x${"c".repeat(64)}`,
                        blockTimestamp: EXPIRES_AT,
                        isCancelled: false,
                        totalFilled: "0",
                        totalSize: "1",
                    };
                },
            },
            chainId,
            MAKER,
            (workload) =>
                workload.contentDigest === current.contentDigest &&
                workload.jobs.size === current.jobs.size,
        );
        await synchronize.execute();
        const pending = await recovery.readSummary();
        fixture.check(
            "The first recovery pass after restart keeps the last lease and policy revision pending",
            pending.unresolvedLeaseCount === 1 &&
                pending.effectiveRevision !== current.requestedRevision,
        );
        await synchronize.execute();
        const resolved = await recovery.readSummary();
        fixture.check(
            "Trading resumes old-epoch lease recovery with synthetic finality and applies the full policy",
            seen.size === leaseCount &&
                resolved.unresolvedLeaseCount === 0 &&
                resolved.effectiveRevision === current.requestedRevision &&
                resolved.contentDigest === current.contentDigest,
        );
        return {
            seededJobs: JOB_COUNT,
            enabledJobBytes: bytes,
            historicalResponseLimit: limits.requestBodyBytes,
            recoveredLeases: seen.size,
        };
    } finally {
        db.raw.close();
    }
}
