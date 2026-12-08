import { FILL_KIND } from "@artgod/shared/market-data/fills";
import type { CollectionRecord } from "../domain/collections.js";
import type { JobEnvelope } from "../domain/jobs.js";
import type { CollectionMakerTrigger, OnChainData } from "../domain/onchain.js";
import {
    MAKER_TRIGGER_SCOPE,
    ORDER_JOB_KIND,
    ORDER_UPDATE_REASON,
    type OrderUpdateByIdPayload,
    type OrderUpdateByMakerPayload,
} from "../domain/order-jobs.js";
import { QUEUE_NAMES } from "../domain/queues.js";
import { orderUpdateQueue } from "../domain/order-processing.js";
import type { BackfillOrderMaintenancePolicy } from "../domain/sync-jobs.js";
import {
    eventSyncFollowUp,
    type SyncFollowUp,
} from "../domain/sync-follow-ups.js";
import { allowsGlobalMakerRevalidation } from "./backfill-order-maintenance.js";

// Order update jobs are triggered by fills/cancels/on-chain orders or maker state changes.
export function buildOrderUpdateFollowUps(
    chainId: number,
    collections: CollectionRecord[],
    data: OnChainData,
    orderMaintenancePolicy: BackfillOrderMaintenancePolicy,
): SyncFollowUp[] {
    const followUps: SyncFollowUp[] = [];
    for (const makerTrigger of data.collectionScoped.makerTriggers) {
        const maker = makerTrigger.maker.toLowerCase();
        const job = isTokenScopedMakerTrigger(makerTrigger)
            ? buildTokenScopedMakerJob(chainId, maker, makerTrigger)
            : buildCollectionScopedMakerJob(chainId, maker, makerTrigger);
        followUps.push(eventSyncFollowUp(job, makerTrigger));
    }

    if (allowsGlobalMakerRevalidation(orderMaintenancePolicy)) {
        for (const makerTrigger of data.global.makerTriggers) {
            if (
                !canAnyCollectionProjectCurrentStateAt(
                    collections,
                    makerTrigger.blockNumber,
                )
            ) {
                continue;
            }
            const maker = makerTrigger.maker.toLowerCase();
            const job: JobEnvelope<OrderUpdateByMakerPayload> = {
                jobId: `orders:update:maker:${chainId}:${maker}:global:${makerTrigger.reason}:${makerTrigger.blockNumber}:${makerTrigger.logIndex}`,
                kind: ORDER_JOB_KIND.UpdateByMaker,
                queue: QUEUE_NAMES.OrdersUpdateByMaker,
                payload: {
                    chainId,
                    scope: MAKER_TRIGGER_SCOPE.Global,
                    maker: makerTrigger.maker,
                    reason: makerTrigger.reason,
                    blockNumber: makerTrigger.blockNumber,
                    blockHash: makerTrigger.blockHash,
                    txHash: makerTrigger.txHash,
                    logIndex: makerTrigger.logIndex,
                },
                attempt: 0,
                scheduledAt: Date.now(),
                chainId,
            };
            followUps.push(eventSyncFollowUp(job, makerTrigger));
        }
    }

    for (const fill of data.collectionScoped.fillEvents) {
        if (!fill.orderId) continue;
        followUps.push(
            buildOrderUpdateById(
                chainId,
                fill.orderId,
                ORDER_UPDATE_REASON.Fill,
                fill.kind === FILL_KIND.Seaport
                    ? {
                          ...fill,
                          protocolAddress: fill.execution.protocolAddress,
                      }
                    : fill,
            ),
        );
    }

    for (const cancel of data.global.cancelEvents) {
        if (!cancel.orderId) continue;
        if (
            !canAnyCollectionProjectCurrentStateAt(
                collections,
                cancel.blockNumber,
            )
        ) {
            continue;
        }
        followUps.push(
            buildOrderUpdateById(
                chainId,
                cancel.orderId,
                ORDER_UPDATE_REASON.Cancel,
                cancel,
            ),
        );
    }

    for (const order of data.collectionScoped.orderInfos) {
        if (!order.orderId) continue;
        followUps.push(
            buildOrderUpdateById(
                chainId,
                order.orderId,
                ORDER_UPDATE_REASON.Validation,
                order,
            ),
        );
    }
    return followUps;
}

