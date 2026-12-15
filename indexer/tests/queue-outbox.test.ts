import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { drainQueueOutbox } from "../src/application/queue-outbox/drainer.js";
import {
    DOMAIN_JOB_KIND,
    METADATA_STATS_RECOMPUTE_REASON,
    type MetadataStatsRecomputePayload,
} from "../src/domain/domain-jobs.js";
import type { JobEnvelope } from "../src/domain/jobs.js";
import {
    QUEUE_OUTBOX_PUBLICATION_QUEUES,
    QUEUE_OUTBOX_STATUS,
} from "../src/domain/queue-outbox.js";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { resolveNatsJobSubject } from "@artgod/shared/queue/nats-job-stream";
import { SYNC_WORK_CLASS } from "@artgod/shared/types/sync-work-class";
import { QUEUE_NAMES, type QueueName } from "../src/domain/queues.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import type {
    QueueMessage,
    QueuePort,
    SubscribeOptions,
} from "../src/ports/queue.js";
import { processingTelemetry } from "./helpers/processing-observability.js";
import {
    DOMAIN_PROCESSING_METRIC as METRIC,
    DOMAIN_PROCESSING_METRIC_LABEL as LABEL,
} from "../src/infra/observability/domain-processing-metric-contract.js";
import { QUEUE_OUTBOX_OPERATION } from "../src/application/queue-outbox/drainer.js";

const CHAIN_ID = 1;
const COLLECTION_ID = 7;

describe("queue outbox drainer", () => {
    beforeEach(async () => {
        setDbPath(await createTempDbPath());
        await createMigrationRunner().runMigrations();
    });

    it("persists only queue and work-class pairs the domain drainer can publish", () => {
        const outbox = new SqliteQueueOutbox();
        const permissions = JSON.parse(
            readFileSync(
                new URL(
                    "../../shared/security/nats-role-permissions.json",
                    import.meta.url,
                ),
                "utf8",
            ),
        ) as { roles: Record<string, { publish: string[] }> };
        const publish =
            permissions.roles[RUNTIME_SECURITY.roles.indexerDomain].publish;
        const mainOnly = new Set<QueueName>([
            QUEUE_NAMES.ActivityUpsert,
            QUEUE_NAMES.OffchainOrdersRaw,
            QUEUE_NAMES.OrdersUpsert,
            QUEUE_NAMES.DeadLetter,
        ]);
        for (const queue of QUEUE_OUTBOX_PUBLICATION_QUEUES) {
            // Existing rows can omit the work class.
            const job = { ...buildStatsJob(), queue, jobId: queue };
            outbox.enqueueJob(job);
            expect(publish).toContain(resolveNatsJobSubject("{prefix}", queue));
            const workClass = SYNC_WORK_CLASS.GapRepair;
            const gap = { ...job, jobId: `${queue}-gap`, workClass };
            const subject = resolveNatsJobSubject("{prefix}", queue, workClass);
            if (mainOnly.has(queue)) {
                expect(() => outbox.enqueueDisposable(gap)).toThrow(
                    "not an outbox publication destination",
                );
                expect(publish).not.toContain(subject);
            } else {
                outbox.enqueueJob(gap);
                expect(publish).toContain(subject);
            }
        }

        const rows = outbox.listDue(Date.now(), 100);
        expect(rows).toHaveLength(
            2 * QUEUE_OUTBOX_PUBLICATION_QUEUES.length - mainOnly.size,
        );

        expect(() =>
            outbox.enqueueJob({
                ...buildStatsJob(),
                queue: QUEUE_NAMES.RealtimeSync,
            }),
        ).toThrow("not an outbox publication destination");
        expect(outbox.listDue(Date.now(), 100)).toHaveLength(rows.length);
    });

    it("publishes due rows and marks them sent", async () => {
        const telemetry = await processingTelemetry();
        const outbox = new SqliteQueueOutbox();
        const queue = new RecordingQueue();
        const job = buildStatsJob();

        outbox.enqueueJob(job);

        const published = await drainQueueOutbox(outbox, queue, {
            limit: 10,
            observability: telemetry.hooks,
        });

        expect(published).toBe(1);
        expect(queue.published).toEqual([
            {
                queue: QUEUE_NAMES.MetadataStats,
                jobId: job.jobId,
            },
        ]);
        expect(selectOutboxStatus(job.jobId)).toBe(QUEUE_OUTBOX_STATUS.Sent);
        expect(
            await telemetry.value(METRIC.OutboxPublications, {
                [LABEL.Queue]: QUEUE_NAMES.MetadataStats,
                [LABEL.Status]: QUEUE_OUTBOX_STATUS.Sent,
            }),
        ).toBe(1);
    });

    it("observes publication failure before persisting retry, then counts the successful retry once", async () => {
        const telemetry = await processingTelemetry();
        const outbox = new SqliteQueueOutbox();
        const queue = new RecordingQueue();
        const failure = new Error("fixture broker unavailable");
        vi.spyOn(queue, "publish").mockRejectedValueOnce(failure);
        const job = buildStatsJob();
        outbox.enqueueJob(job);
        const options = { retryBaseDelayMs: 0, observability: telemetry.hooks };
        expect(await drainQueueOutbox(outbox, queue, options)).toBe(0);
        expect(selectOutboxStatus(job.jobId)).toBe(
            QUEUE_OUTBOX_STATUS.FailedRetry,
        );
        expect(
            telemetry.apm.spans.find(
                (span) => span.name === QUEUE_OUTBOX_OPERATION.Publish,
            )?.error,
        ).toBe(failure);
        expect(await drainQueueOutbox(outbox, queue, options)).toBe(1);
        for (const status of [
            QUEUE_OUTBOX_STATUS.FailedRetry,
            QUEUE_OUTBOX_STATUS.Sent,
        ])
            expect(
                await telemetry.value(METRIC.OutboxPublications, {
                    [LABEL.Queue]: QUEUE_NAMES.MetadataStats,
                    [LABEL.Status]: status,
                }),
            ).toBe(1);
    });
});

