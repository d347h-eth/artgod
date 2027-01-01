import { formatEther, parseEther } from "viem";
import {
    isBiddingQuantity,
    isBiddingWeiAmount,
    MAX_BIDDING_QUANTITY,
} from "@artgod/shared/config/bidding";
import {
    isOpenSeaBiddingCollectionReady,
    isReservedOpenSeaCollectionAddress,
} from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import { TRADING_JOB_STATUS } from "@artgod/shared/types";
import type {
    ChainRecord,
    CollectionListItem,
    CollectionBiddingTraitFilterJoinMode,
    CollectionBiddingBidBookOwnershipFilter,
    CollectionBiddingBidBookOwnStateFilter,
    CollectionBiddingBidBookPriceTierFilter,
    PersistedBiddingJobRecord,
    PersistedTokenBiddingJobRecord,
    TokenBrowserStatus,
    TraitFilter,
    TraitRangeFilter,
    TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND,
    TradingBiddingJobRuntimeBidPosition,
    TradingBiddingJobRuntimeConstraint,
    TradingBiddingJobPricingSource,
    TradingBiddingPolicyDeferralReason,
    TradingJobStatus,
    TradingTraitCriterion,
    TradingCompetitionPresetVersion,
} from "@artgod/shared/types";

export type BiddingJobMutationStatus = Exclude<TradingJobStatus, "archived">;
export type TokenBiddingJobMutationStatus = BiddingJobMutationStatus;

export type BiddingJobView = {
    jobId: string;
    status: TradingJobStatus;
    revision: number;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
    target:
        | {
              type: "token";
              tokenId: string;
          }
        | {
              type: "collection";
              quantity: number;
              targetTraits: TradingTraitCriterion[];
          }
        | {
              type: "competitiveTrait";
              quantity: number;
              targetTraits: TradingTraitCriterion[];
              competitorTraits: TradingTraitCriterion[];
          };
    config: {
        floorEth: string;
        ceilingEth: string;
        deltaEth: string;
        pricingSource: TradingBiddingJobPricingSource | null;
        competitionPreset?: TradingCompetitionPresetVersion | null;
    };
    runtime: {
        currentPriceEth: string | null;
        activeOrderId: string | null;
        activeProtocolAddress: string | null;
        activeOrderPlacedAt: string | null;
        activeOrderVerifiedAt: string | null;
        activeExpirationTimeMs: number | null;
        bidPosition: TradingBiddingJobRuntimeBidPosition | null;
        bidConstraints: TradingBiddingJobRuntimeConstraint[];
        competitorPriceEth: string | null;
        lastRunAt: string | null;
        lastError: string | null;
        policyDeferral?: {
            reason: TradingBiddingPolicyDeferralReason;
            until: string;
            blockedPriceEth: string | null;
        } | null;
        updatedAt: string;
    } | null;
};

export type GetTokenBiddingJobInput = {
    chainRef: string;
    collectionRef: string;
    tokenRef: string;
};

export type GetTokenBiddingJobOutput = {
    chain: ChainRecord;
    collection: CollectionListItem;
    tokenId: string;
    job: BiddingJobView | null;
};

export type UpsertTokenBiddingJobInput = {
    chainRef: string;
    collectionRef: string;
    tokenRef: string;
    status: TokenBiddingJobMutationStatus;
    floorEth?: string;
    ceilingEth?: string;
    deltaEth: string;
    priceTierId?: string | null;
};

export type UpsertTokenBiddingJobOutput = {
    chain: ChainRecord;
    collection: CollectionListItem;
    tokenId: string;
    job: BiddingJobView;
};

