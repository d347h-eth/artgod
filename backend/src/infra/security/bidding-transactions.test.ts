import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import type { ApplicationAuthorityPort } from "@artgod/shared/security/application-authority";
import {
    OPENSEA_COLLECTION_STATUS,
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
import {
    ACCEPTED_MUTATION_UNIT,
    acceptedWriteTransaction,
} from "./sqlite-accepted-operation.js";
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
        "bidding-transaction-tests",
    );
    mkdirSync(root, { recursive: true });
    setDbPath(
        path.join(mkdtempSync(path.join(root, "run-")), "synthetic.sqlite"),
    );
    await createMigrationRunner().runMigrations();
    const insert = db
        .prepare<
            [string]
        >("INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug,opensea_status,opensea_ready_at) VALUES (1,'security-fixture','0x1111111111111111111111111111111111111111','erc721','live','contract_all_tokens','security-fixture',?,CURRENT_TIMESTAMP)")
        .run(OPENSEA_COLLECTION_STATUS.Ready);
    collection = {
        chainId: 1,
        collectionId: Number(insert.lastInsertRowid),
        slug: "security-fixture",
        address: "0x1111111111111111111111111111111111111111",
        standard: "erc721",
        status: "live",
        openseaSlug: "security-fixture",
        openseaStatus: OPENSEA_COLLECTION_STATUS.Ready,
        openseaReadyAt: new Date().toISOString(),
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

describe("accepted competition preset transactions", () => {
    it("atomically replays preset inventory and keeps job versions pinned until explicit reapply", async () => {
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
        const currentJob = () => jobs.getJobById(saved.job.jobId)!;
        const before = currentJob();
        expect(before).toMatchObject({
            competitionPreset: {
                versionId: first.versionId,
                extraCompetitionTraits: [{ type: "Biome" }],
            },
        });
        const edited = await call(() =>
            inventory.upsertCompetitionPreset({
                ...definition,
                presetId: first.presetId,
                expectedRevision: first.revision,
                extraCompetitionTraits: [{ type: "Zone", value: "Gold" }],
            }),
        );
        expect(currentJob().revision).toBe(before.revision);
        expect(currentJob()).toMatchObject({
            competitionPreset: { versionId: first.versionId },
        });
        const signals = {
            publishBiddingJobCommandsChanged: vi.fn(() => db.raw.inTransaction),
        };
        const reapply = protect(
            new BiddingCompetitionPresetReapplyUseCase(
                1,
                chains,
                collections,
                repository,
                jobs,
                targets,
                signals,
                ACCEPTED_MUTATION_UNIT,
            ),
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
        expect(signals.publishBiddingJobCommandsChanged).toHaveReturnedWith(
            false,
        );
        const after = currentJob();
        expect(after.revision).toBe(before.revision + 1);
        expect(after).toMatchObject({
            competitionPreset: {
                versionId: edited.presets[0].versionId,
                extraCompetitionTraits: [{ type: "Zone", value: "Gold" }],
            },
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
        expect(currentJob()).toMatchObject({
            revision: after.revision,
            competitionPreset: { versionId: edited.presets[0].versionId },
        });
        expect(() =>
            repository.savePreset({
                chainId: 1,
                collectionId: collection.collectionId,
                targetTraits: definition.targetTraits,
                extraCompetitionTraits: definition.extraCompetitionTraits,
            }),
        ).toThrow();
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
