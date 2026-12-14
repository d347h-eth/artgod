import { sellerProceeds } from "@artgod/shared/market-data/seller-proceeds";
import { isSellerRestricted } from "@artgod/shared/market-data/seller-eligibility";
import { SqliteCollectionRegistry } from "../collections/sqlite.js";
import { matchingSeaportOrderHash } from "../../application/offchain/seaport-protocol.js";
import { checkMarketAttemptDeadline } from "../../application/market-work-deadline.js";
import { ORDER_SIDE } from "../../domain/orders.js";
import {
    ORDERBOOK_VENUE,
    UNPRICED_PLACEMENT,
    type MarketWork,
    type MarketChange,
    type PlacementTerms,
} from "../../domain/orderbook.js";
import type { OrderbookChangePort } from "../../ports/orderbook-changes.js";
import { SqliteActivityDomain } from "./activities.js";
import {
    isSnapshotSecond,
    LISTING_DATE_ISSUE,
    type SnapshotListing,
} from "../../domain/offchain-jobs.js";
import type {
    ListingOutcome,
    OrderbookObserver,
} from "../../application/offchain/orderbook-observability.js";
import type { OrderMutationObserver } from "../../application/orders/observability.js";
import { observeBestEffort } from "../../application/processing-observability.js";
import { ORDER_DOMAIN_LOG_COMPONENT } from "./orders-reporting.js";
import { db } from "@artgod/shared/database";
import { zeroAddress } from "viem";
import { SqliteDailyListingPrices } from "../storage/sqlite-daily-listing-prices.js";
import { SqliteOrderRetirements } from "../storage/sqlite-order-retirements.js";
import { MARKET_DATA_STORAGE_POLICY as STORAGE_POLICY } from "@artgod/shared/market-data/storage-policy";
import {
    admitsOrderObservation,
    isTerminalSourceStatus,
    isTerminalRetirement,
    ORDER_RETIREMENT_REASON,
    knownOrderExpiry,
} from "../../domain/order-retention.js";
import {
    getDefaultDebugPayloadPersistenceConfig,
    type DebugPayloadPersistenceConfig,
} from "@artgod/shared/config/debug-payload-persistence";
import { logger } from "@artgod/shared/utils";
import { CollectionRecord } from "../../domain/collections.js";
import {
    GLOBAL_MAKER_TRIGGER_REASON,
    MAKER_TRIGGER_SCOPE,
} from "../../domain/maker-triggers.js";
import {
    ORDER_LOCAL_TOKEN_SET_STATUS,
    ORDER_REVALIDATABLE_FILLABILITY_STATUS,
    ORDER_SEAPORT_DATA_SOURCE_KIND,
    ORDER_SOURCE_SCOPE_KIND,
    ORDER_SOURCE_STATUS,
    ORDER_STATUS,
    resolveOrderValidityState,
} from "../../domain/orders.js";
import type {
    OrderUpdateByIdPayload,
    OrderUpdateByMakerPayload,
    OrderUpsertPayload,
} from "../../domain/order-jobs.js";
import { ORDER_UPDATE_REASON } from "../../domain/order-jobs.js";
import type {
    DomainSyncContext,
    OrderUpdateByMakerRuntimeContext,
    OrdersDomainPort,
} from "../../ports/domain-handlers.js";
import type {
    OrderLocalTokenSetStatus,
    OrderRecord,
    OrderSeaportDataSourceKind,
    OrderValidityState,
    SeaportOrderData,
    OrderSourceScopeKind,
    OrderSourceStatus,
    OrderStatus,
} from "../../domain/orders.js";
import type { TokenSetSchema } from "../../domain/token-sets.js";
import type {
    MakerValidationBatch,
    MakerValidationBatchFactory,
    OrderValidator,
} from "../../ports/order-validation.js";
import {
    MakerRevalidationConflict,
    type MakerPassBoundary,
    type MakerValidationCandidate,
    type MakerValidationResolution,
} from "../../domain/maker-revalidation.js";
import type { MakerOrderProjectionPort } from "../../ports/maker-revalidation.js";
import type { OrderValidationProjectionPort } from "../../ports/order-validation-demand.js";
import {
    needsCurrentOrderValidation,
    type OrderValidationRequest,
    type ClaimedOrderValidation,
} from "../../domain/order-validation-demand.js";
import { SqliteOrderValidationDemand } from "../orders/sqlite-order-validation-demand.js";
import {
    ORDER_UPDATE_BY_MAKER_LOG_CONTEXT,
    ORDER_UPDATE_BY_MAKER_LOG_MESSAGE,
    ORDER_UPDATE_BY_MAKER_REPORTING_BUCKET,
    ORDER_UPDATE_BY_MAKER_REPORTING_LIMIT,
} from "./order-update-by-maker-reporting.js";

type PlacementSeller = {
    chain_id: number;
    collection_id: number;
    token_id: string;
    maker: string;
};

type OrderRow = {
    execution_hash: string | null;
    id: string;
    chain_id: number;
    collection_id: number;
    kind: string;
    side: "buy" | "sell" | null;
    source: string | null;
    maker: string;
    taker: string | null;
    contract: string;
    token_id: string | null;
    source_scope_kind: string;
    source_criteria_root: string | null;
    source_encoded_token_ids: string | null;
    source_schema_json: string | null;
    local_token_set_status: string;
    token_set_id: string | null;
    token_set_schema_hash: string | null;
    quantity: string | null;
    price: string | null;
    currency: string | null;
    valid_from: number | null;
    valid_until: number | null;
    fillability_status: string;
    source_status: string;
    seaport_data_json: string | null;
    seaport_data_source_kind: string | null;
    block_number: number | null;
    tx_hash: string | null;
    log_index: number | null;
    observed_at: number;
    validated_at: number;
    state_revision: number;
};

type CollectionAnchorRow = {
    bootstrap_anchor_block: number | null;
};

type SeaportOrderValidator = OrderValidator;

type OrderIdentityParams = {
    chainId: number;
    orderId: string;
};

type OrderFillabilityStatusParams = OrderIdentityParams & {
    fillabilityStatus: OrderStatus;
};

type MakerSellOrdersForTokenParams = {
    chainId: number;
    collectionId: number;
    maker: string;
    tokenId: string;
} & ActiveRevalidatableOrderParams;

type MakerSellOrdersForCollectionParams = {
    chainId: number;
    collectionId: number;
    maker: string;
} & ActiveRevalidatableOrderParams;

type MakerWethBuyOrdersParams = {
    chainId: number;
    maker: string;
    currency: string;
} & ActiveRevalidatableOrderParams;

type MakerSeaportOrdersParams = {
    chainId: number;
    maker: string;
} & ActiveRevalidatableOrderParams;

type ActiveRevalidatableOrderParams = {
    nowSeconds: number;
    afterId: string;
    batchLimit: number;
    upperOrderId: string;
    upperRowId: number;
    sourceStatus: OrderSourceStatus;
    fillableStatus: OrderStatus;
    noBalanceStatus: OrderStatus;
    noApprovalStatus: OrderStatus;
};

type OrderUpdateByMakerLogContext = {
    component: typeof ORDER_UPDATE_BY_MAKER_LOG_CONTEXT.Component;
    action: typeof ORDER_UPDATE_BY_MAKER_LOG_CONTEXT.Action;
    chainId: number;
    scope: OrderUpdateByMakerPayload["scope"];
    maker: string;
    reason: OrderUpdateByMakerPayload["reason"];
    blockNumber: number | null;
    blockHash: string | null;
    txHash: string | null;
    logIndex: number | null;
    collectionId: number | null;
    tokenId: string | null;
    jobId: string | null;
    attempt: number | null;
    scheduledAt: number | null;
    traceId: string | null;
    consumerName: string | null;
};

type OrderRowsProfile = {
    count: number;
    sourceStatuses: Record<string, number>;
    fillabilityStatuses: Record<string, number>;
    sides: Record<string, number>;
    collections: Record<string, number>;
    validity: Partial<Record<OrderValidityState, number>>;
};

type ValidationSummary = {
    statuses: Record<string, number>;
    reasons: Record<string, number>;
    slowest: SlowOrderValidation[];
};

type SlowOrderValidation = {
    orderId: string;
    collectionId: number;
    side: string | null;
    sourceStatus: string;
    fillabilityStatus: string;
    durationMs: number;
    status: OrderStatus;
    reason: string;
};

type TimedOrderValidation = {
    status: OrderStatus;
    reason: string;
    durationMs: number;
};

const validationInputs = [
    "kind",
    "side",
    "maker",
    "taker",
    "contract_address",
    "token_id",
    "token_set_id",
    "token_set_schema_hash",
    "quantity",
    "price",
    "currency",
    "valid_from",
    "valid_until",
    "source_status",
    "seaport_data_json",
] as const;
const changedValidationInputs = `(${validationInputs.map((field) => "orders." + field).join(",")}) IS NOT (${validationInputs.map((field) => (field === "seaport_data_json" ? "COALESCE(excluded.seaport_data_json,orders.seaport_data_json)" : "excluded." + field)).join(",")})`;

const SELECT_ORDER_FIELDS =
    "SELECT id, chain_id, collection_id, kind, side, source, maker, taker, contract_address AS contract, token_id, source_scope_kind, source_criteria_root, source_encoded_token_ids, source_schema_json, local_token_set_status, token_set_id, token_set_schema_hash, quantity, price, currency, " +
    "valid_from, valid_until, fillability_status, source_status, seaport_data_json, seaport_data_source_kind, block_number, tx_hash, log_index, observed_at, validated_at, state_revision, execution_hash " +
    "FROM orders ";

const ACTIVE_REVALIDATABLE_ORDER_FILTER =
    "AND source_status = @sourceStatus " +
    "AND (valid_until IS NULL OR valid_until > @nowSeconds) AND id > @afterId " +
    "AND id <= @upperOrderId AND rowid <= @upperRowId " +
    "AND fillability_status IN (@fillableStatus, @noBalanceStatus, @noApprovalStatus) ";

