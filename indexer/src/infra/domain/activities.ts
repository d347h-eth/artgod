import { ORDER_SIDE, ORDERBOOK_VENUE } from "@artgod/shared/market-data/orders";
import { db } from "@artgod/shared/database";
import {
    allocateFillPayment,
    resolveFillParticipants,
    type FillPriceExclusion,
} from "@artgod/shared/market-data/fills";
import {
    admitsListingObservation,
    listingDayIdentity,
    listingDay,
    retainsOffchainActivity,
} from "@artgod/shared/market-data/storage-policy";
import { logger } from "@artgod/shared/utils";
import { SqliteDailyListingPrices } from "../storage/sqlite-daily-listing-prices.js";
import {
    LISTING_MERGE,
    type AppliedListing,
    ACTIVITY_KIND,
    ACTIVITY_PROJECTION_STATE,
    ACTIVITY_SCOPE_KIND,
    ACTIVITY_SOURCE_KIND,
    type ActivityProjectionState,
} from "../../domain/activities.js";
import { listingPostingTime } from "../../domain/offchain-jobs.js";
import type { ActivityUpsertPayload } from "../../domain/activity-jobs.js";
import type {
    ActivityDomainPort,
    DomainSyncContext,
} from "../../ports/domain-handlers.js";

type TransferRow = {
    collection_id: number;
    contract: string;
    token_id: string;
    from_address: string;
    to_address: string;
    amount: string;
    block_number: number;
    block_timestamp: number;
    tx_hash: string;
    log_index: number;
    transfer_standard: string;
};

function fillActivitySelect(): string {
    return `SELECT f.collection_id, f.kind AS fill_kind, f.order_id, f.order_side, f.maker, f.taker, f.contract_address AS contract, f.token_id, f.amount,
        e.total_price, e.currency, e.price_exclusion, e.nft_quantity, i.unit_offset, i.recipient AS nft_recipient, f.execution_id, f.item_index,
        f.block_number, f.block_timestamp, f.tx_hash, f.log_index
        FROM fills f JOIN fill_executions e ON e.id=f.execution_id
        JOIN fill_execution_items i ON i.execution_id=f.execution_id AND i.item_index=f.item_index`;
}

type FillRow = {
    collection_id: number;
    fill_kind: string;
    order_id: string | null;
    order_side: string | null;
    maker: string | null;
    taker: string | null;
    contract: string;
    token_id: string;
    amount: string;
    total_price: string | null;
    price_exclusion: FillPriceExclusion | null;
    nft_quantity: string;
    unit_offset: string;
    nft_recipient: string | null;
    execution_id: string;
    item_index: number;
    currency: string | null;
    block_number: number;
    block_timestamp: number;
    tx_hash: string;
    log_index: number;
};

type CollectionExtensionEventRow = {
    collection_id: number;
    extension_key: string;
    event_key: string;
    contract: string;
    token_id: string;
    maker: string | null;
    content_hash: string | null;
    block_number: number;
    block_timestamp: number;
    tx_hash: string;
    log_index: number;
    payload_json: string | null;
};

type ActivityIdRow = {
    id: number;
    occurred_at: number;
    source_name: string;
    listing_price_at: number | null;
};

type NormalizedActivityUpsert = {
    chainId: number;
    collectionId: number;
    scopeKind: string;
    kind: string;
    contract: string;
    tokenId: string | null;
    occurredAt: number;
    sourceKind: string;
    sourceName: string;
    sourceEventKey: string;
    orderId: string | null;
    blockNumber: number | null;
    txHash: string | null;
    logIndex: number | null;
    fromAddress: string | null;
    toAddress: string | null;
    maker: string | null;
    taker: string | null;
    side: "buy" | "sell" | null;
    amount: string | null;
    price: string | null;
    currency: string | null;
    payloadJson: string | null;
    listingPriceAt?: number;
};