export type BatchTokenBiddingJobSelection =
    | {
          type: typeof TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds;
          tokenIds: string[];
      }
    | {
          type: typeof TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenBrowserFilter;
          tokenStatus: TokenBrowserStatus;
          traits: TraitFilter[];
          traitRanges: TraitRangeFilter[];
          ownerAddress?: string | null;
      }
    | {
          type: typeof TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenOfferFilter;
          traits: TraitFilter[];
          traitRanges: TraitRangeFilter[];
          traitJoinMode: CollectionBiddingTraitFilterJoinMode;
          makerAddress?: string | null;
          ownershipFilter?: CollectionBiddingBidBookOwnershipFilter | null;
          ownStateFilter?: CollectionBiddingBidBookOwnStateFilter | null;
          priceTierFilter?: CollectionBiddingBidBookPriceTierFilter | null;
      };

export type UpsertBatchTokenBiddingJobsInput = {
    chainRef: string;
    collectionRef: string;
    includeOwnJobContext: boolean;
    status: TokenBiddingJobMutationStatus;
    floorEth?: string;
    ceilingEth?: string;
    deltaEth: string;
    priceTierId?: string | null;
    selection: BatchTokenBiddingJobSelection;
};

export type UpsertBatchTokenBiddingJobsOutput = {
    chain: ChainRecord;
    collection: CollectionListItem;
    tokenIds: string[];
    jobs: BiddingJobView[];
};

export type UpsertTraitBiddingJobInput = {
    chainRef: string;
    collectionRef: string;
    status: BiddingJobMutationStatus;
    floorEth?: string;
    ceilingEth?: string;
    deltaEth: string;
    priceTierId?: string | null;
    quantity?: number;
    targetTraits: TradingTraitCriterion[];
};

export type UpsertTraitBiddingJobOutput = {
    chain: ChainRecord;
    collection: CollectionListItem;
    job: BiddingJobView;
};

export type UpsertCollectionBiddingJobInput = {
    chainRef: string;
    collectionRef: string;
    status: BiddingJobMutationStatus;
    floorEth?: string;
    ceilingEth?: string;
    deltaEth: string;
    priceTierId?: string | null;
    quantity?: number;
};

export type UpsertCollectionBiddingJobOutput = {
    chain: ChainRecord;
    collection: CollectionListItem;
    job: BiddingJobView;
};

export type ArchiveTokenBiddingJobInput = {
    chainRef: string;
    collectionRef: string;
    tokenRef: string;
};

export type ArchiveTokenBiddingJobOutput = {
    chain: ChainRecord;
    collection: CollectionListItem;
    tokenId: string;
    job: BiddingJobView;
};

export class TradingValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TradingValidationError";
    }
}

// Keep pause and cancellation available after a collection loses readiness.
export function assertBiddingJobAdmission(
    collection: CollectionListItem,
    status: TradingJobStatus,
): void {
    if (status !== TRADING_JOB_STATUS.Enabled) return;
    if (isReservedOpenSeaCollectionAddress(collection.address)) {
        throw new TradingValidationError(
            "Cannot bid on a reserved contract address",
        );
    }
    if (!isOpenSeaBiddingCollectionReady(collection)) {
        throw new TradingValidationError(
            "Bidding requires a live collection with completed OpenSea setup",
        );
    }
}

export function parseBiddingQuantity(
    value: number | undefined = 1,
    field = "quantity",
): number {
    if (!isBiddingQuantity(value)) {
        throw new TradingValidationError(
            `${field} must be an integer > 0 and <= ${MAX_BIDDING_QUANTITY}`,
        );
    }
    return value;
}

