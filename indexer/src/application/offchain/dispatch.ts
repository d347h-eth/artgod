import { logger } from "@artgod/shared/utils";
import { getOpenSeaEventIdentifiers } from "@artgod/shared/opensea/payload";
import {
    getOpenSeaSaleDiagnosticContext,
    OPENSEA_SALE_LOG,
} from "./opensea-sale-diagnostics.js";
import {
    admitsListingObservation,
    retainsOffchainActivity,
} from "@artgod/shared/market-data/storage-policy";
import {
    normalizeOffchainActivity,
    normalizeOffchainMetadataRefresh,
    normalizeOffchainOrder,
    normalizeOffchainOrderUpdateById,
    normalizeOffchainOrderUpdateByMaker,
} from "./normalize.js";
import {
    ACTIVITY_JOB_KIND,
    type ActivityUpsertPayload,
} from "../../domain/activity-jobs.js";
import { DOMAIN_JOB_KIND } from "../../domain/domain-jobs.js";
import {
    MAKER_TRIGGER_SCOPE,
    ORDER_JOB_KIND,
    type OrderUpdateByIdPayload,
    type OrderUpdateByMakerPayload,
    type OrderUpsertPayload,
} from "../../domain/order-jobs.js";
import type { OffchainOrderRawPayload } from "../../domain/offchain-jobs.js";
import { offchainObservationSeconds } from "../../domain/offchain-jobs.js";
import { admitsOrderObservation } from "../../domain/order-retention.js";
import type { JobEnvelope } from "../../domain/jobs.js";
import { QUEUE_NAMES } from "../../domain/queues.js";
import { orderUpdateQueue } from "../../domain/order-processing.js";
import type { QueuePort } from "../../ports/queue.js";
import type { TokenSetRegistryPort } from "../../ports/token-sets.js";
import type { MetadataRefreshPayload } from "../../domain/domain-jobs.js";
import {
    ORDER_LOCAL_TOKEN_SET_STATUS,
    ORDER_SOURCE_SCOPE_KIND,
} from "../../domain/orders.js";

export type DispatchOffchainPayloadResult = {
    handled: boolean;
    upsertedOrderId: string | null;
};

export async function dispatchOffchainPayload(
    queue: QueuePort,
    tokenSets: TokenSetRegistryPort,
    payload: OffchainOrderRawPayload,
    wethAddress?: string,
): Promise<DispatchOffchainPayloadResult> {
    let handled = false;
    let upsertedOrderId: string | null = null;
    const activity = buildOffchainActivityJob(payload);
    if (activity) {
        await queue.publish(activity.queue, activity);
        handled = true;
    }
    const order = normalizeOrderUpsert(
        tokenSets,
        payload,
        Date.now(),
        wethAddress,
    );
    if (order) {
        const upsertJob: JobEnvelope<OrderUpsertPayload> = {
            jobId: `orders:upsert:${order.chainId}:${order.orderId}:${payload.receivedAt}`,
            kind: ORDER_JOB_KIND.Upsert,
            queue: QUEUE_NAMES.OrdersUpsert,
            payload: order,
            attempt: 0,
            scheduledAt: Date.now(),
            chainId: order.chainId,
            collectionId: order.collectionId,
        };
        await queue.publish(QUEUE_NAMES.OrdersUpsert, upsertJob);
        handled = true;
        upsertedOrderId = order.orderId;
    }

    const updateById = normalizeOffchainOrderUpdateById(payload);
    if (updateById) {
        const updateJob: JobEnvelope<OrderUpdateByIdPayload> = {
            jobId: `orders:update:id:offchain:${updateById.chainId}:${updateById.orderId}:${payload.receivedAt}:${updateById.sourceStatus}`,
            kind: ORDER_JOB_KIND.UpdateById,
            queue: orderUpdateQueue(updateById),
            payload: {
                chainId: updateById.chainId,
                collectionId: payload.collectionId,
                observedAt: offchainObservationSeconds(payload),
                validUntil: updateById.validUntil,
                orderId: updateById.orderId,
                reason: updateById.reason,
                sourceStatus: updateById.sourceStatus,
            },
            attempt: 0,
            scheduledAt: Date.now(),
            chainId: updateById.chainId,
            collectionId: payload.collectionId,
            traceId: payload.source ?? payload.receivedAt.toString(),
        };
        await queue.publish(updateJob.queue, updateJob);
        handled = true;
    }

    const makerJob = buildOffchainMakerUpdateJob(payload);
    if (makerJob) {
        await queue.publish(makerJob.queue, makerJob);
        handled = true;
        if (!updateById) {
            const sale = getOpenSeaSaleDiagnosticContext(payload);
            if (sale) {
                logger.warn(OPENSEA_SALE_LOG.RevalidationQueued, {
                    component: OPENSEA_SALE_LOG.Component,
                    action: OPENSEA_SALE_LOG.Action,
                    ...sale,
                });
            }
        }
    }

    const metadataRefresh = normalizeOffchainMetadataRefresh(payload);
    if (metadataRefresh) {
        const refreshJob: JobEnvelope<MetadataRefreshPayload> = {
            jobId: `metadata:refresh:offchain:${metadataRefresh.chainId}:${payload.collectionId}:${metadataRefresh.tokenId}:${payload.receivedAt}`,
            kind: DOMAIN_JOB_KIND.MetadataRefresh,
            queue: QUEUE_NAMES.MetadataRefresh,
            payload: {
                chainId: metadataRefresh.chainId,
                collectionId: payload.collectionId,
                tokenId: metadataRefresh.tokenId,
                metadataUrl: metadataRefresh.metadataUrl,
                reason: metadataRefresh.reason,
                source: metadataRefresh.source,
            },
            attempt: 0,
            scheduledAt: Date.now(),
            chainId: metadataRefresh.chainId,
            collectionId: payload.collectionId,
            traceId: payload.source ?? payload.receivedAt.toString(),
        };
        await queue.publish(QUEUE_NAMES.MetadataRefresh, refreshJob);
        handled = true;
    }

    return {
        handled,
        upsertedOrderId,
    };
}

