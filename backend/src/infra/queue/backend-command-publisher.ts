import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { connect, JSONCodec, type NatsConnection } from "nats";
import { logger } from "@artgod/shared/utils";
import { getRuntimeBootstrap } from "@artgod/shared/security/runtime-bootstrap";
import { resolveNatsConnectionOptions } from "@artgod/shared/security/nats-runtime";
import { resolveNatsJobSubject } from "@artgod/shared/queue/nats-job-stream";
import { SqliteTokenImageCacheMaintenance } from "../media/sqlite-token-image-cache-maintenance.js";
import {
    BACKEND_COMMAND_ACTION,
    SqliteBackendCommandOutbox,
    type BackendQueueEnvelope,
    type ClaimedBackendCommand,
} from "./sqlite-backend-command-outbox.js";
import { ensureNatsJobStream } from "./nats-job-stream.js";

/** One supervisor-owned publisher resumes durable accepted work after restart. */
export function startBackendCommandPublisher(config: {
    natsUrl: string;
    natsStreamPrefix: string;
    mediaCache: { tokenImagesDir: string };
}): { stop(): Promise<void> } {
    const owner = `${getRuntimeBootstrap()?.epoch ?? "development"}:${randomUUID()}`;
    const outbox = new SqliteBackendCommandOutbox(owner);
    const media = new SqliteTokenImageCacheMaintenance(
        config.mediaCache.tokenImagesDir,
    );
    outbox.recoverPreviousOwner();
    let stopped = false;
    let connection: NatsConnection | undefined;
    const loop = (async () => {
        while (!stopped) {
            let command: ClaimedBackendCommand | null = null;
            try {
                command = outbox.claim();
                if (!command) {
                    await delay(250);
                    continue;
                }
                if (!outbox.isCurrent(command)) continue;
                if (command.action === BACKEND_COMMAND_ACTION.publish) {
                    if (!connection || connection.isClosed()) {
                        connection = await connect({
                            ...resolveNatsConnectionOptions(config.natsUrl),
                            timeout: 5000,
                        });
                        await ensureNatsJobStream(
                            await connection.jetstreamManager(),
                            config.natsStreamPrefix,
                        );
                    }
                    if (stopped || !outbox.isCurrent(command)) {
                        outbox.settle(command, new Error("Publisher stopped"));
                        continue;
                    }
                    const envelope = command.payload as BackendQueueEnvelope;
                    await connection
                        .jetstream()
                        .publish(
                            resolveNatsJobSubject(
                                config.natsStreamPrefix,
                                envelope.queue,
                            ),
                            JSONCodec().encode(envelope),
                            { msgID: envelope.jobId, timeout: 5000 },
                        );
                } else if (
                    command.action === BACKEND_COMMAND_ACTION.deleteImageCache
                ) {
                    await media.deleteCollectionImageCacheDirectory(
                        command.payload as {
                            chainId: number;
                            collectionId: number;
                        },
                        { throwOnFailure: true },
                    );
                } else throw new Error("Unknown durable backend command");
                outbox.settle(command);
            } catch (error) {
                // A failed settlement remains claimed and is recovered next start.
                if (command) {
                    try {
                        outbox.settle(command, error);
                    } catch {
                        /* Retain the durable claim. */
                    }
                }
                logger.warn("Accepted backend command remains pending", {
                    component: "BackendCommandPublisher",
                    error: String(error),
                });
                await delay(1000);
            }
        }
    })();
    return {
        async stop() {
            stopped = true;
            await connection?.close();
            try {
                await loop;
            } finally {
                await connection?.close();
            }
        },
    };
}