export class SqliteOrdersDomain
    implements
        OrdersDomainPort,
        MakerOrderProjectionPort,
        OrderValidationProjectionPort
{
    private readonly marketCollections = new SqliteCollectionRegistry();

    private readonly retirements: SqliteOrderRetirements;
    private readonly wethAddress: string;
    private readonly validateOrder: SeaportOrderValidator;
    private readonly validationDemand = new SqliteOrderValidationDemand(this);
    private updateOrderFillabilityStatus =
        db.prepare<OrderFillabilityStatusParams>(
            "UPDATE orders SET fillability_status = @fillabilityStatus, state_revision = state_revision + 1, updated_at = CURRENT_TIMESTAMP " +
                "WHERE chain_id = @chainId AND id = @orderId AND fillability_status IS NOT @fillabilityStatus",
        );
    private selectOrderById = db.prepare<OrderIdentityParams>(
        "SELECT id, chain_id, collection_id, kind, side, source, maker, taker, contract_address AS contract, token_id, source_scope_kind, source_criteria_root, source_encoded_token_ids, source_schema_json, local_token_set_status, token_set_id, token_set_schema_hash, quantity, price, currency, " +
            "valid_from, valid_until, fillability_status, source_status, seaport_data_json, seaport_data_source_kind, block_number, tx_hash, log_index, observed_at, validated_at, state_revision, execution_hash " +
            "FROM orders WHERE chain_id = @chainId AND id = @orderId",
    );
    private selectMakerSellOrdersForToken =
        db.prepare<MakerSellOrdersForTokenParams>(
            SELECT_ORDER_FIELDS +
                "WHERE chain_id = @chainId AND kind = 'seaport' AND maker = @maker AND side = 'sell' " +
                "AND collection_id = @collectionId AND token_id = @tokenId " +
                ACTIVE_REVALIDATABLE_ORDER_FILTER +
                "AND seaport_data_json IS NOT NULL ORDER BY id LIMIT @batchLimit",
        );
    private selectMakerSellOrdersForCollection =
        db.prepare<MakerSellOrdersForCollectionParams>(
            SELECT_ORDER_FIELDS +
                "WHERE chain_id = @chainId AND kind = 'seaport' AND maker = @maker AND side = 'sell' " +
                "AND collection_id = @collectionId " +
                ACTIVE_REVALIDATABLE_ORDER_FILTER +
                "AND seaport_data_json IS NOT NULL ORDER BY id LIMIT @batchLimit",
        );
    private selectMakerWethBuyOrders = db.prepare<MakerWethBuyOrdersParams>(
        SELECT_ORDER_FIELDS +
            "WHERE chain_id = @chainId AND kind = 'seaport' AND maker = @maker AND side = 'buy' " +
            "AND currency = @currency " +
            ACTIVE_REVALIDATABLE_ORDER_FILTER +
            "AND seaport_data_json IS NOT NULL ORDER BY id LIMIT @batchLimit",
    );
    private selectMakerSeaportOrders = db.prepare<MakerSeaportOrdersParams>(
        SELECT_ORDER_FIELDS +
            "WHERE chain_id = @chainId AND kind = 'seaport' AND maker = @maker " +
            ACTIVE_REVALIDATABLE_ORDER_FILTER +
            "AND seaport_data_json IS NOT NULL ORDER BY id LIMIT @batchLimit",
    );
    private selectCollectionAnchor = db.prepare<[number, number]>(
        "SELECT bootstrap_anchor_block FROM collections WHERE chain_id = ? AND collection_id = ? LIMIT 1",
    );
    private upsertOrder = db.prepare<{
        id: string;
        chainId: number;
        collectionId: number;
        kind: string;
        side: string;
        source: string;
        maker: string;
        taker: string | null;
        contract: string;
        tokenId: string | null;
        sourceScopeKind: OrderSourceScopeKind;
        sourceCriteriaRoot: string | null;
        sourceEncodedTokenIds: string | null;
        sourceSchemaJson: string | null;
        localTokenSetStatus: OrderLocalTokenSetStatus;
        tokenSetId: string | null;
        tokenSetSchemaHash: string | null;
        quantity: string;
        price: string | null;
        currency: string | null;
        validFrom: number | null;
        validUntil: number | null;
        fillabilityStatus: OrderStatus;
        sourceStatus: OrderSourceStatus;
        seaportDataJson: string | null;
        seaportDataSourceKind: OrderSeaportDataSourceKind | null;
        rawRestData: string | null;
        rawStreamData: string | null;
        observedAt: number;
        protocolAddress: string | null;
        expectedRevision: number;
    }>(
        "INSERT INTO orders (id, chain_id, collection_id, kind, side, source, maker, taker, contract_address, token_id, source_scope_kind, source_criteria_root, source_encoded_token_ids, source_schema_json, local_token_set_status, token_set_id, token_set_schema_hash, quantity, price, currency, valid_from, valid_until, fillability_status, source_status, seaport_data_json, seaport_data_source_kind, raw_rest_data, raw_stream_data, observed_at, protocol_address) " +
            "VALUES (@id, @chainId, @collectionId, @kind, @side, @source, @maker, @taker, @contract, @tokenId, @sourceScopeKind, @sourceCriteriaRoot, @sourceEncodedTokenIds, @sourceSchemaJson, @localTokenSetStatus, @tokenSetId, @tokenSetSchemaHash, @quantity, @price, @currency, @validFrom, @validUntil, @fillabilityStatus, @sourceStatus, @seaportDataJson, @seaportDataSourceKind, @rawRestData, @rawStreamData, @observedAt, @protocolAddress) " +
            "ON CONFLICT(id) DO UPDATE SET " +
            "collection_id = excluded.collection_id, " +
            "kind = excluded.kind, " +
            "side = excluded.side, " +
            "source = excluded.source, " +
            "maker = excluded.maker, " +
            "taker = excluded.taker, " +
            "contract_address = excluded.contract_address, " +
            "token_id = excluded.token_id, " +
            "source_scope_kind = excluded.source_scope_kind, " +
            "source_criteria_root = excluded.source_criteria_root, " +
            "source_encoded_token_ids = excluded.source_encoded_token_ids, " +
            "source_schema_json = excluded.source_schema_json, " +
            "local_token_set_status = excluded.local_token_set_status, " +
            "token_set_id = excluded.token_set_id, " +
            "token_set_schema_hash = excluded.token_set_schema_hash, " +
            "quantity = excluded.quantity, " +
            "price = excluded.price, " +
            "currency = excluded.currency, " +
            "valid_from = excluded.valid_from, " +
            "valid_until = excluded.valid_until, " +
            "source_status = excluded.source_status, " +
            "seaport_data_json = COALESCE(excluded.seaport_data_json, orders.seaport_data_json), " +
            "seaport_data_source_kind = COALESCE(excluded.seaport_data_source_kind, orders.seaport_data_source_kind), " +
            "raw_rest_data = COALESCE(excluded.raw_rest_data, orders.raw_rest_data), " +
            "raw_stream_data = COALESCE(excluded.raw_stream_data, orders.raw_stream_data), " +
            "observed_at = MAX(observed_at, excluded.observed_at), protocol_address=excluded.protocol_address, " +
            // A validation stamp belongs to the canonical revision it checked.
            // Invalidating it with the revision keeps a failed publish retryable.
            `state_revision=state_revision+(${changedValidationInputs}), validated_at=CASE WHEN ${changedValidationInputs} THEN 0 ELSE orders.validated_at END,updated_at=CURRENT_TIMESTAMP ` +
            "WHERE orders.chain_id=excluded.chain_id AND orders.collection_id=excluded.collection_id AND orders.state_revision=@expectedRevision AND " +
            "(kind,side,source,maker,taker,contract_address,token_id,source_scope_kind,source_criteria_root,source_encoded_token_ids,source_schema_json,local_token_set_status,token_set_id,token_set_schema_hash,quantity,price,currency,valid_from,valid_until,source_status,seaport_data_json,seaport_data_source_kind,raw_rest_data,raw_stream_data) IS NOT " +
            "(excluded.kind,excluded.side,excluded.source,excluded.maker,excluded.taker,excluded.contract_address,excluded.token_id,excluded.source_scope_kind,excluded.source_criteria_root,excluded.source_encoded_token_ids,excluded.source_schema_json,excluded.local_token_set_status,excluded.token_set_id,excluded.token_set_schema_hash,excluded.quantity,excluded.price,excluded.currency,excluded.valid_from,excluded.valid_until,excluded.source_status,COALESCE(excluded.seaport_data_json,orders.seaport_data_json),COALESCE(excluded.seaport_data_source_kind,orders.seaport_data_source_kind),COALESCE(excluded.raw_rest_data,orders.raw_rest_data),COALESCE(excluded.raw_stream_data,orders.raw_stream_data))",
    );

    constructor(
        wethAddress: string,
        validateOrder: SeaportOrderValidator,
        private debugPayloads: DebugPayloadPersistenceConfig = getDefaultDebugPayloadPersistenceConfig(),
        private readonly nowSeconds = () => Math.floor(Date.now() / 1000),
        private readonly createValidationBatch?: MakerValidationBatchFactory,
        private readonly mutations?: OrderMutationObserver,
        private readonly listingPrices = new SqliteDailyListingPrices(db, [
            zeroAddress,
            wethAddress.toLowerCase(),
        ]),
        private readonly activities: Pick<
            SqliteActivityDomain,
            "projectListing"
        > = new SqliteActivityDomain(listingPrices, nowSeconds),
    ) {
        this.wethAddress = wethAddress.toLowerCase();
        this.validateOrder = validateOrder;
        this.retirements = new SqliteOrderRetirements(db.raw);
    }

    async handleDomainSync(context: DomainSyncContext): Promise<void> {
        logger.debug("Orders domain sync ignored", {
            component: ORDER_DOMAIN_LOG_COMPONENT,
            action: "handleDomainSync",
            ...context,
            reason: "order-updates-flow-through-dedicated-jobs",
        });
    }

    async handleOrderUpdateByMaker(
        payload: OrderUpdateByMakerPayload,
        context?: OrderUpdateByMakerRuntimeContext,
    ): Promise<void> {
        // Keyset batches close the SQLite reader before awaiting RPC; no lifetime snapshot pins the WAL.
        let afterId: string | null = "";
        while (afterId !== null)
            afterId = await this.processMakerBatch(payload, context, afterId);
    }

    private async processMakerBatch(
        payload: OrderUpdateByMakerPayload,
        context: OrderUpdateByMakerRuntimeContext | undefined,
        afterId: string,
    ): Promise<string | null> {
        const startedAt = Date.now();
        const selectedRows = this.selectMakerUpdateCandidates(payload, afterId);
        const nextId =
            selectedRows.length === STORAGE_POLICY.maintenanceBatchRows
                ? selectedRows[selectedRows.length - 1]!.id
                : null;
        const rows = this.filterCurrentStateRows(
            payload.chainId,
            selectedRows,
            payload.blockNumber,
        );
        const logContext = buildOrderUpdateByMakerLogContext(payload, context);
        const candidateOrders = selectedRows.length;
        const currentStateCandidateOrders = rows.length;
        const skippedBeforeAnchorOrders =
            candidateOrders - currentStateCandidateOrders;
        const nowSeconds = Math.floor(startedAt / 1000);

        if (rows.length === 0) {
            logger.debug(ORDER_UPDATE_BY_MAKER_LOG_MESSAGE.Completed, {
                ...logContext,
                durationMs: Date.now() - startedAt,
                candidateOrders,
                currentStateCandidateOrders,
                skippedBeforeAnchorOrders,
                candidateProfile: profileOrderRows(selectedRows, nowSeconds),
                currentStateCandidateProfile: profileOrderRows(
                    rows,
                    nowSeconds,
                ),
                validatedOrders: 0,
                updated: 0,
                validation: createValidationSummary(),
            });
            return nextId;
        }

        logger.info(ORDER_UPDATE_BY_MAKER_LOG_MESSAGE.Started, {
            ...logContext,
            candidateOrders,
            currentStateCandidateOrders,
            skippedBeforeAnchorOrders,
            candidateProfile: profileOrderRows(selectedRows, nowSeconds),
            currentStateCandidateProfile: profileOrderRows(rows, nowSeconds),
        });

        let updated = 0;
        let validatedOrders = 0;
        let lastProgressLogAt = startedAt;
        const validationSummary = createValidationSummary();
        let batch: MakerValidationBatch | undefined;
        let pending: Array<{ row: OrderRow; status: OrderStatus }> = [];
        const flush = async () => {
            if (!batch) return;
            // No transaction or pinned SQLite reader spans these remote checks.
            await batch.finish();
            updated += db.writeTransaction(() => {
                let changes = 0;
                for (const result of pending) {
                    if (
                        this.canMutateCurrentStateForCollection(
                            payload.chainId,
                            result.row.collection_id,
                            payload.blockNumber,
                        )
                    ) {
                        changes += this.applyValidation(
                            result.row,
                            result.status,
                        ).changes;
                    }
                }
                return changes;
            })();
            pending = [];
            batch = undefined;
        };
        for (let index = 0; index < rows.length; index += 1) {
            const row = rows[index]!;
            const useBatch =
                this.createValidationBatch &&
                row.side === "buy" &&
                row.currency?.toLowerCase() === this.wethAddress;
            if (batch && (!useBatch || !batch.canAccept())) await flush();
            if (useBatch && !batch) {
                batch = await this.createValidationBatch!({
                    chainId: payload.chainId,
                    minimumBlock: payload.blockNumber ?? null,
                });
            }
            const validation = await this.revalidateSeaportOrderWithReporting(
                row,
                logContext,
                index + 1,
                rows.length,
                startedAt,
                batch?.validate,
            );
            if (batch) pending.push({ row, status: validation.status });
            else
                updated += this.applyValidation(row, validation.status).changes;
            validatedOrders += 1;
            recordValidation(validationSummary, row, validation);

            const now = Date.now();
            if (
                now - lastProgressLogAt >=
                ORDER_UPDATE_BY_MAKER_REPORTING_LIMIT.ProgressLogIntervalMs
            ) {
                lastProgressLogAt = now;
                logger.info(ORDER_UPDATE_BY_MAKER_LOG_MESSAGE.Progress, {
                    ...logContext,
                    durationMs: now - startedAt,
                    candidateOrders,
                    currentStateCandidateOrders,
                    skippedBeforeAnchorOrders,
                    validatedOrders,
                    remainingOrders: rows.length - validatedOrders,
                    updated,
                    lastOrderId: row.id,
                    validation: validationSummary,
                });
            }
        }
        await flush();

        logger.info(ORDER_UPDATE_BY_MAKER_LOG_MESSAGE.Completed, {
            ...logContext,
            durationMs: Date.now() - startedAt,
            candidateOrders,
            currentStateCandidateOrders,
            skippedBeforeAnchorOrders,
            validatedOrders,
            updated,
            validation: validationSummary,
        });
        return nextId;
    }

    private applyValidation(
        row: OrderRow,
        status: OrderStatus,
    ): { changes: number } {
        const now = this.nowSeconds();
        return db.writeTransaction(() => {
            const result = db
                .prepare<{
                    chainId: number;
                    orderId: string;
                    revision: number;
                    status: OrderStatus;
                    now: number;
                    stale: number;
                    active: string;
                }>(
                    "UPDATE orders SET validated_at=@now, updated_at=CASE WHEN fillability_status IS NOT @status THEN CURRENT_TIMESTAMP ELSE updated_at END, " +
                        "state_revision=state_revision+CASE WHEN fillability_status IS NOT @status THEN 1 ELSE 0 END,fillability_status=@status " +
                        "WHERE chain_id=@chainId AND id=@orderId AND state_revision=@revision AND source_status=@active " +
                        "AND (fillability_status IS NOT @status OR validated_at<=@stale)",
                )
                .run({
                    chainId: row.chain_id,
                    orderId: row.id,
                    revision: row.state_revision,
                    status,
                    now,
                    stale: now - STORAGE_POLICY.orderRevalidationSeconds,
                    active: ORDER_SOURCE_STATUS.Active,
                });
            if (result.changes)
                this.listingPrices.refreshOrder(row.chain_id, row.id, now);
            return result;
        })();
    }

    async handleOrderUpdateById(
        payload: OrderUpdateByIdPayload,
    ): Promise<void> {
        if (
            payload.collectionId != null &&
            !db.raw
                .prepare(
                    "SELECT 1 FROM collections WHERE chain_id=? AND collection_id=?",
                )
                .get(payload.chainId, payload.collectionId)
        )
            return;

        if (
            payload.protocolAddress &&
            payload.blockNumber != null &&
            (payload.reason === ORDER_UPDATE_REASON.Cancel ||
                payload.reason === ORDER_UPDATE_REASON.Fill)
        ) {
            const protocol = payload.protocolAddress.toLowerCase(),
                hash = payload.orderId.toLowerCase();
            db.writeTransaction(() => {
                // Only a captured block can establish terminal execution evidence.
                const block = db.raw
                    .prepare(
                        "SELECT timestamp FROM blocks WHERE chain_id=? AND block_number=? AND block_hash=?",
                    )
                    .get(
                        payload.chainId,
                        payload.blockNumber!,
                        payload.blockHash ?? "",
                    ) as { timestamp: number } | undefined;
                if (!block) return;
                const terminal =
                    payload.reason === ORDER_UPDATE_REASON.Cancel
                        ? ORDER_STATUS.Cancelled
                        : ORDER_STATUS.Filled;
                if (payload.reason === ORDER_UPDATE_REASON.Cancel)
                    this.retirements.record(
                        {
                            chainId: payload.chainId,
                            collectionId: null,
                            orderId: protocolRetirementId(protocol, hash),
                            reason: ORDER_RETIREMENT_REASON.Terminal,
                            retiredAt: block.timestamp,
                            validUntil: null,
                            blockNumber: payload.blockNumber,
                        },
                        this.nowSeconds(),
                    );
                const linked = db.raw
                    .prepare(
                        `SELECT id,collection_id FROM orders WHERE chain_id=? AND protocol_address=? AND execution_hash=?
                    AND (? IS NULL OR collection_id=?)`,
                    )
                    .all(
                        payload.chainId,
                        protocol,
                        hash,
                        payload.collectionId ?? null,
                        payload.collectionId ?? null,
                    ) as { id: string; collection_id: number }[];
                const sourceOnly = db.raw
                    .prepare(
                        `SELECT DISTINCT o.id,o.collection_id,o.seaport_data_json
                    FROM orderbook_markets m JOIN orderbook_placements p ON p.market_id=m.market_id AND p.native_id=@hash
                    JOIN orders o ON o.id=p.order_id AND o.collection_id=m.collection_id AND o.chain_id=m.chain_id
                    WHERE m.chain_id=@chainId AND m.venue=@venue AND o.execution_hash IS NULL
                    AND o.protocol_address=@protocol AND json_valid(o.seaport_data_json)
                    AND (@collectionId IS NULL OR m.collection_id=@collectionId)`,
                    )
                    .all({
                        chainId: payload.chainId,
                        venue: ORDERBOOK_VENUE.OpenSea,
                        hash,
                        protocol,
                        collectionId: payload.collectionId ?? null,
                    }) as {
                    id: string;
                    collection_id: number;
                    seaport_data_json: string;
                }[];
                for (const row of sourceOnly) {
                    if (
                        matchingSeaportOrderHash(
                            parseSeaportDataJson(row.seaport_data_json),
                            hash,
                        )
                    )
                        linked.push(row);
                }
                for (const row of linked)
                    if (
                        this.canMutateCurrentStateForCollection(
                            payload.chainId,
                            row.collection_id,
                            payload.blockNumber!,
                        )
                    ) {
                        db.raw
                            .prepare(
                                "UPDATE orders SET fillability_status=?,block_number=?,state_revision=state_revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND fillability_status<>?",
                            )
                            .run(
                                terminal,
                                payload.blockNumber!,
                                row.id,
                                terminal,
                            );
                        this.listingPrices.refreshOrder(
                            payload.chainId,
                            row.id,
                            this.nowSeconds(),
                        );
                    }
            })();
            return;
        }
        const sourceStatus = payload.sourceStatus;
        if (sourceStatus) {
            const result = db.writeTransaction(() => {
                const applied = this.applySourceObservation(payload);
                if (applied.changes)
                    this.listingPrices.refreshOrder(
                        payload.chainId,
                        payload.orderId,
                        this.nowSeconds(),
                    );
                return applied;
            })();

            observeBestEffort(() =>
                this.mutations?.sourceUpdated(
                    result.changes > 0,
                    sourceStatus,
                    payload.reason,
                ),
            );
            return;
        }

        // Order updates by id handle explicit cancels/fills or on-chain order creation.
        const status = statusFromReason(payload.reason);

        if (!status) {
            logger.debug("Orders update-by-id ignored", {
                component: ORDER_DOMAIN_LOG_COMPONENT,
                action: "handleOrderUpdateById",
                ...payload,
            });
            return;
        }

        let row: OrderRow | undefined;
        if (payload.blockNumber !== null && payload.blockNumber !== undefined) {
            row = this.selectOrderById.get({
                chainId: payload.chainId,
                orderId: payload.orderId,
            }) as OrderRow | undefined;
            if (!row) {
                logger.warn("Orders update-by-id missing order", {
                    component: ORDER_DOMAIN_LOG_COMPONENT,
                    action: "handleOrderUpdateById",
                    ...payload,
                });
                return;
            }
            if (
                !this.canMutateCurrentStateForCollection(
                    row.chain_id,
                    row.collection_id,
                    payload.blockNumber,
                )
            ) {
                logger.debug(
                    "Orders update-by-id skipped before bootstrap anchor",
                    {
                        component: ORDER_DOMAIN_LOG_COMPONENT,
                        action: "handleOrderUpdateById",
                        chainId: row.chain_id,
                        collectionId: row.collection_id,
                        orderId: row.id,
                        reason: payload.reason,
                        blockNumber: payload.blockNumber ?? null,
                    },
                );
                return;
            }
        }

        let finalStatus: OrderStatus = status;
        if (payload.reason === ORDER_UPDATE_REASON.Validation) {
            const orderRow =
                row ??
                (this.selectOrderById.get({
                    chainId: payload.chainId,
                    orderId: payload.orderId,
                }) as OrderRow | undefined);
            if (!orderRow) {
                logger.warn("Orders update-by-id missing order", {
                    component: ORDER_DOMAIN_LOG_COMPONENT,
                    action: "handleOrderUpdateById",
                    ...payload,
                });
                return;
            }
            const order = mapOrderRow(orderRow);
            if (
                orderRow.valid_until !== null &&
                orderRow.valid_until <= this.nowSeconds()
            ) {
                this.applyValidation(orderRow, ORDER_STATUS.Expired);
                return;
            }
            if (orderRow.kind === "seaport" && hasSeaportData(order)) {
                const validation = await this.validateOrder(order);
                finalStatus = validation.status;
                logger.debug("Orders validation result", {
                    component: ORDER_DOMAIN_LOG_COMPONENT,
                    action: "handleOrderUpdateById",
                    orderId: orderRow.id,
                    chainId: orderRow.chain_id,
                    status: validation.status,
                    reason: validation.reason,
                });
            } else if (orderRow.kind === "seaport") {
                finalStatus = ORDER_STATUS.Invalid;
                logger.warn(
                    "Orders update-by-id missing canonical seaport data",
                    {
                        component: ORDER_DOMAIN_LOG_COMPONENT,
                        action: "handleOrderUpdateById",
                        chainId: orderRow.chain_id,
                        orderId: orderRow.id,
                    },
                );
            }
            this.applyValidation(orderRow, finalStatus);
            return;
        }

        const result = db.writeTransaction(() => {
            const applied = this.updateOrderFillabilityStatus.run({
                fillabilityStatus: finalStatus,
                chainId: payload.chainId,
                orderId: payload.orderId,
            });
            if (applied.changes && payload.blockNumber != null)
                db.prepare<[number, number, string]>(
                    "UPDATE orders SET block_number=? WHERE chain_id=? AND id=?",
                ).run(payload.blockNumber, payload.chainId, payload.orderId);
            if (applied.changes)
                this.listingPrices.refreshOrder(
                    payload.chainId,
                    payload.orderId,
                    this.nowSeconds(),
                );
            return applied;
        })();

        logger.debug("Orders update-by-id applied", {
            component: ORDER_DOMAIN_LOG_COMPONENT,
            action: "handleOrderUpdateById",
            ...payload,
            status: finalStatus,
            updated: result.changes,
        });
    }

    private applySourceObservation(payload: OrderUpdateByIdPayload): {
        changes: number;
    } {
        const now = this.nowSeconds();
        const at = payload.observedAt ?? now;
        // A late cancellation of a known order is still definitive. Do not
        // apply the create/replay age cutoff before looking up that order.
        if (
            !payload.sourceStatus ||
            !Number.isSafeInteger(at) ||
            at <= 0 ||
            at > now + STORAGE_POLICY.futureEventToleranceSeconds
        )
            return { changes: 0 };
        const row = this.selectOrderById.get({
            chainId: payload.chainId,
            orderId: payload.orderId,
        }) as OrderRow | undefined;
        if (
            row &&
            payload.collectionId != null &&
            payload.collectionId !== row.collection_id
        )
            return { changes: 0 };
        const originalPlacement =
            payload.collectionId == null
                ? undefined
                : (db.raw
                      .prepare(
                          `SELECT p.position,p.observed_at,p.present,p.order_id,o.execution_hash
            FROM orderbook_placements p JOIN orderbook_markets m USING(market_id) LEFT JOIN orders o ON o.id=p.order_id
            WHERE m.collection_id=? AND m.chain_id=? AND m.venue=? AND p.native_id=?`,
                      )
                      .get(
                          payload.collectionId,
                          payload.chainId,
                          ORDERBOOK_VENUE.OpenSea,
                          payload.orderId.toLowerCase(),
                      ) as
                      | {
                            position: number;
                            observed_at: number;
                            present: number;
                            order_id: string | null;
                            execution_hash: string | null;
                        }
                      | undefined);
        // Inline marketplace status predates reference delivery. It is local to
        // OpenSea and cannot undo a newer applied sighting or cancel a shared execution.
        if (
            originalPlacement &&
            originalPlacement.position > 0 &&
            at * 1000 <= originalPlacement.observed_at
        )
            return { changes: 0 };
        if (originalPlacement?.execution_hash) {
            if (payload.sourceStatus === ORDER_SOURCE_STATUS.Active)
                return { changes: 0 };
            const changed = db.raw
                .prepare(
                    `UPDATE orderbook_placements SET present=0,observed_at=MAX(observed_at,?)
                WHERE collection_id=? AND native_id=? AND market_id IN(SELECT market_id FROM orderbook_markets WHERE venue=? AND collection_id=?) AND present<>0`,
                )
                .run(
                    at * 1000,
                    payload.collectionId,
                    payload.orderId.toLowerCase(),
                    ORDERBOOK_VENUE.OpenSea,
                    payload.collectionId,
                );
            if (originalPlacement.order_id)
                this.listingPrices.refreshOrder(
                    payload.chainId,
                    originalPlacement.order_id,
                    now,
                );
            return { changes: changed.changes };
        }
        const collectionId = row?.collection_id ?? payload.collectionId;
        if (
            collectionId == null ||
            !db
                .prepare<
                    [number, number]
                >("SELECT 1 FROM collections WHERE chain_id=? AND collection_id=?")
                .get(payload.chainId, collectionId)
        )
            return { changes: 0 };
        const terminal = isTerminalSourceStatus(payload.sourceStatus);
        const sourceCancellation =
            payload.sourceStatus === ORDER_SOURCE_STATUS.Cancelled;
        // Keep newly supplied expiry while the full row is still retained, so
        // its eventual marker does not fall back to an unknown deadline.
        const expiryChanges = row
            ? this.rememberOrderExpiry(row, payload.validUntil)
            : 0;
        // Independent source cancellation must survive reversal of a chain
        // fill/cancel. Record it even when that chain outcome arrived first.
        if (
            row &&
            (row.source_status === ORDER_SOURCE_STATUS.Cancelled ||
                (!sourceCancellation &&
                    (isTerminalSourceStatus(row.source_status) ||
                        row.fillability_status === ORDER_STATUS.Filled ||
                        row.fillability_status === ORDER_STATUS.Cancelled)))
        )
            return { changes: expiryChanges };
        // A source cancellation is definitive even if a stale REST snapshot was
        // received afterward. Reversible inactivity obeys observation ordering.
        if (row && !terminal && at < row.observed_at)
            return { changes: expiryChanges };
        if (
            !row &&
            (terminal || payload.sourceStatus === ORDER_SOURCE_STATUS.Inactive)
        ) {
            return {
                changes: this.retirements.record(
                    {
                        chainId: payload.chainId,
                        collectionId,
                        orderId: payload.orderId,
                        validUntil: payload.validUntil ?? null,
                        retiredAt: at,
                        reason: sourceCancellation
                            ? ORDER_RETIREMENT_REASON.SourceCancelled
                            : terminal
                              ? ORDER_RETIREMENT_REASON.Terminal
                              : ORDER_RETIREMENT_REASON.Stale,
                    },
                    now,
                ),
            };
        }
        if (!row) return { changes: 0 };
        const result = db
            .prepare<{
                status: string;
                at: number;
                chainId: number;
                orderId: string;
            }>(
                "UPDATE orders SET observed_at=MAX(observed_at,@at),state_revision=state_revision+CASE WHEN source_status IS NOT @status THEN 1 ELSE 0 END," +
                    "updated_at=CASE WHEN source_status IS NOT @status THEN CURRENT_TIMESTAMP ELSE updated_at END,source_status=@status " +
                    "WHERE chain_id=@chainId AND id=@orderId AND (source_status IS NOT @status OR observed_at<@at)",
            )
            .run({
                status: payload.sourceStatus,
                at,
                chainId: payload.chainId,
                orderId: payload.orderId,
            });
        return { changes: result.changes + expiryChanges };
    }

    private rememberOrderExpiry(
        row: OrderRow,
        supplied: number | null | undefined,
    ): number {
        const validUntil = knownOrderExpiry(supplied);
        if (row.valid_until !== null || validUntil === null) return 0;
        // Learning a deadline does not restart the terminal/inactivity grace.
        return db
            .prepare<
                [number, number, string]
            >("UPDATE orders SET valid_until=?,state_revision=state_revision+1,validated_at=0 WHERE chain_id=? AND id=? AND valid_until IS NULL")
            .run(validUntil, row.chain_id, row.id).changes;
    }

    async handleOrderUpsert(payload: OrderUpsertPayload): Promise<{
        changed: boolean;
        validationNeeded: boolean;
        validationRevision: number;
    }> {
        const outcome = db.writeTransaction(() => {
            const obsolete = db.raw
                .prepare(
                    `SELECT 1 FROM orderbook_markets m JOIN collections c USING(collection_id)
                WHERE m.chain_id=? AND m.collection_id=? AND m.venue=? AND m.slug=COALESCE(c.opensea_slug,c.slug) AND m.reset_at>0 AND m.reset_at>=?`,
                )
                .get(
                    payload.chainId,
                    payload.collectionId,
                    payload.source,
                    (payload.observedAt ?? this.nowSeconds()) * 1000,
                );
            const committed = db.raw
                .prepare(
                    `SELECT p.position,p.observed_at,p.present,o.execution_hash
                FROM orderbook_placements p JOIN orderbook_markets m USING(market_id) LEFT JOIN orders o ON o.id=p.order_id
                WHERE m.chain_id=? AND m.collection_id=? AND m.venue=? AND p.native_id=?`,
                )
                .get(
                    payload.chainId,
                    payload.collectionId,
                    payload.source,
                    payload.orderId,
                ) as
                | {
                      position: number;
                      observed_at: number;
                      present: number;
                      execution_hash: string | null;
                  }
                | undefined;
            if (
                obsolete ||
                (committed &&
                    committed.position > 0 &&
                    (committed.execution_hash ||
                        (payload.observedAt ?? this.nowSeconds()) * 1000 <=
                            committed.observed_at))
            )
                return undefined;
            const result = this.admitOrderUpsert(payload);
            this.adoptInlineOrder(payload);
            this.listingPrices.refreshOrder(
                payload.chainId,
                payload.orderId,
                this.nowSeconds(),
            );
            return result;
        })();
        if (outcome)
            observeBestEffort(() => this.mutations?.upserted(outcome.changed));
        return (
            outcome ?? {
                changed: false,
                validationNeeded: false,
                validationRevision: 0,
            }
        );
    }

    /** Bridge for inline deliveries already in JetStream at upgrade. A later
     * reference-based placement owns its venue position and cannot be overwritten. */
    private adoptInlineOrder(payload: OrderUpsertPayload) {
        const c = db.raw
            .prepare(
                "SELECT opensea_slug,slug,address FROM collections WHERE chain_id=? AND collection_id=?",
            )
            .get(payload.chainId, payload.collectionId) as
            | { opensea_slug: string | null; slug: string; address: string }
            | undefined;
        if (
            !c ||
            payload.source !== ORDERBOOK_VENUE.OpenSea ||
            c.address.toLowerCase() !== payload.contract.toLowerCase()
        )
            return;
        const slug = c.opensea_slug ?? c.slug;
        const observed = payload.observedAt ?? this.nowSeconds();
        const current = db.raw
            .prepare(
                `SELECT o.observed_at,p.position,p.price AS placed_price,p.restricted,o.price,o.side,o.quantity,o.seaport_data_json,o.protocol_address,o.valid_until,p.confirmed_at,p.present,o.source_status FROM orders o
            LEFT JOIN orderbook_markets m ON m.chain_id=o.chain_id AND m.collection_id=o.collection_id AND m.venue=? AND m.slug=?
            LEFT JOIN orderbook_placements p ON p.market_id=m.market_id AND p.native_id=o.id WHERE o.id=? AND o.collection_id=?`,
            )
            .get(
                payload.source,
                slug,
                payload.orderId,
                payload.collectionId,
            ) as
            | {
                  observed_at: number;
                  position: number | null;
                  placed_price: string | null;
                  restricted: number | null;
                  side: string | null;
                  quantity: string | null;
                  seaport_data_json: string | null;
                  protocol_address: string | null;
                  valid_until: number | null;
                  price: string | null;
                  confirmed_at: number | null;
                  present: number;
                  source_status: string;
              }
            | undefined;
        if (
            !current ||
            current.observed_at > observed ||
            (current.position ?? 0) > 0
        )
            return;
        const data = parseSeaportDataJson(current.seaport_data_json);
        const restricted = Number(
            isSellerRestricted(payload.source, payload.chainId, data),
        );
        const price =
            current.side === "buy"
                ? sellerProceeds(
                      current.price,
                      current.quantity,
                      data,
                      this.wethAddress,
                  )
                : current.price;
        const matched =
            current.protocol_address &&
            matchingSeaportOrderHash(data, payload.orderId);
        if (matched && current.protocol_address)
            this.applyKnownExecutionOutcome(
                {
                    chain_id: payload.chainId,
                    collection_id: payload.collectionId,
                },
                payload.orderId,
                current.protocol_address,
                matched,
                current.valid_until,
            );
        if (
            current.position !== null &&
            current.placed_price === price &&
            current.restricted === restricted &&
            current.present ===
                Number(current.source_status === ORDER_SOURCE_STATUS.Active) &&
            (current.confirmed_at ?? 0) >= current.observed_at * 1000
        )
            return;
        db.raw
            .prepare(
                `INSERT INTO orderbook_markets(collection_id,chain_id,venue,slug,contract) SELECT @collectionId,@chainId,@venue,@slug,@contract
            WHERE NOT EXISTS(SELECT 1 FROM orderbook_markets WHERE collection_id=@collectionId AND venue=@venue AND slug=@slug AND contract=@contract)`,
            )
            .run({
                collectionId: payload.collectionId,
                chainId: payload.chainId,
                venue: payload.source,
                slug,
                contract: c.address.toLowerCase(),
            });
        db.raw
            .prepare(
                `INSERT INTO orderbook_placements(market_id,collection_id,native_id,order_id,position,present,confirmed_at,price,restricted,fingerprint,seller_target)
            SELECT m.market_id,m.collection_id,o.id,o.id,0,o.source_status='active',o.observed_at*1000,?,?,'',CASE WHEN o.side='sell' THEN json_array(o.maker,o.token_id) END FROM orders o
            JOIN orderbook_markets m USING(chain_id,collection_id) WHERE o.id=? AND o.collection_id=? AND m.slug=? AND m.venue=?
            ON CONFLICT(market_id,native_id) DO UPDATE SET price=excluded.price,restricted=excluded.restricted,present=excluded.present,
            confirmed_at=MAX(confirmed_at,excluded.confirmed_at) WHERE position=0 AND (price,restricted,present,confirmed_at) IS NOT (excluded.price,excluded.restricted,excluded.present,MAX(confirmed_at,excluded.confirmed_at))`,
            )
            .run(
                price,
                restricted,
                payload.orderId,
                payload.collectionId,
                slug,
                payload.source,
            );
    }

    /** Compare each delivered position to its committed placement and refresh
     * the seller once after every part of a ready replacement is visible. */
    settlePreparedPlacement(
        work: MarketWork,
        changes: Pick<OrderbookChangePort, "pendingChange" | "change">,
        observer?: Pick<OrderbookObserver, "settled" | "listing">,
    ) {
        const committed = db.writeTransaction(() => {
            const upserts: boolean[] = [];
            checkMarketAttemptDeadline();
            const change = changes.pendingChange(work);
            if (!change) return;
            const sellers = new Map<string, PlacementSeller>();
            const outcomes: ListingOutcome[] = [];
            const listings: { part: MarketChange; posted: SnapshotListing }[] =
                [];
            // All parts share one market, hence one chain and local collection.
            const sellerKey = (token: string, maker: string) =>
                JSON.stringify([token, maker]);
            const now = this.nowSeconds();
            const rememberSeller = (id: string | null) => {
                if (!id) return;
                const seller = this.placementSeller.get(id) as
                    | PlacementSeller
                    | undefined;
                if (seller)
                    sellers.set(
                        sellerKey(seller.token_id, seller.maker),
                        seller,
                    );
            };
            const apply = (part: MarketChange) => {
                const posted = this.applyPlacement(
                    part,
                    rememberSeller,
                    upserts,
                );
                if (posted !== undefined) listings.push({ part, posted });
            };
            if (change.replacement_id) {
                const replacement = changes.change(
                    change.replacement_id,
                    change.collection_id,
                );
                if (replacement && replacement.market_id !== change.market_id)
                    throw new Error(
                        "Orderbook replacement belongs to a different market",
                    );
                if (replacement) apply(replacement);
            }
            apply(change);
            for (const { part, posted } of listings) {
                const route = this.listingPrices.asks.forPlacement(
                    part.market_id,
                    part.native_id,
                    now,
                );
                if (!route) continue;
                if (!isSnapshotSecond(posted)) {
                    outcomes.push(
                        posted === LISTING_DATE_ISSUE.Missing
                            ? posted
                            : LISTING_DATE_ISSUE.Invalid,
                    );
                    continue;
                }
                const { id: orderId, ...terms } = route;
                const projected = this.activities.projectListing(
                    {
                        ...terms,
                        orderId,
                        chainId: part.chain_id,
                        collectionId: part.collection_id,
                        contract: part.contract,
                        venue: part.venue,
                        nativeId: part.native_id,
                        postedAt: posted,
                    },
                    now,
                );
                if (!projected) continue;
                db.raw
                    .prepare(
                        "UPDATE orderbook_placements SET listing_posted_at=? WHERE market_id=? AND native_id=?",
                    )
                    .run(posted, part.market_id, part.native_id);
                outcomes.push(projected.outcome);
                if (projected.refreshed)
                    sellers.delete(sellerKey(route.tokenId, route.maker));
            }
            for (const seller of sellers.values())
                this.listingPrices.refreshSeller(seller, now);
            checkMarketAttemptDeadline();
            return {
                upserts,
                outcomes,
                venue: change.venue,
                deliveredAt: change.delivered_at,
            };
        })();
        if (!committed) return;
        observeBestEffort(() =>
            observer?.settled(committed.venue, committed.deliveredAt),
        );
        for (const outcome of committed.outcomes)
            observeBestEffort(() =>
                observer?.listing(committed.venue, outcome),
            );
        for (const changed of committed.upserts)
            observeBestEffort(() => this.mutations?.upserted(changed));
    }

    private readonly placementSeller = db.raw.prepare(
        `SELECT chain_id,collection_id,token_id,maker FROM orders WHERE id=? AND side='${ORDER_SIDE.Sell}' AND token_id IS NOT NULL`,
    );

    private applyPlacement(
        part: MarketChange,
        collectSeller: (id: string | null) => void,
        upserts: boolean[],
    ) {
        if (part.settled_at !== null) return;
        let listing: SnapshotListing | undefined;
        const existing = db.raw
            .prepare(
                `SELECT p.present,p.position,p.change_id,p.order_id,p.price,p.restricted,p.seller_target,o.execution_hash,o.protocol_address,o.fillability_status FROM orderbook_placements p
                    LEFT JOIN orders o ON o.id=p.order_id WHERE p.market_id=? AND p.native_id=?`,
            )
            .get(part.market_id, part.native_id) as
            | {
                  position: number;
                  change_id: number;
                  order_id: string | null;
                  price: string | null;
                  restricted: number;
                  seller_target: string | null;
                  present: number;
                  protocol_address: string | null;
                  execution_hash: string | null;
                  fillability_status: OrderStatus | null;
              }
            | undefined;
        if (
            !existing ||
            part.position > existing.position ||
            (part.position === existing.position &&
                part.change_id > existing.change_id)
        ) {
            // A confirmed withdrawal can settle alone once its companion stops
            // retrying. Keep that evidence for replay unless a newer placement
            // already overtook it, in which case the receipt can finish below.
            if (part.quarantined_at !== null) return;
            if (part.present && !part.terms_json)
                throw new Error("Orderbook change awaits normalized terms");
            const terms: PlacementTerms = part.terms_json
                ? JSON.parse(part.terms_json)
                : UNPRICED_PLACEMENT;
            let orderId = existing?.order_id ?? null;
            let price = terms.price;
            let restricted = Number(terms.restricted);
            collectSeller(orderId);
            const order = terms.order;
            const scoped =
                order &&
                (order.tokenId == null ||
                    this.marketCollections
                        .getCollection(part.chain_id, part.collection_id)
                        ?.containsTokenInScope(order.tokenId, (id) =>
                            this.marketCollections.hasExplicitScopeToken(
                                part.chain_id,
                                part.collection_id,
                                id,
                            ),
                        ));
            if (!scoped) price = null;
            if (order && scoped) {
                const protocol =
                    order.seaportData?.protocolAddress.toLowerCase() ?? null;
                const linked = terms.verifiedHash
                    ? (db.raw
                          .prepare(
                              `SELECT id FROM orders WHERE chain_id=? AND
                            collection_id=? AND protocol_address=? AND execution_hash=?`,
                          )
                          .get(
                              part.chain_id,
                              part.collection_id,
                              protocol,
                              terms.verifiedHash,
                          ) as { id: string } | undefined)
                    : undefined;
                if (
                    existing &&
                    !terms.verifiedHash &&
                    (existing.execution_hash ||
                        existing.fillability_status === ORDER_STATUS.Filled ||
                        existing.fillability_status === ORDER_STATUS.Cancelled)
                ) {
                    // A weaker venue report can confirm presence. A new execution needs
                    // proof before replacing a verified link or an observed terminal outcome.
                    // A complete omission clears the venue quote. An unsigned
                    // reappearance can restore those same signed terms, but
                    // cannot replace the linked order or its terminal state.
                    const restoreQuote =
                        !existing.present &&
                        part.venue === ORDERBOOK_VENUE.OpenSea &&
                        existing.execution_hash !== null &&
                        terms.componentHash === existing.execution_hash &&
                        protocol !== null &&
                        protocol === existing.protocol_address &&
                        existing.fillability_status !== ORDER_STATUS.Filled &&
                        existing.fillability_status !== ORDER_STATUS.Cancelled;
                    if (!restoreQuote) {
                        price = terms.unavailable ? null : existing.price;
                        restricted = existing.restricted;
                    }
                } else {
                    orderId =
                        linked?.id ??
                        this.admitPlacementExecution(
                            part,
                            order,
                            protocol,
                            terms.verifiedHash,
                            upserts,
                        );
                    const terminalHash =
                        terms.verifiedHash ??
                        (part.venue === ORDERBOOK_VENUE.OpenSea
                            ? terms.componentHash === undefined
                                ? matchingSeaportOrderHash(
                                      order.seaportData,
                                      part.native_id,
                                  )
                                : terms.componentHash
                            : null);
                    if (terminalHash && protocol)
                        this.applyKnownExecutionOutcome(
                            part,
                            orderId,
                            protocol,
                            terminalHash,
                            order.validUntil,
                        );
                    if (
                        !db.raw
                            .prepare(
                                "SELECT 1 FROM orders WHERE id=? AND collection_id=?",
                            )
                            .get(orderId, part.collection_id)
                    )
                        orderId = null;
                }
            }
            const target = orderId
                ? (this.placementSeller.get(orderId) as
                      | PlacementSeller
                      | undefined)
                : undefined;
            db.raw
                .prepare(
                    `INSERT INTO orderbook_placements(market_id,collection_id,native_id,position,material_position,present,fingerprint,confirmed_at,change_id,order_id,price,restricted,seller_target,observed_at)
                        VALUES (@market,@collection,@native,@position,@material,@present,@fingerprint,@confirmed,@id,@order,@price,@restricted,@seller,@observed)
                        ON CONFLICT(market_id,native_id) DO UPDATE SET position=excluded.position,material_position=excluded.material_position,present=excluded.present,
                        fingerprint=excluded.fingerprint,confirmed_at=excluded.confirmed_at,change_id=excluded.change_id,
                        order_id=excluded.order_id,price=excluded.price,restricted=excluded.restricted,seller_target=excluded.seller_target,observed_at=excluded.observed_at`,
                )
                .run({
                    market: part.market_id,
                    collection: part.collection_id,
                    native: part.native_id,
                    position: part.position,
                    material: part.material_position,
                    present: part.present,
                    fingerprint: part.fingerprint,
                    confirmed: part.confirmed_at,
                    id: part.change_id,
                    order: orderId,
                    price,
                    restricted,
                    seller: target
                        ? JSON.stringify([target.maker, target.token_id])
                        : part.seller_target,
                    observed: part.observed_at,
                });
            if (orderId) {
                db.raw
                    .prepare(
                        `UPDATE orders SET source_status=?,updated_at=CURRENT_TIMESTAMP
                            WHERE id=? AND source_status=? AND NOT EXISTS(SELECT 1 FROM orderbook_placements WHERE order_id=orders.id AND present=1)`,
                    )
                    .run(
                        ORDER_SOURCE_STATUS.Inactive,
                        orderId,
                        ORDER_SOURCE_STATUS.Active,
                    );
                if (part.present)
                    db.raw
                        .prepare(
                            "UPDATE orders SET source_status=?,observed_at=MAX(observed_at,?) WHERE id=? AND source_status=?",
                        )
                        .run(
                            ORDER_SOURCE_STATUS.Active,
                            Math.floor(part.confirmed_at / 1000),
                            orderId,
                            ORDER_SOURCE_STATUS.Inactive,
                        );
            }
            if (
                existing?.order_id &&
                orderId &&
                orderId !== existing.order_id &&
                !existing.execution_hash
            )
                this.releaseHydratedSourceOrder(
                    part,
                    existing.order_id,
                    orderId,
                );
            collectSeller(orderId);
            // A prior applied placement consumed the introduction, including
            // when its route was ineligible or its posting date was unusable.
            if (
                !existing &&
                part.present &&
                price &&
                order?.side === ORDER_SIDE.Sell &&
                target
            )
                listing = terms.snapshotListing;
        }
        db.raw
            .prepare(
                "UPDATE orderbook_changes SET settled_at=?,quarantined_at=NULL,parked=0,last_error=NULL,raw_json=NULL,terms_json=NULL WHERE change_id=?",
            )
            .run(this.nowSeconds() * 1000, part.change_id);
        // An overtaking positive already inherited pending listing evidence.
        // A group still owed a seller/day effect keeps its original evidence.
        db.raw
            .prepare(
                `UPDATE orderbook_changes AS c SET settled_at=?,raw_json=NULL,terms_json=NULL,last_error=NULL,quarantined_at=NULL,parked=0
            WHERE c.market_id=? AND c.native_id=? AND c.settled_at IS NULL
            AND (c.position,c.change_id)<(?,?) AND c.replacement_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM orderbook_changes g WHERE g.replacement_id=c.change_id AND g.settled_at IS NULL)`,
            )
            .run(
                this.nowSeconds() * 1000,
                part.market_id,
                part.native_id,
                part.position,
                part.change_id,
            );
        return listing;
    }

    /** Hydration can link a provisional OpenSea row to an execution already
     * verified at another venue. Carry forward independent chain demand before
     * reclaiming an unreferenced provisional row. Terminal rows keep their grace. */
    private releaseHydratedSourceOrder(
        part: MarketChange,
        previous: string,
        current: string,
    ) {
        const orphan = db.raw
            .prepare(
                `SELECT 1 FROM orders o WHERE id=? AND collection_id=? AND execution_hash IS NULL
            AND source_status NOT IN (?,?) AND fillability_status NOT IN (?,?)
            AND NOT EXISTS(SELECT 1 FROM orderbook_placements WHERE order_id=o.id)`,
            )
            .get(
                previous,
                part.collection_id,
                ORDER_SOURCE_STATUS.Filled,
                ORDER_SOURCE_STATUS.Cancelled,
                ORDER_STATUS.Filled,
                ORDER_STATUS.Cancelled,
            );
        if (!orphan) return;
        const demand = this.validationDemand.get(part.chain_id, previous);
        if (demand?.pending) {
            const request = {
                chainId: part.chain_id,
                orderId: current,
                requiredAt: demand.requiredAt,
                minimumBlock: demand.minimumBlock,
            };
            if (demand.anchorIndependent && demand.minimumBlock !== null)
                this.validationDemand.admit(
                    { ...request, minimumBlock: null },
                    this.nowSeconds() * 1000,
                );
            this.validationDemand.admit(request, this.nowSeconds() * 1000);
        }
        db.raw
            .prepare("DELETE FROM orders WHERE id=? AND collection_id=?")
            .run(previous, part.collection_id);
    }

    private admitPlacementExecution(
        part: MarketChange,
        order: OrderUpsertPayload,
        protocol: string | null,
        hash: string | null,
        upserts: boolean[],
    ) {
        const collision = db.raw
            .prepare(
                "SELECT id,collection_id,source,protocol_address,execution_hash FROM orders WHERE id=?",
            )
            .get(part.native_id) as
            | {
                  id: string;
                  collection_id: number;
                  source: string;
                  protocol_address: string | null;
                  execution_hash: string | null;
              }
            | undefined;
        const sameLocal =
            !collision ||
            (collision.collection_id === part.collection_id &&
                collision.source === part.venue &&
                (!collision.protocol_address ||
                    !protocol ||
                    collision.protocol_address === protocol));
        const orderId =
            sameLocal && part.venue === ORDERBOOK_VENUE.OpenSea
                ? part.native_id
                : `${part.market_id}:${protocol ?? part.venue}:${part.native_id}`;

        const outcome = this.admitOrderUpsert({
            ...order,
            orderId,
            observedAt: Math.floor(part.confirmed_at / 1000),
        });
        upserts.push(outcome.changed);
        if (hash)
            db.raw
                .prepare(
                    "UPDATE orders SET execution_hash=? WHERE id=? AND collection_id=? AND protocol_address=?",
                )
                .run(hash, orderId, part.collection_id, protocol);

        return orderId;
    }

    private applyKnownExecutionOutcome(
        part: Pick<MarketChange, "chain_id" | "collection_id">,
        orderId: string,
        protocol: string,
        hash: string,
        validUntil: number | null | undefined,
    ) {
        const cancel = this.retirements.find(
            part.chain_id,
            protocolRetirementId(protocol, hash),
        );
        const fill = db.raw
            .prepare(
                `SELECT f.block_number FROM fills f JOIN fill_executions e ON e.id=f.execution_id
                                    WHERE f.chain_id=? AND f.collection_id=? AND f.order_id=? AND e.protocol_address=? COLLATE NOCASE LIMIT 1`,
            )
            .get(part.chain_id, part.collection_id, hash, protocol) as
            | { block_number: number }
            | undefined;
        if (cancel && validUntil != null && cancel.validUntil !== validUntil)
            this.retirements.record(
                {
                    ...cancel,
                    chainId: part.chain_id,
                    collectionId: null,
                    orderId: protocolRetirementId(protocol, hash),
                    validUntil: validUntil,
                },
                this.nowSeconds(),
            );
        const height = fill?.block_number ?? cancel?.blockNumber;
        if (
            height != null &&
            this.canMutateCurrentStateForCollection(
                part.chain_id,
                part.collection_id,
                height,
            )
        ) {
            const status = fill ? ORDER_STATUS.Filled : ORDER_STATUS.Cancelled;
            db.raw
                .prepare(
                    "UPDATE orders SET fillability_status=?,block_number=?,state_revision=state_revision+1 WHERE id=? AND fillability_status<>?",
                )
                .run(status, height, orderId, status);
        }
    }

    private admitOrderUpsert(payload: OrderUpsertPayload) {
        const outcome = this.applyOrderUpsert(payload);
        if (payload.validateAfterUpsert && outcome.validationNeeded) {
            const now = this.nowSeconds() * 1_000;
            this.validationDemand.admit(
                {
                    chainId: payload.chainId,
                    orderId: payload.orderId,
                    // Replay keeps its observation requirement; retry time is not new demand.
                    requiredAt: Math.min(
                        now,
                        (payload.observedAt ?? now / 1_000) * 1_000,
                    ),
                    minimumBlock: null,
                },
                now,
            );
        }
        return outcome;
    }

    private applyOrderUpsert(payload: OrderUpsertPayload): {
        changed: boolean;
        validationNeeded: boolean;
        validationRevision: number;
    } {
        const ignored = {
            changed: false,
            validationNeeded: false,
            validationRevision: 0,
        };
        const now = this.nowSeconds();
        const observedAt = payload.observedAt ?? now;
        const admitted = admitsOrderObservation(
            payload.validUntil,
            observedAt,
            now,
        );
        // A rejected creation can still reveal immutable expiry for its marker.
        // This does not admit the order or restart its observation clock.
        if (!admitted && knownOrderExpiry(payload.validUntil) === null)
            return ignored;
        if (
            db
                .prepare<
                    [number, number]
                >("SELECT 1 FROM collections WHERE chain_id=? AND collection_id=?")
                .get(payload.chainId, payload.collectionId) === undefined
        )
            return ignored;
        const retired = this.retirements.find(payload.chainId, payload.orderId);
        if (
            retired &&
            retired.expiresAt > now &&
            (isTerminalRetirement(retired.reason) ||
                observedAt <= retired.retiredAt ||
                !admitted)
        ) {
            // Learning the order's actual deadline replaces the fallback, even
            // when it is shorter. It never resurrects the rejected order.
            this.retirements.record(
                {
                    ...retired,
                    chainId: payload.chainId,
                    collectionId: payload.collectionId,
                    orderId: payload.orderId,
                    validUntil: payload.validUntil ?? null,
                },
                now,
            );
            return ignored;
        }
        const existingRow = this.selectOrderById.get({
            chainId: payload.chainId,
            orderId: payload.orderId,
        }) as OrderRow | undefined;
        if (existingRow && existingRow.collection_id !== payload.collectionId)
            return ignored;
        if (
            existingRow &&
            (existingRow.fillability_status === ORDER_STATUS.Filled ||
                existingRow.fillability_status === ORDER_STATUS.Cancelled ||
                existingRow.source_status === ORDER_SOURCE_STATUS.Filled ||
                existingRow.source_status === ORDER_SOURCE_STATUS.Cancelled)
        )
            return {
                ...ignored,
                changed:
                    this.rememberOrderExpiry(existingRow, payload.validUntil) >
                    0,
            };
        if (!admitted) return ignored;
        if (existingRow && observedAt < existingRow.observed_at) {
            // Discard the older input, not pending validation of the stored
            // revision: another queue may have advanced source freshness after
            // its upsert committed but before validation publication retried.
            return {
                changed: false,
                validationNeeded:
                    existingRow.source_status === ORDER_SOURCE_STATUS.Active &&
                    (existingRow.valid_until === null ||
                        existingRow.valid_until > now) &&
                    existingRow.validated_at === 0,
                validationRevision: existingRow.state_revision,
            };
        }
        const maker = payload.maker.toLowerCase();
        const taker = payload.taker?.toLowerCase() ?? null;
        const contract = payload.contract.toLowerCase();
        const currency = payload.currency?.toLowerCase() ?? null;
        const sourceScopeKind =
            payload.sourceScopeKind ?? ORDER_SOURCE_SCOPE_KIND.Token;
        const rawSourceKind =
            payload.rawSourceKind ?? ORDER_SEAPORT_DATA_SOURCE_KIND.Stream;
        const existingOrder = existingRow ? mapOrderRow(existingRow) : null;
        const mergedSeaportData = mergeSeaportData(
            existingOrder?.seaportData ?? null,
            existingOrder?.seaportDataSourceKind ?? null,
            payload.seaportData ?? null,
            rawSourceKind,
        );
        const seaportDataSourceKind = resolveSeaportDataSourceKind(
            existingOrder?.seaportDataSourceKind ?? null,
            payload.seaportData ?? null,
            rawSourceKind,
        );
        const rawPayload =
            this.debugPayloads.persistRawDebugPayloads && payload.rawPayload
                ? JSON.stringify(payload.rawPayload)
                : null;
        const rawStreamData =
            rawSourceKind === ORDER_SEAPORT_DATA_SOURCE_KIND.Stream
                ? rawPayload
                : null;
        const rawRestData =
            rawSourceKind === ORDER_SEAPORT_DATA_SOURCE_KIND.Rest
                ? rawPayload
                : null;
        const sourceSchemaJson = payload.sourceSchema
            ? JSON.stringify(payload.sourceSchema)
            : null;
        const seaportDataJson = mergedSeaportData
            ? JSON.stringify(mergedSeaportData)
            : null;
        const result = this.upsertOrder.run({
            id: payload.orderId,
            chainId: payload.chainId,
            collectionId: payload.collectionId,
            kind: payload.kind,
            side: payload.side,
            source: payload.source,
            maker,
            taker,
            contract,
            tokenId: payload.tokenId ?? null,
            sourceScopeKind,
            sourceCriteriaRoot: payload.sourceCriteriaRoot ?? null,
            sourceEncodedTokenIds: payload.sourceEncodedTokenIds ?? null,
            sourceSchemaJson,
            localTokenSetStatus:
                payload.localTokenSetStatus ??
                defaultLocalTokenSetStatus(sourceScopeKind),
            tokenSetId: payload.tokenSetId ?? null,
            tokenSetSchemaHash: payload.tokenSetSchemaHash ?? null,
            quantity: payload.quantity ?? "1",
            price: payload.price ?? null,
            currency,
            validFrom: payload.validFrom ?? null,
            validUntil: payload.validUntil ?? null,
            fillabilityStatus: ORDER_STATUS.Fillable,
            sourceStatus: payload.sourceStatus ?? ORDER_SOURCE_STATUS.Active,
            seaportDataJson,
            seaportDataSourceKind,
            rawRestData,
            rawStreamData,
            observedAt,
            protocolAddress:
                mergedSeaportData?.protocolAddress?.toLowerCase() ?? null,
            expectedRevision: existingRow?.state_revision ?? 0,
        });
        if (
            !result.changes &&
            existingRow &&
            observedAt - existingRow.observed_at >=
                STORAGE_POLICY.orderRevalidationSeconds
        ) {
            // Freshness is useful, but not worth rewriting the payload per event.
            db.prepare<[number, number, string]>(
                "UPDATE orders SET observed_at=? WHERE chain_id=? AND id=?",
            ).run(observedAt, payload.chainId, payload.orderId);
        }
        if (retired) this.retirements.forget(payload.chainId, payload.orderId);
        const row = result.changes
            ? (this.selectOrderById.get({
                  chainId: payload.chainId,
                  orderId: payload.orderId,
              }) as OrderRow)
            : existingRow;
        return {
            changed: result.changes > 0,
            validationNeeded: !!row && row.validated_at === 0,
            validationRevision: row?.state_revision ?? 0,
        };
    }

    private selectMakerUpdateCandidates(
        payload: OrderUpdateByMakerPayload,
        afterId = "",
        boundary: MakerPassBoundary = {
            upperOrderId: "\uffff",
            upperRowId: Number.MAX_SAFE_INTEGER,
        },
        limit: number = STORAGE_POLICY.maintenanceBatchRows,
    ): OrderRow[] {
        const maker = payload.maker.toLowerCase();
        if (payload.scope === MAKER_TRIGGER_SCOPE.Token) {
            return this.selectMakerSellOrdersForToken.all({
                chainId: payload.chainId,
                collectionId: payload.collectionId,
                maker,
                tokenId: payload.tokenId,
                ...activeRevalidatableOrderParams(),
                nowSeconds: this.nowSeconds(),
                afterId,
                ...boundary,
                batchLimit: limit,
            }) as OrderRow[];
        }
        if (payload.scope === MAKER_TRIGGER_SCOPE.Collection) {
            return this.selectMakerSellOrdersForCollection.all({
                chainId: payload.chainId,
                collectionId: payload.collectionId,
                maker,
                ...activeRevalidatableOrderParams(),
                nowSeconds: this.nowSeconds(),
                afterId,
                ...boundary,
                batchLimit: limit,
            }) as OrderRow[];
        }

        switch (payload.reason) {
            case GLOBAL_MAKER_TRIGGER_REASON.Erc20Balance:
            case GLOBAL_MAKER_TRIGGER_REASON.ApprovalChange:
                return this.selectMakerWethBuyOrders.all({
                    chainId: payload.chainId,
                    maker,
                    currency: this.wethAddress,
                    ...activeRevalidatableOrderParams(),
                    nowSeconds: this.nowSeconds(),
                    afterId,
                    ...boundary,
                    batchLimit: limit,
                }) as OrderRow[];
            case GLOBAL_MAKER_TRIGGER_REASON.OrderCounter:
                return this.selectMakerSeaportOrders.all({
                    chainId: payload.chainId,
                    maker,
                    ...activeRevalidatableOrderParams(),
                    nowSeconds: this.nowSeconds(),
                    afterId,
                    ...boundary,
                    batchLimit: limit,
                }) as OrderRow[];
        }
    }

    validationCandidate(request: OrderValidationRequest) {
        const row = this.selectOrderById.get({
            chainId: request.chainId,
            orderId: request.orderId,
        }) as OrderRow | undefined;
        if (!row) return null;
        const order = mapOrderRow(row);
        if (
            !needsCurrentOrderValidation(order, this.nowSeconds()) ||
            !this.canMutateCurrentStateForCollection(
                row.chain_id,
                row.collection_id,
                request.minimumBlock,
            )
        )
            return null;
        return { order, revision: row.state_revision };
    }

    applyDemandValidation(
        claim: ClaimedOrderValidation,
        result: Awaited<ReturnType<OrderValidator>>,
    ): number | null {
        const current = this.validationCandidate({
            ...claim.demand,
            minimumBlock: claim.demand.anchorIndependent
                ? null
                : claim.demand.minimumBlock,
        });
        if (!current || current.revision !== claim.candidate.revision)
            return null;
        const row = this.selectOrderById.get({
            chainId: claim.demand.chainId,
            orderId: claim.demand.orderId,
        }) as OrderRow;
        this.applyValidation(row, result.status);
        const updated = this.selectOrderById.get({
            chainId: claim.demand.chainId,
            orderId: claim.demand.orderId,
        }) as OrderRow;
        return updated.state_revision;
    }

    captureMakerPass(): MakerPassBoundary {
        const row = db
            .prepare(
                "SELECT COALESCE((SELECT MAX(id) FROM orders), '') AS upperOrderId, COALESCE((SELECT MAX(rowid) FROM orders), 0) AS upperRowId",
            )
            .get() as MakerPassBoundary;
        return row;
    }

    selectMakerCandidates(
        payload: OrderUpdateByMakerPayload,
        afterId: string,
        boundary: MakerPassBoundary,
        limit: number,
    ): MakerValidationCandidate[] {
        return this.selectMakerUpdateCandidates(
            payload,
            afterId,
            boundary,
            limit,
        ).map((row) => ({
            order: mapOrderRow(row),
            revision: row.state_revision,
            currentAtTrigger: this.canMutateCurrentStateForCollection(
                payload.chainId,
                row.collection_id,
                payload.blockNumber,
            ),
        }));
    }

    applyMakerResolution(
        payload: OrderUpdateByMakerPayload,
        resolution: MakerValidationResolution,
    ): number | null {
        const row = this.selectOrderById.get({
            chainId: payload.chainId,
            orderId: resolution.candidate.order.id,
        }) as OrderRow | undefined;
        if (
            !row ||
            row.source_status !== ORDER_SOURCE_STATUS.Active ||
            (row.valid_until !== null &&
                row.valid_until <= this.nowSeconds()) ||
            !Object.values(ORDER_REVALIDATABLE_FILLABILITY_STATUS).some(
                (status) => status === row.fillability_status,
            ) ||
            !this.canMutateCurrentStateForCollection(
                payload.chainId,
                row.collection_id,
                payload.blockNumber,
            )
        )
            return null;
        // Do not advance past a still-actionable revision we did not validate. The
        // outer checkpoint transaction rolls back and retry rereads this candidate.
        if (
            row.state_revision !== resolution.candidate.revision ||
            !resolution.validation
        ) {
            throw new MakerRevalidationConflict(
                "Maker validation revision changed",
            );
        }
        this.applyValidation(row, resolution.validation.status);
        return (
            this.selectOrderById.get({
                chainId: payload.chainId,
                orderId: row.id,
            }) as OrderRow
        ).state_revision;
    }

    private filterCurrentStateRows(
        chainId: number,
        rows: OrderRow[],
        blockNumber: number | null | undefined,
    ): OrderRow[] {
        const anchorByCollectionId = new Map<number, number | null>();
        return rows.filter((row) =>
            this.canMutateCurrentStateForCollection(
                chainId,
                row.collection_id,
                blockNumber,
                anchorByCollectionId,
            ),
        );
    }

    private canMutateCurrentStateForCollection(
        chainId: number,
        collectionId: number,
        blockNumber: number | null | undefined,
        anchorByCollectionId?: Map<number, number | null>,
    ): boolean {
        if (blockNumber === null || blockNumber === undefined) {
            return true;
        }

        const cachedAnchor = anchorByCollectionId?.get(collectionId);
        if (cachedAnchor !== undefined) {
            return CollectionRecord.canProjectCurrentStateAtBlock(
                cachedAnchor,
                blockNumber,
            );
        }

        const row = this.selectCollectionAnchor.get(chainId, collectionId) as
            | CollectionAnchorRow
            | undefined;
        const anchorBlock = row?.bootstrap_anchor_block ?? null;
        anchorByCollectionId?.set(collectionId, anchorBlock);
        return CollectionRecord.canProjectCurrentStateAtBlock(
            anchorBlock,
            blockNumber,
        );
    }

    private async revalidateSeaportOrder(
        row: OrderRow,
    ): Promise<{ status: OrderStatus; reason: string }> {
        return this.validateOrder(mapOrderRow(row));
    }

    private async revalidateSeaportOrderWithReporting(
        row: OrderRow,
        context: OrderUpdateByMakerLogContext,
        orderPosition: number,
        orderCount: number,
        jobStartedAt: number,
        validate: OrderValidator = this.validateOrder,
    ): Promise<TimedOrderValidation> {
        const startedAt = Date.now();
        const slowTimer = setInterval(() => {
            logger.warn(
                ORDER_UPDATE_BY_MAKER_LOG_MESSAGE.ValidationStillRunning,
                {
                    ...context,
                    orderId: row.id,
                    orderPosition,
                    orderCount,
                    orderElapsedMs: Date.now() - startedAt,
                    jobElapsedMs: Date.now() - jobStartedAt,
                    collectionId: row.collection_id,
                    side: row.side,
                    sourceStatus: row.source_status,
                    fillabilityStatus: row.fillability_status,
                },
            );
        }, ORDER_UPDATE_BY_MAKER_REPORTING_LIMIT.SlowValidationLogIntervalMs);
        unrefTimer(slowTimer);

        try {
            const validation = await validate(mapOrderRow(row));
            return {
                ...validation,
                durationMs: Date.now() - startedAt,
            };
        } finally {
            clearInterval(slowTimer);
        }
    }
}

