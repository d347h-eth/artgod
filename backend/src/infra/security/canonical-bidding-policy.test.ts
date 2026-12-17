import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import type { CanonicalBiddingJob } from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import type { ApplicationAuthorityPort } from "@artgod/shared/security/application-authority";
import {
    TRADING_JOB_STATUS,
    TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND as Floor,
    TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND as Ceiling,
    TRADING_BIDDING_PRICE_TIER_DELTA_KIND as Delta,
    type CollectionListItem,
    type ChainRecord,
} from "@artgod/shared/types";
import {
    authorizeApplicationPort,
    withApplicationCaller,
} from "../../application/security/authorized-application.js";
import {
    UpsertCollectionBiddingPriceTierUseCase,
    type UpsertCollectionBiddingPriceTierInput,
} from "../../application/use-cases/trading/upsert-collection-bidding-price-tier.js";
import { ArchiveCollectionBiddingPriceTierUseCase } from "../../application/use-cases/trading/archive-collection-bidding-price-tier.js";
import { SqliteBiddingPriceTiersRepository } from "../trading/sqlite-bidding-price-tiers-repository.js";
import { SqliteBiddingJobsRepository } from "../trading/sqlite-bidding-jobs-repository.js";
import { acceptedWriteTransaction } from "./sqlite-accepted-operation.js";
import { SqliteBiddingPolicy } from "./sqlite-bidding-policy.js";
import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { SqliteBiddingCompetitionPresetsRepository } from "../trading/sqlite-bidding-competition-presets-repository.js";
import { BiddingCompetitionPresetsUseCase } from "../../application/use-cases/trading/bidding-competition-presets.js";
import { BiddingCompetitionPresetReapplyUseCase } from "../../application/use-cases/trading/bidding-competition-preset-reapply.js";

const authority: ApplicationAuthorityPort = {
    accept: async ({ sessionToken, ...input }) => ({
        ...input,
        principalId: sessionToken,
        sessionHandle: sessionToken,
        epoch: "epoch",
        acceptedAt: new Date().toISOString(),
    }),
};
const chain: ChainRecord = {
    id: 1,
    type: "evm",
    publicChainId: 1,
    slug: "ethereum",
    name: "Ethereum",
};
const order = {
    makerAddress: `0x${"2".repeat(40)}`,
    orderHash: `0x${"b".repeat(64)}`,
    expiresAt: 2_000_000_000,
};
const submission = {
    outcome: RUNTIME_SECURITY.signingLeaseOutcomes.submitted,
    unitPriceWei: "150",
    placedAt: "2026-12-01T00:00:00.000Z",
} as const;
let collection: CollectionListItem;
let serial = 0;
function call<T>(action: () => T, id = `operation-${++serial}`): T {
    return withApplicationCaller("operator", action, id);
}
function protect<T extends object>(port: T, atomic = false) {
    return authorizeApplicationPort(
        port,
        RUNTIME_SECURITY.scopes.biddingConfigure,
        authority,
        port.constructor.name,
        atomic
            ? (operation) => acceptedWriteTransaction(operation)()
            : undefined,
    );
}

beforeEach(async () => {
    const root = path.resolve(
        import.meta.dirname,
        "../../../..",
        "tmp",
        "canonical-policy-tests",
    );
    mkdirSync(root, { recursive: true });
    setDbPath(
        path.join(mkdtempSync(path.join(root, "run-")), "synthetic.sqlite"),
    );
    await createMigrationRunner().runMigrations();
    const insert = db
        .prepare<
            []
        >("INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES (1,'security-fixture','0x1111111111111111111111111111111111111111','erc721','live','contract_all_tokens','security-fixture')")
        .run();
    collection = {
        chainId: 1,
        collectionId: Number(insert.lastInsertRowid),
        slug: "security-fixture",
        address: "0x1111111111111111111111111111111111111111",
        standard: "erc721",
        status: "live",
        deploymentBlock: 1,
        bootstrapAnchorBlock: null,
        createdAt: "",
        updatedAt: "",
    };
    vi.stubEnv(
        RUNTIME_SECURITY.env.runtimeMode,
        RUNTIME_SECURITY.modes.installed,
    );
});
afterEach(() => {
    db.raw.close();
    vi.unstubAllEnvs();
});

function jobInput(ceilingWei = "200") {
    return {
        chainId: 1,
        collectionId: collection.collectionId,
        tokenId: "1",
        status: TRADING_JOB_STATUS.Enabled,
        floorWei: "1",
        ceilingWei,
        deltaWei: "1",
    };
}
function tierInput(
    overrides: Partial<UpsertCollectionBiddingPriceTierInput> = {},
): UpsertCollectionBiddingPriceTierInput {
    return {
        chainRef: "ethereum",
        collectionRef: collection.slug,
        name: "Parent",
        status: TRADING_JOB_STATUS.Enabled,
        sortOrder: 1,
        parentTierId: null,
        floorConfig: { kind: Floor.Fixed, valueEth: "1" },
        ceilingConfig: { kind: Ceiling.Fixed, valueEth: "3" },
        deltaEth: "0.01",
        ...overrides,
    };
}