class RecordingQueue implements QueuePort {
    readonly published: Array<{ queue: QueueName; jobId: string }> = [];

    async publish<TPayload>(
        queue: QueueName,
        message: JobEnvelope<TPayload>,
    ): Promise<void> {
        this.published.push({ queue, jobId: message.jobId });
    }

    async subscribe<TPayload>(
        _queue: QueueName,
        _handler: (message: QueueMessage<TPayload>) => Promise<void>,
        _options: SubscribeOptions,
    ): Promise<() => Promise<void>> {
        throw new Error("RecordingQueue does not support subscribe");
    }

    async close(): Promise<void> {}
}

async function createTempDbPath(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "artgod-queue-outbox-"));
    return join(dir, "main.sqlite");
}

function buildStatsJob(): JobEnvelope<MetadataStatsRecomputePayload> {
    return {
        jobId: "metadata-stats-test-job",
        kind: DOMAIN_JOB_KIND.MetadataStatsRecompute,
        queue: QUEUE_NAMES.MetadataStats,
        payload: {
            chainId: CHAIN_ID,
            collectionId: COLLECTION_ID,
            reason: METADATA_STATS_RECOMPUTE_REASON.MetadataRefresh,
            sourceJobId: "queue-outbox-test",
        },
        attempt: 0,
        scheduledAt: 0,
        chainId: CHAIN_ID,
        collectionId: COLLECTION_ID,
        traceId: "queue-outbox-test-trace",
    };
}

function selectOutboxStatus(jobId: string): string | null {
    const row = db
        .prepare<
            [string]
        >("SELECT status FROM queue_outbox WHERE job_id = ? LIMIT 1")
        .get(jobId) as { status: string } | undefined;
    return row?.status ?? null;
}