function mapOrderRow(row: OrderRow): OrderRecord {
    return {
        id: row.id,
        executionHash: row.execution_hash,
        chainId: row.chain_id,
        collectionId: row.collection_id,
        kind: row.kind,
        side: row.side,
        source: row.source,
        maker: row.maker,
        taker: row.taker,
        contract: row.contract,
        tokenId: row.token_id,
        sourceScopeKind: row.source_scope_kind as OrderSourceScopeKind,
        sourceCriteriaRoot: row.source_criteria_root,
        sourceEncodedTokenIds: row.source_encoded_token_ids,
        sourceSchemaJson: row.source_schema_json,
        localTokenSetStatus:
            row.local_token_set_status as OrderLocalTokenSetStatus,
        tokenSetId: row.token_set_id,
        tokenSetSchemaHash: row.token_set_schema_hash,
        quantity: row.quantity,
        price: row.price,
        currency: row.currency,
        validFrom: row.valid_from,
        validUntil: row.valid_until,
        fillabilityStatus:
            row.fillability_status as OrderRecord["fillabilityStatus"],
        sourceStatus: row.source_status as OrderRecord["sourceStatus"],
        seaportData: parseSeaportDataJson(row.seaport_data_json),
        seaportDataSourceKind:
            row.seaport_data_source_kind as OrderSeaportDataSourceKind | null,
        blockNumber: row.block_number,
        txHash: row.tx_hash,
        logIndex: row.log_index,
    };
}