// Small fixtures exercise the same summary and pinned reads used by native review.
function currentPolicy(policy: SqliteBiddingPolicy, epoch = "epoch") {
    const summary = policy.summary(1, epoch);
    const jobs = policy.jobs(1, epoch, summary);
    const collections = policy.collections(1, epoch, summary);
    const leases = policy.leases(1, epoch, {});
    expect([
        jobs.nextCursor,
        collections.nextCursor,
        leases.nextCursor,
    ]).toEqual([null, null, null]);
    return {
        ...summary,
        jobs: jobs.items,
        collections: collections.items,
        unresolvedLeases: leases.items,
    };
}

describe("canonical accepted policy and signing fence", () => {
    it("adopts the exact order atomically with submission and keeps it cancellable after restart", async () => {
        const jobs = protect(new SqliteBiddingJobsRepository());
        const { job } = await call(() => jobs.upsertTokenJob(jobInput()));
        const policy = new SqliteBiddingPolicy();
        const pin = policy.summary(1, "epoch");
        const version = {
            policyRevision: pin.requestedRevision,
            contentDigest: pin.contentDigest,
        };
        policy.acknowledge(1, "epoch", version);
        const lease = policy.acquire(1, "epoch", {
            ...order,
            ...version,
            leaseId: "adopt",
            jobId: job.jobId,
            jobRevision: job.revision,
            orderDigest: "a".repeat(64),
        });
        const complete = () =>
            policy.complete("epoch", { ...submission, leaseId: lease.leaseId });
        db.exec(
            "CREATE TEMP TRIGGER interrupt BEFORE UPDATE ON bidding_signature_leases BEGIN SELECT RAISE(ABORT,'interrupted'); END",
        );
        expect(complete).toThrow("interrupted");
        expect(
            db.prepare("SELECT 1 FROM trading_bidding_job_runtime_state").get(),
        ).toBeUndefined();
        setDbPath(db.raw.name);
        expect(policy.leases(1, "epoch", {}).items[0]?.orderHash).toBe(
            lease.orderHash,
        );
        const submitted = complete();
        setDbPath(db.raw.name);
        expect(policy.leases(1, "restart", {}).items).toHaveLength(0);
        const archived = await call(() =>
            protect(new SqliteBiddingJobsRepository()).archiveJobById({
                chainId: 1,
                collectionId: job.collectionId,
                jobId: job.jobId,
            }),
        );
        expect(archived!.commands[0].payload).toMatchObject({
            activeOrderId: lease.orderHash,
            activeOrderJobRevision: job.revision,
            activeProtocolAddress:
                OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            activeOrderPlacedAt: submission.placedAt,
            activeExpirationTimeMs: order.expiresAt * 1000,
            currentPriceWei: submission.unitPriceWei,
        });
        db.exec(
            "UPDATE trading_bidding_job_runtime_state SET active_order_id=NULL",
        );
        expect(complete()).toEqual(submitted);
        expect(
            db
                .prepare(
                    "SELECT active_order_id FROM trading_bidding_job_runtime_state",
                )
                .get(),
        ).toEqual({ active_order_id: null });
    });

    it("requires the installed schedule and drainage of older work before granting a new policy", async () => {
        const jobs = protect(new SqliteBiddingJobsRepository());
        const policy = new SqliteBiddingPolicy();
        const a = await call(() => jobs.upsertTokenJob(jobInput()));
        const b = await call(() =>
            jobs.upsertTokenJob({ ...jobInput(), tokenId: "2" }),
        );
        const version = () => {
            const current = policy.summary(1, "epoch");
            return {
                policyRevision: current.requestedRevision,
                contentDigest: current.contentDigest,
            };
        };
        const initial = version();
        const acquire = (job: typeof a.job, leaseId: string, epoch = "epoch") =>
            policy.acquire(1, epoch, {
                ...order,
                ...version(),
                leaseId,
                jobId: job.jobId,
                jobRevision: job.revision,
                orderDigest: "a".repeat(64),
            });
        expect(() => acquire(a.job, "early")).toThrow(/effective/);
        policy.acknowledge(1, "epoch", initial);
        expect(() => acquire(a.job, "wrong-epoch", "restart")).toThrow(
            /effective/,
        );
        const active = acquire(a.job, "first");
        const restricted = await call(() =>
            jobs.upsertTokenJob(jobInput("100")),
        );
        expect(() => acquire(a.job, "stale")).toThrow(/Reload/);
        expect(() => acquire(b.job, "unchanged")).toThrow(/effective/);
        const enlarged = await call(() =>
            jobs.upsertTokenJob({ ...jobInput("500"), tokenId: "2" }),
        );
        policy.acknowledge(1, "epoch", version());
        expect(() => acquire(enlarged.job, "pending")).toThrow(/effective/);
        expect(() => acquire(restricted.job, "retry")).toThrow(/unresolved/);
        expect(policy.summary(1, "epoch").unresolvedLeaseCount).toBe(1);
        policy.complete("epoch", {
            leaseId: active.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.rejectedBeforeSign,
        });
        expect(acquire(enlarged.job, "applied").jobRevision).toBe(
            enlarged.job.revision,
        );
        expect(acquire(restricted.job, "restricted").jobRevision).toBe(
            restricted.job.revision,
        );
    });

    it("pages an oversized accepted workload, retains archive identity and recovers unsettled leases after reopen", async () => {
        const policy = new SqliteBiddingPolicy();
        const repository = protect(new SqliteBiddingJobsRepository());
        const initial = await call(() =>
            repository.upsertTokenJobs(
                Array.from({ length: 2501 }, (_, index) => ({
                    ...jobInput(),
                    tokenId: String(index + 1),
                })),
            ),
        );
        const initialPin = policy.summary(1, "epoch");
        const archived = await call(() =>
            repository.archiveTokenJob({
                chainId: 1,
                collectionId: collection.collectionId,
                tokenId: "1",
            }),
        );
        const pin = policy.summary(1, "epoch");
        expect(pin.enabledJobCount).toBe(2500);
        expect(pin.collectionCount).toBe(1);
        expect(() => policy.jobs(1, "epoch", initialPin)).toThrow("changed");
        const all: CanonicalBiddingJob[] = [];
        let cursor: string | undefined;
        do {
            const page = policy.jobs(1, "epoch", { ...pin, cursor });
            expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(
                RUNTIME_SECURITY.limits.requestBodyBytes,
            );
            expect(page.items.length).toBeLessThanOrEqual(
                RUNTIME_SECURITY.limits.biddingPageItems,
            );
            if (page.nextCursor)
                expect(page.nextCursor).toBe(page.items.at(-1)?.jobId);
            all.push(...page.items);
            cursor = page.nextCursor ?? undefined;
        } while (cursor && all.length <= pin.enabledJobCount);
        expect(all.map((item) => item.jobId)).toEqual(
            initial.jobs
                .slice(1)
                .map((item) => item.jobId)
                .sort(),
        );
        expect(Buffer.byteLength(JSON.stringify(all))).toBeGreaterThan(
            RUNTIME_SECURITY.limits.requestBodyBytes,
        );

        // Match the pre-pagination wire digest for existing leases, including
        // the archived declaration omitted from the enabled-job pages.
        const removed = policy.job(1, "epoch", archived!.job.jobId).job!;
        expect(removed.status).toBe(TRADING_JOB_STATUS.Archived);
        const desired = {
            chain: pin.chain,
            requestedRevision: pin.requestedRevision,
            collections: policy.collections(1, "epoch", pin).items,
            jobs: [...all, removed].sort((a, b) =>
                a.jobId < b.jobId ? -1 : 1,
            ),
            legacyJobCount: 0,
            invalidatedJobCount: 0,
        };
        expect(pin.contentDigest).toBe(
            createHash("sha256").update(JSON.stringify(desired)).digest("hex"),
        );
        expect(policy.job(1, "epoch", all[15].jobId).job).toEqual(all[15]);

        const input = {
            ...order,
            policyRevision: pin.requestedRevision,
            contentDigest: pin.contentDigest,
            orderDigest: "a".repeat(64),
        };
        policy.acknowledge(1, "epoch", input);
        const firstBatch = RUNTIME_SECURITY.limits.biddingLeasePageItems;
        for (let i = 0; i < firstBatch + 2; i++) {
            policy.acquire(1, "epoch", {
                ...input,
                leaseId: "lease-" + String(i).padStart(3, "0"),
                jobId: all[i].jobId,
                jobRevision: all[i].revision,
                makerAddress:
                    i === firstBatch + 1
                        ? "0x" + "c".repeat(40)
                        : order.makerAddress,
            });
        }
        expect(
            policy.summary(1, "epoch", all[0].jobId).unresolvedLeaseCount,
        ).toBe(1);
        expect(
            policy.summary(1, "epoch", removed.jobId).unresolvedLeaseCount,
        ).toBe(0);
        const first = policy.leases(1, "epoch", {
            makerAddress: order.makerAddress,
        });
        expect(first.items).toHaveLength(firstBatch);
        expect(first.nextCursor).toBe(first.items.at(-1)?.leaseId);
        policy.complete("epoch", {
            leaseId: first.nextCursor!,
            ...submission,
        });
        setDbPath(db.raw.name);
        const resumed = policy.leases(1, "restart", {
            makerAddress: order.makerAddress,
            cursor: first.nextCursor!,
        });
        expect(resumed.items.map((item) => item.jobId)).toEqual([
            all[firstBatch].jobId,
        ]);
        expect(resumed.nextCursor).toBeNull();
        const reopened = policy.summary(1, "restart");
        expect(reopened.contentDigest).toBe(pin.contentDigest);
        expect(reopened.unresolvedLeaseCount).toBe(firstBatch + 1);
        expect(reopened.effectiveRevision).toBeNull();
        expect(() =>
            policy.acquire(1, "restart", {
                ...input,
                leaseId: "duplicate",
                jobId: all[0].jobId,
                jobRevision: all[0].revision,
            }),
        ).toThrow("unresolved");
    }, 20_000);

    it("rejects stale job and collection pages across rollback and cross-connection changes without a revision increment", async () => {
        const policy = new SqliteBiddingPolicy();
        const { job } = await call(() =>
            protect(new SqliteBiddingJobsRepository()).upsertTokenJob(
                jobInput(),
            ),
        );
        const pin = policy.summary(1, "epoch");
        expect(
            policy.collectionAuthorization(1, "epoch", collection.collectionId)
                .collection?.maxUnitBidWei,
        ).toBe("200");
        let abortedDigest: string | undefined;
        expect(() =>
            db.writeTransaction(() => {
                db.prepare(
                    "UPDATE trading_bidding_job_specs SET ceiling_wei='300' WHERE job_id=?",
                ).run(job.jobId);
                abortedDigest = policy.summary(1, "epoch").contentDigest;
                expect(abortedDigest).not.toBe(pin.contentDigest);
                throw new Error("abort change");
            })(),
        ).toThrow("abort change");
        const other = new Database(db.raw.name);
        try {
            other
                .prepare(
                    "UPDATE trading_bidding_job_specs SET ceiling_wei='400' WHERE job_id=?",
                )
                .run(job.jobId);
            const changed = policy.job(1, "epoch", job.jobId);
            expect(changed.requestedRevision).toBe(pin.requestedRevision);
            expect(changed.contentDigest).not.toBe(abortedDigest);
            expect(changed.contentDigest).not.toBe(pin.contentDigest);
            expect(changed.job?.config.ceilingWei).toBe("400");
            expect(() => policy.jobs(1, "epoch", pin)).toThrow("changed");
            expect(() => policy.collections(1, "epoch", pin)).toThrow(
                "changed",
            );
            expect(() =>
                policy.acquire(1, "epoch", {
                    ...order,
                    leaseId: "stale",
                    jobId: job.jobId,
                    jobRevision: job.revision,
                    contentDigest: pin.contentDigest,
                    policyRevision: pin.requestedRevision,
                    orderDigest: "b".repeat(64),
                }),
            ).toThrow("Reload");
            other
                .prepare(
                    "UPDATE collections SET address=? WHERE collection_id=?",
                )
                .run("0x" + "d".repeat(40), collection.collectionId);
            expect(policy.job(1, "epoch", job.jobId).job).toBeNull();
            expect(policy.summary(1, "epoch").invalidatedJobCount).toBe(1);
            expect(
                policy.collectionAuthorization(
                    1,
                    "epoch",
                    collection.collectionId,
                ).collection,
            ).toBeUndefined();
        } finally {
            other.close();
        }
    });

    it("splits pages by encoded byte length and excludes individually oversized legacy jobs", async () => {
        const policy = new SqliteBiddingPolicy();
        const { jobs } = await call(() =>
            protect(new SqliteBiddingJobsRepository()).upsertTokenJobs([
                jobInput(),
                { ...jobInput(), tokenId: "2" },
            ]),
        );
        const largeValue = "€".repeat(
            Math.ceil(RUNTIME_SECURITY.limits.requestBodyBytes / 5),
        );
        const traits = (value: string) =>
            JSON.stringify([{ type: "visual", value }]);
        const update = db.prepare(
            "UPDATE trading_bidding_job_specs SET target_traits_json=? WHERE job_id=?",
        );
        for (const job of jobs) update.run(traits(largeValue), job.jobId);
        const pin = policy.summary(1, "epoch");
        const first = policy.jobs(1, "epoch", pin);
        expect(first.items).toHaveLength(1);
        expect(first.nextCursor).toEqual(first.items[0].jobId);
        expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(
            RUNTIME_SECURITY.limits.requestBodyBytes,
        );
        const last = policy.jobs(1, "epoch", {
            ...pin,
            cursor: first.nextCursor!,
        });
        expect(last.items).toHaveLength(1);
        expect(last.nextCursor).toBeNull();
        const oversized = first.items[0];
        update.run(traits(largeValue.repeat(2)), oversized.jobId);
        db.prepare(
            "UPDATE trading_bidding_job_specs SET ceiling_wei='999' WHERE job_id=?",
        ).run(oversized.jobId);
        const changed = currentPolicy(policy);
        expect(changed.invalidatedJobCount).toBe(1);
        expect(changed.enabledJobCount).toBe(1);
        expect(changed.jobs).toEqual(last.items);
        expect(changed.collections[0].maxUnitBidWei).toBe("200");
        expect(policy.job(1, "epoch", oversized.jobId).job).toBeNull();
        expect(() =>
            policy.acquire(1, "epoch", {
                ...order,
                leaseId: "old-oversized",
                jobId: oversized.jobId,
                jobRevision: oversized.revision,
                policyRevision: changed.requestedRevision,
                contentDigest: changed.contentDigest,
                orderDigest: "a".repeat(64),
            }),
        ).toThrow("Reload");
        const archived = await call(() =>
            protect(new SqliteBiddingJobsRepository()).archiveJobById({
                chainId: 1,
                collectionId: collection.collectionId,
                jobId: oversized.jobId,
            }),
        );
        expect(archived?.job.status).toBe(TRADING_JOB_STATUS.Archived);
        expect(currentPolicy(policy).invalidatedJobCount).toBe(0);
    });

    it("rolls back activation when an expanded preset cannot fit, preserving the paused job and its original receipt", async () => {
        const policy = new SqliteBiddingPolicy();
        const repository = protect(new SqliteBiddingJobsRepository());
        // Each wire input fits; the stored version and the job both contain
        // the target so the expanded signing DTO crosses the reader limit.
        const targetTraits = [
            {
                type: "Source",
                value: "x".repeat(
                    Math.ceil(RUNTIME_SECURITY.limits.requestBodyBytes * 0.55),
                ),
            },
        ];
        const definition = {
            chainId: 1,
            collectionId: collection.collectionId,
            targetTraits,
            extraCompetitionTraits: [{ type: "Extra" }],
        };
        const saved = await call(() =>
            protect(
                new SqliteBiddingCompetitionPresetsRepository(),
                true,
            ).savePreset(definition),
        );
        const draft = {
            chainId: 1,
            collectionId: collection.collectionId,
            floorWei: "1",
            ceilingWei: "200",
            deltaWei: "1",
            quantity: 1,
            targetTraits,
            competitionPresetVersionId: saved.versionId,
        };
        expect(Buffer.byteLength(JSON.stringify(definition))).toBeLessThan(
            RUNTIME_SECURITY.limits.requestBodyBytes,
        );
        expect(Buffer.byteLength(JSON.stringify(draft))).toBeLessThan(
            RUNTIME_SECURITY.limits.requestBodyBytes,
        );
        const paused = await call(() =>
            repository.upsertCollectionJob({
                ...draft,
                status: TRADING_JOB_STATUS.Paused,
            }),
        );
        const before = policy.summary(1, "epoch");
        expect(policy.job(1, "epoch", paused.job.jobId).job).toBeNull();
        await expect(
            call(
                () =>
                    repository.upsertCollectionJob({
                        ...draft,
                        status: TRADING_JOB_STATUS.Enabled,
                    }),
                "oversize-activation",
            ),
        ).rejects.toThrow("Reduce its trait selections");
        expect(policy.summary(1, "epoch")).toEqual(before);
        expect(
            db
                .prepare(
                    "SELECT 1 FROM runtime_accepted_operations WHERE client_operation_id='oversize-activation'",
                )
                .get(),
        ).toBeUndefined();
        expect(
            db
                .prepare(
                    "SELECT status,revision FROM trading_jobs WHERE job_id=?",
                )
                .get(paused.job.jobId),
        ).toEqual({
            status: TRADING_JOB_STATUS.Paused,
            revision: paused.job.revision,
        });
        expect(
            db
                .prepare(
                    "SELECT COUNT(*) AS count FROM trading_job_commands WHERE job_id=?",
                )
                .get(paused.job.jobId),
        ).toEqual({ count: paused.commands.length });
    });

    it("retains the collection owner's token scope in native canonical review", async () => {
        await call(() =>
            protect(new SqliteBiddingJobsRepository()).upsertTokenJob(
                jobInput(),
            ),
        );
        const policy = new SqliteBiddingPolicy();
        expect(currentPolicy(policy).collections[0].tokenScope).toEqual({
            label: "all contract tokens",
            items: [{ label: "scope", value: "all contract tokens" }],
        });
        db.prepare(
            "UPDATE collections SET token_scope_kind=?,scope_start_token_id='100',scope_total_supply=25 WHERE collection_id=?",
        ).run(COLLECTION_TOKEN_SCOPE_KIND.TokenRange, collection.collectionId);
        expect(currentPolicy(policy).collections[0].tokenScope).toEqual({
            label: "token range",
            items: [
                { label: "scope", value: "token range" },
                { label: "start token", value: "100" },
                { label: "total supply", value: "25" },
            ],
        });
    });
    it("atomically replays preset inventory and reapply while binding only pinned immutable versions to policy", async () => {
        const chains = { resolveChainRef: () => chain };
        const collections = { resolveCollectionRef: () => collection };
        const targets = {
            listMarketplaceBiddingSupportedTraits: ({
                traits,
            }: {
                traits: { key: string; value: string }[];
            }) => traits,
        };
        const repository = new SqliteBiddingCompetitionPresetsRepository();
        const inventory = protect(
            new BiddingCompetitionPresetsUseCase(
                1,
                chains,
                collections,
                targets,
                {
                    listCollectionTraitCatalog: ({ keys }) =>
                        keys.map((key) => ({
                            key,
                            values: [{ value: "Gold" }],
                        })),
                },
                repository,
            ),
            true,
        );
        const definition = {
            chainRef: chain.slug,
            collectionRef: collection.slug,
            targetTraits: [{ type: "Mode", value: "Terrain" }],
            extraCompetitionTraits: [{ type: "Biome" }],
        };
        const initial = await call(
            () => inventory.upsertCompetitionPreset(definition),
            "preset-create",
        );
        const first = initial.presets[0];
        expect(
            await call(
                () => inventory.upsertCompetitionPreset(definition),
                "preset-create",
            ),
        ).toEqual(initial);
        expect(
            repository.listPresets({
                chainId: 1,
                collectionId: collection.collectionId,
            }),
        ).toHaveLength(1);
        const jobs = new SqliteBiddingJobsRepository();
        const saved = await call(() =>
            protect(jobs).upsertCollectionJob({
                chainId: 1,
                collectionId: collection.collectionId,
                status: TRADING_JOB_STATUS.Enabled,
                quantity: 1,
                targetTraits: definition.targetTraits,
                floorWei: "1",
                ceilingWei: "200",
                deltaWei: "1",
                competitionPresetVersionId: first.versionId,
            }),
        );
        const policy = new SqliteBiddingPolicy();
        const before = currentPolicy(policy);
        expect(before.jobs[0].competitionPreset).toMatchObject({
            versionId: first.versionId,
            extraCompetitionTraits: [{ type: "Biome" }],
        });
        const edited = await call(() =>
            inventory.upsertCompetitionPreset({
                ...definition,
                presetId: first.presetId,
                expectedRevision: first.revision,
                extraCompetitionTraits: [{ type: "Zone", value: "Gold" }],
            }),
        );
        expect(currentPolicy(policy).contentDigest).toBe(before.contentDigest);
        expect(currentPolicy(policy).requestedRevision).toBe(
            before.requestedRevision,
        );
        const signals = { publishBiddingJobCommandsChanged: vi.fn() };
        const reapply = protect(
            new BiddingCompetitionPresetReapplyUseCase(
                1,
                chains,
                collections,
                repository,
                jobs,
                targets,
                signals,
            ),
            true,
        );
        const reapplyInput = {
            chainRef: chain.slug,
            collectionRef: collection.slug,
            presetId: first.presetId,
            expectedRevision: edited.presets[0].revision,
            jobs: [
                {
                    jobId: saved.job.jobId,
                    expectedRevision: saved.job.revision,
                    versionId: first.versionId,
                },
            ],
        };
        const reapplied = await call(
            () => reapply.applyCompetitionPresetReapply(reapplyInput),
            "preset-reapply",
        );
        expect(
            await call(
                () => reapply.applyCompetitionPresetReapply(reapplyInput),
                "preset-reapply",
            ),
        ).toEqual(reapplied);
        expect(signals.publishBiddingJobCommandsChanged).toHaveBeenCalledOnce();
        const after = currentPolicy(policy);
        expect(after.requestedRevision).toBeGreaterThan(
            before.requestedRevision,
        );
        expect(after.contentDigest).not.toBe(before.contentDigest);
        expect(after.jobs[0].revision).toBe(before.jobs[0].revision + 1);
        expect(after.jobs[0].competitionPreset).toMatchObject({
            versionId: edited.presets[0].versionId,
            extraCompetitionTraits: [{ type: "Zone", value: "Gold" }],
        });
        const archiveInput = {
            chainRef: chain.slug,
            collectionRef: collection.slug,
            presetId: first.presetId,
            expectedRevision: edited.presets[0].revision,
        };
        const archived = await call(
            () => inventory.archiveCompetitionPreset(archiveInput),
            "preset-archive",
        );
        expect(archived.presets).toEqual([]);
        expect(
            await call(
                () => inventory.archiveCompetitionPreset(archiveInput),
                "preset-archive",
            ),
        ).toEqual(archived);
        expect(currentPolicy(policy).contentDigest).toBe(after.contentDigest);
        expect(() =>
            repository.savePreset({
                chainId: 1,
                collectionId: collection.collectionId,
                targetTraits: definition.targetTraits,
                extraCompetitionTraits: definition.extraCompetitionTraits,
            }),
        ).toThrow();
    });
    it("excludes legacy jobs until an accepted revision authorizes their exact identity", async () => {
        const raw = new SqliteBiddingJobsRepository();
        vi.stubEnv(
            RUNTIME_SECURITY.env.runtimeMode,
            RUNTIME_SECURITY.modes.development,
        );
        raw.upsertTokenJob(jobInput());
        vi.stubEnv(
            RUNTIME_SECURITY.env.runtimeMode,
            RUNTIME_SECURITY.modes.installed,
        );
        const policy = new SqliteBiddingPolicy();
        expect(currentPolicy(policy)).toMatchObject({
            legacyJobCount: 1,
            jobs: [],
        });
        await call(() => protect(raw).upsertTokenJob(jobInput()));
        const snapshot = currentPolicy(policy);
        expect(snapshot.legacyJobCount).toBe(0);
        expect(snapshot.jobs).toHaveLength(1);
        expect(snapshot.collections[0].maxUnitBidWei).toBe("200");
    });
    it("holds restrictive effective revision until admitted submission work settles", async () => {
        const jobs = protect(new SqliteBiddingJobsRepository());
        await call(() => jobs.upsertTokenJob(jobInput()));
        const policy = new SqliteBiddingPolicy();
        const first = currentPolicy(policy);
        policy.acknowledge(1, "epoch", {
            policyRevision: first.requestedRevision,
            contentDigest: first.contentDigest,
        });
        const input = {
            ...order,
            leaseId: "first-lease",
            jobId: first.jobs[0].jobId,
            jobRevision: first.jobs[0].revision,
            policyRevision: first.requestedRevision,
            contentDigest: first.contentDigest,
            orderDigest: "a".repeat(64),
        };
        expect(policy.acquire(1, "epoch", input)).toEqual(
            policy.acquire(1, "epoch", input),
        );
        await call(() => jobs.upsertTokenJob(jobInput("100")));
        const second = currentPolicy(policy);
        policy.acknowledge(1, "epoch", {
            policyRevision: second.requestedRevision,
            contentDigest: second.contentDigest,
        });
        expect(currentPolicy(policy).effectiveRevision).toBe(
            first.requestedRevision,
        );
        expect(() =>
            policy.acquire(1, "epoch", { ...input, leaseId: "stale-lease" }),
        ).toThrow("Reload");
        policy.complete("epoch", {
            leaseId: input.leaseId,
            ...submission,
        });
        expect(currentPolicy(policy).effectiveRevision).toBe(
            second.requestedRevision,
        );
        expect(() =>
            policy.complete("epoch", {
                leaseId: input.leaseId,
                outcome:
                    RUNTIME_SECURITY.signingLeaseOutcomes.rejectedBeforeSign,
            }),
        ).toThrow("cannot change");
    });
    it("invalidates changed collection identity between acknowledgement and acquire", async () => {
        await call(() =>
            protect(new SqliteBiddingJobsRepository()).upsertTokenJob(
                jobInput(),
            ),
        );
        const policy = new SqliteBiddingPolicy();
        const prior = currentPolicy(policy);
        policy.acknowledge(1, "epoch", {
            policyRevision: prior.requestedRevision,
            contentDigest: prior.contentDigest,
        });
        const active = policy.acquire(1, "epoch", {
            ...order,
            leaseId: "drifting-identity-lease",
            jobId: prior.jobs[0].jobId,
            jobRevision: prior.jobs[0].revision,
            policyRevision: prior.requestedRevision,
            contentDigest: prior.contentDigest,
            orderDigest: "a".repeat(64),
        });
        db.prepare<[number]>(
            "UPDATE collections SET opensea_slug='changed-identity' WHERE collection_id=?",
        ).run(collection.collectionId);
        const changed = currentPolicy(policy);
        expect(changed.requestedRevision).toBe(prior.requestedRevision);
        expect(changed.effectiveRevision).toBeNull();
        expect(changed.invalidatedJobCount).toBe(1);
        expect(changed.jobs).toEqual([]);
        expect(() =>
            policy.acquire(1, "epoch", {
                ...order,
                leaseId: "identity-lease",
                jobId: prior.jobs[0].jobId,
                jobRevision: prior.jobs[0].revision,
                policyRevision: prior.requestedRevision,
                contentDigest: prior.contentDigest,
                orderDigest: "a".repeat(64),
            }),
        ).toThrow("Reload");
        policy.acknowledge(1, "epoch", {
            policyRevision: changed.requestedRevision,
            contentDigest: changed.contentDigest,
        });
        expect(currentPolicy(policy).effectiveRevision).toBeNull();
        policy.complete("epoch", {
            leaseId: active.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.rejectedBeforeSign,
        });
        expect(currentPolicy(policy).effectiveRevision).toBe(
            changed.requestedRevision,
        );
    });
    it("retains uncertain work across restart and permits only submitted reconciliation", async () => {
        await call(() =>
            protect(new SqliteBiddingJobsRepository()).upsertTokenJob(
                jobInput(),
            ),
        );
        const policy = new SqliteBiddingPolicy();
        const snapshot = currentPolicy(policy);
        policy.acknowledge(1, "epoch", {
            policyRevision: snapshot.requestedRevision,
            contentDigest: snapshot.contentDigest,
        });
        const lease = policy.acquire(1, "epoch", {
            ...order,
            leaseId: "uncertain-lease",
            jobId: snapshot.jobs[0].jobId,
            jobRevision: snapshot.jobs[0].revision,
            policyRevision: snapshot.requestedRevision,
            contentDigest: snapshot.contentDigest,
            orderDigest: "a".repeat(64),
        });
        policy.complete("epoch", {
            leaseId: lease.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.uncertain,
        });
        const restarted = currentPolicy(policy, "next-epoch");
        policy.acknowledge(1, "next-epoch", {
            policyRevision: restarted.requestedRevision,
            contentDigest: restarted.contentDigest,
        });
        expect(
            currentPolicy(policy, "next-epoch").effectiveRevision,
        ).toBeNull();
        expect(restarted.unresolvedLeases).toHaveLength(1);
        expect(() =>
            policy.complete("next-epoch", {
                leaseId: lease.leaseId,
                ...submission,
            }),
        ).toThrow("does not belong");
        policy.complete("epoch", {
            leaseId: lease.leaseId,
            ...submission,
        });
        expect(currentPolicy(policy, "next-epoch").unresolvedLeases).toEqual(
            [],
        );
    });
    it("reconciles prior-epoch uncertainty only with matching finalized order evidence", async () => {
        await call(() =>
            protect(new SqliteBiddingJobsRepository()).upsertTokenJob(
                jobInput(),
            ),
        );
        const policy = new SqliteBiddingPolicy();
        const snapshot = currentPolicy(policy);
        policy.acknowledge(1, "epoch", {
            policyRevision: snapshot.requestedRevision,
            contentDigest: snapshot.contentDigest,
        });
        const lease = policy.acquire(1, "epoch", {
            ...order,
            leaseId: "recover-lease",
            jobId: snapshot.jobs[0].jobId,
            jobRevision: snapshot.jobs[0].revision,
            policyRevision: snapshot.requestedRevision,
            contentDigest: snapshot.contentDigest,
            orderDigest: "a".repeat(64),
        });
        policy.complete("epoch", {
            leaseId: lease.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.uncertain,
        });
        const evidence = {
            chainId: 1,
            blockNumber: "123",
            blockHash: `0x${"c".repeat(64)}`,
            blockTimestamp: order.expiresAt - 1,
            isCancelled: false,
            totalFilled: "0",
            totalSize: "1",
        };
        const input = {
            leaseId: lease.leaseId,
            makerAddress: order.makerAddress,
            orderHash: order.orderHash,
            evidence,
        };
        expect(() => policy.reconcile(1, input)).toThrow("still unresolved");
        expect(() =>
            policy.reconcile(1, {
                ...input,
                orderHash: `0x${"d".repeat(64)}`,
                evidence: { ...evidence, isCancelled: true },
            }),
        ).toThrow("does not match");
        const resolved = policy.reconcile(1, {
            ...input,
            evidence: { ...evidence, blockTimestamp: order.expiresAt },
        });
        expect(resolved.outcome).toBe(
            RUNTIME_SECURITY.signingLeaseOutcomes.expired,
        );
        expect(currentPolicy(policy, "next-epoch").unresolvedLeases).toEqual(
            [],
        );
        expect(
            policy.complete("epoch", {
                leaseId: lease.leaseId,
                ...submission,
            }),
        ).toEqual(resolved);
        expect(
            policy.complete("epoch", {
                leaseId: lease.leaseId,
                outcome: RUNTIME_SECURITY.signingLeaseOutcomes.uncertain,
            }),
        ).toEqual(resolved);
        expect(
            policy.complete("epoch", {
                leaseId: lease.leaseId,
                outcome:
                    RUNTIME_SECURITY.signingLeaseOutcomes.rejectedBeforeSign,
            }),
        ).toEqual(resolved);
        const stored = db
            .prepare<
                [string]
            >("SELECT reconciliation_evidence_json FROM bidding_signature_leases WHERE lease_id=?")
            .get(lease.leaseId) as { reconciliation_evidence_json: string };
        expect(JSON.parse(stored.reconciliation_evidence_json).blockHash).toBe(
            evidence.blockHash,
        );
    });
});

