import { isMarketDelivery } from "../../application/market-delivery-deadline.js";
import { createHash } from "node:crypto";
import { db } from "@artgod/shared/database";
import { SqliteQueueOutbox } from "./sqlite-queue-outbox.js";
import type { JobEnvelope } from "../../domain/jobs.js";
import type { QueueDeliveryOrigin } from "../../ports/queue.js";
import {
    DEAD_LETTER_ARCHIVE_KIND,
    type DeadLetterPayload,
} from "../../domain/dead-letter.js";

export type OriginalDelivery = {
    origin: QueueDeliveryOrigin;
    digest: string;
    read: () => Promise<Uint8Array>;
};
export async function retainFailure(
    report: JobEnvelope<DeadLetterPayload>,
    maxPayload: number,
    original: OriginalDelivery,
    parked?: () => void,
    forceArchive = false,
) {
    // All broker reads finish before the SQLite writer. A failed lookup/digest leaves the original unacknowledged.
    const oversized =
        forceArchive || Buffer.byteLength(JSON.stringify(report)) > maxPayload;
    const bytes = oversized ? await original.read() : null;
    if (
        bytes &&
        createHash("sha256").update(bytes).digest("hex") !== original.digest
    )
        throw new Error("Dead-letter original digest mismatch");
    db.writeTransaction(() => {
        const originalJob = report.payload.original;
        const inline = originalJob.payload as { collectionId?: unknown } | null;
        const collectionId =
            originalJob.collectionId ??
            (typeof inline?.collectionId === "number" &&
            Number.isSafeInteger(inline.collectionId)
                ? inline.collectionId
                : null);
        if (
            collectionId !== null &&
            !db.raw
                .prepare(
                    "SELECT 1 FROM collections WHERE collection_id=? AND chain_id=?",
                )
                .get(collectionId, report.chainId)
        )
            return;
        const outbox = new SqliteQueueOutbox();
        if (bytes) {
            db.raw
                .prepare(
                    `INSERT INTO queue_failure_archives(chain_id,stream_id,sequence,digest,original_bytes,failed_at,collection_id)
                VALUES(?,?,?,?,?,?,?) ON CONFLICT(stream_id,sequence) DO NOTHING`,
                )
                .run(
                    report.chainId,
                    original.origin.streamId,
                    original.origin.sequence,
                    original.digest,
                    Buffer.from(bytes),
                    report.payload.failedAt,
                    collectionId,
                );
            const archive = db.raw
                .prepare(
                    "SELECT archive_id,digest FROM queue_failure_archives WHERE stream_id=? AND sequence=?",
                )
                .get(original.origin.streamId, original.origin.sequence) as {
                archive_id: number;
                digest: string;
            };
            if (archive.digest !== original.digest)
                throw new Error("Dead-letter archive identity conflict");
            outbox.enqueueDisposable({
                ...report,
                kind: DEAD_LETTER_ARCHIVE_KIND,
                collectionId: collectionId ?? undefined,
                payload: {
                    archiveId: archive.archive_id,
                    digest: archive.digest,
                    error: report.payload.error.slice(0, 512),
                },
            });
        } else {
            const job = { ...report, collectionId: collectionId ?? undefined };
            if (isMarketDelivery(report.payload.original))
                outbox.enqueueDisposable(job);
            else outbox.enqueueJob(job); // Keep the original inline evidence available to the repair operator.
        }
        parked?.();
    })();
}
