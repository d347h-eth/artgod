import { db } from "@artgod/shared/database";
import type { BetterSqlite3NamedStatement } from "@artgod/shared/database";
import {
    TRADING_BIDDING_CANCEL_ORIGIN,
    TRADING_BOT_KIND,
    TRADING_JOB_COMMAND_KIND,
    TRADING_JOB_COMMAND_STATUS,
    TRADING_JOB_STATUS,
    TRADING_JOB_TARGET_KIND,
    isTradingBiddingPolicyDeferralReason,
    type TradingBiddingCancelOrigin,
    type TradingBiddingCancellationMethod,
    type TradingJobTargetKind,
} from "@artgod/shared/types";
import type {
    BiddingJobOfferCancellationSnapshot,
    BiddingJobRuntimeStatePort,
    BiddingJobRuntimeStateSnapshot,
} from "../../application/use-cases/bidding/bidder.js";
import type { OfferPolicyGateSeedData } from "../../application/use-cases/bidding/offer-policy-gate.js";
import type {
    BiddingOfferCancellationFailure,
    BiddingOfferCancellationLifecyclePort,
} from "../../application/use-cases/bidding/bidding-job-command-reconciler.js";
import type {
    CompletedOfferCancellation,
    RecoverableOfferCancellationRecord,
    SettledCancellationPolicyContext,
    FailedOfferCancellationRepositoryPort,
} from "../../application/use-cases/bidding/failed-offer-cancellation-reconciler.js";

type PersistRuntimeStateParams = BiddingJobRuntimeStateSnapshot & {
    bidConstraintsJson: string;
    policyDeferralReason: string | null;
    policyDeferralUntil: string | null;
    policyDeferralBlockedPriceWei: string | null;
    updatedAt: string;
};

type PersistOfferCancellationParams = BiddingJobOfferCancellationSnapshot & {
    cancelOrigin: TradingBiddingCancelOrigin;
    cancellationMethod: TradingBiddingCancellationMethod | null;
    onchainTxHash: string | null;
    nextRetryAt: string | null;
    updatedAt: string;
};

type SeedItemCancellationRow = {
    order_id: string;
    collection_address: string;
    token_id: string;
    price_wei: string;
    completed_at: string;
    cancel_origin: string | null;
    job_status: string | null;
    active_order_id: string | null;
    active_price_wei: string | null;
};

type SettledCancellationPolicyRow = {
    target_kind: TradingJobTargetKind;
    job_status: string | null;
    active_order_id: string | null;
    active_price_wei: string | null;
};

type SeedJobDeferralRow = {
    collection_address: string;
    token_id: string | null;
    target_kind: "token" | "collection" | "competitive_trait";
    target_traits_json: string | null;
    policy_deferral_reason: string;
    policy_deferral_until: string;
    policy_deferral_blocked_price_wei: string | null;
};

type MarkOfferCancellationFailedParams = BiddingOfferCancellationFailure & {
    updateNextRetryAt: 0 | 1;
    nextRetryAt: string | null;
    updatedAt: string;
};

type ListRecoverableOfferCancellationsParams = {
    chainId: number;
    limit: number;
    retryCutoff: string;
    nowIso: string;
    botKind: typeof TRADING_BOT_KIND.Bidding;
    cancelCommandKind: typeof TRADING_JOB_COMMAND_KIND.CancelActiveOffer;
    completedStatus: typeof TRADING_JOB_COMMAND_STATUS.Completed;
    failedTerminalStatus: typeof TRADING_JOB_COMMAND_STATUS.FailedTerminal;
};

type RecoverableOfferCancellationRow = {
    job_id: string;
    order_id: string;
    protocol_address: string | null;
    placed_at: string | null;
    expiration_time_ms: number | null;
    collection_address: string;
    collection_slug: string;
    token_id: string | null;
    cancellation_error: string | null;
    next_retry_at: string | null;
    terminal_command_error: string | null;
    has_terminal_command: number;
};

type InvalidateActiveOrderVerificationParams = {
    chainId: number;
    botKind: typeof TRADING_BOT_KIND.Bidding;
    status: typeof TRADING_JOB_STATUS.Enabled;
};

