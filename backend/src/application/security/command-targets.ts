import { BLOCKSPACE_CONTEXT_ANY } from "@artgod/shared/config/blockspace";
import { normalizeSlugRef } from "@artgod/shared/utils/ref-resolver";
import {
    TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND,
    TRADING_JOB_TARGET_KIND,
    tradingBiddingJobTargetKey,
    type TradingTraitCriterion,
} from "@artgod/shared/types";
import type { BiddingJobsRepositoryPort } from "../use-cases/trading/ports.js";
import type { BatchTokenBiddingJobSelection } from "../use-cases/trading/types.js";
import { CATALOG_MUTATION_RESOURCE as catalog } from "./catalog-mutation-resources.js";

/** These stable acceptance names are part of existing receipt identity. */
export const BIDDING_MUTATION_RESOURCE = {
    token: "upsertTokenBiddingJobUseCase",
    archiveToken: "archiveTokenBiddingJobUseCase",
    archiveJob: "archiveBiddingJobUseCase",
    collection: "upsertCollectionBiddingJobUseCase",
    trait: "upsertTraitBiddingJobUseCase",
    batch: "upsertBatchTokenBiddingJobsUseCase",
    tier: "upsertCollectionBiddingPriceTierUseCase",
    archiveTier: "archiveCollectionBiddingPriceTierUseCase",
    reapplyTier: "applyBiddingPriceTierReapplyUseCase",
    settings: "updateCollectionBiddingSettingsUseCase",
    presets: "competitionPresets",
    reapplyPreset: "competitionPresetReapply",
} as const;

// The authorization wrapper receives the mapped use-case DTO. Targets exclude
// editable fields such as status, price and quantity limits for an existing job.
type CommandInput = {
    chainRef: string;
    collectionRef?: string;
    slug?: string;
    runId?: number;
    view?: string;
    fromBlock?: number;
    toBlock?: number;
    tokenRef?: string;
    targetTraits?: TradingTraitCriterion[];
    quantity?: number;
    selection?: BatchTokenBiddingJobSelection;
    jobId?: string;
    jobIds?: string[];
    jobs?: { jobId: string }[];
    tierId?: string;
    presetId?: string;
};

export type CommandTarget = {
    scope: string;
    // A filtered batch resolves its exact token set inside its own transaction.
    // Only that collection's token writes need to wait for its result.
    keys?: ReadonlySet<string>;
};

/** Resolve aliases only after admission and stored-result replay. */
export class CommandTargetResolver {
    constructor(
        private readonly defaultChainId: number,
        private readonly chains: {
            resolveChainRef(
                ref: string,
                fallback: number,
            ): { publicChainId: number };
        },
        private readonly jobs: Pick<BiddingJobsRepositoryPort, "getJobById">,
    ) {}

    resolve(resource: string, mappedInput: unknown): CommandTarget[] {
        const input = mappedInput as CommandInput;
        const chainId = this.chains.resolveChainRef(
            input.chainRef,
            this.defaultChainId,
        ).publicChainId;
        const slug = normalizeSlugRef(input.collectionRef ?? input.slug ?? "");
        const bidding = BIDDING_MUTATION_RESOURCE;
        const target = (
            kind: string,
            ...ids: (number | string)[]
        ): CommandTarget => ({
            scope: JSON.stringify([chainId, slug, kind]),
            keys: ids.length ? new Set(ids.map(String)) : undefined,
        });
        const token = (id: string) => target(bidding.token, id.trim());
        const collectionJob = (
            quantity: number,
            targetTraits: TradingTraitCriterion[],
        ) =>
            target(
                bidding.collection,
                tradingBiddingJobTargetKey({
                    targetKind: TRADING_JOB_TARGET_KIND.Collection,
                    quantity,
                    targetTraits,
                }),
            );
        const byJobId = (id: string): CommandTarget => {
            const job = this.jobs.getJobById(id);
            if (
                job?.chainId === chainId &&
                normalizeSlugRef(job.collectionSlug) === slug
            ) {
                if (job.targetKind === TRADING_JOB_TARGET_KIND.Token)
                    return token(job.tokenId);
                if (job.targetKind === TRADING_JOB_TARGET_KIND.Collection)
                    return collectionJob(job.quantity, job.targetTraits);
            }
            return target(bidding.archiveJob, id);
        };

        switch (resource) {
            case catalog.createBootstrap:
            case catalog.startBootstrap:
            case catalog.purge:
                return [target(catalog.createBootstrap)];
            case catalog.bootstrapStep:
            case catalog.retryBootstrap:
                return [target(catalog.bootstrapStep, input.runId!)];
            case catalog.collectionViews:
                // A fresh rebuild and a retry publish to the same leaf view.
                return [target(catalog.collectionViews, input.view ?? "")];
            case catalog.backfill:
                return [
                    {
                        scope: JSON.stringify([
                            chainId,
                            slug || BLOCKSPACE_CONTEXT_ANY,
                            catalog.backfill,
                            input.fromBlock,
                            input.toBlock,
                        ]),
                    },
                ];
            case catalog.openSeaSync:
            case catalog.streamIngestion:
                return [target(catalog.openSeaSync)];
            case bidding.token:
            case bidding.archiveToken:
                return [token(input.tokenRef!)];
            case bidding.collection:
            case bidding.trait:
                return [
                    collectionJob(
                        input.quantity ?? 1,
                        input.targetTraits ?? [],
                    ),
                ];
            case bidding.archiveJob:
                return [byJobId(input.jobId!)];
            case bidding.batch: {
                const selection = input.selection!;
                if (
                    selection.type !==
                    TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds
                )
                    return [target(bidding.token)];
                return [
                    {
                        scope: target(bidding.token).scope,
                        keys: new Set(
                            selection.tokenIds.map((id) => id.trim()),
                        ),
                    },
                ];
            }
            case bidding.tier:
            case bidding.archiveTier:
            case bidding.reapplyTier:
                return [
                    target(bidding.tier, input.tierId ?? ""),
                    ...(input.jobIds ?? []).map(byJobId),
                ];
            case bidding.presets:
            case bidding.reapplyPreset:
                return [
                    target(bidding.presets, input.presetId ?? ""),
                    ...(input.jobs ?? []).map(({ jobId }) => byJobId(jobId)),
                ];
            default:
                return [target(resource)];
        }
    }
}
