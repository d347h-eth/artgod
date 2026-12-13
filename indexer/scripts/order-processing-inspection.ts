import Database from "better-sqlite3";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
    parsePositiveInteger,
    parseRequiredString,
} from "@artgod/shared/utils/env";
import { MAKER_REVALIDATION_STATUS } from "../src/domain/maker-revalidation.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
import { QUEUE_OUTBOX_RETRY_POLICY } from "../src/domain/queue-outbox.js";

export function parseOrderInspectionArgs(args: string[]) {
    const { values } = parseArgs({
        args: args[0] === "--" ? args.slice(1) : args,
        options: {
            db: { type: "string" },
            "chain-id": { type: "string" },
            limit: { type: "string", default: "25" },
            counts: { type: "boolean", default: false },
        },
    });
    const chainId = parsePositiveInteger(
        parseRequiredString(values["chain-id"], "--chain-id"),
        "--chain-id",
    );
    const limit = parsePositiveInteger(values.limit, "--limit");
    if (
        !Number.isSafeInteger(chainId) ||
        !Number.isSafeInteger(limit) ||
        limit > 1000
    )
        throw new Error(
            "Inspection requires a safe chain ID and a limit from 1 to 1000",
        );
    return {
        databasePath: resolve(parseRequiredString(values.db, "--db")),
        chainId,
        limit,
        counts: values.counts,
    };
}