function parseSeaportDataJson(value: string | null): SeaportOrderData | null {
    if (!value) return null;
    return JSON.parse(value) as SeaportOrderData;
}

function activeRevalidatableOrderParams(): Omit<
    ActiveRevalidatableOrderParams,
    "nowSeconds" | "afterId" | "batchLimit" | "upperOrderId" | "upperRowId"
> {
    return {
        sourceStatus: ORDER_SOURCE_STATUS.Active,
        fillableStatus: ORDER_REVALIDATABLE_FILLABILITY_STATUS.Fillable,
        noBalanceStatus: ORDER_REVALIDATABLE_FILLABILITY_STATUS.NoBalance,
        noApprovalStatus: ORDER_REVALIDATABLE_FILLABILITY_STATUS.NoApproval,
    };
}

function buildOrderUpdateByMakerLogContext(
    payload: OrderUpdateByMakerPayload,
    context?: OrderUpdateByMakerRuntimeContext,
): OrderUpdateByMakerLogContext {
    return {
        component: ORDER_UPDATE_BY_MAKER_LOG_CONTEXT.Component,
        action: ORDER_UPDATE_BY_MAKER_LOG_CONTEXT.Action,
        chainId: payload.chainId,
        scope: payload.scope,
        maker: payload.maker.toLowerCase(),
        reason: payload.reason,
        blockNumber: payload.blockNumber ?? null,
        blockHash: payload.blockHash ?? null,
        txHash: payload.txHash ?? null,
        logIndex: payload.logIndex ?? null,
        collectionId:
            payload.scope !== MAKER_TRIGGER_SCOPE.Global
                ? payload.collectionId
                : null,
        tokenId:
            payload.scope === MAKER_TRIGGER_SCOPE.Token
                ? payload.tokenId
                : null,
        jobId: context?.jobId ?? null,
        attempt: context?.attempt ?? null,
        scheduledAt: context?.scheduledAt ?? null,
        traceId: context?.traceId ?? null,
        consumerName: context?.consumerName ?? null,
    };
}

