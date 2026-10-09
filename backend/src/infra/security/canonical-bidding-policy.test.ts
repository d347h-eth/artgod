import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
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

describe("canonical accepted policy and signing fence", () => {
    it("retains the collection owner's token scope in native canonical review", async () => {
        await call(() =>
            protect(new SqliteBiddingJobsRepository()).upsertTokenJob(
                jobInput(),
            ),
        );
        const policy = new SqliteBiddingPolicy();
        expect(policy.snapshot(1, "epoch").collections[0].tokenScope).toEqual({
            label: "all contract tokens",
            items: [{ label: "scope", value: "all contract tokens" }],
        });
        db.prepare(
            "UPDATE collections SET token_scope_kind=?,scope_start_token_id='100',scope_total_supply=25 WHERE collection_id=?",
        ).run(COLLECTION_TOKEN_SCOPE_KIND.TokenRange, collection.collectionId);
        expect(policy.snapshot(1, "epoch").collections[0].tokenScope).toEqual({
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
        const before = policy.snapshot(1, "epoch");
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
        expect(policy.snapshot(1, "epoch").contentDigest).toBe(
            before.contentDigest,
        );
        expect(policy.snapshot(1, "epoch").requestedRevision).toBe(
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
        const after = policy.snapshot(1, "epoch");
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
        expect(policy.snapshot(1, "epoch").contentDigest).toBe(
            after.contentDigest,
        );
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
        expect(policy.snapshot(1, "epoch")).toMatchObject({
            legacyJobCount: 1,
            jobs: [],
        });
        await call(() => protect(raw).upsertTokenJob(jobInput()));
        const snapshot = policy.snapshot(1, "epoch");
        expect(snapshot.legacyJobCount).toBe(0);
        expect(snapshot.jobs).toHaveLength(1);
        expect(snapshot.collections[0].maxUnitBidWei).toBe("200");
    });
    it("holds restrictive effective revision until admitted submission work settles", async () => {
        const jobs = protect(new SqliteBiddingJobsRepository());
        await call(() => jobs.upsertTokenJob(jobInput()));
        const policy = new SqliteBiddingPolicy();
        const first = policy.snapshot(1, "epoch");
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
        const second = policy.snapshot(1, "epoch");
        policy.acknowledge(1, "epoch", {
            policyRevision: second.requestedRevision,
            contentDigest: second.contentDigest,
        });
        expect(policy.snapshot(1, "epoch").effectiveRevision).toBe(
            first.requestedRevision,
        );
        expect(() =>
            policy.acquire(1, "epoch", { ...input, leaseId: "stale-lease" }),
        ).toThrow("Reload");
        policy.complete("epoch", {
            leaseId: input.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.submitted,
        });
        expect(policy.snapshot(1, "epoch").effectiveRevision).toBe(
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
        const prior = policy.snapshot(1, "epoch");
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
        const changed = policy.snapshot(1, "epoch");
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
        expect(policy.snapshot(1, "epoch").effectiveRevision).toBeNull();
        policy.complete("epoch", {
            leaseId: active.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.rejectedBeforeSign,
        });
        expect(policy.snapshot(1, "epoch").effectiveRevision).toBe(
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
        const snapshot = policy.snapshot(1, "epoch");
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
        const restarted = policy.snapshot(1, "next-epoch");
        policy.acknowledge(1, "next-epoch", {
            policyRevision: restarted.requestedRevision,
            contentDigest: restarted.contentDigest,
        });
        expect(policy.snapshot(1, "next-epoch").effectiveRevision).toBeNull();
        expect(restarted.unresolvedLeases).toHaveLength(1);
        expect(() =>
            policy.complete("next-epoch", {
                leaseId: lease.leaseId,
                outcome: RUNTIME_SECURITY.signingLeaseOutcomes.submitted,
            }),
        ).toThrow("does not belong");
        policy.complete("epoch", {
            leaseId: lease.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.submitted,
        });
        expect(policy.snapshot(1, "next-epoch").unresolvedLeases).toEqual([]);
    });
    it("reconciles prior-epoch uncertainty only with matching finalized order evidence", async () => {
        await call(() =>
            protect(new SqliteBiddingJobsRepository()).upsertTokenJob(
                jobInput(),
            ),
        );
        const policy = new SqliteBiddingPolicy();
        const snapshot = policy.snapshot(1, "epoch");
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
        expect(policy.snapshot(1, "next-epoch").unresolvedLeases).toEqual([]);
        expect(
            policy.complete("epoch", {
                leaseId: lease.leaseId,
                outcome: RUNTIME_SECURITY.signingLeaseOutcomes.submitted,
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
