import { db } from "@artgod/shared/database";
import { getRetryDelayMs } from "../support/retry.js";
import type { BetterSqlite3NamedStatement } from "@artgod/shared/database";
import {
    TRADING_BOT_KIND,
    TRADING_JOB_COMMAND_KIND,
    TRADING_JOB_COMMAND_STATUS,
    type TradingJobCommandKind,
    type TradingJobCommandStatus,
} from "@artgod/shared/types";
import type {
    BiddingJobCommand,
    BiddingJobCommandRepository,
} from "../../application/use-cases/bidding/bidding-job-command-repository.js";
import {
    BIDDING_COMMAND_QUEUE_STATUS,
    type BiddingCommandQueueHealth,
    type BiddingCommandQueueHealthPort,
    type BiddingCommandQueueStatus,
} from "../../application/use-cases/bidding/bidding-command-queue-health.js";

type TradingJobCommandRow = {
    command_id: number;
    job_id: string;
    command_kind: TradingJobCommandKind;
    status: TradingJobCommandStatus;
    requested_revision: number;
    payload_json: string;
    attempts: number;
    created_at: string | null;
    claimed_at: string | null;
};

type ClaimableCommands = {
    botKind: typeof TRADING_BOT_KIND.Bidding;
    claimCutoff: string;
    now: string;
    limit: number;
};