export class SqliteActivityDomain implements ActivityDomainPort {
    private readonly prices: SqliteDailyListingPrices;
    constructor(
        currencies: readonly string[] | SqliteDailyListingPrices,
        private readonly nowSeconds: () => number = () =>
            Math.floor(Date.now() / 1000),
    ) {
        this.prices =
            currencies instanceof SqliteDailyListingPrices
                ? currencies
                : new SqliteDailyListingPrices(db, currencies);
    }
    private selectTransfers = db.prepare<[number, number, number]>(
        "SELECT collection_id, contract_address AS contract, token_id, from_address, to_address, amount, block_number, block_timestamp, tx_hash, log_index, kind AS transfer_standard " +
            "FROM nft_transfer_events WHERE chain_id = ? AND block_number >= ? AND block_number <= ?",
    );
    private selectTransfersForCollection = db.prepare<
        [number, number, number, number]
    >(
        "SELECT collection_id, contract_address AS contract, token_id, from_address, to_address, amount, block_number, block_timestamp, tx_hash, log_index, kind AS transfer_standard " +
            "FROM nft_transfer_events WHERE chain_id = ? AND collection_id = ? AND block_number >= ? AND block_number <= ?",
    );
    private selectFills = db.prepare<[number, number, number]>(
        fillActivitySelect() +
            // Execution block index bounds each projection batch before its NFT joins.
            " WHERE e.chain_id = ? AND e.block_number >= ? AND e.block_number <= ?",
    );
    private selectFillsForCollection = db.prepare<
        [number, number, number, number]
    >(
        fillActivitySelect() +
            " WHERE e.chain_id = ? AND f.collection_id = ? AND e.block_number >= ? AND e.block_number <= ?",
    );
    private selectCollectionExtensionEvents = db.prepare<{
        chainId: number;
        fromBlock: number;
        toBlock: number;
    }>(
        "SELECT collection_id, extension_key, event_key, contract_address AS contract, token_id, maker, content_hash, block_number, block_timestamp, tx_hash, log_index, payload_json " +
            "FROM collection_extension_events WHERE chain_id = @chainId AND block_number >= @fromBlock AND block_number <= @toBlock",
    );
    private selectCollectionExtensionEventsForCollection = db.prepare<{
        chainId: number;
        collectionId: number;
        fromBlock: number;
        toBlock: number;
    }>(
        "SELECT collection_id, extension_key, event_key, contract_address AS contract, token_id, maker, content_hash, block_number, block_timestamp, tx_hash, log_index, payload_json " +
            "FROM collection_extension_events WHERE chain_id = @chainId AND collection_id = @collectionId AND block_number >= @fromBlock AND block_number <= @toBlock",
    );
    private insertActivity = db.prepare<{
        chainId: number;
        collectionId: number;
        scopeKind: string;
        kind: string;
        contract: string;
        tokenId: string | null;
        occurredAt: number;
        sourceKind: string;
        sourceName: string;
        orderId: string | null;
        blockNumber: number | null;
        txHash: string | null;
        logIndex: number | null;
        fromAddress: string | null;
        toAddress: string | null;
        maker: string | null;
        taker: string | null;
        side: string | null;
        amount: string | null;
        price: string | null;
        currency: string | null;
        payloadJson: string | null;
        dedupeKey: string;
        isOpen: number;
        listingDay: number | null;
        listingPriceAt: number | null;
    }>(
        "INSERT OR IGNORE INTO activities " +
            "(chain_id, collection_id, scope_kind, kind, contract_address, token_id, occurred_at, source_kind, source_name, order_id, block_number, tx_hash, log_index, from_address, to_address, maker, taker, side, amount, price, currency, payload_json, dedupe_key, is_open, listing_day, listing_price_at, created_at, updated_at) " +
            "VALUES (@chainId, @collectionId, @scopeKind, @kind, @contract, @tokenId, @occurredAt, @sourceKind, @sourceName, @orderId, @blockNumber, @txHash, @logIndex, @fromAddress, @toAddress, @maker, @taker, @side, @amount, @price, @currency, @payloadJson, @dedupeKey, @isOpen, @listingDay, @listingPriceAt, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
    );
    private selectActivityIdByDedupeKey = db.prepare<{
        chainId: number;
        dedupeKey: string;
    }>(
        "SELECT id, occurred_at, source_name, listing_price_at FROM activities WHERE chain_id = @chainId AND dedupe_key = @dedupeKey LIMIT 1",
    );

