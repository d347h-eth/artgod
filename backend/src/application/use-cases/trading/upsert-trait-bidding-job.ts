import {
    DIRECT_MUTATION_UNIT,
    type MutationUnitOfWorkPort,
} from "../../security/mutation-unit-of-work.js";
import type {
    ChainRecord,
    CollectionListItem,
    TradingTraitCriterion,
} from "@artgod/shared/types";
import type {
    BiddingJobsRepositoryPort,
    UpsertCollectionBiddingJobInput as PersistedUpsertCollectionBiddingJobInput,
} from "./ports.js";
import {
    resolveBiddingJobPricing,
    type BiddingJobPriceTierReadPort,
} from "./bidding-job-pricing.js";
import type { UpsertTraitBiddingJobOutput } from "./types.js";
import {
    assertBiddingJobAdmission,
    mapPersistedBiddingJobToView,
    parseBiddingQuantity,
    type BiddingJobMutationStatus,
} from "./types.js";
import {
    commitBiddingMutation,
    type TradingJobCommandSignalPort,
} from "./trading-job-command-signal-port.js";
export type { UpsertTraitBiddingJobOutput } from "./types.js";

import {
    normalizeNativeJobTarget,
    assertMarketplaceBiddingSupportedTargetTraits,
    type TraitBiddingTargetSupportReadPort,
} from "./trait-bidding-target.js";
export type { TraitBiddingTargetSupportReadPort } from "./trait-bidding-target.js";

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
    competitionPresetVersionId?: string | null;
};

export class UpsertTraitBiddingJobUseCase {
    constructor(
        readonly defaultChainId: number,
        readonly chainRefResolverPort: {
            resolveChainRef(
                chainRef: string | undefined,
                defaultPublicChainId: number,
            ): ChainRecord;
        },
        readonly collectionReadPort: {
            resolveCollectionRef(
                chainId: number,
                collectionRef: string,
            ): CollectionListItem;
        },
        readonly traitBiddingTargetSupportReadPort: TraitBiddingTargetSupportReadPort,
        readonly biddingJobsRepositoryPort: Pick<
            BiddingJobsRepositoryPort,
            "upsertCollectionJob"
        >,
        readonly biddingPriceTiersRepositoryPort: BiddingJobPriceTierReadPort,
        readonly tradingJobCommandSignalPort: TradingJobCommandSignalPort,
        private readonly mutationUnit: MutationUnitOfWorkPort = DIRECT_MUTATION_UNIT,
    ) {}

    upsertTraitBiddingJob(
        input: UpsertTraitBiddingJobInput,
    ): UpsertTraitBiddingJobOutput {
        return commitBiddingMutation(
            this.mutationUnit,
            this.tradingJobCommandSignalPort,
            () => this.write(input),
        );
    }

    private write(input: UpsertTraitBiddingJobInput) {
        // Resolve the requested chain against the configured backend default.
        const chain = this.chainRefResolverPort.resolveChainRef(
            input.chainRef,
            this.defaultChainId,
        );
        // Resolve the collection before mutating its criteria-scoped bidding job.
        const collection = this.collectionReadPort.resolveCollectionRef(
            chain.publicChainId,
            input.collectionRef,
        );
        assertBiddingJobAdmission(collection, input.status);
        const targetTraits = normalizeNativeJobTarget(input.targetTraits);
        // Resolve manual or tier-backed pricing into bot-facing scalar wei values.
        const pricing = resolveBiddingJobPricing({
            chainId: chain.publicChainId,
            collectionId: collection.collectionId,
            input,
            priceTierReadPort: this.biddingPriceTiersRepositoryPort,
        });

        const persistedInput: PersistedUpsertCollectionBiddingJobInput = {
            chainId: chain.publicChainId,
            collectionId: collection.collectionId,
            status: input.status,
            floorWei: pricing.floorWei,
            ceilingWei: pricing.ceilingWei,
            deltaWei: pricing.deltaWei,
            priceTierId: pricing.priceTierId,
            pricingSource: pricing.pricingSource,
            quantity: parseBiddingQuantity(input.quantity),
            targetTraits,
            competitionPresetVersionId: input.competitionPresetVersionId,
        };
        // Persist the desired trait job and enqueue the matching Outbox command.
        const result = this.biddingJobsRepositoryPort.upsertCollectionJob(
            persistedInput,
            () =>
                assertMarketplaceBiddingSupportedTargetTraits({
                    chainId: chain.publicChainId,
                    collectionId: collection.collectionId,
                    targetTraits,
                    traitBiddingTargetSupportReadPort:
                        this.traitBiddingTargetSupportReadPort,
                }),
        );
        return {
            commands: result.commands,
            output: {
                chain,
                collection,
                job: mapPersistedBiddingJobToView(result.job),
            },
        };
    }
}