export class SqliteBiddingJobCommandRepository
    implements BiddingJobCommandRepository, BiddingCommandQueueHealthPort
{
    private readonly selectQueueHealth;
    private readonly selectPendingCancellation;
    private readonly selectClaimableCommands: BetterSqlite3NamedStatement<ClaimableCommands>;
    private readonly claimCommandById: BetterSqlite3NamedStatement<{
        commandId: number;
    }>;
    private readonly selectCommandById: BetterSqlite3NamedStatement<{
        commandId: number;
    }>;
    private readonly completeCommandById: BetterSqlite3NamedStatement<{
        commandId: number;
    }>;
    private readonly failCommandById: BetterSqlite3NamedStatement<{
        commandId: number;
        status:
            | typeof TRADING_JOB_COMMAND_STATUS.FailedRetry
            | typeof TRADING_JOB_COMMAND_STATUS.FailedTerminal;
        lastError: string;
        nextRetryAt: string | null;
    }>;

    constructor() {
        this.selectPendingCancellation = db.prepare<{
            botKind: string;
            cancel: string;
            pending: string;
            processing: string;
        }>(
            "SELECT 1 FROM trading_job_commands WHERE bot_kind = @botKind AND completed_at IS NULL " +
                "AND command_kind = @cancel AND status IN (@pending, @processing) LIMIT 1",
        );
        // Group in SQLite rather than materializing the queue; ignore unbounded completed history.
        this.selectQueueHealth = db.prepare<{
            botKind: string;
            pending: string;
            retrying: string;
            processing: string;
            failedTerminal: string;
            claimCutoff: string;
        }>(
            "SELECT status, COUNT(*) AS count, MIN(created_at) AS oldest_created_at, " +
                "SUM(CASE WHEN status = @processing AND claimed_at < @claimCutoff THEN 1 ELSE 0 END) AS stale_processing " +
                "FROM trading_job_commands WHERE bot_kind = @botKind AND completed_at IS NULL " +
                "AND status IN (@pending, @retrying, @processing, @failedTerminal) GROUP BY status",
        );
        // Skip delayed jobs, but never run a later command ahead of a pending
        // cancellation or an unexpired claim for the same job.
        this.selectClaimableCommands = db.prepare<ClaimableCommands>(
            "SELECT command_id, job_id, command_kind, status, requested_revision, payload_json, attempts, created_at, claimed_at " +
                "FROM trading_job_commands AS candidate " +
                "WHERE bot_kind = @botKind " +
                "AND completed_at IS NULL " +
                "AND status IN ('pending', 'failed_retry', 'processing') " +
                "AND (status != 'failed_retry' OR next_retry_at IS NULL OR next_retry_at <= @now) " +
                "AND (status != 'processing' OR claimed_at < @claimCutoff) " +
                "AND NOT EXISTS (SELECT 1 FROM trading_job_commands AS earlier " +
                "WHERE earlier.job_id = candidate.job_id AND earlier.command_id < candidate.command_id " +
                "AND earlier.completed_at IS NULL AND earlier.status IN ('pending', 'failed_retry', 'processing')) " +
                "ORDER BY command_id ASC LIMIT @limit",
        ) as BetterSqlite3NamedStatement<ClaimableCommands>;

        this.claimCommandById = db.prepare<{ commandId: number }>(
            "UPDATE trading_job_commands SET " +
                "status = 'processing', attempts = attempts + 1, claimed_at = STRFTIME('%Y-%m-%d %H:%M:%f', 'now'), last_error = NULL, next_retry_at = NULL " +
                "WHERE command_id = @commandId",
        ) as BetterSqlite3NamedStatement<{ commandId: number }>;

        this.selectCommandById = db.prepare<{ commandId: number }>(
            "SELECT command_id, job_id, command_kind, status, requested_revision, payload_json, attempts, created_at, claimed_at " +
                "FROM trading_job_commands WHERE command_id = @commandId LIMIT 1",
        ) as BetterSqlite3NamedStatement<{ commandId: number }>;

        this.completeCommandById = db.prepare<{ commandId: number }>(
            "UPDATE trading_job_commands SET " +
                "status = 'completed', completed_at = CURRENT_TIMESTAMP, last_error = NULL " +
                "WHERE command_id = @commandId",
        ) as BetterSqlite3NamedStatement<{ commandId: number }>;

        this.failCommandById = db.prepare<{
            commandId: number;
            status:
                | typeof TRADING_JOB_COMMAND_STATUS.FailedRetry
                | typeof TRADING_JOB_COMMAND_STATUS.FailedTerminal;
            lastError: string;
            nextRetryAt: string | null;
        }>(
            "UPDATE trading_job_commands SET " +
                "status = @status, last_error = @lastError, next_retry_at = @nextRetryAt " +
                "WHERE command_id = @commandId",
        ) as BetterSqlite3NamedStatement<{
            commandId: number;
            status:
                | typeof TRADING_JOB_COMMAND_STATUS.FailedRetry
                | typeof TRADING_JOB_COMMAND_STATUS.FailedTerminal;
            lastError: string;
            nextRetryAt: string | null;
        }>;
    }

    async claimNextBatch(params: {
        limit: number;
        claimTimeoutMs: number;
    }): Promise<BiddingJobCommand[]> {
        // Claim commands transactionally so overlapping signal and poll paths cannot process the same row.
        return db.writeTransaction(() => {
            const now = Date.now();
            const rows = this.selectClaimableCommands.all({
                botKind: TRADING_BOT_KIND.Bidding,
                now: formatSqliteTimestamp(new Date(now)),
                claimCutoff: formatSqliteTimestamp(
                    new Date(now - params.claimTimeoutMs),
                ),
                limit: params.limit,
            }) as TradingJobCommandRow[];

            return rows.map((row) => {
                this.claimCommandById.run({ commandId: row.command_id });
                const claimed = this.selectCommandById.get({
                    commandId: row.command_id,
                }) as TradingJobCommandRow | undefined;
                if (!claimed) {
                    throw new Error(
                        `Failed to reload claimed trading job command ${row.command_id}`,
                    );
                }
                return {
                    ...this.mapRow(claimed),
                    reclaimed:
                        row.status === TRADING_JOB_COMMAND_STATUS.Processing,
                };
            });
        })();
    }

    // Give queued cancellations their first attempt before increasing allowance,
    // including those beyond the startup batch. Retries keep their own schedule.
    hasPendingCancellations(): boolean {
        return Boolean(
            this.selectPendingCancellation.get({
                botKind: TRADING_BOT_KIND.Bidding,
                cancel: TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
                pending: TRADING_JOB_COMMAND_STATUS.Pending,
                processing: TRADING_JOB_COMMAND_STATUS.Processing,
            }),
        );
    }

    async markCompleted(commandId: number): Promise<void> {
        this.completeCommandById.run({ commandId });
    }

    async readQueueHealth(
        claimTimeoutMs: number,
    ): Promise<BiddingCommandQueueHealth> {
        const rows = this.selectQueueHealth.all({
            botKind: TRADING_BOT_KIND.Bidding,
            pending: BIDDING_COMMAND_QUEUE_STATUS.Pending,
            retrying: BIDDING_COMMAND_QUEUE_STATUS.Retrying,
            processing: BIDDING_COMMAND_QUEUE_STATUS.Processing,
            failedTerminal: BIDDING_COMMAND_QUEUE_STATUS.FailedTerminal,
            claimCutoff: formatSqliteTimestamp(
                new Date(Date.now() - claimTimeoutMs),
            ),
        }) as Array<{
            status: BiddingCommandQueueStatus;
            count: number;
            oldest_created_at: string | null;
            stale_processing: number;
        }>;
        const counts = Object.fromEntries(
            Object.values(BIDDING_COMMAND_QUEUE_STATUS).map((status) => [
                status,
                0,
            ]),
        ) as BiddingCommandQueueHealth["counts"];
        let oldestPendingAtMs: number | null = null;
        let staleProcessing = 0;
        for (const row of rows) {
            counts[row.status] = row.count;
            staleProcessing += row.stale_processing;
            if (
                (row.status === BIDDING_COMMAND_QUEUE_STATUS.Pending ||
                    row.status === BIDDING_COMMAND_QUEUE_STATUS.Retrying) &&
                row.oldest_created_at
            ) {
                const time = Date.parse(
                    row.oldest_created_at.replace(" ", "T") + "Z",
                );
                if (!Number.isFinite(time))
                    throw new Error(
                        "Invalid durable command queue creation timestamp",
                    );
                oldestPendingAtMs =
                    oldestPendingAtMs === null
                        ? time
                        : Math.min(oldestPendingAtMs, time);
            }
        }
        return { counts, oldestPendingAtMs, staleProcessing };
    }

    async markFailedRetry(
        commandId: number,
        error: string,
        attempts: number,
    ): Promise<void> {
        this.failCommandById.run({
            commandId,
            status: TRADING_JOB_COMMAND_STATUS.FailedRetry,
            lastError: error,
            nextRetryAt: formatSqliteTimestamp(
                new Date(Date.now() + getRetryDelayMs(attempts)),
            ),
        });
    }

    async markFailedTerminal(commandId: number, error: string): Promise<void> {
        this.failCommandById.run({
            commandId,
            status: TRADING_JOB_COMMAND_STATUS.FailedTerminal,
            lastError: error,
            nextRetryAt: null,
        });
    }

    private mapRow(row: TradingJobCommandRow): BiddingJobCommand {
        if (!row.created_at || !row.claimed_at) {
            throw new Error(
                `Claimed trading job command ${row.command_id} is missing lifecycle timestamps`,
            );
        }

        const payload = this.parsePayload(row);
        return {
            commandId: row.command_id,
            jobId: row.job_id,
            commandKind: row.command_kind,
            status: row.status,
            requestedRevision: row.requested_revision,
            payload: payload ?? {},
            ...(!payload && { invalidPayload: true }),
            attempts: row.attempts,
            createdAtMs: parseSqliteTimestampMs(
                row.created_at,
                row.command_id,
                "created_at",
            ),
            claimedAtMs: parseSqliteTimestampMs(
                row.claimed_at,
                row.command_id,
                "claimed_at",
            ),
        };
    }

    private parsePayload(
        row: TradingJobCommandRow,
    ): Record<string, unknown> | null {
        try {
            const parsed = JSON.parse(row.payload_json);
            return parsed &&
                typeof parsed === "object" &&
                !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : null;
        } catch {
            return null;
        }
    }
}

function formatSqliteTimestamp(date: Date): string {
    return date.toISOString().replace("T", " ").slice(0, -1);
}

function parseSqliteTimestampMs(
    value: string,
    commandId: number,
    field: "created_at" | "claimed_at",
): number {
    const timestampMs = Date.parse(`${value.replace(" ", "T")}Z`);
    if (!Number.isFinite(timestampMs)) {
        throw new Error(
            `Claimed trading job command ${commandId} has invalid ${field}`,
        );
    }
    return timestampMs;
}
