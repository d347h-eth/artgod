import type { CollectionRegistryPort } from "../../ports/collections.js";
import type { QueuePort } from "../../ports/queue.js";
import type { Market, MarketBinding } from "../../domain/orderbook.js";
import {
    OPENSEA_RECONCILE_REASON,
    type OpenSeaReconcileCollectionPayload,
    type OpenSeaReconcileReason,
} from "../../domain/opensea-jobs.js";
import type { OpenSeaReconcilePolicy } from "../../domain/opensea-reconcile-policy.js";
import type { JobEnvelope } from "../../domain/jobs.js";
import { openSeaBinding } from "./opensea-orderbook-sync.js";
import {
    publishDueFetches,
    type MarketRunsPort,
    type VenueReader,
} from "./market-fetch.js";

type Collections = Pick<
    CollectionRegistryPort,
    "listCollectionsForOpenSeaReconcile"
>;
type Bindings = { bind(binding: MarketBinding): Market | undefined };
type Runs = MarketRunsPort & {
    requestLegacy(market: Market, requestedAt: number): number | undefined;
};

/** Source freshness selects eligible OpenSea collections. Both new scheduler
 * wakes and queued legacy requests then enter the same durable fetch owner. */
export class OpenSeaMarketScheduling {
    constructor(
        private readonly collections: Collections,
        private readonly runs: Runs & Bindings,
        private readonly freshness: OpenSeaReconcilePolicy,
        private readonly interval: number,
    ) {}
    async schedule(
        queue: Pick<QueuePort, "publish"> | undefined,
        chainId: number,
        reason: OpenSeaReconcileReason,
        now = Date.now(),
    ) {
        for (const collection of this.collections.listCollectionsForOpenSeaReconcile(
            chainId,
            this.freshness.completedBeforeMs(reason, now),
        )) {
            const market = this.runs.bind({
                ...openSeaBinding(collection),
                refreshMs: this.interval,
            });
            if (market)
                await publishDueFetches(
                    this.runs,
                    queue,
                    chainId,
                    market.venue,
                    collection.id,
                    now,
                );
        }
    }
    async legacy(
        job: JobEnvelope<OpenSeaReconcileCollectionPayload>,
        reader: Pick<VenueReader, "check">,
        now = Date.now(),
    ) {
        if (job.chainId !== job.payload.chainId) return;
        const { chainId, collectionId, reason } = job.payload;
        const [collection] =
            this.collections.listCollectionsForOpenSeaReconcile(
                chainId,
                this.freshness.completedBeforeMs(reason, now),
                collectionId,
            );
        if (!collection) return;
        const market = this.runs.bind({
            ...openSeaBinding(collection),
            refreshMs: this.interval,
        });
        if (!market) return;
        const id =
            reason === OPENSEA_RECONCILE_REASON.Manual
                ? this.runs.requestLegacy(market, job.scheduledAt)
                : this.runs.schedule(
                      chainId,
                      market.venue,
                      now,
                      collectionId,
                  )[0]?.fetchId;
        if (id !== undefined) await reader.check(id);
    }
}