    async handleDomainSync(context: DomainSyncContext): Promise<void> {
        const { chainId, collectionId, fromBlock, toBlock } = context;
        if (fromBlock > toBlock) return;

        const transferResult = this.persistTransferActivities(
            chainId,
            collectionId,
            fromBlock,
            toBlock,
        );
        const saleResult = this.persistSaleActivities(
            chainId,
            collectionId,
            fromBlock,
            toBlock,
        );
        const extensionResult = this.persistCollectionExtensionActivities(
            chainId,
            collectionId,
            fromBlock,
            toBlock,
        );

        logger.debug("Activity domain sync applied", {
            component: "ActivityDomain",
            action: "handleDomainSync",
            chainId,
            fromBlock,
            toBlock,
            transfers: transferResult,
            sales: saleResult,
            extensions: extensionResult,
        });
    }

    // Read under the same writer as the daily merge. A matching snapshot may
    // have settled while the broker was offline, or may still await preparation.
    // The daily price winner is mutable, so its order_id cannot identify this event.
    private readonly snapshotOrigin = db.raw
        .prepare(
            `
        SELECT COALESCE(p.listing_posted_at, (
            SELECT json_extract(ch.raw_json,'$.snapshotListing')
            FROM orderbook_changes ch
            WHERE ch.market_id=m.market_id AND ch.native_id=@orderId
              AND ch.settled_at IS NULL AND ch.present=1 AND json_valid(ch.raw_json)
              AND json_type(ch.raw_json,'$.snapshotListing')='integer'
            ORDER BY ch.position DESC,ch.change_id DESC LIMIT 1
        ))
        FROM collections c JOIN orderbook_markets m ON m.collection_id=c.collection_id
            AND m.chain_id=c.chain_id AND m.slug=c.opensea_slug AND m.contract=@contract
            AND m.venue=@sourceName
        LEFT JOIN orderbook_placements p ON p.market_id=m.market_id AND p.native_id=@orderId
        WHERE c.chain_id=@chainId AND c.collection_id=@collectionId`,
        )
        .pluck();

    async handleActivityUpsert(payload: ActivityUpsertPayload): Promise<void> {
        // Reject irrelevant or malformed history before acquiring the writer lock.
        if (
            payload.sourceKind === ACTIVITY_SOURCE_KIND.Offchain &&
            (!retainsOffchainActivity(payload.kind) ||
                !payload.orderId ||
                !payload.tokenId ||
                !payload.maker ||
                !admitsListingObservation(
                    payload.occurredAt,
                    this.nowSeconds(),
                ))
        )
            return;
        const normalized = normalizeActivityUpsert(payload);
        const run = db.writeTransaction(() => {
            if (
                normalized.kind === ACTIVITY_KIND.ListingCreated &&
                normalized.sourceKind === ACTIVITY_SOURCE_KIND.Offchain &&
                normalized.sourceName === ORDERBOOK_VENUE.OpenSea &&
                normalized.orderId
            ) {
                const posted = listingPostingTime(
                    this.snapshotOrigin.get({
                        chainId: normalized.chainId,
                        collectionId: normalized.collectionId,
                        sourceName: normalized.sourceName,
                        contract: normalized.contract,
                        orderId: normalized.orderId.toLowerCase(),
                    }),
                    this.nowSeconds(),
                );
                // Preserve same-day stream evidence, including earlier corrections.
                if (
                    typeof posted === "number" &&
                    listingDay(posted) !== listingDay(normalized.occurredAt)
                )
                    return this.applyActivityUpsert({
                        ...normalized,
                        occurredAt: posted,
                    });
            }
            return this.applyActivityUpsert(normalized);
        });
        run();
    }