export class SqliteBiddingJobRuntimeState
    implements
        BiddingJobRuntimeStatePort,
        BiddingOfferCancellationLifecyclePort,
        FailedOfferCancellationRepositoryPort
{
    private readonly upsertRuntimeState: BetterSqlite3NamedStatement<PersistRuntimeStateParams>;
    private readonly upsertOfferCancellation: BetterSqlite3NamedStatement<PersistOfferCancellationParams>;
    private readonly selectRecoverableOfferCancellations: BetterSqlite3NamedStatement<ListRecoverableOfferCancellationsParams>;
    private readonly markOfferCancellationFailedStatement: BetterSqlite3NamedStatement<MarkOfferCancellationFailedParams>;
    private readonly markOfferCancellationCompletedStatement: BetterSqlite3NamedStatement<CompletedOfferCancellation>;
    private readonly selectOrderCancellationExists: BetterSqlite3NamedStatement<{
        orderId: string;
    }>;
    private readonly selectSettledCancellationPolicyContext: BetterSqlite3NamedStatement<{
        jobId: string;
    }>;
    private readonly invalidateEnabledActiveOrderVerificationStatement: BetterSqlite3NamedStatement<InvalidateActiveOrderVerificationParams>;
    private readonly selectRecentItemCancellationsForPolicySeed: BetterSqlite3NamedStatement<{
        chainId: number;
        makerAddress: string;
        sinceIso: string;
        targetKind: typeof TRADING_JOB_TARGET_KIND.Token;
    }>;
    private readonly selectActiveJobPolicyDeferrals: BetterSqlite3NamedStatement<{
        chainId: number;
        botKind: typeof TRADING_BOT_KIND.Bidding;
        nowIso: string;
    }>;

    constructor() {
        this.upsertRuntimeState = db.prepare<PersistRuntimeStateParams>(
            "INSERT INTO trading_bidding_job_runtime_state " +
                "(job_id, job_revision, current_price_wei, active_order_id, active_protocol_address, active_order_placed_at, active_order_verified_at, active_expiration_time_ms, bid_position, bid_constraints_json, competitor_price_wei, last_run_at, last_error, policy_deferral_reason, policy_deferral_until, policy_deferral_blocked_price_wei, updated_at) " +
                "VALUES (@jobId, @jobRevision, @currentPriceWei, @activeOrderId, @activeProtocolAddress, @activeOrderPlacedAt, @activeOrderVerifiedAt, @activeExpirationTimeMs, @bidPosition, @bidConstraintsJson, @competitorPriceWei, @lastRunAt, @lastError, @policyDeferralReason, @policyDeferralUntil, @policyDeferralBlockedPriceWei, @updatedAt) " +
                "ON CONFLICT(job_id) DO UPDATE SET " +
                "job_revision = excluded.job_revision, " +
                "current_price_wei = excluded.current_price_wei, " +
                "active_order_id = excluded.active_order_id, " +
                "active_protocol_address = excluded.active_protocol_address, " +
                "active_order_placed_at = excluded.active_order_placed_at, " +
                "active_order_verified_at = excluded.active_order_verified_at, " +
                "active_expiration_time_ms = excluded.active_expiration_time_ms, " +
                "bid_position = excluded.bid_position, " +
                "bid_constraints_json = excluded.bid_constraints_json, " +
                "competitor_price_wei = excluded.competitor_price_wei, " +
                "last_run_at = excluded.last_run_at, " +
                "last_error = excluded.last_error, " +
                "policy_deferral_reason = excluded.policy_deferral_reason, " +
                "policy_deferral_until = excluded.policy_deferral_until, " +
                "policy_deferral_blocked_price_wei = excluded.policy_deferral_blocked_price_wei, " +
                "updated_at = excluded.updated_at",
        ) as BetterSqlite3NamedStatement<PersistRuntimeStateParams>;

        this.upsertOfferCancellation =
            db.prepare<PersistOfferCancellationParams>(
                "INSERT INTO trading_bidding_order_cancellations " +
                    "(order_id, job_id, job_revision, chain_id, collection_id, maker, price_wei, protocol_address, placed_at, expiration_time_ms, requested_at, completed_at, cancellation_error, cancel_origin, cancellation_method, onchain_tx_hash, next_retry_at, updated_at) " +
                    "SELECT @orderId, @jobId, @jobRevision, j.chain_id, j.collection_id, @makerAddress, @priceWei, @protocolAddress, @placedAt, @expirationTimeMs, @requestedAt, @completedAt, @cancellationError, @cancelOrigin, @cancellationMethod, @onchainTxHash, @nextRetryAt, @updatedAt " +
                    "FROM trading_jobs j WHERE j.job_id = @jobId " +
                    "ON CONFLICT(order_id) DO UPDATE SET " +
                    "job_id = excluded.job_id, " +
                    "job_revision = excluded.job_revision, " +
                    "chain_id = excluded.chain_id, " +
                    "collection_id = excluded.collection_id, " +
                    "maker = excluded.maker, " +
                    "price_wei = COALESCE(excluded.price_wei, trading_bidding_order_cancellations.price_wei), " +
                    "protocol_address = COALESCE(excluded.protocol_address, trading_bidding_order_cancellations.protocol_address), " +
                    "placed_at = COALESCE(excluded.placed_at, trading_bidding_order_cancellations.placed_at), " +
                    "expiration_time_ms = COALESCE(excluded.expiration_time_ms, trading_bidding_order_cancellations.expiration_time_ms), " +
                    "requested_at = CASE " +
                    "WHEN excluded.completed_at IS NULL AND excluded.cancellation_error IS NULL THEN excluded.requested_at " +
                    "ELSE trading_bidding_order_cancellations.requested_at END, " +
                    "completed_at = COALESCE(excluded.completed_at, trading_bidding_order_cancellations.completed_at), " +
                    "cancellation_error = excluded.cancellation_error, " +
                    "cancel_origin = CASE " +
                    "WHEN trading_bidding_order_cancellations.cancel_origin = 'explicit_command' OR excluded.cancel_origin = 'explicit_command' THEN 'explicit_command' " +
                    "ELSE excluded.cancel_origin END, " +
                    "cancellation_method = COALESCE(excluded.cancellation_method, trading_bidding_order_cancellations.cancellation_method), " +
                    "onchain_tx_hash = COALESCE(excluded.onchain_tx_hash, trading_bidding_order_cancellations.onchain_tx_hash), " +
                    "next_retry_at = excluded.next_retry_at, " +
                    "updated_at = excluded.updated_at",
            ) as BetterSqlite3NamedStatement<PersistOfferCancellationParams>;

        this.markOfferCancellationFailedStatement =
            db.prepare<MarkOfferCancellationFailedParams>(
                "UPDATE trading_bidding_order_cancellations " +
                    "SET cancellation_error = @cancellationError, " +
                    "completed_at = NULL, " +
                    "next_retry_at = CASE WHEN @updateNextRetryAt = 1 THEN @nextRetryAt ELSE next_retry_at END, " +
                    "updated_at = @updatedAt " +
                    "WHERE job_id = @jobId AND order_id = @orderId " +
                    "AND completed_at IS NULL",
            ) as BetterSqlite3NamedStatement<MarkOfferCancellationFailedParams>;

        this.markOfferCancellationCompletedStatement =
            db.prepare<CompletedOfferCancellation>(
                "UPDATE trading_bidding_order_cancellations " +
                    "SET completed_at = @completedAt, " +
                    "cancellation_error = NULL, " +
                    "next_retry_at = NULL, " +
                    "updated_at = @completedAt " +
                    "WHERE job_id = @jobId AND order_id = @orderId",
            ) as BetterSqlite3NamedStatement<CompletedOfferCancellation>;

        this.selectOrderCancellationExists = db.prepare<{ orderId: string }>(
            "SELECT 1 AS present FROM trading_bidding_order_cancellations WHERE order_id = @orderId LIMIT 1",
        ) as BetterSqlite3NamedStatement<{ orderId: string }>;

        this.selectSettledCancellationPolicyContext = db.prepare<{
            jobId: string;
        }>(
            "SELECT j.target_kind, j.status AS job_status, " +
                "r.active_order_id, r.current_price_wei AS active_price_wei " +
                "FROM trading_jobs j " +
                "LEFT JOIN trading_bidding_job_runtime_state r ON r.job_id = j.job_id " +
                "AND NOT EXISTS (" +
                "SELECT 1 FROM trading_bidding_order_cancellations c2 " +
                "WHERE c2.order_id = r.active_order_id" +
                ") " +
                "WHERE j.job_id = @jobId",
        ) as BetterSqlite3NamedStatement<{ jobId: string }>;

        this.selectRecoverableOfferCancellations =
            db.prepare<ListRecoverableOfferCancellationsParams>(
                "SELECT c.job_id, c.order_id, c.protocol_address, " +
                    "c.placed_at, c.expiration_time_ms, c.cancellation_error, c.next_retry_at, " +
                    "EXISTS (" +
                    "SELECT 1 FROM trading_job_commands commands " +
                    "WHERE commands.job_id = c.job_id " +
                    "AND commands.bot_kind = @botKind " +
                    "AND commands.command_kind = @cancelCommandKind " +
                    "AND commands.requested_revision > COALESCE(c.job_revision, 0) " +
                    "AND commands.status IN (@completedStatus, @failedTerminalStatus)" +
                    ") AS has_terminal_command, " +
                    "(" +
                    "SELECT commands.last_error FROM trading_job_commands commands " +
                    "WHERE commands.job_id = c.job_id " +
                    "AND commands.bot_kind = @botKind " +
                    "AND commands.command_kind = @cancelCommandKind " +
                    "AND commands.requested_revision > COALESCE(c.job_revision, 0) " +
                    "AND commands.status = @failedTerminalStatus " +
                    "ORDER BY commands.command_id DESC LIMIT 1" +
                    ") AS terminal_command_error, " +
                    "collections.address AS collection_address, collections.slug AS collection_slug, " +
                    "j.token_id " +
                    "FROM trading_bidding_order_cancellations c " +
                    "JOIN collections ON collections.collection_id = c.collection_id " +
                    "JOIN trading_jobs j ON j.job_id = c.job_id " +
                    "WHERE c.chain_id = @chainId " +
                    "AND c.completed_at IS NULL " +
                    "AND (" +
                    "(c.cancellation_error IS NOT NULL AND (" +
                    "(c.next_retry_at IS NULL AND datetime(c.updated_at) <= datetime(@retryCutoff)) " +
                    "OR (c.next_retry_at IS NOT NULL AND datetime(c.next_retry_at) <= datetime(@nowIso))" +
                    ")) " +
                    "OR (c.cancellation_error IS NULL AND EXISTS (" +
                    "SELECT 1 FROM trading_job_commands commands " +
                    "WHERE commands.job_id = c.job_id " +
                    "AND commands.bot_kind = @botKind " +
                    "AND commands.command_kind = @cancelCommandKind " +
                    "AND commands.requested_revision > COALESCE(c.job_revision, 0) " +
                    "AND commands.status IN (@completedStatus, @failedTerminalStatus)" +
                    "))" +
                    ") " +
                    "ORDER BY COALESCE(c.next_retry_at, c.updated_at) ASC, c.requested_at ASC " +
                    "LIMIT @limit",
            ) as BetterSqlite3NamedStatement<ListRecoverableOfferCancellationsParams>;

        this.invalidateEnabledActiveOrderVerificationStatement =
            db.prepare<InvalidateActiveOrderVerificationParams>(
                "UPDATE trading_bidding_job_runtime_state " +
                    "SET active_order_verified_at = NULL " +
                    "WHERE active_order_id IS NOT NULL " +
                    "AND job_id IN (" +
                    "SELECT job_id FROM trading_jobs " +
                    "WHERE chain_id = @chainId AND bot_kind = @botKind AND status = @status" +
                    ")",
            ) as BetterSqlite3NamedStatement<InvalidateActiveOrderVerificationParams>;

        this.selectRecentItemCancellationsForPolicySeed = db.prepare<{
            chainId: number;
            makerAddress: string;
            sinceIso: string;
            targetKind: typeof TRADING_JOB_TARGET_KIND.Token;
        }>(
            "SELECT c.order_id, collections.address AS collection_address, j.token_id, c.price_wei, c.completed_at, " +
                "c.cancel_origin, j.status AS job_status, r.active_order_id, r.current_price_wei AS active_price_wei " +
                "FROM trading_bidding_order_cancellations c " +
                "JOIN trading_jobs j ON j.job_id = c.job_id " +
                "JOIN collections ON collections.collection_id = c.collection_id " +
                "LEFT JOIN trading_bidding_job_runtime_state r ON r.job_id = j.job_id " +
                "AND NOT EXISTS (" +
                "SELECT 1 FROM trading_bidding_order_cancellations c2 " +
                "WHERE c2.order_id = r.active_order_id" +
                ") " +
                "WHERE c.chain_id = @chainId " +
                "AND LOWER(c.maker) = LOWER(@makerAddress) " +
                "AND j.target_kind = @targetKind " +
                "AND j.token_id IS NOT NULL " +
                "AND c.price_wei IS NOT NULL " +
                "AND c.completed_at IS NOT NULL " +
                "AND datetime(c.completed_at) >= datetime(@sinceIso) " +
                "ORDER BY c.completed_at DESC",
        ) as BetterSqlite3NamedStatement<{
            chainId: number;
            makerAddress: string;
            sinceIso: string;
            targetKind: typeof TRADING_JOB_TARGET_KIND.Token;
        }>;

        this.selectActiveJobPolicyDeferrals = db.prepare<{
            chainId: number;
            botKind: typeof TRADING_BOT_KIND.Bidding;
            nowIso: string;
        }>(
            "SELECT collections.address AS collection_address, j.token_id, j.target_kind, s.target_traits_json, " +
                "r.policy_deferral_reason, r.policy_deferral_until, r.policy_deferral_blocked_price_wei " +
                "FROM trading_bidding_job_runtime_state r " +
                "JOIN trading_jobs j ON j.job_id = r.job_id " +
                "LEFT JOIN trading_bidding_job_specs s ON s.job_id = j.job_id " +
                "JOIN collections ON collections.collection_id = j.collection_id " +
                "WHERE j.chain_id = @chainId AND j.bot_kind = @botKind " +
                "AND r.policy_deferral_reason IS NOT NULL " +
                "AND r.policy_deferral_until IS NOT NULL " +
                "AND datetime(r.policy_deferral_until) > datetime(@nowIso)",
        ) as BetterSqlite3NamedStatement<{
            chainId: number;
            botKind: typeof TRADING_BOT_KIND.Bidding;
            nowIso: string;
        }>;
    }

    persistJobRuntimeState(snapshot: BiddingJobRuntimeStateSnapshot): void {
        const updatedAt = new Date().toISOString();
        const deferral = snapshot.policyDeferral ?? null;
        // Upsert the latest bot-owned order state so backend bid-book reads can render in-flight own intent.
        this.upsertRuntimeState.run({
            ...snapshot,
            bidConstraintsJson: JSON.stringify(snapshot.bidConstraints),
            policyDeferralReason: deferral?.reason ?? null,
            policyDeferralUntil: deferral?.until ?? null,
            policyDeferralBlockedPriceWei: deferral?.blockedPriceWei ?? null,
            updatedAt,
        });
    }

    recordJobOfferCancellation(
        snapshot: BiddingJobOfferCancellationSnapshot,
    ): void {
        const updatedAt = new Date().toISOString();
        // Upsert by order id because a canceled marketplace order is unique even when jobs are recreated.
        this.upsertOfferCancellation.run({
            ...snapshot,
            makerAddress: snapshot.makerAddress.toLowerCase(),
            cancelOrigin:
                snapshot.cancelOrigin ??
                TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand,
            cancellationMethod: snapshot.cancellationMethod ?? null,
            onchainTxHash: snapshot.onchainTxHash ?? null,
            nextRetryAt: snapshot.nextRetryAt ?? null,
            updatedAt,
        });
    }

    markOfferCancellationFailed(
        failure: BiddingOfferCancellationFailure,
    ): void {
        const updatedAt = new Date().toISOString();
        // Mark terminal cancellation failure so read models do not leave the order in a pending state.
        this.markOfferCancellationFailedStatement.run({
            ...failure,
            updateNextRetryAt: failure.nextRetryAt !== undefined ? 1 : 0,
            nextRetryAt: failure.nextRetryAt ?? null,
            updatedAt,
        });
    }

    markOfferCancellationCompleted(
        cancellation: CompletedOfferCancellation,
    ): void {
        // Mark proven-absent cancellations complete so bid-book reads can suppress stale indexed echoes.
        this.markOfferCancellationCompletedStatement.run(cancellation);
    }

    listRetiredOfferOrderIds(orderIds: readonly string[]): Set<string> {
        const retired = new Set<string>();
        for (const orderId of orderIds) {
            if (!orderId) {
                continue;
            }
            if (this.selectOrderCancellationExists.get({ orderId })) {
                retired.add(orderId);
            }
        }
        return retired;
    }

    resolveSettledCancellationPolicyContext(params: {
        jobId: string;
        orderId: string;
        cancelledPriceWei: string;
    }): SettledCancellationPolicyContext | null {
        const row = this.selectSettledCancellationPolicyContext.get({
            jobId: params.jobId,
        }) as SettledCancellationPolicyRow | undefined;
        if (!row) {
            return null;
        }
        return {
            targetKind: row.target_kind,
            hasStrictlyHigherLiveOwnOffer: wasSupersededByStrictlyHigherOffer({
                order_id: params.orderId,
                price_wei: params.cancelledPriceWei,
                job_status: row.job_status,
                active_order_id: row.active_order_id,
                active_price_wei: row.active_price_wei,
            }),
        };
    }

    listRecoverableOfferCancellations(params: {
        chainId: number;
        limit: number;
        retryCutoff: string;
        nowIso?: string;
    }): RecoverableOfferCancellationRecord[] {
        // Load unresolved rows that either failed already or have a terminal cancel command to audit.
        const rows = this.selectRecoverableOfferCancellations.all({
            ...params,
            nowIso: params.nowIso ?? new Date().toISOString(),
            botKind: TRADING_BOT_KIND.Bidding,
            cancelCommandKind: TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            completedStatus: TRADING_JOB_COMMAND_STATUS.Completed,
            failedTerminalStatus: TRADING_JOB_COMMAND_STATUS.FailedTerminal,
        }) as RecoverableOfferCancellationRow[];
        return rows.map((row) => ({
            jobId: row.job_id,
            orderId: row.order_id,
            protocolAddress: row.protocol_address,
            placedAt: row.placed_at,
            expirationTimeMs: row.expiration_time_ms,
            collectionAddress: row.collection_address,
            collectionSlug: row.collection_slug,
            tokenId: row.token_id,
            cancellationError: row.cancellation_error,
            ...(row.next_retry_at !== null
                ? { nextRetryAt: row.next_retry_at }
                : {}),
            terminalCommandError: row.terminal_command_error,
            hasTerminalCommand: Boolean(row.has_terminal_command),
        }));
    }

    invalidateEnabledActiveOrderVerification(params: {
        chainId: number;
    }): void {
        // Mark prior-process active-order evidence as unverified until this bot start proves it again.
        this.invalidateEnabledActiveOrderVerificationStatement.run({
            chainId: params.chainId,
            botKind: TRADING_BOT_KIND.Bidding,
            status: TRADING_JOB_STATUS.Enabled,
        });
    }

    loadPolicyGateSeedData(params: {
        chainId: number;
        makerAddress: string;
        sinceIso: string;
        nowIso?: string;
    }): OfferPolicyGateSeedData {
        const nowIso = params.nowIso ?? new Date().toISOString();
        const cancellationRows =
            this.selectRecentItemCancellationsForPolicySeed.all({
                chainId: params.chainId,
                makerAddress: params.makerAddress,
                sinceIso: params.sinceIso,
                targetKind: TRADING_JOB_TARGET_KIND.Token,
            }) as SeedItemCancellationRow[];
        const deferralRows = this.selectActiveJobPolicyDeferrals.all({
            chainId: params.chainId,
            botKind: TRADING_BOT_KIND.Bidding,
            nowIso,
        }) as SeedJobDeferralRow[];

        return {
            recentItemCancellations: cancellationRows
                .filter((row) => !wasSupersededByStrictlyHigherOffer(row))
                .map((row) => ({
                    collectionAddress: row.collection_address,
                    tokenId: row.token_id,
                    priceWei: row.price_wei,
                    completedAt: row.completed_at,
                })),
            activeJobDeferrals: deferralRows.flatMap((row) => {
                if (
                    !isTradingBiddingPolicyDeferralReason(
                        row.policy_deferral_reason,
                    )
                ) {
                    return [];
                }
                const hasTraits = hasNonEmptyJsonArray(row.target_traits_json);
                return [
                    {
                        collectionAddress: row.collection_address,
                        tokenId: row.token_id,
                        targetKind: row.target_kind,
                        hasTraits,
                        deferral: {
                            reason: row.policy_deferral_reason,
                            until: row.policy_deferral_until,
                            blockedPriceWei:
                                row.policy_deferral_blocked_price_wei,
                        },
                    },
                ];
            }),
        };
    }
}

function wasSupersededByStrictlyHigherOffer(row: {
    order_id: string;
    price_wei: string;
    job_status: string | null;
    active_order_id: string | null;
    active_price_wei: string | null;
}): boolean {
    if (
        row.job_status !== TRADING_JOB_STATUS.Enabled ||
        !row.active_order_id ||
        row.active_order_id === row.order_id ||
        !row.active_price_wei
    ) {
        return false;
    }
    try {
        return BigInt(row.active_price_wei) > BigInt(row.price_wei);
    } catch {
        return false;
    }
}

function hasNonEmptyJsonArray(value: string | null): boolean {
    if (!value) {
        return false;
    }
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) && parsed.length > 0;
    } catch {
        return false;
    }
}
