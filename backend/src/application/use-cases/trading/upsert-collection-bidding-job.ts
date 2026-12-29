import {
    DIRECT_MUTATION_UNIT,
    type MutationUnitOfWorkPort,
} from "../../security/mutation-unit-of-work.js";
import type { ChainRecord, CollectionListItem } from "@artgod/shared/types";
import type {
    BiddingJobsRepositoryPort,
    UpsertCollectionBiddingJobInput as PersistedUpsertCollectionBiddingJobInput,
} from "./ports.js";
import {
    resolveBiddingJobPricing,
    type BiddingJobPriceTierReadPort,
} from "./bidding-job-pricing.js";
import type { UpsertCollectionBiddingJobOutput } from "./types.js";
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
export type { UpsertCollectionBiddingJobOutput } from "./types.js";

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

export class UpsertCollectionBiddingJobUseCase {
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
        readonly biddingJobsRepositoryPort: Pick<
            BiddingJobsRepositoryPort,
            "upsertCollectionJob"
        >,
        readonly biddingPriceTiersRepositoryPort: BiddingJobPriceTierReadPort,
        readonly tradingJobCommandSignalPort: TradingJobCommandSignalPort,
        private readonly mutationUnit: MutationUnitOfWorkPort = DIRECT_MUTATION_UNIT,
    ) {}

    upsertCollectionBiddingJob(
        input: UpsertCollectionBiddingJobInput,
    ): UpsertCollectionBiddingJobOutput {
        return commitBiddingMutation(
            this.mutationUnit,
            this.tradingJobCommandSignalPort,
            () => this.write(input),
        );
    }

    private write(input: UpsertCollectionBiddingJobInput) {
        // Resolve the requested chain against the configured backend default.
        const chain = this.chainRefResolverPort.resolveChainRef(
            input.chainRef,
            this.defaultChainId,
        );
        // Resolve the collection before mutating its collection-wide bidding job.
        const collection = this.collectionReadPort.resolveCollectionRef(
            chain.publicChainId,
            input.collectionRef,
        );
        assertBiddingJobAdmission(collection, input.status);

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
            targetTraits: [],
        };
        // Persist the desired collection job and enqueue the matching Outbox command.
        const result =
            this.biddingJobsRepositoryPort.upsertCollectionJob(persistedInput);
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