    /** Synchronous inside Orders' writer, after all companion placements are visible. */
    projectListing(listing: AppliedListing, now: number) {
        if (
            !listing.tokenId.trim() ||
            !listing.maker ||
            !admitsListingObservation(listing.postedAt, now)
        )
            return;
        return this.applyActivityUpsert(
            normalizeActivityUpsert({
                chainId: listing.chainId,
                collectionId: listing.collectionId,
                scopeKind: ACTIVITY_SCOPE_KIND.Token,
                kind: ACTIVITY_KIND.ListingCreated,
                contract: listing.contract,
                tokenId: listing.tokenId,
                maker: listing.maker,
                occurredAt: listing.postedAt,
                sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
                sourceName: listing.venue,
                sourceEventKey: listing.nativeId,
                orderId: listing.nativeId,
                side: ORDER_SIDE.Sell,
                price: listing.price,
                currency: listing.currency,
                amount: listing.quantity,
            }),
            now,
        );
    }

    private applyActivityUpsert(
        payload: NormalizedActivityUpsert,
        now = this.nowSeconds(),
    ) {
        if (
            !db
                .prepare(
                    "SELECT 1 FROM collections WHERE chain_id=? AND collection_id=?",
                )
                .get(payload.chainId, payload.collectionId)
        )
            return;
        const daily = payload.kind === ACTIVITY_KIND.ListingCreated;
        if (daily && (!payload.tokenId || !payload.maker)) return;
        // Late historical events retain their own historical price. Today's
        // events use the best known current ask, even if that order began earlier.
        const ask =
            daily && listingDay(payload.occurredAt) === listingDay(now)
                ? this.prices.bestAsk(
                      {
                          chain_id: payload.chainId,
                          collection_id: payload.collectionId,
                          token_id: payload.tokenId,
                          maker: payload.maker!,
                      },
                      now,
                  )
                : undefined;
        const outcome = this.insertDirectActivity(
            daily
                ? {
                      ...payload,
                      orderId: ask?.id ?? payload.orderId,
                      price: ask?.price ?? payload.price,
                      currency: ask?.currency ?? payload.currency,
                      amount: ask?.quantity ?? payload.amount,
                      listingPriceAt: ask ? now : payload.occurredAt,
                      payloadJson: null,
                  }
                : payload,
            ACTIVITY_PROJECTION_STATE.Closed,
            !!ask,
        );
        return { outcome, refreshed: !!ask };
    }

