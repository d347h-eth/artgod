import type {
    ChainRecord,
    CollectionListItem,
} from "@artgod/shared/types/browse";
import {
    DIRECT_MUTATION_UNIT,
    type MutationUnitOfWorkPort,
} from "../../security/mutation-unit-of-work.js";

// Input accepted by the collection purge core use case.
export type PurgeCollectionInput = {
    chainRef: string;
    collectionRef: string;
    confirmation: string;
};

// Per-table delete counts returned by the purge persistence adapter.
export type PurgeCollectionDeletedRowCount = {
    table: string;
    rowCount: number;
};

// Transport-agnostic collection purge result returned to inbound adapters.
export type PurgeCollectionOutput = {
    chain: ChainRecord;
    collection: CollectionListItem;
    deletedRows: PurgeCollectionDeletedRowCount[];
    totalDeletedRows: number;
};

type PurgeCollectionDataInput = {
    chainId: number;
    collectionId: number;
};

// Validation error mapped by HTTP adapters to a user-correctable response.
export class PurgeCollectionValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PurgeCollectionValidationError";
    }
}

/** Destructive deletion must retain data when work cannot be proven settled. */
export class PurgeCollectionConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PurgeCollectionConflictError";
    }
}

// PurgeCollectionUseCase removes all collection-scoped database state after explicit confirmation.
export class PurgeCollectionUseCase {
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
        readonly collectionPurgePort: {
            // Must reject atomically if producer quiescence or recovery retention
            // cannot be guaranteed; a disabled admission flag is insufficient.
            purgeCollectionData(
                input: PurgeCollectionDataInput,
            ): PurgeCollectionDeletedRowCount[];
        },
        readonly imageCachePurgePort: {
            enqueueCollectionImageCacheDeletion(
                input: PurgeCollectionDataInput,
            ): void;
        },
        readonly mutationUnit: MutationUnitOfWorkPort = DIRECT_MUTATION_UNIT,
    ) {}

    async purgeCollection(
        input: PurgeCollectionInput,
    ): Promise<PurgeCollectionOutput> {
        return this.mutationUnit.run(() => this.applyMutation(input));
    }

    private applyMutation(input: PurgeCollectionInput): PurgeCollectionOutput {
        assertPurgeConfirmation(input.confirmation);

        // Resolve the chain before loading collection-scoped database state.
        const chain = this.chainRefResolverPort.resolveChainRef(
            input.chainRef,
            this.defaultChainId,
        );
        // Resolve the collection once so the purge deletes by stable internal id.
        const collection = this.collectionReadPort.resolveCollectionRef(
            chain.publicChainId,
            input.collectionRef,
        );

        // Delete collection-scoped rows inside the outbound persistence adapter.
        const deletedRows = this.collectionPurgePort.purgeCollectionData({
            chainId: chain.publicChainId,
            collectionId: collection.collectionId,
        });
        // Durable filesystem cleanup is recorded in the same accepted mutation;
        // replay can return the receipt after the collection itself is gone.
        this.imageCachePurgePort.enqueueCollectionImageCacheDeletion({
            chainId: chain.publicChainId,
            collectionId: collection.collectionId,
        });

        return {
            chain,
            collection,
            deletedRows,
            totalDeletedRows: deletedRows.reduce(
                (sum, row) => sum + row.rowCount,
                0,
            ),
        };
    }
}

function assertPurgeConfirmation(confirmation: string): void {
    if (confirmation.trim().toLowerCase() !== "purge") {
        throw new PurgeCollectionValidationError(
            'Collection purge requires confirmation word "purge"',
        );
    }
}