export function parsePositiveEthToWei(value: string, field: string): string {
    const normalized = value.trim();
    if (!normalized) {
        throw new TradingValidationError(`${field} is required`);
    }

    try {
        const amount = parseEther(normalized);
        if (amount <= 0n) {
            throw new TradingValidationError(`${field} must be > 0`);
        }
        if (!isBiddingWeiAmount(amount)) {
            throw new TradingValidationError(`${field} exceeds uint256 wei`);
        }
        return amount.toString();
    } catch (error: unknown) {
        if (error instanceof TradingValidationError) {
            throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new TradingValidationError(`${field} is invalid: ${message}`);
    }
}

export function assertFloorNotAboveCeiling(
    floorWei: string,
    ceilingWei: string,
): void {
    if (BigInt(floorWei) > BigInt(ceilingWei)) {
        throw new TradingValidationError("floorEth must be <= ceilingEth");
    }
}

export function mapPersistedBiddingJobToView(
    job: PersistedBiddingJobRecord,
): BiddingJobView {
    const runtime = job.runtime
        ? {
              currentPriceEth: formatOptionalWeiAsEth(
                  job.runtime.currentPriceWei,
              ),
              activeOrderId: job.runtime.activeOrderId,
              activeProtocolAddress: job.runtime.activeProtocolAddress,
              activeOrderPlacedAt: job.runtime.activeOrderPlacedAt,
              activeOrderVerifiedAt: job.runtime.activeOrderVerifiedAt,
              activeExpirationTimeMs: job.runtime.activeExpirationTimeMs,
              bidPosition: job.runtime.bidPosition,
              bidConstraints: job.runtime.bidConstraints,
              competitorPriceEth: formatOptionalWeiAsEth(
                  job.runtime.competitorPriceWei,
              ),
              lastRunAt: job.runtime.lastRunAt,
              lastError: job.runtime.lastError,
              policyDeferral: job.runtime.policyDeferral
                  ? {
                        reason: job.runtime.policyDeferral.reason,
                        until: job.runtime.policyDeferral.until,
                        blockedPriceEth: formatOptionalWeiAsEth(
                            job.runtime.policyDeferral.blockedPriceWei,
                        ),
                    }
                  : null,
              updatedAt: job.runtime.updatedAt,
          }
        : null;

    if (job.targetKind === "token") {
        return {
            jobId: job.jobId,
            status: job.status,
            revision: job.revision,
            createdAt: job.createdAt,
            updatedAt: job.updatedAt,
            archivedAt: job.archivedAt,
            target: {
                type: "token",
                tokenId: job.tokenId,
            },
            config: {
                floorEth: formatWeiAsEth(job.floorWei),
                ceilingEth: formatWeiAsEth(job.ceilingWei),
                deltaEth: formatWeiAsEth(job.deltaWei),
                pricingSource: job.pricingSource,
            },
            runtime,
        };
    }

    if (job.targetKind === "collection") {
        return {
            jobId: job.jobId,
            status: job.status,
            revision: job.revision,
            createdAt: job.createdAt,
            updatedAt: job.updatedAt,
            archivedAt: job.archivedAt,
            target: {
                type: "collection",
                quantity: job.quantity,
                targetTraits: job.targetTraits,
            },
            config: {
                floorEth: formatWeiAsEth(job.floorWei),
                ceilingEth: formatWeiAsEth(job.ceilingWei),
                deltaEth: formatWeiAsEth(job.deltaWei),
                pricingSource: job.pricingSource,
                competitionPreset: job.competitionPreset,
            },
            runtime,
        };
    }

    return {
        jobId: job.jobId,
        status: job.status,
        revision: job.revision,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        archivedAt: job.archivedAt,
        target: {
            type: "competitiveTrait",
            quantity: job.quantity,
            targetTraits: job.targetTraits,
            competitorTraits: job.competitorTraits,
        },
        config: {
            floorEth: formatWeiAsEth(job.floorWei),
            ceilingEth: formatWeiAsEth(job.ceilingWei),
            deltaEth: formatWeiAsEth(job.deltaWei),
            pricingSource: job.pricingSource,
        },
        runtime,
    };
}

export function mapPersistedTokenBiddingJobToView(
    job: PersistedTokenBiddingJobRecord,
): BiddingJobView {
    return mapPersistedBiddingJobToView(job);
}

function formatWeiAsEth(value: string): string {
    return formatEther(BigInt(value));
}

function formatOptionalWeiAsEth(value: string | null): string | null {
    return value === null ? null : formatWeiAsEth(value);
}
