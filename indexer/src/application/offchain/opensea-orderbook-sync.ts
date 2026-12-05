import type { CollectionRecord } from "../../domain/collections.js";
import { OFFCHAIN_ORDER_SOURCE } from "../../domain/offchain-jobs.js";
import {
    ORDERBOOK_POLICY,
    observeWithCapacity,
    type SourceIntake,
} from "../../domain/orderbook.js";
import type { OpenSeaOrderbookRunKind } from "../../domain/opensea-jobs.js";

type OpenSeaRestRecord = {
    eventType: string;
    orderId: string;
    sourceEventAt: number | null;
    payload: Record<string, unknown>;
};

type OpenSeaOrderbookApiPort = {
    forEachListing(
        collectionSlug: string,
        contractAddress: string,
        handler: (record: OpenSeaRestRecord) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<void>;
    forEachOffer(
        collectionSlug: string,
        contractAddress: string,
        handler: (record: OpenSeaRestRecord) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<void>;
};

export function openSeaBinding(collection: CollectionRecord) {
    if (!collection.openseaSlug)
        throw new Error("Missing OpenSea collection slug");
    return {
        chainId: collection.chainId,
        collectionId: collection.id,
        venue: OFFCHAIN_ORDER_SOURCE.OpenSea,
        slug: collection.openseaSlug,
        contract: collection.address,
    };
}

export class OpenSeaOrderbookSync {
    constructor(
        private readonly api: OpenSeaOrderbookApiPort,
        private readonly intake: SourceIntake,
    ) {}

    async syncCollection(
        collection: CollectionRecord,
        kind: OpenSeaOrderbookRunKind,
        runId: number,
        guard?: () => boolean,
        signal: AbortSignal = AbortSignal.timeout(
            ORDERBOOK_POLICY.fetchTimeoutMs,
        ),
        finish?: () => void,
    ) {
        const binding = openSeaBinding(collection);
        const read = this.intake.beginRead(
            binding,
            () => !signal.aborted && (guard?.() ?? true),
            finish,
        );
        let activeOrders = 0;
        const observe = async (record: OpenSeaRestRecord) => {
            if (guard && !guard())
                throw new Error("Orderbook fetch claim expired");
            await observeWithCapacity(
                read,
                {
                    source: binding.venue,
                    chainId: binding.chainId,
                    collectionId: collection.id,
                    channel: kind,
                    receivedAt: Date.now(),
                    dedupeKey: `${kind}:${runId}:${record.orderId}`,
                    runId,
                    ...record,
                },
                signal,
            );
            activeOrders++;
        };
        try {
            if (guard && !guard())
                throw new Error("Orderbook fetch claim expired");
            await this.api.forEachListing(
                binding.slug,
                binding.contract,
                observe,
                signal,
            );
            if (guard && !guard())
                throw new Error("Orderbook fetch claim expired");
            await this.api.forEachOffer(
                binding.slug,
                binding.contract,
                observe,
                signal,
            );
            const deactivatedOrders = await read.complete();
            return { activeOrders, deactivatedOrders };
        } finally {
            read.close();
        }
    }
}