describe("price-tier operation transaction", () => {
    function useCases(repository = new SqliteBiddingPriceTiersRepository()) {
        const chains = { resolveChainRef: () => chain },
            collections = { resolveCollectionRef: () => collection };
        return {
            repository,
            upsert: protect(
                new UpsertCollectionBiddingPriceTierUseCase(
                    1,
                    chains,
                    collections,
                    repository,
                ),
                true,
            ),
            archive: protect(
                new ArchiveCollectionBiddingPriceTierUseCase(
                    1,
                    chains,
                    collections,
                    repository,
                ),
                true,
            ),
        };
    }
    it("commits dependent resolutions and replays the complete result across response loss", async () => {
        const { upsert, archive, repository } = useCases();
        const parent = await call(() =>
            upsert.upsertCollectionBiddingPriceTier(tierInput()),
        );
        const child = await call(() =>
            upsert.upsertCollectionBiddingPriceTier(
                tierInput({
                    name: "Child",
                    parentTierId: parent.tier.tierId,
                    floorConfig: {
                        kind: Floor.ParentDelta,
                        deltaKind: Delta.Percent,
                        percent: "10",
                    },
                }),
            ),
        );
        const input = tierInput({
            tierId: parent.tier.tierId,
            floorConfig: { kind: Floor.Fixed, valueEth: "2" },
        });
        const updated = await call(
            () => upsert.upsertCollectionBiddingPriceTier(input),
            "parent-update",
        );
        expect(
            repository.getPriceTierById(child.tier.tierId)?.resolvedFloorWei,
        ).toBe("2200000000000000000");
        expect(
            await call(
                () => upsert.upsertCollectionBiddingPriceTier(input),
                "parent-update",
            ),
        ).toEqual(updated);
        expect(repository.getPriceTierById(parent.tier.tierId)?.revision).toBe(
            updated.tier.revision,
        );
        const archiveInput = {
            chainRef: "ethereum",
            collectionRef: collection.slug,
            tierId: child.tier.tierId,
        };
        const archived = await call(
            () => archive.archiveCollectionBiddingPriceTier(archiveInput),
            "archive-child",
        );
        expect(
            await call(
                () => archive.archiveCollectionBiddingPriceTier(archiveInput),
                "archive-child",
            ),
        ).toEqual(archived);
        expect(archived.tiers).toHaveLength(1);
    });
    it("rolls back definition and acceptance if graph persistence fails", async () => {
        const repository = new SqliteBiddingPriceTiersRepository();
        const { upsert } = useCases(repository);
        vi.spyOn(repository, "updatePriceTierResolutions").mockImplementation(
            () => {
                throw new Error("graph write failed");
            },
        );
        await expect(
            call(
                () => upsert.upsertCollectionBiddingPriceTier(tierInput()),
                "failed-tier",
            ),
        ).rejects.toThrow("graph write failed");
        expect(
            repository.listCollectionPriceTiers({
                chainId: 1,
                collectionId: collection.collectionId,
            }),
        ).toEqual([]);
        expect(
            db
                .prepare<
                    []
                >("SELECT COUNT(*) AS count FROM runtime_accepted_operations")
                .get(),
        ).toEqual({ count: 0 });
    });
});