/** No app singleton, migrations, pragmas that write, or broker client are opened. */
export function inspectOrderProcessing(
    config: ReturnType<typeof parseOrderInspectionArgs>,
    now = Date.now(),
) {
    const conn = new Database(config.databasePath, {
        readonly: true,
        fileMustExist: true,
        timeout: 1000,
    });
    try {
        conn.pragma("query_only=ON");
        return conn.transaction(() => {
            const demands = conn
                .prepare(
                    "SELECT order_id AS orderId,revision,generation,required_at AS requiredAt,minimum_block AS minimumBlock,lease_until AS leaseUntil,next_attempt_at AS nextAttemptAt,failures,last_error AS lastError FROM order_validation_demand WHERE pending=1 AND chain_id=? ORDER BY next_attempt_at,lease_until,updated_at,order_id LIMIT ?",
                )
                .all(config.chainId, config.limit) as Array<{
                requiredAt: number;
            }>;
            const makers = conn
                .prepare(
                    "SELECT run_id AS runId,source_job_id AS sourceJobId,status,step,resolved_orders AS resolvedOrders,deferred_orders AS deferredOrders,isolate_order_id AS isolateOrderId,after_id AS afterId,upper_order_id AS upperOrderId,generation,pass_generation AS passGeneration,requested_at AS requestedAt,lease_until AS leaseUntil,failures,last_error AS lastError,wakeup_outbox_id AS wakeupOutboxId FROM maker_order_revalidation_runs WHERE status=? AND chain_id=? ORDER BY recovery_checked_at,updated_at,run_id LIMIT ?",
                )
                .all(
                    MAKER_REVALIDATION_STATUS.Pending,
                    config.chainId,
                    config.limit,
                ) as Array<{ wakeupOutboxId: number | null }>;
            const hasMarkets = conn
                .prepare(
                    "SELECT 1 FROM sqlite_schema WHERE name='orderbook_changes' AND type='table'",
                )
                .get();
            const markets = hasMarkets
                ? conn
                      .prepare(
                          `SELECT m.market_id AS marketId,m.collection_id AS collectionId,m.venue,m.slug,m.successful_at AS lastCompleteMs,
                count(c.change_id) AS pendingChanges,count(DISTINCT c.native_id) AS pendingIds,MIN(c.observed_at) AS oldestObservedMs,
                count(CASE WHEN c.present=1 AND c.terms_json IS NULL AND c.quarantined_at IS NULL THEN 1 END) AS awaitingPreparation,
                count(CASE WHEN c.change_id IS NOT NULL AND (c.present=0 OR c.terms_json IS NOT NULL) AND c.quarantined_at IS NULL THEN 1 END) AS awaitingSettlement,
                sum(c.quarantined_at IS NOT NULL) AS quarantined
                FROM orderbook_markets m LEFT JOIN orderbook_changes c ON c.market_id=m.market_id AND c.settled_at IS NULL
                WHERE m.chain_id=? GROUP BY m.market_id ORDER BY m.market_id LIMIT ?`,
                      )
                      .all(config.chainId, config.limit)
                : [];
            return {
                markets,
                ...(hasMarkets
                    ? {
                          quarantinedChanges: conn
                              .prepare(
                                  `SELECT c.change_id AS changeId,m.collection_id AS collectionId,c.native_id AS nativeId,c.position,c.generation,c.failed_attempts AS attempts,c.quarantined_at AS quarantinedMs,c.last_error AS error FROM orderbook_changes c JOIN orderbook_markets m USING(market_id) WHERE m.chain_id=? AND c.settled_at IS NULL AND c.quarantined_at IS NOT NULL ORDER BY c.observed_at LIMIT ?`,
                              )
                              .all(config.chainId, config.limit),
                          archivedFailures: conn
                              .prepare(
                                  "SELECT archive_id AS archiveId,stream_id AS streamId,sequence,digest,length(original_bytes) AS bytes,failed_at AS failedAtMs FROM queue_failure_archives WHERE chain_id IN (?,0) ORDER BY failed_at LIMIT ?",
                              )
                              .all(config.chainId, config.limit),
                      }
                    : {}),
                observedAt: now,
                chainId: config.chainId,
                sampleLimit: config.limit,
                // This is a bounded scheduler-order sample, not the global oldest row.
                demandSample: demands.map((demand) => ({
                    ...demand,
                    ageMs: Math.max(0, now - demand.requiredAt),
                })),
                makerSample: makers.map((maker) => ({
                    ...maker,
                    wakeup:
                        maker.wakeupOutboxId == null
                            ? null
                            : (conn
                                  .prepare(
                                      "SELECT queue_name AS queue,status,attempts,last_error AS lastError,publication_stream_id AS streamId,publication_sequence AS sequence FROM queue_outbox WHERE outbox_id=?",
                                  )
                                  .get(maker.wakeupOutboxId) ?? null),
                })),
                counts: config.counts
                    ? {
                          ...(hasMarkets && {
                              // Count permanent rows only on explicit inspection, never during a poll.
                              dailyListings: conn
                                  .prepare(
                                      "SELECT count(*) FROM activities WHERE chain_id=? AND listing_day IS NOT NULL",
                                  )
                                  .pluck()
                                  .get(config.chainId) as number,
                              requiredStreamPublications: conn
                                  .prepare(
                                      `SELECT queue_name AS destinationQueue, COUNT(*) AS jobs,
                                      SUM(octet_length(job_json)) AS envelopeBytes,
                                      MAX(0, ? - unixepoch(MIN(created_at))*1000) AS oldestAgeMs
                                   FROM queue_outbox WHERE chain_id=? AND disposable=1 AND retry_policy=?
                                   AND queue_name IN (?,?,?) GROUP BY queue_name ORDER BY queue_name`,
                                  )
                                  .all(
                                      now,
                                      config.chainId,
                                      QUEUE_OUTBOX_RETRY_POLICY.Required,
                                      QUEUE_NAMES.ActivityUpsert,
                                      QUEUE_NAMES.OrdersUpdateByToken,
                                      QUEUE_NAMES.OffchainOrdersRaw,
                                  ),
                          }),
                          demands: conn
                              .prepare(
                                  "SELECT pending,COUNT(*) AS count FROM order_validation_demand WHERE chain_id=? GROUP BY pending",
                              )
                              .all(config.chainId),
                          // Full aggregate is deliberately opt-in; the default sample
                          // cannot establish global age or how much work is immediately due.
                          pendingDemand: (() => {
                              const row = conn
                                  .prepare(
                                      "SELECT COUNT(*) AS count,COALESCE(SUM(next_attempt_at<=? AND lease_until<=?),0) AS due,COALESCE(SUM(lease_until>?),0) AS leased,COALESCE(SUM(next_attempt_at>? AND lease_until<=?),0) AS backoff,COALESCE(SUM(failures>0),0) AS withFailures,MIN(required_at) AS oldestRequiredAt FROM order_validation_demand WHERE pending=1 AND chain_id=?",
                                  )
                                  .get(
                                      now,
                                      now,
                                      now,
                                      now,
                                      now,
                                      config.chainId,
                                  ) as {
                                  count: number;
                                  due: number;
                                  leased: number;
                                  backoff: number;
                                  withFailures: number;
                                  oldestRequiredAt: number | null;
                              };
                              return {
                                  ...row,
                                  oldestRequiredAgeMs:
                                      row.oldestRequiredAt === null
                                          ? null
                                          : Math.max(
                                                0,
                                                now - row.oldestRequiredAt,
                                            ),
                              };
                          })(),
                          makers: conn
                              .prepare(
                                  "SELECT status,COUNT(*) AS count FROM maker_order_revalidation_runs WHERE chain_id=? GROUP BY status",
                              )
                              .all(config.chainId),
                      }
                    : null,
            };
        })();
    } finally {
        conn.close();
    }
}