    private insertDirectActivity(
        payload: NormalizedActivityUpsert,
        projectionState: ActivityProjectionState,
        currentWinner = false,
    ) {
        const dedupeKey =
            payload.kind === ACTIVITY_KIND.ListingCreated
                ? listingDayIdentity(
                      payload.collectionId,
                      payload.tokenId!,
                      payload.maker!,
                      payload.occurredAt,
                  )
                : buildActivityDedupeKey(
                      payload.sourceKind,
                      payload.sourceName,
                      payload.sourceEventKey,
                  );
        // Duplicate delivery must not even advance AUTOINCREMENT.
        const existing = this.selectActivityIdByDedupeKey.get({
            chainId: payload.chainId,
            dedupeKey,
        }) as ActivityIdRow | undefined;
        if (existing) {
            // Out-of-order earlier events can correct the first time downwards;
            // later events never promote the row, though its price may change.
            if (
                payload.kind === ACTIVITY_KIND.ListingCreated &&
                (payload.occurredAt < existing.occurred_at ||
                    (payload.occurredAt === existing.occurred_at &&
                        payload.sourceName < existing.source_name))
            ) {
                db.prepare(
                    "UPDATE activities SET occurred_at=?,source_name=? WHERE id=?",
                ).run(payload.occurredAt, payload.sourceName, existing.id);
            }
            if (
                payload.kind === ACTIVITY_KIND.ListingCreated &&
                payload.price !== null &&
                (payload.listingPriceAt ?? 0) >=
                    (existing.listing_price_at ?? 0)
            ) {
                this.prices.recordPrice(
                    {
                        id: existing.id,
                        orderId: payload.orderId,
                        price: payload.price,
                        currency: payload.currency,
                        amount: payload.amount,
                        observedAt: payload.listingPriceAt ?? 0,
                    },
                    currentWinner,
                    payload.occurredAt,
                );
            }
            return LISTING_MERGE.Merged;
        }
        const result = this.insertActivity.run({
            chainId: payload.chainId,
            collectionId: payload.collectionId,
            scopeKind: payload.scopeKind,
            kind: payload.kind,
            contract: payload.contract,
            tokenId: payload.tokenId,
            occurredAt: payload.occurredAt,
            sourceKind: payload.sourceKind,
            sourceName: payload.sourceName,
            orderId: payload.orderId,
            blockNumber: payload.blockNumber,
            txHash: payload.txHash,
            logIndex: payload.logIndex,
            fromAddress: payload.fromAddress,
            toAddress: payload.toAddress,
            maker: payload.maker,
            taker: payload.taker,
            side: payload.side,
            amount: payload.amount,
            price: payload.price,
            currency: payload.currency,
            payloadJson: payload.payloadJson,
            dedupeKey,
            isOpen: toStoredActivityOpenFlag(projectionState),
            listingDay:
                payload.kind === ACTIVITY_KIND.ListingCreated
                    ? listingDay(payload.occurredAt)
                    : null,
            listingPriceAt: payload.listingPriceAt ?? null,
        });
        if (!result.changes) throw new Error("Failed to insert activity");
        return LISTING_MERGE.Created;
    }

    private persistTransferActivities(
        chainId: number,
        collectionId: number | null,
        fromBlock: number,
        toBlock: number,
    ): { rows: number; inserted: number } {
        const rows =
            collectionId === null
                ? (this.selectTransfers.all(
                      chainId,
                      fromBlock,
                      toBlock,
                  ) as TransferRow[])
                : (this.selectTransfersForCollection.all(
                      chainId,
                      collectionId,
                      fromBlock,
                      toBlock,
                  ) as TransferRow[]);
        let inserted = 0;

        for (const row of rows) {
            const result = this.insertActivity.run({
                chainId,
                collectionId: row.collection_id,
                scopeKind: ACTIVITY_SCOPE_KIND.Token,
                kind: ACTIVITY_KIND.Transfer,
                contract: row.contract.toLowerCase(),
                tokenId: row.token_id,
                occurredAt: row.block_timestamp,
                sourceKind: ACTIVITY_SOURCE_KIND.Onchain,
                sourceName: "onchain",
                orderId: null,
                blockNumber: row.block_number,
                txHash: row.tx_hash,
                logIndex: row.log_index,
                fromAddress: row.from_address.toLowerCase(),
                toAddress: row.to_address.toLowerCase(),
                maker: null,
                taker: null,
                side: null,
                amount: row.amount,
                price: null,
                currency: null,
                payloadJson: JSON.stringify({
                    standard: row.transfer_standard,
                }),
                dedupeKey: buildOnchainDedupeKey(
                    ACTIVITY_KIND.Transfer,
                    row.collection_id,
                    row.tx_hash,
                    row.log_index,
                    row.token_id,
                ),
                isOpen: toStoredActivityOpenFlag(
                    ACTIVITY_PROJECTION_STATE.Closed,
                ),
                listingDay: null,
                listingPriceAt: null,
            });
            inserted += result.changes;
        }

        return {
            rows: rows.length,
            inserted,
        };
    }

