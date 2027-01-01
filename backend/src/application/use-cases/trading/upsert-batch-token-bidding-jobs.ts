import {
    DIRECT_MUTATION_UNIT,
    type MutationUnitOfWorkPort,
} from "../../security/mutation-unit-of-work.js";
import { resolveBatchTraitScope } from "./batch-token-bidding-job-selection.js";
import type { TraitReadContext } from "@artgod/shared/types/trait-catalog";
import {
    type CatalogRequest,
    type CatalogScopeReadPort,
} from "../collections/collection-views.js";
import type {
    ChainRecord,
    CollectionListItem,
    TokenCard,
    TokenBrowserStatus,
    TokenCursorPage,
    TraitFilter,
    TraitRangeFilter,
} from "@artgod/shared/types";
import type {
    BiddingJobsRepositoryPort,
    UpsertTokenBiddingJobInput as PersistedUpsertTokenBiddingJobInput,
} from "./ports.js";
import {
    resolveBiddingJobPricing,
    type BiddingJobPriceTierReadPort,
} from "./bidding-job-pricing.js";
import type {
    BatchTokenBiddingJobSelection,
    UpsertBatchTokenBiddingJobsOutput,
} from "./types.js";
import {
    assertBiddingJobAdmission,
    mapPersistedTokenBiddingJobToView,
    TradingValidationError,
    type TokenBiddingJobMutationStatus,
} from "./types.js";
import {
    commitBiddingMutation,
    type TradingJobCommandSignalPort,
} from "./trading-job-command-signal-port.js";
import { type BiddingBidBookRepositoryPort } from "./bidding-bid-book.js";
import { resolveBatchTokenBiddingJobSelectionTokenIds } from "./batch-token-bidding-job-selection.js";
export type { UpsertBatchTokenBiddingJobsOutput } from "./types.js";

export type UpsertBatchTokenBiddingJobsInput = CatalogRequest & {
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

export class UpsertBatchTokenBiddingJobsUseCase {
    constructor(
        readonly defaultChainId: number,
        readonly chainRefResolverPort: {
            resolveChainRef(
                chainRef: string | undefined,
                defaultPublicChainId: number,
            ): ChainRecord;
        },
        readonly collectionReadPort: CatalogScopeReadPort & {
            resolveCollectionRef(
                chainId: number,
                collectionRef: string,
            ): CollectionListItem;
            listCollectionTokens(params: {
                traitContext?: TraitReadContext;
                chainId: number;
                collectionId: number;
                tokenStatus: TokenBrowserStatus;
                limit: number;
                cursor?: string;
                traitFilters?: TraitFilter[];
                traitRangeFilters?: TraitRangeFilter[];
                owner?: string;
            }): TokenCursorPage;
            listCollectionTokenCardsByIds(params: {
                traitContext?: TraitReadContext;
                chainId: number;
                collectionId: number;
                tokenIds: string[];
            }): TokenCard[];
        },
        readonly bidBookRepositoryPort: Pick<
            BiddingBidBookRepositoryPort,
            "listCollectionBidBook"
        >,
        readonly biddingJobsRepositoryPort: Pick<
            BiddingJobsRepositoryPort,
            "upsertTokenJobs"
        >,
        readonly biddingPriceTiersRepositoryPort: BiddingJobPriceTierReadPort,
        readonly tradingJobCommandSignalPort: TradingJobCommandSignalPort,
        private readonly mutationUnit: MutationUnitOfWorkPort = DIRECT_MUTATION_UNIT,
    ) {}

    upsertBatchTokenBiddingJobs(
        input: UpsertBatchTokenBiddingJobsInput,
    ): UpsertBatchTokenBiddingJobsOutput {
        return commitBiddingMutation(
            this.mutationUnit,
            this.tradingJobCommandSignalPort,
            () => this.write(input),
        );
    }

    private write(input: UpsertBatchTokenBiddingJobsInput) {
        // Resolve the requested chain against the configured backend default.
        const chain = this.chainRefResolverPort.resolveChainRef(
            input.chainRef,
            this.defaultChainId,
        );
        // Resolve the collection before resolving its token selection.
        const collection = this.collectionReadPort.resolveCollectionRef(
            chain.publicChainId,
            input.collectionRef,
        );
        assertBiddingJobAdmission(collection, input.status);
        const { traitContext, selection } = resolveBatchTraitScope(
            this.collectionReadPort,
            collection,
            input,
        );

        // Resolve manual or tier-backed pricing into bot-facing scalar wei values.
        const pricing = resolveBiddingJobPricing({
            chainId: chain.publicChainId,
            collectionId: collection.collectionId,
            input,
            priceTierReadPort: this.biddingPriceTiersRepositoryPort,
        });

        const tokenIds = resolveBatchTokenBiddingJobSelectionTokenIds({
            traitContext,
            chainId: chain.publicChainId,
            collectionId: collection.collectionId,
            includeOwnJobContext: input.includeOwnJobContext,
            selection,
            collectionReadPort: this.collectionReadPort,
            bidBookRepositoryPort: this.bidBookRepositoryPort,
        });
        if (tokenIds.length === 0) {
            throw new TradingValidationError("token selection is empty");
        }

        const persistedInputs: PersistedUpsertTokenBiddingJobInput[] =
            tokenIds.map((tokenId) => ({
                chainId: chain.publicChainId,
                collectionId: collection.collectionId,
                tokenId,
                status: input.status,
                floorWei: pricing.floorWei,
                ceilingWei: pricing.ceilingWei,
                deltaWei: pricing.deltaWei,
                priceTierId: pricing.priceTierId,
                pricingSource: pricing.pricingSource,
            }));
        // Persist the batch as one SQLite transaction and enqueue one command per affected job.
        const result = this.biddingJobsRepositoryPort.upsertTokenJobs(
            persistedInputs,
            traitContext,
        );
        return {
            commands: result.commands,
            output: {
                chain,
                collection,
                tokenIds,
                jobs: result.jobs.map((job) =>
                    mapPersistedTokenBiddingJobToView(job),
                ),
            },
        };
    }
}