export function normalizeOrderUpsert(
    tokenSets: TokenSetRegistryPort,
    payload: OffchainOrderRawPayload,
    now = Date.now(),
    wethAddress?: string,
): OrderUpsertPayload | null {
    const normalized = normalizeOffchainOrder(payload, wethAddress);
    const observedAt =
        normalized?.rawSourceKind === "rest"
            ? Math.floor(payload.receivedAt / 1000)
            : offchainObservationSeconds(payload);
    if (
        normalized &&
        admitsOrderObservation(
            normalized.validUntil,
            observedAt,
            Math.floor(now / 1000),
        )
    ) {
        let tokenSetId: string | null = null;
        let tokenSetSchemaHash: string | null = null;
        let localTokenSetStatus =
            normalized.localTokenSetStatus ?? ORDER_LOCAL_TOKEN_SET_STATUS.None;

        if (normalized.sourceSchema) {
            const resolved = tokenSets.ensureTokenSet({
                chainId: normalized.chainId,
                collectionId: payload.collectionId,
                schema: normalized.sourceSchema,
            });
            if (!resolved) {
                localTokenSetStatus = ORDER_LOCAL_TOKEN_SET_STATUS.Unresolved;
                logger.warn("Offchain token set unresolved", {
                    component: "OffchainDispatch",
                    action: "dispatch",
                    source: normalized.source,
                    orderId: normalized.orderId,
                    chainId: normalized.chainId,
                    collectionId: payload.collectionId,
                    sourceScopeKind: normalized.sourceScopeKind,
                });
            } else if (
                normalized.sourceScopeKind ===
                    ORDER_SOURCE_SCOPE_KIND.Attribute &&
                normalized.sourceCriteriaRoot &&
                normalized.sourceCriteriaRoot.toLowerCase() !==
                    resolved.merkleRoot.toLowerCase()
            ) {
                localTokenSetStatus = ORDER_LOCAL_TOKEN_SET_STATUS.Mismatch;
                logger.warn("Offchain token set criteria mismatch", {
                    component: "OffchainDispatch",
                    action: "dispatch",
                    source: normalized.source,
                    orderId: normalized.orderId,
                    chainId: normalized.chainId,
                    collectionId: payload.collectionId,
                    sourceScopeKind: normalized.sourceScopeKind,
                    expected: normalized.sourceCriteriaRoot,
                    resolved: resolved.merkleRoot,
                });
            } else {
                localTokenSetStatus = ORDER_LOCAL_TOKEN_SET_STATUS.Resolved;
                tokenSetId = resolved.tokenSetId;
                tokenSetSchemaHash = resolved.schemaHash;
            }
        }

        return {
            observedAt,
            chainId: normalized.chainId,
            collectionId: payload.collectionId,
            orderId: normalized.orderId,
            kind: normalized.kind,
            side: normalized.side,
            maker: normalized.maker,
            taker: normalized.taker ?? null,
            contract: normalized.contract,
            tokenId: normalized.tokenId ?? null,
            sourceScopeKind: normalized.sourceScopeKind,
            sourceCriteriaRoot: normalized.sourceCriteriaRoot ?? null,
            sourceEncodedTokenIds: normalized.sourceEncodedTokenIds ?? null,
            sourceSchema: normalized.sourceSchema ?? null,
            localTokenSetStatus,
            tokenSetId,
            tokenSetSchemaHash,
            quantity: normalized.quantity ?? "1",
            price: normalized.price ?? null,
            currency: normalized.currency ?? null,
            validFrom: normalized.validFrom ?? null,
            validUntil: normalized.validUntil ?? null,
            seaportData: normalized.seaportData ?? null,
            source: normalized.source,
            sourceStatus: "active",
            rawSourceKind: normalized.rawSourceKind,
            rawPayload: normalized.rawPayload,
            validateAfterUpsert: true,
        };
    }
    return null;
}