function profileOrderRows(
    rows: OrderRow[],
    nowSeconds: number,
): OrderRowsProfile {
    const profile: OrderRowsProfile = {
        count: rows.length,
        sourceStatuses: {},
        fillabilityStatuses: {},
        sides: {},
        collections: {},
        validity: {},
    };
    for (const row of rows) {
        incrementCount(profile.sourceStatuses, row.source_status);
        incrementCount(profile.fillabilityStatuses, row.fillability_status);
        incrementCount(
            profile.sides,
            row.side ?? ORDER_UPDATE_BY_MAKER_REPORTING_BUCKET.Unknown,
        );
        incrementCount(profile.collections, String(row.collection_id));
        incrementCount(
            profile.validity,
            resolveOrderValidityState(
                {
                    validFrom: row.valid_from,
                    validUntil: row.valid_until,
                },
                nowSeconds,
            ),
        );
    }
    return profile;
}

function createValidationSummary(): ValidationSummary {
    return { statuses: {}, reasons: {}, slowest: [] };
}

function recordValidation(
    summary: ValidationSummary,
    row: OrderRow,
    validation: TimedOrderValidation,
): void {
    incrementCount(summary.statuses, validation.status);
    incrementCount(summary.reasons, validation.reason);
    summary.slowest.push({
        orderId: row.id,
        collectionId: row.collection_id,
        side: row.side,
        sourceStatus: row.source_status,
        fillabilityStatus: row.fillability_status,
        durationMs: validation.durationMs,
        status: validation.status,
        reason: validation.reason,
    });
    summary.slowest.sort((left, right) => right.durationMs - left.durationMs);
    if (
        summary.slowest.length >
        ORDER_UPDATE_BY_MAKER_REPORTING_LIMIT.SlowSampleLimit
    ) {
        summary.slowest.length =
            ORDER_UPDATE_BY_MAKER_REPORTING_LIMIT.SlowSampleLimit;
    }
}