function buildTokenScopedMakerJob(
    chainId: number,
    maker: string,
    makerTrigger: Extract<CollectionMakerTrigger, { tokenId: string }>,
): JobEnvelope<OrderUpdateByMakerPayload> {
    return {
        jobId: `orders:update:maker:${chainId}:${maker}:${makerTrigger.collectionId}:${makerTrigger.tokenId}:${makerTrigger.blockNumber}:${makerTrigger.logIndex}`,
        kind: ORDER_JOB_KIND.UpdateByMaker,
        queue: QUEUE_NAMES.OrdersUpdateByToken,
        payload: {
            chainId,
            scope: MAKER_TRIGGER_SCOPE.Token,
            maker: makerTrigger.maker,
            collectionId: makerTrigger.collectionId,
            contract: makerTrigger.contract,
            tokenId: makerTrigger.tokenId,
            reason: makerTrigger.reason,
            blockNumber: makerTrigger.blockNumber,
            blockHash: makerTrigger.blockHash,
            txHash: makerTrigger.txHash,
            logIndex: makerTrigger.logIndex,
        },
        attempt: 0,
        scheduledAt: Date.now(),
        chainId,
        collectionId: makerTrigger.collectionId,
    };
}

function buildCollectionScopedMakerJob(
    chainId: number,
    maker: string,
    makerTrigger: Exclude<CollectionMakerTrigger, { tokenId: string }>,
): JobEnvelope<OrderUpdateByMakerPayload> {
    return {
        jobId: `orders:update:maker:${chainId}:${maker}:${makerTrigger.collectionId}:collection:${makerTrigger.reason}:${makerTrigger.blockNumber}:${makerTrigger.logIndex}`,
        kind: ORDER_JOB_KIND.UpdateByMaker,
        queue: QUEUE_NAMES.OrdersUpdateByMaker,
        payload: {
            chainId,
            scope: MAKER_TRIGGER_SCOPE.Collection,
            maker: makerTrigger.maker,
            collectionId: makerTrigger.collectionId,
            contract: makerTrigger.contract,
            reason: makerTrigger.reason,
            blockNumber: makerTrigger.blockNumber,
            blockHash: makerTrigger.blockHash,
            txHash: makerTrigger.txHash,
            logIndex: makerTrigger.logIndex,
        },
        attempt: 0,
        scheduledAt: Date.now(),
        chainId,
        collectionId: makerTrigger.collectionId,
    };
}

function isTokenScopedMakerTrigger(
    trigger: CollectionMakerTrigger,
): trigger is Extract<CollectionMakerTrigger, { tokenId: string }> {
    return "tokenId" in trigger;
}

// Coarse gate for global triggers.
export function canAnyCollectionProjectCurrentStateAt(
    collections: CollectionRecord[],
    blockNumber: number,
): boolean {
    return collections.some((collection) =>
        collection.canProjectCurrentStateAt(blockNumber),
    );
}

function buildOrderUpdateById(
    chainId: number,
    orderId: string,
    reason: string,
    attribution: {
        protocolAddress?: string;
        collectionId?: number;
        blockNumber: number;
        blockHash: string;
        txHash: string;
        logIndex: number;
    },
): SyncFollowUp {
    const job: JobEnvelope<OrderUpdateByIdPayload> = {
        jobId: `orders:update:id:${chainId}:${orderId}:${attribution.blockNumber}:${attribution.logIndex}`,
        kind: ORDER_JOB_KIND.UpdateById,
        queue: orderUpdateQueue({ chainId, orderId, reason }),
        payload: {
            chainId,
            orderId,
            reason,
            ...(attribution.protocolAddress
                ? {
                      protocolAddress:
                          attribution.protocolAddress.toLowerCase(),
                      collectionId: attribution.collectionId,
                  }
                : {}),
            blockNumber: attribution.blockNumber,
            blockHash: attribution.blockHash,
            txHash: attribution.txHash,
            logIndex: attribution.logIndex,
        },
        attempt: 0,
        scheduledAt: Date.now(),
        chainId,
    };
    return eventSyncFollowUp(job, attribution);
}