export function buildOffchainActivityJob(
    payload: OffchainOrderRawPayload,
): JobEnvelope<ActivityUpsertPayload> | null {
    // Cancellation history no longer needs to read an existing canonical payload for enrichment.
    const activity = normalizeOffchainActivity(payload, null);
    if (
        activity &&
        retainsOffchainActivity(activity.kind) &&
        activity.orderId &&
        admitsListingObservation(
            activity.occurredAt,
            Math.floor(Date.now() / 1000),
        )
    ) {
        return {
            jobId: `activities:upsert:${activity.chainId}:${activity.sourceName}:${payload.dedupeKey}`,
            kind: ACTIVITY_JOB_KIND.Upsert,
            queue: QUEUE_NAMES.ActivityUpsert,
            payload: activity,
            attempt: 0,
            scheduledAt: Date.now(),
            chainId: activity.chainId,
            collectionId: activity.collectionId,
            traceId: payload.source ?? payload.receivedAt.toString(),
        };
    }
    return null;
}

// Older inline deliveries keep their receipt-time job ID. Newly captured stream
// sales use their event key so repeated observations share one outgoing job.
export function buildOffchainMakerUpdateJob(
    payload: OffchainOrderRawPayload,
    sourceEventKey?: string,
): JobEnvelope<OrderUpdateByMakerPayload> | null {
    const updateByMaker = normalizeOffchainOrderUpdateByMaker(payload);
    if (updateByMaker) {
        const collectionId = payload.collectionId;
        // The raw stream key for a hashed sale has second precision. Separate
        // real transactions for that order while coalescing a repeated delivery.
        const tx = sourceEventKey
            ? getOpenSeaEventIdentifiers(payload.payload).transactionHash
            : null;
        const identity =
            tx && payload.orderId
                ? `${payload.orderId}:${tx}`
                : (sourceEventKey ?? payload.receivedAt);
        return {
            jobId: `orders:update:maker:offchain:${updateByMaker.chainId}:${updateByMaker.maker}:${collectionId}:${updateByMaker.tokenId}:${identity}`,
            kind: ORDER_JOB_KIND.UpdateByMaker,
            queue: QUEUE_NAMES.OrdersUpdateByToken,
            payload: {
                chainId: updateByMaker.chainId,
                scope: MAKER_TRIGGER_SCOPE.Token,
                maker: updateByMaker.maker,
                collectionId,
                contract: updateByMaker.contract,
                tokenId: updateByMaker.tokenId,
                reason: updateByMaker.reason,
            },
            attempt: 0,
            scheduledAt: Date.now(),
            chainId: updateByMaker.chainId,
            collectionId: payload.collectionId,
            traceId: payload.source ?? payload.receivedAt.toString(),
        };
    }
    return null;
}