function incrementCount<Key extends string>(
    counts: Partial<Record<Key, number>>,
    key: Key,
): void {
    counts[key] = (counts[key] ?? 0) + 1;
}

function unrefTimer(timer: ReturnType<typeof setInterval>): void {
    if (typeof timer !== "object" || timer === null || !("unref" in timer)) {
        return;
    }
    const maybeTimer = timer as { unref?: () => void };
    maybeTimer.unref?.();
}

function hasSeaportData(order: OrderRecord): boolean {
    return Boolean(order.seaportData);
}

function mergeSeaportData(
    existing: SeaportOrderData | null,
    existingSourceKind: OrderSeaportDataSourceKind | null,
    incoming: SeaportOrderData | null,
    incomingSourceKind: OrderSeaportDataSourceKind,
): SeaportOrderData | null {
    if (!incoming) {
        return existing;
    }

    if (
        incomingSourceKind === ORDER_SEAPORT_DATA_SOURCE_KIND.Rest &&
        existing &&
        existingSourceKind === ORDER_SEAPORT_DATA_SOURCE_KIND.Stream &&
        !incoming.signature &&
        existing.signature
    ) {
        return {
            ...incoming,
            signature: existing.signature,
        };
    }

    return incoming;
}

function resolveSeaportDataSourceKind(
    existing: OrderSeaportDataSourceKind | null,
    incoming: SeaportOrderData | null,
    incomingSourceKind: OrderSeaportDataSourceKind,
): OrderSeaportDataSourceKind | null {
    if (!incoming) {
        return existing;
    }

    if (incomingSourceKind === ORDER_SEAPORT_DATA_SOURCE_KIND.Stream) {
        return ORDER_SEAPORT_DATA_SOURCE_KIND.Stream;
    }

    if (existing === ORDER_SEAPORT_DATA_SOURCE_KIND.Stream) {
        return ORDER_SEAPORT_DATA_SOURCE_KIND.Stream;
    }

    return ORDER_SEAPORT_DATA_SOURCE_KIND.Rest;
}

function statusFromReason(
    reason: OrderUpdateByIdPayload["reason"],
): OrderStatus | null {
    switch (reason) {
        case ORDER_UPDATE_REASON.Fill:
            return ORDER_STATUS.Filled;
        case ORDER_UPDATE_REASON.Cancel:
            return ORDER_STATUS.Cancelled;
        case ORDER_UPDATE_REASON.Validation:
            return ORDER_STATUS.Fillable;
        default:
            return null;
    }
}

function defaultLocalTokenSetStatus(
    sourceScopeKind: OrderSourceScopeKind,
): OrderLocalTokenSetStatus {
    if (sourceScopeKind === ORDER_SOURCE_SCOPE_KIND.Token) {
        return ORDER_LOCAL_TOKEN_SET_STATUS.None;
    }

    return ORDER_LOCAL_TOKEN_SET_STATUS.Unresolved;
}

function protocolRetirementId(exchange: string, hash: string) {
    return `seaport:${exchange}:${hash}`;
}
