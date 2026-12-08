import type { CollectionRecord } from "../../domain/collections.js";
import { OFFCHAIN_ORDER_SOURCE } from "../../domain/offchain-jobs.js";
import { ORDERBOOK_POLICY, type SourceIntake } from "../../domain/orderbook.js";
import type { OpenSeaOrderbookRunKind } from "../../domain/opensea-jobs.js";
import { collectMarketSnapshot } from "./market-snapshot.js";
import { NOOP_ORDERBOOK_OBSERVER } from "./orderbook-observability.js";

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
        private readonly observer = NOOP_ORDERBOOK_OBSERVER,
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
        let activeOrders = 0;
        const deactivatedOrders = await collectMarketSnapshot(
            this.intake,
            binding,
            runId,
            () => !signal.aborted && (guard?.() ?? true),
            signal,
            finish,
            this.observer,
            async (accept) => {
                const observe = async (record: OpenSeaRestRecord) => {
                    if (guard && !guard())
                        throw new Error("Orderbook fetch claim expired");
                    await accept({
                        source: binding.venue,
                        chainId: binding.chainId,
                        collectionId: collection.id,
                        channel: kind,
                        receivedAt: Date.now(),
                        dedupeKey: `${kind}:${runId}:${record.orderId}`,
                        runId,
                        ...record,
                    });
                    activeOrders++;
                };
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
            },
        );
        return { activeOrders, deactivatedOrders };
    }
}