    private persistSaleActivities(
        chainId: number,
        collectionId: number | null,
        fromBlock: number,
        toBlock: number,
    ): { rows: number; inserted: number } {
        const rows =
            collectionId === null
                ? (this.selectFills.all(
                      chainId,
                      fromBlock,
                      toBlock,
                  ) as FillRow[])
                : (this.selectFillsForCollection.all(
                      chainId,
                      collectionId,
                      fromBlock,
                      toBlock,
                  ) as FillRow[]);
        let inserted = 0;

        for (const row of rows) {
            const maker = normalizeAddress(row.maker);
            const taker = normalizeAddress(row.taker);
            const side = normalizeSide(row.order_side);
            const { seller: fromAddress, buyer: toAddress } =
                resolveFillParticipants(
                    side,
                    maker,
                    taker,
                    normalizeAddress(row.nft_recipient),
                );
            const allocation =
                row.price_exclusion === null
                    ? allocateFillPayment(
                          row.total_price!,
                          row.nft_quantity,
                          row.amount!,
                          row.unit_offset,
                      )
                    : null;
            const result = this.insertActivity.run({
                chainId,
                collectionId: row.collection_id,
                scopeKind: ACTIVITY_SCOPE_KIND.Token,
                kind: ACTIVITY_KIND.Sale,
                contract: row.contract.toLowerCase(),
                tokenId: row.token_id,
                occurredAt: row.block_timestamp,
                sourceKind: ACTIVITY_SOURCE_KIND.Onchain,
                sourceName: row.fill_kind || "onchain",
                orderId: row.order_id,
                blockNumber: row.block_number,
                txHash: row.tx_hash,
                logIndex: row.log_index,
                fromAddress,
                toAddress,
                maker,
                taker,
                side,
                amount: row.amount,
                // This feed's amount/price describe the NFT leg, not the whole
                // execution. Share the chart's allocation to avoid repeated totals.
                price: allocation?.attributedPrice ?? null,
                currency: normalizeAddress(row.currency),
                payloadJson: JSON.stringify({
                    orderKind: row.fill_kind,
                    executionId: row.execution_id,
                    executionTotal: row.total_price,
                    executionNftQuantity: row.nft_quantity,
                    unitPrice: allocation?.unitPrice ?? null,
                    priceBasis: allocation?.priceBasis ?? null,
                    priceExclusion: row.price_exclusion,
                }),
                dedupeKey: buildOnchainDedupeKey(
                    ACTIVITY_KIND.Sale,
                    row.collection_id,
                    row.tx_hash,
                    row.log_index,
                    `${row.token_id}:${row.item_index}`,
                ),
                isOpen: toStoredActivityOpenFlag(
                    ACTIVITY_PROJECTION_STATE.Closed,
                ),
                listingDay: null,
                listingPriceAt: null,
            });
            inserted += result.changes;
        }

        return {
            rows: rows.length,
            inserted,
        };
    }

    private persistCollectionExtensionActivities(
        chainId: number,
        collectionId: number | null,
        fromBlock: number,
        toBlock: number,
    ): { rows: number; inserted: number } {
        const rows =
            collectionId === null
                ? (this.selectCollectionExtensionEvents.all({
                      chainId,
                      fromBlock,
                      toBlock,
                  }) as CollectionExtensionEventRow[])
                : (this.selectCollectionExtensionEventsForCollection.all({
                      chainId,
                      collectionId,
                      fromBlock,
                      toBlock,
                  }) as CollectionExtensionEventRow[]);
        let inserted = 0;

        for (const row of rows) {
            const payload = parseActivityPayloadJson(row.payload_json);
            const tokenId = row.token_id || null;
            const result = this.insertActivity.run({
                chainId,
                collectionId: row.collection_id,
                scopeKind: tokenId
                    ? ACTIVITY_SCOPE_KIND.Token
                    : ACTIVITY_SCOPE_KIND.Collection,
                kind: ACTIVITY_KIND.Custom,
                contract: row.contract.toLowerCase(),
                tokenId,
                occurredAt: row.block_timestamp,
                sourceKind: ACTIVITY_SOURCE_KIND.Extension,
                sourceName: row.extension_key,
                orderId: null,
                blockNumber: row.block_number,
                txHash: row.tx_hash,
                logIndex: row.log_index,
                fromAddress: row.maker?.toLowerCase() ?? null,
                toAddress: null,
                maker: row.maker?.toLowerCase() ?? null,
                taker: null,
                side: null,
                amount: null,
                price: null,
                currency: null,
                payloadJson: JSON.stringify({
                    ...payload,
                    extensionKey: row.extension_key,
                    eventKey: row.event_key,
                    contentHash: row.content_hash?.toLowerCase() ?? null,
                }),
                dedupeKey: buildCollectionExtensionDedupeKey(row),
                isOpen: toStoredActivityOpenFlag(
                    ACTIVITY_PROJECTION_STATE.Closed,
                ),
                listingDay: null,
                listingPriceAt: null,
            });
            inserted += result.changes;
        }

        return {
            rows: rows.length,
            inserted,
        };
    }
}

function buildOnchainDedupeKey(
    kind: string,
    collectionId: number,
    txHash: string,
    logIndex: number,
    tokenId: string,
): string {
    return `${ACTIVITY_SOURCE_KIND.Onchain}:${kind}:${collectionId}:${txHash}:${logIndex}:${tokenId}`;
}

function buildCollectionExtensionDedupeKey(
    row: CollectionExtensionEventRow,
): string {
    return `${ACTIVITY_SOURCE_KIND.Extension}:${row.extension_key}:${row.event_key}:${row.collection_id}:${row.tx_hash}:${row.log_index}:${row.token_id}`;
}

function buildActivityDedupeKey(
    sourceKind: string,
    sourceName: string,
    sourceEventKey: string,
): string {
    return `${sourceKind}:${sourceName}:${sourceEventKey}`;
}

function parseActivityPayloadJson(
    payloadJson: string | null,
): Record<string, unknown> {
    if (!payloadJson) return {};
    try {
        const parsed = JSON.parse(payloadJson) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {};
        }
        return parsed as Record<string, unknown>;
    } catch {
        return {};
    }
}

function normalizeActivityUpsert(
    payload: ActivityUpsertPayload,
): NormalizedActivityUpsert {
    if (
        payload.scopeKind === ACTIVITY_SCOPE_KIND.Token &&
        (!payload.tokenId || !payload.tokenId.trim())
    ) {
        throw new Error("Token-scoped activity requires tokenId");
    }

    return {
        chainId: payload.chainId,
        collectionId: payload.collectionId,
        scopeKind: payload.scopeKind,
        kind: payload.kind,
        contract: payload.contract.toLowerCase(),
        tokenId: payload.tokenId?.trim() || null,
        occurredAt: payload.occurredAt,
        sourceKind: payload.sourceKind,
        sourceName: payload.sourceName.toLowerCase(),
        sourceEventKey: payload.sourceEventKey,
        orderId: payload.orderId ?? null,
        blockNumber: payload.blockNumber ?? null,
        txHash: payload.txHash ?? null,
        logIndex: payload.logIndex ?? null,
        fromAddress: normalizeAddress(payload.from),
        toAddress: normalizeAddress(payload.to),
        maker: normalizeAddress(payload.maker),
        taker: normalizeAddress(payload.taker),
        side: normalizeSide(payload.side),
        amount: payload.amount ?? null,
        price: payload.price ?? null,
        currency: normalizeAddress(payload.currency),
        payloadJson: payload.payload ? JSON.stringify(payload.payload) : null,
    };
}

function normalizeAddress(value: string | null | undefined): string | null {
    return value ? value.toLowerCase() : null;
}

function normalizeSide(
    value: string | null | undefined,
): "buy" | "sell" | null {
    return value === "buy" || value === "sell" ? value : null;
}

function toStoredActivityOpenFlag(state: ActivityProjectionState): number {
    return state === ACTIVITY_PROJECTION_STATE.Open ? 1 : 0;
}
