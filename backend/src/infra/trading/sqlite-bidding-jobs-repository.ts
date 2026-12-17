import { catalogViewIds } from "@artgod/shared/read-models/trait-catalog";
import { readJobsForView } from "./sqlite-view-bid-applicability.js";
import type { TraitReadContext } from "@artgod/shared/types/trait-catalog";
import { randomUUID } from "node:crypto";
import {
    assertCompetitionPresetSelection,
    normalizeCompetitionPresetTarget,
    TraitCompetitionValidationError,
} from "@artgod/shared/trading/trait-competition";
import {
    BIDDING_COMPETITION_PRESET_SQL,
    mapBiddingCompetitionPresetRow,
    readCurrentBiddingCompetitionPreset,
    type BiddingCompetitionPresetRow,
} from "@artgod/shared/database/bidding-competition-presets";
import { TradingValidationError } from "../../application/use-cases/trading/types.js";
import {
    persistAcceptedOperation,
    acceptedWriteTransaction,
    acceptedSubtransaction,
} from "../security/sqlite-accepted-operation.js";
import { bindJobToAcceptedPolicy } from "../security/sqlite-bidding-policy.js";
import { db } from "@artgod/shared/database";
import type { BetterSqlite3NamedStatement } from "@artgod/shared/database";
import {
    TRADING_BOT_KIND,
    TRADING_BIDDING_CANCEL_ORIGIN,
    TRADING_JOB_COMMAND_KIND,
    TRADING_JOB_COMMAND_STATUS,
    TRADING_BIDDING_JOB_PRICING_SOURCE_KIND,
    TRADING_JOB_STATUS,
    TRADING_JOB_TARGET_KIND,
    type PersistedBiddingJobRecord,
    type PersistedCollectionBiddingJobRecord,
    type PersistedBiddingJobRuntimeState,
    type PersistedTokenBiddingJobRecord,
    type TradingBiddingJobTargetDescriptor,
    type TradingBiddingJobPricingSource,
    type TradingBiddingJobRuntimeBidPosition,
    type TradingBiddingJobRuntimeConstraint,
    type TradingJobCommandKind,
    type TradingJobCommandRecord,
    type TradingTraitCriterion,
    isTradingBiddingJobRuntimeBidPosition,
    isTradingBiddingJobRuntimeConstraint,
    isTradingBiddingPolicyDeferralReason,
    normalizeTradingTraitCriteria,
    tradingBiddingJobTargetKey,
    tradingTraitCriteriaKey,
} from "@artgod/shared/types";
import type {
    BiddingJobsRepositoryPort,
    UpdateBiddingJobPricingByIdInput,
    UpsertCollectionBiddingJobInput,
    UpsertTokenBiddingJobInput,
} from "../../application/use-cases/trading/ports.js";
import {
    requireReapplyCompetitionPreset,
    requireReapplyCompetitionPresetJob,
    type CompetitionPresetReapplyJobsPort,
    type ReapplyCompetitionPresetWriteInput,
} from "../../application/use-cases/trading/bidding-competition-preset-reapply.js";

type BiddingJobRow = BiddingCompetitionPresetRow & {
    job_id: string;
    bot_kind: typeof TRADING_BOT_KIND.Bidding;
    chain_id: number;
    collection_id: number;
    collection_slug: string;
    collection_opensea_slug: string | null;
    collection_address: string;
    status:
        | keyof typeof TRADING_JOB_STATUS
        | (typeof TRADING_JOB_STATUS)[keyof typeof TRADING_JOB_STATUS];
    target_kind:
        | keyof typeof TRADING_JOB_TARGET_KIND
        | (typeof TRADING_JOB_TARGET_KIND)[keyof typeof TRADING_JOB_TARGET_KIND];
    token_id: string | null;
    floor_wei: string;
    ceiling_wei: string;
    delta_wei: string;
    price_tier_id: string | null;
    pricing_source_json: string | null;
    quantity: number | null;
    target_traits_json: string | null;
    competitor_traits_json: string | null;
    revision: number;
    created_at: string;
    updated_at: string;
    archived_at: string | null;
    runtime_job_revision: number | null;
    current_price_wei: string | null;
    active_order_id: string | null;
    active_protocol_address: string | null;
    active_order_placed_at: string | null;
    active_order_verified_at: string | null;
    active_expiration_time_ms: number | null;
    bid_position: string | null;
    bid_constraints_json: string | null;
    competitor_price_wei: string | null;
    last_run_at: string | null;
    last_error: string | null;
    policy_deferral_reason: string | null;
    policy_deferral_until: string | null;
    policy_deferral_blocked_price_wei: string | null;
    cancellation_requested_at: string | null;
    cancellation_completed_at: string | null;
    cancellation_error: string | null;
    runtime_updated_at: string | null;
};

type TradingJobCommandRow = {
    command_id: number;
    job_id: string;
    bot_kind: typeof TRADING_BOT_KIND.Bidding;
    command_kind: TradingJobCommandKind;
    status: (typeof TRADING_JOB_COMMAND_STATUS)[keyof typeof TRADING_JOB_COMMAND_STATUS];
    requested_revision: number;
    payload_json: string;
    attempts: number;
    last_error: string | null;
    created_at: string;
    claimed_at: string | null;
    completed_at: string | null;
};

type PersistedNonTokenBiddingJobRecord = Exclude<
    PersistedBiddingJobRecord,
    PersistedTokenBiddingJobRecord
>;

// Cancellation retains the revision that placed an order after the declaration is edited.
type TrackedActiveBiddingOrder = {
    jobRevision: number;
    runtime: PersistedBiddingJobRuntimeState & { activeOrderId: string };
};

const BIDDING_JOB_SELECT =
    "SELECT j.job_id, j.bot_kind, j.chain_id, j.collection_id, " +
    "c.slug AS collection_slug, c.opensea_slug AS collection_opensea_slug, c.address AS collection_address, " +
    "j.status, j.target_kind, j.token_id, j.revision, j.created_at, j.updated_at, j.archived_at, " +
    "s.floor_wei, s.ceiling_wei, s.delta_wei, s.price_tier_id, s.pricing_source_json, " +
    "s.quantity, s.target_traits_json, s.competitor_traits_json, " +
    BIDDING_COMPETITION_PRESET_SQL.fields +
    "r.job_revision AS runtime_job_revision, r.current_price_wei, r.active_order_id, r.active_protocol_address, r.active_order_placed_at, r.active_order_verified_at, r.active_expiration_time_ms, " +
    "r.bid_position, r.bid_constraints_json, r.competitor_price_wei, " +
    "r.last_run_at, r.last_error, r.policy_deferral_reason, r.policy_deferral_until, r.policy_deferral_blocked_price_wei, r.cancellation_requested_at, r.cancellation_completed_at, r.cancellation_error, r.updated_at AS runtime_updated_at " +
    "FROM trading_jobs j " +
    "JOIN trading_bidding_job_specs s ON s.job_id = j.job_id " +
    BIDDING_COMPETITION_PRESET_SQL.joins +
    "JOIN collections c ON c.collection_id = j.collection_id " +
    "LEFT JOIN trading_bidding_job_runtime_state r ON r.job_id = j.job_id " +
    "WHERE j.bot_kind = @botKind ";

export class SqliteBiddingJobsRepository
    implements BiddingJobsRepositoryPort, CompetitionPresetReapplyJobsPort
{
    private readonly selectCollectionJobs: BetterSqlite3NamedStatement<{
        botKind: typeof TRADING_BOT_KIND.Bidding;
        chainId: number;
        collectionId: number;
        includeArchived: number;
    }>;

    private readonly selectTokenJob: BetterSqlite3NamedStatement<{
        botKind: typeof TRADING_BOT_KIND.Bidding;
        chainId: number;
        collectionId: number;
        tokenId: string;
        includeArchived: number;
    }>;

    private readonly selectJobById: BetterSqlite3NamedStatement<{
        botKind: typeof TRADING_BOT_KIND.Bidding;
        jobId: string;
    }>;

    private readonly insertTradingJob: BetterSqlite3NamedStatement<{
        jobId: string;
        botKind: typeof TRADING_BOT_KIND.Bidding;
        chainId: number;
        collectionId: number;
        status: Exclude<
            (typeof TRADING_JOB_STATUS)[keyof typeof TRADING_JOB_STATUS],
            "archived"
        >;
        targetKind:
            | typeof TRADING_JOB_TARGET_KIND.Token
            | typeof TRADING_JOB_TARGET_KIND.Collection;
        tokenId: string | null;
    }>;

    private readonly updateTradingJobById: BetterSqlite3NamedStatement<{
        jobId: string;
        status: Exclude<
            (typeof TRADING_JOB_STATUS)[keyof typeof TRADING_JOB_STATUS],
            "archived"
        >;
    }>;

    private readonly archiveTradingJobById: BetterSqlite3NamedStatement<{
        jobId: string;
    }>;

    private readonly insertBiddingSpec: BetterSqlite3NamedStatement<{
        jobId: string;
        floorWei: string;
        ceilingWei: string;
        deltaWei: string;
        quantity: number | null;
        targetTraitsJson: string | null;
        competitorTraitsJson: string | null;
        priceTierId: string | null;
        pricingSourceJson: string | null;
    }>;

    private readonly updateBiddingSpecById: BetterSqlite3NamedStatement<{
        jobId: string;
        floorWei: string;
        ceilingWei: string;
        deltaWei: string;
        quantity: number | null;
        targetTraitsJson: string | null;
        competitorTraitsJson: string | null;
        priceTierId: string | null;
        pricingSourceJson: string | null;
    }>;
    private readonly selectKnownBiddingMaker: BetterSqlite3NamedStatement<{
        chainId: number;
        botKind: typeof TRADING_BOT_KIND.Bidding;
    }>;

    private readonly insertCancellationRequest: BetterSqlite3NamedStatement<{
        orderId: string;
        jobId: string;
        jobRevision: number;
        makerAddress: string;
        priceWei: string | null;
        protocolAddress: string | null;
        placedAt: string | null;
        expirationTimeMs: number | null;
        requestedAt: string;
        cancelOrigin: typeof TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand;
        updatedAt: string;
    }>;

    private readonly insertCommand: BetterSqlite3NamedStatement<{
        jobId: string;
        botKind: typeof TRADING_BOT_KIND.Bidding;
        commandKind: TradingJobCommandKind;
        status: typeof TRADING_JOB_COMMAND_STATUS.Pending;
        requestedRevision: number;
        payloadJson: string;
        acceptedOperationId: string | null;
    }>;

    private readonly selectPendingCommands: BetterSqlite3NamedStatement<{
        botKind: typeof TRADING_BOT_KIND.Bidding;
        limit: number;
    }>;

    constructor() {
        this.selectCollectionJobs = db.prepare<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            collectionId: number;
            includeArchived: number;
        }>(
            BIDDING_JOB_SELECT +
                "AND j.chain_id = @chainId AND j.collection_id = @collectionId " +
                "AND (@includeArchived = 1 OR j.status != 'archived') " +
                "ORDER BY j.updated_at DESC, j.job_id ASC",
        ) as BetterSqlite3NamedStatement<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            collectionId: number;
            includeArchived: number;
        }>;

        this.selectTokenJob = db.prepare<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            collectionId: number;
            tokenId: string;
            includeArchived: number;
        }>(
            BIDDING_JOB_SELECT +
                "AND j.chain_id = @chainId AND j.collection_id = @collectionId " +
                "AND j.target_kind = 'token' AND j.token_id = @tokenId " +
                "AND (@includeArchived = 1 OR j.status != 'archived') " +
                "ORDER BY j.updated_at DESC, j.job_id ASC LIMIT 1",
        ) as BetterSqlite3NamedStatement<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            collectionId: number;
            tokenId: string;
            includeArchived: number;
        }>;

        this.selectJobById = db.prepare<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            jobId: string;
        }>(
            BIDDING_JOB_SELECT + "AND j.job_id = @jobId LIMIT 1",
        ) as BetterSqlite3NamedStatement<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            jobId: string;
        }>;

        this.insertTradingJob = db.prepare<{
            jobId: string;
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            collectionId: number;
            status: Exclude<
                (typeof TRADING_JOB_STATUS)[keyof typeof TRADING_JOB_STATUS],
                "archived"
            >;
            targetKind:
                | typeof TRADING_JOB_TARGET_KIND.Token
                | typeof TRADING_JOB_TARGET_KIND.Collection;
            tokenId: string | null;
        }>(
            "INSERT INTO trading_jobs " +
                "(job_id, bot_kind, chain_id, collection_id, status, target_kind, token_id) " +
                "VALUES (@jobId, @botKind, @chainId, @collectionId, @status, @targetKind, @tokenId)",
        ) as BetterSqlite3NamedStatement<{
            jobId: string;
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            collectionId: number;
            status: Exclude<
                (typeof TRADING_JOB_STATUS)[keyof typeof TRADING_JOB_STATUS],
                "archived"
            >;
            targetKind:
                | typeof TRADING_JOB_TARGET_KIND.Token
                | typeof TRADING_JOB_TARGET_KIND.Collection;
            tokenId: string | null;
        }>;

        this.updateTradingJobById = db.prepare<{
            jobId: string;
            status: Exclude<
                (typeof TRADING_JOB_STATUS)[keyof typeof TRADING_JOB_STATUS],
                "archived"
            >;
        }>(
            "UPDATE trading_jobs SET " +
                "status = @status, archived_at = NULL, revision = revision + 1, updated_at = CURRENT_TIMESTAMP " +
                "WHERE job_id = @jobId",
        ) as BetterSqlite3NamedStatement<{
            jobId: string;
            status: Exclude<
                (typeof TRADING_JOB_STATUS)[keyof typeof TRADING_JOB_STATUS],
                "archived"
            >;
        }>;

        this.archiveTradingJobById = db.prepare<{ jobId: string }>(
            "UPDATE trading_jobs SET " +
                "status = 'archived', archived_at = CURRENT_TIMESTAMP, revision = revision + 1, updated_at = CURRENT_TIMESTAMP " +
                "WHERE job_id = @jobId",
        ) as BetterSqlite3NamedStatement<{ jobId: string }>;

        this.insertBiddingSpec = db.prepare<{
            jobId: string;
            floorWei: string;
            ceilingWei: string;
            deltaWei: string;
            quantity: number | null;
            targetTraitsJson: string | null;
            competitorTraitsJson: string | null;
            priceTierId: string | null;
            pricingSourceJson: string | null;
        }>(
            "INSERT INTO trading_bidding_job_specs " +
                "(job_id, floor_wei, ceiling_wei, delta_wei, quantity, target_traits_json, competitor_traits_json, price_tier_id, pricing_source_json) " +
                "VALUES (@jobId, @floorWei, @ceilingWei, @deltaWei, @quantity, @targetTraitsJson, @competitorTraitsJson, @priceTierId, @pricingSourceJson)",
        ) as BetterSqlite3NamedStatement<{
            jobId: string;
            floorWei: string;
            ceilingWei: string;
            deltaWei: string;
            quantity: number | null;
            targetTraitsJson: string | null;
            competitorTraitsJson: string | null;
            priceTierId: string | null;
            pricingSourceJson: string | null;
        }>;

        this.updateBiddingSpecById = db.prepare<{
            jobId: string;
            floorWei: string;
            ceilingWei: string;
            deltaWei: string;
            quantity: number | null;
            targetTraitsJson: string | null;
            competitorTraitsJson: string | null;
            priceTierId: string | null;
            pricingSourceJson: string | null;
        }>(
            "UPDATE trading_bidding_job_specs SET " +
                "floor_wei = @floorWei, ceiling_wei = @ceilingWei, delta_wei = @deltaWei, " +
                "quantity = @quantity, target_traits_json = @targetTraitsJson, competitor_traits_json = @competitorTraitsJson, " +
                "price_tier_id = @priceTierId, pricing_source_json = @pricingSourceJson, " +
                "updated_at = CURRENT_TIMESTAMP " +
                "WHERE job_id = @jobId",
        ) as BetterSqlite3NamedStatement<{
            jobId: string;
            floorWei: string;
            ceilingWei: string;
            deltaWei: string;
            quantity: number | null;
            targetTraitsJson: string | null;
            competitorTraitsJson: string | null;
            priceTierId: string | null;
            pricingSourceJson: string | null;
        }>;

        this.selectKnownBiddingMaker = db.prepare<{
            chainId: number;
            botKind: typeof TRADING_BOT_KIND.Bidding;
        }>(
            "SELECT address " +
                "FROM trading_bot_runtime_state " +
                "WHERE chain_id = @chainId AND bot_kind = @botKind " +
                "ORDER BY updated_at DESC, heartbeat_at DESC " +
                "LIMIT 1",
        ) as BetterSqlite3NamedStatement<{
            chainId: number;
            botKind: typeof TRADING_BOT_KIND.Bidding;
        }>;

        this.insertCancellationRequest = db.prepare<{
            orderId: string;
            jobId: string;
            jobRevision: number;
            makerAddress: string;
            priceWei: string | null;
            protocolAddress: string | null;
            placedAt: string | null;
            expirationTimeMs: number | null;
            requestedAt: string;
            cancelOrigin: typeof TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand;
            updatedAt: string;
        }>(
            "INSERT INTO trading_bidding_order_cancellations " +
                "(order_id, job_id, job_revision, chain_id, collection_id, maker, price_wei, protocol_address, placed_at, expiration_time_ms, requested_at, completed_at, cancellation_error, cancel_origin, cancellation_method, onchain_tx_hash, next_retry_at, updated_at) " +
                "SELECT @orderId, @jobId, @jobRevision, j.chain_id, j.collection_id, @makerAddress, @priceWei, @protocolAddress, @placedAt, @expirationTimeMs, @requestedAt, NULL, NULL, @cancelOrigin, NULL, NULL, NULL, @updatedAt " +
                "FROM trading_jobs j WHERE j.job_id = @jobId " +
                "ON CONFLICT(order_id) DO UPDATE SET " +
                "job_id = excluded.job_id, " +
                "job_revision = excluded.job_revision, " +
                "chain_id = excluded.chain_id, " +
                "collection_id = excluded.collection_id, " +
                "maker = excluded.maker, " +
                "price_wei = excluded.price_wei, " +
                "protocol_address = excluded.protocol_address, " +
                "placed_at = excluded.placed_at, " +
                "expiration_time_ms = excluded.expiration_time_ms, " +
                "requested_at = excluded.requested_at, " +
                "completed_at = trading_bidding_order_cancellations.completed_at, " +
                "cancellation_error = CASE " +
                "WHEN trading_bidding_order_cancellations.completed_at IS NULL THEN NULL " +
                "ELSE trading_bidding_order_cancellations.cancellation_error END, " +
                "cancel_origin = CASE " +
                "WHEN trading_bidding_order_cancellations.completed_at IS NULL THEN excluded.cancel_origin " +
                "ELSE trading_bidding_order_cancellations.cancel_origin END, " +
                "cancellation_method = CASE " +
                "WHEN trading_bidding_order_cancellations.completed_at IS NULL THEN NULL " +
                "ELSE trading_bidding_order_cancellations.cancellation_method END, " +
                "onchain_tx_hash = CASE " +
                "WHEN trading_bidding_order_cancellations.completed_at IS NULL THEN NULL " +
                "ELSE trading_bidding_order_cancellations.onchain_tx_hash END, " +
                "next_retry_at = CASE " +
                "WHEN trading_bidding_order_cancellations.completed_at IS NULL THEN NULL " +
                "ELSE trading_bidding_order_cancellations.next_retry_at END, " +
                "updated_at = excluded.updated_at",
        ) as BetterSqlite3NamedStatement<{
            orderId: string;
            jobId: string;
            jobRevision: number;
            makerAddress: string;
            priceWei: string | null;
            protocolAddress: string | null;
            placedAt: string | null;
            expirationTimeMs: number | null;
            requestedAt: string;
            cancelOrigin: typeof TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand;
            updatedAt: string;
        }>;

        this.insertCommand = db.prepare<{
            jobId: string;
            botKind: typeof TRADING_BOT_KIND.Bidding;
            commandKind: TradingJobCommandKind;
            status: typeof TRADING_JOB_COMMAND_STATUS.Pending;
            requestedRevision: number;
            payloadJson: string;
            acceptedOperationId: string | null;
        }>(
            "INSERT INTO trading_job_commands " +
                "(job_id, bot_kind, command_kind, status, requested_revision, payload_json, accepted_operation_id, created_at) " +
                "VALUES (@jobId, @botKind, @commandKind, @status, @requestedRevision, @payloadJson, @acceptedOperationId, STRFTIME('%Y-%m-%d %H:%M:%f', 'now'))",
        ) as BetterSqlite3NamedStatement<{
            jobId: string;
            botKind: typeof TRADING_BOT_KIND.Bidding;
            commandKind: TradingJobCommandKind;
            status: typeof TRADING_JOB_COMMAND_STATUS.Pending;
            requestedRevision: number;
            payloadJson: string;
            acceptedOperationId: string | null;
        }>;

        this.selectPendingCommands = db.prepare<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            limit: number;
        }>(
            "SELECT command_id, job_id, bot_kind, command_kind, status, requested_revision, payload_json, attempts, last_error, created_at, claimed_at, completed_at " +
                "FROM trading_job_commands " +
                "WHERE bot_kind = @botKind AND status IN ('pending', 'failed_retry') " +
                "ORDER BY command_id ASC LIMIT @limit",
        ) as BetterSqlite3NamedStatement<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            limit: number;
        }>;
    }

    listCollectionJobs(params: {
        traitContext?: TraitReadContext;
        chainId: number;
        collectionId: number;
        includeArchived?: boolean;
    }): PersistedBiddingJobRecord[] {
        return readJobsForView(params, () => {
            const rows = this.selectCollectionJobs.all({
                botKind: TRADING_BOT_KIND.Bidding,
                chainId: params.chainId,
                collectionId: params.collectionId,
                includeArchived: params.includeArchived ? 1 : 0,
            }) as BiddingJobRow[];
            return rows.map((row) => this.mapBiddingJobRow(row));
        });
    }

    listCompetitionPresetJobs(input: {
        traitContext?: TraitReadContext;
        chainId: number;
        collectionId: number;
        presetId: string;
    }): PersistedCollectionBiddingJobRecord[] {
        return readJobsForView(input, () => {
            const rows = db
                .prepare<{
                    botKind: string;
                    chainId: number;
                    collectionId: number;
                    presetId: string;
                    targetKind: string;
                    archived: string;
                }>(
                    BIDDING_JOB_SELECT +
                        "AND j.chain_id = @chainId AND j.collection_id = @collectionId AND j.target_kind = @targetKind AND j.status <> @archived " +
                        "AND s.competition_preset_version_id IN (SELECT version_id FROM trading_bidding_competition_preset_versions WHERE preset_id = @presetId) " +
                        "ORDER BY j.updated_at DESC, j.job_id ASC",
                )
                .all({
                    chainId: input.chainId,
                    collectionId: input.collectionId,
                    presetId: input.presetId,
                    botKind: TRADING_BOT_KIND.Bidding,
                    targetKind: TRADING_JOB_TARGET_KIND.Collection,
                    archived: TRADING_JOB_STATUS.Archived,
                }) as BiddingJobRow[];
            return rows.map((row) => {
                const job = this.mapBiddingJobRow(row);
                if (job.targetKind !== TRADING_JOB_TARGET_KIND.Collection)
                    throw new Error(
                        "Expected a collection job linked to the preset",
                    );
                return job;
            });
        });
    }

    reapplyCompetitionPreset(input: ReapplyCompetitionPresetWriteInput): {
        jobs: PersistedCollectionBiddingJobRecord[];
        commands: TradingJobCommandRecord[];
    } {
        return acceptedSubtransaction(() => {
            const preset = requireReapplyCompetitionPreset(
                readCurrentBiddingCompetitionPreset(input, input.presetId),
                input.expectedRevision,
            );
            const jobs: PersistedCollectionBiddingJobRecord[] = [];
            const commands: TradingJobCommandRecord[] = [];
            for (const selection of input.jobs) {
                const existing = requireReapplyCompetitionPresetJob(
                    this.getJobById(selection.jobId),
                    input,
                    preset,
                    selection,
                );
                input.assertTargetSupported(existing);
                this.updateTradingJobById.run({
                    jobId: existing.jobId,
                    status: existing.status,
                });
                this.writeCompetitionPresetReference(
                    existing.jobId,
                    preset.versionId,
                );
                const job = this.requireCollectionJobById(existing.jobId);
                jobs.push(job);
                commands.push(...this.updatedJobCommands(existing, job));
            }
            return { jobs, commands };
        })();
    }

    getTokenJob(params: {
        chainId: number;
        collectionId: number;
        tokenId: string;
        includeArchived?: boolean;
    }): PersistedTokenBiddingJobRecord | null {
        const row = this.selectTokenJob.get({
            botKind: TRADING_BOT_KIND.Bidding,
            chainId: params.chainId,
            collectionId: params.collectionId,
            tokenId: params.tokenId,
            includeArchived: params.includeArchived ? 1 : 0,
        }) as BiddingJobRow | undefined;
        if (!row) {
            return null;
        }
        const job = this.mapBiddingJobRow(row);
        return job.targetKind === TRADING_JOB_TARGET_KIND.Token ? job : null;
    }

    getJobById(jobId: string): PersistedBiddingJobRecord | null {
        const row = this.selectJobById.get({
            botKind: TRADING_BOT_KIND.Bidding,
            jobId,
        }) as BiddingJobRow | undefined;
        return row ? this.mapBiddingJobRow(row) : null;
    }

    findJobByTarget(params: {
        chainId: number;
        collectionId: number;
        target: TradingBiddingJobTargetDescriptor;
        includeArchived?: boolean;
    }): PersistedBiddingJobRecord | null {
        if (params.target.targetKind === TRADING_JOB_TARGET_KIND.Token) {
            return this.getTokenJob({
                chainId: params.chainId,
                collectionId: params.collectionId,
                tokenId: params.target.tokenId,
                includeArchived: params.includeArchived,
            });
        }

        const targetKey = tradingBiddingJobTargetKey(params.target);
        for (const job of this.listCollectionJobs({
            chainId: params.chainId,
            collectionId: params.collectionId,
            includeArchived: params.includeArchived,
        })) {
            if (
                tradingBiddingJobTargetKey(this.persistedJobTarget(job)) ===
                targetKey
            ) {
                return job;
            }
        }
        return null;
    }

    upsertTokenJob(input: UpsertTokenBiddingJobInput): {
        job: PersistedTokenBiddingJobRecord;
        commands: TradingJobCommandRecord[];
    } {
        return acceptedWriteTransaction(
            (transactionInput: UpsertTokenBiddingJobInput) =>
                this.upsertTokenJobInTransaction(transactionInput),
        )(input);
    }

    upsertTokenJobs(
        inputs: UpsertTokenBiddingJobInput[],
        traitContext?: TraitReadContext,
    ): {
        jobs: PersistedTokenBiddingJobRecord[];
        commands: TradingJobCommandRecord[];
    } {
        return acceptedWriteTransaction(
            (transactionInputs: UpsertTokenBiddingJobInput[]) => {
                const jobs: PersistedTokenBiddingJobRecord[] = [];
                const commands: TradingJobCommandRecord[] = [];
                if (
                    traitContext &&
                    (traitContext.viewId || traitContext.groupId) &&
                    transactionInputs.length
                )
                    this.assertBatchViewMembership(
                        transactionInputs,
                        traitContext,
                    );
                for (const input of transactionInputs) {
                    const result = this.upsertTokenJobInTransaction(input);
                    jobs.push(result.job);
                    commands.push(...result.commands);
                }
                return { jobs, commands };
            },
        )(inputs);
    }

    // The indexer can reclassify a token or publish a generation between
    // browser pagination and acquisition of the declaration/outbox writer lock.
    private assertBatchViewMembership(
        inputs: UpsertTokenBiddingJobInput[],
        context: TraitReadContext,
    ): void {
        const { chainId, collectionId } = inputs[0];
        const ids = inputs.map((input) => {
            if (
                input.chainId !== chainId ||
                input.collectionId !== collectionId
            )
                throw new TradingValidationError(
                    "Token selection spans multiple collections",
                );
            return input.tokenId;
        });
        const views = catalogViewIds(chainId, collectionId, context)!;
        const current = db
            .prepare(
                `
            SELECT 1 FROM collection_extension_installs i
            WHERE i.chain_id=? AND i.collection_id=? AND i.enabled=1
              AND NOT EXISTS (
                SELECT 1 FROM json_each(?) selected WHERE NOT EXISTS (
                  SELECT 1 FROM trait_catalog_members m
                  JOIN trait_catalog_views v USING(chain_id,collection_id,view_id)
                  WHERE m.chain_id=i.chain_id AND m.collection_id=i.collection_id
                    AND m.token_id=selected.value AND v.view_id IN (${views.sql})
                    AND (? IS NULL OR v.active_generation=?)))`,
            )
            .get(
                chainId,
                collectionId,
                JSON.stringify(ids),
                ...views.values,
                context.generation,
                context.generation,
            );
        if (!current)
            throw new TradingValidationError(
                "Token selection changed. Reload this view and select the tokens again.",
            );
    }

    upsertCollectionJob(
        input: UpsertCollectionBiddingJobInput,
        assertNewTargetSupported?: () => void,
    ): {
        job: PersistedCollectionBiddingJobRecord;
        commands: TradingJobCommandRecord[];
    } {
        return acceptedWriteTransaction(
            (transactionInput: UpsertCollectionBiddingJobInput) => {
                const targetTraits = this.normalizeTraitCriteria(
                    transactionInput.targetTraits,
                );
                const existing = this.findActiveCollectionJob({
                    chainId: transactionInput.chainId,
                    collectionId: transactionInput.collectionId,
                    quantity: transactionInput.quantity,
                    targetTraits,
                });

                if (!existing) assertNewTargetSupported?.();
                this.assertCompetitionPresetSelection(
                    transactionInput,
                    targetTraits,
                    existing?.competitionPreset?.versionId ?? null,
                );
                if (existing) {
                    this.updateTradingJobById.run({
                        jobId: existing.jobId,
                        status: transactionInput.status,
                    });
                    this.updateBiddingSpecById.run({
                        jobId: existing.jobId,
                        floorWei: transactionInput.floorWei,
                        ceilingWei: transactionInput.ceilingWei,
                        deltaWei: transactionInput.deltaWei,
                        quantity: transactionInput.quantity,
                        targetTraitsJson: JSON.stringify(targetTraits),
                        competitorTraitsJson: null,
                        ...this.biddingPricingPayload(transactionInput),
                    });
                    this.writeCompetitionPresetReference(
                        existing.jobId,
                        transactionInput.competitionPresetVersionId,
                    );
                    const job = this.requireCollectionJobById(existing.jobId);
                    return {
                        job,
                        commands: this.updatedJobCommands(existing, job),
                    };
                }

                const jobId = randomUUID();
                this.insertTradingJob.run({
                    jobId,
                    botKind: TRADING_BOT_KIND.Bidding,
                    chainId: transactionInput.chainId,
                    collectionId: transactionInput.collectionId,
                    status: transactionInput.status,
                    targetKind: TRADING_JOB_TARGET_KIND.Collection,
                    tokenId: null,
                });
                this.insertBiddingSpec.run({
                    jobId,
                    floorWei: transactionInput.floorWei,
                    ceilingWei: transactionInput.ceilingWei,
                    deltaWei: transactionInput.deltaWei,
                    quantity: transactionInput.quantity,
                    targetTraitsJson: JSON.stringify(targetTraits),
                    competitorTraitsJson: null,
                    ...this.biddingPricingPayload(transactionInput),
                });

                this.writeCompetitionPresetReference(
                    jobId,
                    transactionInput.competitionPresetVersionId,
                );
                const job = this.requireCollectionJobById(jobId);
                const command = this.insertCommandRecord(
                    job.jobId,
                    job.status === TRADING_JOB_STATUS.Paused
                        ? TRADING_JOB_COMMAND_KIND.JobPaused
                        : TRADING_JOB_COMMAND_KIND.JobCreated,
                    job.revision,
                    this.collectionJobCommandPayload(job),
                );
                return {
                    job,
                    commands: [command],
                };
            },
        )(input);
    }

    // Runs in the declaration/outbox transaction; pricing-only edits preserve it.
    private writeCompetitionPresetReference(
        jobId: string,
        versionId: string | null | undefined,
    ): void {
        if (versionId === undefined) return;
        db.prepare<[string | null, string]>(
            "UPDATE trading_bidding_job_specs SET competition_preset_version_id = ? WHERE job_id = ?",
        ).run(versionId, jobId);
    }

    private assertCompetitionPresetSelection(
        input: UpsertCollectionBiddingJobInput,
        targetTraits: TradingTraitCriterion[],
        existingVersionId: string | null,
    ): void {
        const versionId = input.competitionPresetVersionId;
        if (versionId == null) return;
        const row = db
            .prepare<
                [string, number, number]
            >("SELECT v.target_traits_json, v.revision, p.revision AS current_revision, p.archived_at FROM trading_bidding_competition_preset_versions v JOIN trading_bidding_competition_presets p ON p.preset_id = v.preset_id WHERE v.version_id = ? AND p.chain_id = ? AND p.collection_id = ?")
            .get(versionId, input.chainId, input.collectionId) as
            | {
                  target_traits_json: string;
                  revision: number;
                  current_revision: number;
                  archived_at: string | null;
              }
            | undefined;
        try {
            assertCompetitionPresetSelection(
                row
                    ? {
                          targetTraits: normalizeCompetitionPresetTarget(
                              JSON.parse(row.target_traits_json),
                          ),
                          revision: row.revision,
                          currentRevision: row.current_revision,
                          archivedAt: row.archived_at,
                      }
                    : null,
                targetTraits,
                versionId === existingVersionId,
            );
        } catch (error) {
            if (error instanceof TraitCompetitionValidationError)
                throw new TradingValidationError(error.message);
            throw error;
        }
    }

    archiveTokenJob(params: {
        chainId: number;
        collectionId: number;
        tokenId: string;
    }): {
        job: PersistedTokenBiddingJobRecord;
        commands: TradingJobCommandRecord[];
    } | null {
        return acceptedWriteTransaction(
            (input: {
                chainId: number;
                collectionId: number;
                tokenId: string;
            }) => {
                const existing = this.getTokenJob({
                    chainId: input.chainId,
                    collectionId: input.collectionId,
                    tokenId: input.tokenId,
                    includeArchived: false,
                });
                if (!existing) {
                    return null;
                }

                const result = this.archiveJobByIdInTransaction({
                    chainId: input.chainId,
                    collectionId: input.collectionId,
                    jobId: existing.jobId,
                });
                return result?.job.targetKind === TRADING_JOB_TARGET_KIND.Token
                    ? { job: result.job, commands: result.commands }
                    : null;
            },
        )(params);
    }

    archiveJobById(params: {
        chainId: number;
        collectionId: number;
        jobId: string;
    }): {
        job: PersistedBiddingJobRecord;
        commands: TradingJobCommandRecord[];
    } | null {
        return acceptedWriteTransaction(
            (input: { chainId: number; collectionId: number; jobId: string }) =>
                this.archiveJobByIdInTransaction(input),
        )(params);
    }

    updateJobsPricingById(inputs: UpdateBiddingJobPricingByIdInput[]): {
        jobs: PersistedBiddingJobRecord[];
        commands: TradingJobCommandRecord[];
    } {
        return acceptedWriteTransaction(
            (transactionInputs: UpdateBiddingJobPricingByIdInput[]) => {
                const jobs: PersistedBiddingJobRecord[] = [];
                const commands: TradingJobCommandRecord[] = [];
                for (const input of transactionInputs) {
                    const result =
                        this.updateJobPricingByIdInTransaction(input);
                    if (!result) {
                        continue;
                    }
                    jobs.push(result.job);
                    commands.push(...result.commands);
                }
                return { jobs, commands };
            },
        )(inputs);
    }

    listPendingCommands(params: { limit: number }): TradingJobCommandRecord[] {
        const rows = this.selectPendingCommands.all({
            botKind: TRADING_BOT_KIND.Bidding,
            limit: params.limit,
        }) as TradingJobCommandRow[];
        return rows.map((row) => this.mapCommandRow(row));
    }

    private requireTokenJobById(jobId: string): PersistedTokenBiddingJobRecord {
        const job = this.getJobById(jobId);
        if (!job || job.targetKind !== TRADING_JOB_TARGET_KIND.Token) {
            throw new Error(
                `Expected persisted token bidding job to exist for jobId=${jobId}`,
            );
        }
        return job;
    }

    private archiveJobByIdInTransaction(params: {
        chainId: number;
        collectionId: number;
        jobId: string;
    }): {
        job: PersistedBiddingJobRecord;
        commands: TradingJobCommandRecord[];
    } | null {
        const existing = this.getJobById(params.jobId);
        if (
            !existing ||
            existing.chainId !== params.chainId ||
            existing.collectionId !== params.collectionId ||
            existing.status === TRADING_JOB_STATUS.Archived
        ) {
            return null;
        }

        const activeOrder = this.loadTrackedActiveOrder(existing);
        const cancellationPayload = this.biddingJobCancellationCommandPayload(
            existing,
            activeOrder,
        );
        this.archiveTradingJobById.run({ jobId: existing.jobId });
        this.recordCancellationRequest(existing, activeOrder);

        const job = this.requireBiddingJobById(existing.jobId);
        const payload = this.biddingJobCommandPayload(job);
        const cancelCommand = this.insertCommandRecord(
            job.jobId,
            TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            job.revision,
            cancellationPayload,
        );
        const archivedCommand = this.insertCommandRecord(
            job.jobId,
            TRADING_JOB_COMMAND_KIND.JobArchived,
            job.revision,
            payload,
        );
        return {
            job,
            commands: [cancelCommand, archivedCommand],
        };
    }

    private updateJobPricingByIdInTransaction(
        input: UpdateBiddingJobPricingByIdInput,
    ): {
        job: PersistedBiddingJobRecord;
        commands: TradingJobCommandRecord[];
    } | null {
        const existing = this.getJobById(input.jobId);
        if (
            !existing ||
            existing.chainId !== input.chainId ||
            existing.collectionId !== input.collectionId ||
            existing.status === TRADING_JOB_STATUS.Archived
        ) {
            return null;
        }

        this.updateTradingJobById.run({
            jobId: existing.jobId,
            status: existing.status,
        });
        this.updateBiddingSpecById.run({
            jobId: existing.jobId,
            floorWei: input.floorWei,
            ceilingWei: input.ceilingWei,
            deltaWei: input.deltaWei,
            ...this.biddingSpecTargetPayload(existing),
            priceTierId: input.priceTierId,
            pricingSourceJson: JSON.stringify(input.pricingSource),
        });

        const job = this.requireBiddingJobById(existing.jobId);
        return { job, commands: this.updatedJobCommands(existing, job) };
    }

    // Every declaration update uses the same reconciliation and exact-order
    // cancellation behavior, including both bulk reapply operations.
    private updatedJobCommands(
        existing: PersistedBiddingJobRecord,
        job: PersistedBiddingJobRecord,
    ): TradingJobCommandRecord[] {
        const commandKind =
            job.status === TRADING_JOB_STATUS.Paused
                ? TRADING_JOB_COMMAND_KIND.JobPaused
                : TRADING_JOB_COMMAND_KIND.JobUpdated;
        const commands: TradingJobCommandRecord[] = [];
        if (job.status === TRADING_JOB_STATUS.Paused) {
            const activeOrder = this.loadTrackedActiveOrder(existing);
            this.recordCancellationRequest(existing, activeOrder);
            commands.push(
                this.insertCommandRecord(
                    job.jobId,
                    TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
                    job.revision,
                    this.biddingJobCancellationCommandPayload(
                        existing,
                        activeOrder,
                    ),
                ),
            );
        }
        commands.push(
            this.insertCommandRecord(
                job.jobId,
                commandKind,
                job.revision,
                this.biddingJobCommandPayload(job),
            ),
        );
        return commands;
    }

    private requireBiddingJobById(jobId: string): PersistedBiddingJobRecord {
        const job = this.getJobById(jobId);
        if (!job) {
            throw new Error(
                `Expected persisted bidding job to exist for jobId=${jobId}`,
            );
        }
        return job;
    }

    private upsertTokenJobInTransaction(
        transactionInput: UpsertTokenBiddingJobInput,
    ): {
        job: PersistedTokenBiddingJobRecord;
        commands: TradingJobCommandRecord[];
    } {
        const existing = this.getTokenJob({
            chainId: transactionInput.chainId,
            collectionId: transactionInput.collectionId,
            tokenId: transactionInput.tokenId,
            includeArchived: false,
        });

        if (existing) {
            this.updateTradingJobById.run({
                jobId: existing.jobId,
                status: transactionInput.status,
            });
            this.updateBiddingSpecById.run({
                jobId: existing.jobId,
                floorWei: transactionInput.floorWei,
                ceilingWei: transactionInput.ceilingWei,
                deltaWei: transactionInput.deltaWei,
                quantity: null,
                targetTraitsJson: null,
                competitorTraitsJson: null,
                ...this.biddingPricingPayload(transactionInput),
            });

            const job = this.requireTokenJobById(existing.jobId);
            return { job, commands: this.updatedJobCommands(existing, job) };
        }

        const jobId = randomUUID();
        this.insertTradingJob.run({
            jobId,
            botKind: TRADING_BOT_KIND.Bidding,
            chainId: transactionInput.chainId,
            collectionId: transactionInput.collectionId,
            status: transactionInput.status,
            targetKind: TRADING_JOB_TARGET_KIND.Token,
            tokenId: transactionInput.tokenId,
        });
        this.insertBiddingSpec.run({
            jobId,
            floorWei: transactionInput.floorWei,
            ceilingWei: transactionInput.ceilingWei,
            deltaWei: transactionInput.deltaWei,
            quantity: null,
            targetTraitsJson: null,
            competitorTraitsJson: null,
            ...this.biddingPricingPayload(transactionInput),
        });

        const job = this.requireTokenJobById(jobId);
        const command = this.insertCommandRecord(
            job.jobId,
            job.status === TRADING_JOB_STATUS.Paused
                ? TRADING_JOB_COMMAND_KIND.JobPaused
                : TRADING_JOB_COMMAND_KIND.JobCreated,
            job.revision,
            this.tokenJobCommandPayload(job),
        );
        return {
            job,
            commands: [command],
        };
    }

    private tokenJobCommandPayload(
        job: PersistedTokenBiddingJobRecord,
    ): Record<string, unknown> {
        return {
            chainId: job.chainId,
            collectionId: job.collectionId,
            tokenId: job.tokenId,
            jobId: job.jobId,
        };
    }

    private loadTrackedActiveOrder(
        job: PersistedBiddingJobRecord,
    ): TrackedActiveBiddingOrder | null {
        const row = this.selectJobById.get({
            botKind: TRADING_BOT_KIND.Bidding,
            jobId: job.jobId,
        }) as BiddingJobRow | undefined;
        if (!row?.active_order_id) return null;
        // Strategy/API state still requires the current spec revision; exact-order cancellation does not.
        const runtime = this.mapRuntimeState(row, false);
        return runtime
            ? {
                  jobRevision: row.runtime_job_revision ?? job.revision,
                  runtime: { ...runtime, activeOrderId: row.active_order_id },
              }
            : null;
    }

    private recordCancellationRequest(
        job: PersistedBiddingJobRecord,
        activeOrder: TrackedActiveBiddingOrder | null,
    ): void {
        if (!activeOrder) {
            return;
        }
        const { runtime } = activeOrder;

        const maker = this.selectKnownBiddingMaker.get({
            chainId: job.chainId,
            botKind: TRADING_BOT_KIND.Bidding,
        }) as { address: string } | undefined;
        const makerAddress = maker?.address?.trim().toLowerCase();
        if (!makerAddress) {
            return;
        }

        const now = new Date().toISOString();
        // Record the operator-visible cancellation request before the bot processes the marketplace side effect.
        this.insertCancellationRequest.run({
            orderId: runtime.activeOrderId,
            jobId: job.jobId,
            jobRevision: activeOrder.jobRevision,
            makerAddress,
            priceWei: runtime.currentPriceWei,
            protocolAddress: runtime.activeProtocolAddress,
            placedAt: runtime.activeOrderPlacedAt,
            expirationTimeMs: runtime.activeExpirationTimeMs,
            requestedAt: now,
            cancelOrigin: TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand,
            updatedAt: now,
        });
    }

    private requireCollectionJobById(
        jobId: string,
    ): PersistedCollectionBiddingJobRecord {
        const job = this.getJobById(jobId);
        if (!job || job.targetKind !== TRADING_JOB_TARGET_KIND.Collection) {
            throw new Error(
                `Expected persisted collection bidding job to exist for jobId=${jobId}`,
            );
        }
        return job;
    }

    private findActiveCollectionJob(params: {
        chainId: number;
        collectionId: number;
        quantity: number;
        targetTraits: TradingTraitCriterion[];
    }): PersistedCollectionBiddingJobRecord | null {
        const targetTraitsKey = this.traitCriteriaKey(params.targetTraits);
        for (const job of this.listCollectionJobs({
            chainId: params.chainId,
            collectionId: params.collectionId,
        })) {
            if (
                job.targetKind === TRADING_JOB_TARGET_KIND.Collection &&
                job.quantity === params.quantity &&
                this.traitCriteriaKey(job.targetTraits) === targetTraitsKey
            ) {
                return job;
            }
        }
        return null;
    }

    private collectionJobCommandPayload(
        job: PersistedNonTokenBiddingJobRecord,
    ): Record<string, unknown> {
        return {
            chainId: job.chainId,
            collectionId: job.collectionId,
            quantity: job.quantity,
            targetTraits: job.targetTraits,
            ...(job.targetKind === TRADING_JOB_TARGET_KIND.CompetitiveTrait
                ? { competitorTraits: job.competitorTraits }
                : {}),
            jobId: job.jobId,
        };
    }

    private biddingJobCommandPayload(
        job: PersistedBiddingJobRecord,
    ): Record<string, unknown> {
        if (job.targetKind === TRADING_JOB_TARGET_KIND.Token) {
            return this.tokenJobCommandPayload(job);
        }
        return this.collectionJobCommandPayload(job);
    }

    private biddingJobCancellationCommandPayload(
        job: PersistedBiddingJobRecord,
        activeOrder: TrackedActiveBiddingOrder | null,
    ): Record<string, unknown> {
        const payload = this.biddingJobCommandPayload(job);
        if (!activeOrder) {
            return payload;
        }
        const { runtime } = activeOrder;

        return {
            ...payload,
            activeOrderJobRevision: activeOrder.jobRevision,
            activeOrderId: runtime.activeOrderId,
            activeProtocolAddress: runtime.activeProtocolAddress,
            activeOrderPlacedAt: runtime.activeOrderPlacedAt,
            currentPriceWei: runtime.currentPriceWei,
            activeExpirationTimeMs: runtime.activeExpirationTimeMs,
        };
    }

    private persistedJobTarget(
        job: PersistedBiddingJobRecord,
    ): TradingBiddingJobTargetDescriptor {
        if (job.targetKind === TRADING_JOB_TARGET_KIND.Token) {
            return {
                targetKind: TRADING_JOB_TARGET_KIND.Token,
                tokenId: job.tokenId,
            };
        }
        if (job.targetKind === TRADING_JOB_TARGET_KIND.Collection) {
            return {
                targetKind: TRADING_JOB_TARGET_KIND.Collection,
                quantity: job.quantity,
                targetTraits: job.targetTraits,
            };
        }
        return {
            targetKind: TRADING_JOB_TARGET_KIND.CompetitiveTrait,
            quantity: job.quantity,
            targetTraits: job.targetTraits,
            competitorTraits: job.competitorTraits,
        };
    }

    private normalizeTraitCriteria(
        traits: TradingTraitCriterion[],
    ): TradingTraitCriterion[] {
        return normalizeTradingTraitCriteria(traits);
    }

    private traitCriteriaKey(traits: TradingTraitCriterion[]): string {
        return tradingTraitCriteriaKey(traits);
    }

    private biddingSpecTargetPayload(job: PersistedBiddingJobRecord): {
        quantity: number | null;
        targetTraitsJson: string | null;
        competitorTraitsJson: string | null;
    } {
        if (job.targetKind === TRADING_JOB_TARGET_KIND.Token) {
            return {
                quantity: null,
                targetTraitsJson: null,
                competitorTraitsJson: null,
            };
        }
        return {
            quantity: job.quantity,
            targetTraitsJson: JSON.stringify(job.targetTraits),
            competitorTraitsJson:
                job.targetKind === TRADING_JOB_TARGET_KIND.CompetitiveTrait
                    ? JSON.stringify(job.competitorTraits)
                    : null,
        };
    }

    private insertCommandRecord(
        jobId: string,
        commandKind: TradingJobCommandKind,
        requestedRevision: number,
        payload: Record<string, unknown>,
    ): TradingJobCommandRecord {
        const acceptedOperationId = persistAcceptedOperation();
        bindJobToAcceptedPolicy(jobId, requestedRevision, acceptedOperationId);
        const payloadJson = JSON.stringify(payload);
        const result = this.insertCommand.run({
            jobId,
            botKind: TRADING_BOT_KIND.Bidding,
            commandKind,
            status: TRADING_JOB_COMMAND_STATUS.Pending,
            requestedRevision,
            payloadJson,
            acceptedOperationId,
        });
        const commandId = Number(result.lastInsertRowid);
        const row = db
            .prepare<{
                commandId: number;
            }>(
                "SELECT command_id, job_id, bot_kind, command_kind, status, requested_revision, payload_json, attempts, last_error, created_at, claimed_at, completed_at " +
                    "FROM trading_job_commands WHERE command_id = @commandId LIMIT 1",
            )
            .get({ commandId }) as TradingJobCommandRow | undefined;
        if (!row) {
            throw new Error(
                `Failed to reload trading job command ${commandId}`,
            );
        }
        return this.mapCommandRow(row);
    }

    private mapBiddingJobRow(row: BiddingJobRow): PersistedBiddingJobRecord {
        const runtime = this.mapRuntimeState(row);
        const base = {
            jobId: row.job_id,
            botKind: TRADING_BOT_KIND.Bidding,
            chainId: row.chain_id,
            collectionId: row.collection_id,
            collectionSlug: row.collection_slug,
            collectionOpenseaSlug: row.collection_opensea_slug,
            collectionAddress: row.collection_address,
            status: row.status as PersistedBiddingJobRecord["status"],
            floorWei: row.floor_wei,
            ceilingWei: row.ceiling_wei,
            deltaWei: row.delta_wei,
            priceTierId: row.price_tier_id,
            pricingSource: this.parsePricingSourceJson(
                row.pricing_source_json,
                row.job_id,
            ),
            revision: row.revision,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            archivedAt: row.archived_at,
            runtime,
        };

        const targetTraits = this.parseTraitCriteriaJson(
            row.target_traits_json,
        );
        const competitorTraits = this.parseTraitCriteriaJson(
            row.competitor_traits_json,
        );

        if (row.target_kind === TRADING_JOB_TARGET_KIND.Token) {
            if (!row.token_id) {
                throw new Error(
                    `Invalid persisted token bidding job: missing token_id for jobId=${row.job_id}`,
                );
            }
            return {
                ...base,
                targetKind: TRADING_JOB_TARGET_KIND.Token,
                tokenId: row.token_id,
                quantity: null,
                targetTraits: [],
                competitorTraits: [],
            };
        }

        if (row.target_kind === TRADING_JOB_TARGET_KIND.Collection) {
            if (row.quantity === null || row.quantity <= 0) {
                throw new Error(
                    `Invalid persisted collection bidding job: missing quantity for jobId=${row.job_id}`,
                );
            }
            return {
                ...base,
                targetKind: TRADING_JOB_TARGET_KIND.Collection,
                tokenId: null,
                quantity: row.quantity,
                targetTraits,
                competitionPreset: mapBiddingCompetitionPresetRow(
                    row,
                    { chainId: row.chain_id, collectionId: row.collection_id },
                    targetTraits,
                ),
                competitorTraits: [],
            };
        }

        if (row.target_kind === TRADING_JOB_TARGET_KIND.CompetitiveTrait) {
            if (row.quantity === null || row.quantity <= 0) {
                throw new Error(
                    `Invalid persisted competitive-trait bidding job: missing quantity for jobId=${row.job_id}`,
                );
            }
            return {
                ...base,
                targetKind: TRADING_JOB_TARGET_KIND.CompetitiveTrait,
                tokenId: null,
                quantity: row.quantity,
                targetTraits,
                competitorTraits,
            };
        }

        throw new Error(
            `Unsupported persisted bidding job target_kind=${String(row.target_kind)}`,
        );
    }

    private mapRuntimeState(
        row: BiddingJobRow,
        requireCurrentRevision = true,
    ): PersistedBiddingJobRuntimeState | null {
        if (
            !row.runtime_updated_at ||
            (requireCurrentRevision &&
                row.runtime_job_revision !== row.revision)
        ) {
            return null;
        }

        return {
            currentPriceWei: row.current_price_wei,
            activeOrderId: row.active_order_id,
            activeProtocolAddress: row.active_protocol_address,
            activeOrderPlacedAt: row.active_order_placed_at,
            activeOrderVerifiedAt: row.active_order_verified_at,
            activeExpirationTimeMs: row.active_expiration_time_ms,
            bidPosition: parseRuntimeBidPosition(row.bid_position),
            bidConstraints: parseRuntimeBidConstraints(
                row.bid_constraints_json,
            ),
            competitorPriceWei: row.competitor_price_wei,
            lastRunAt: row.last_run_at,
            lastError: row.last_error,
            policyDeferral:
                isTradingBiddingPolicyDeferralReason(
                    row.policy_deferral_reason,
                ) &&
                row.policy_deferral_until &&
                row.policy_deferral_until.trim() !== ""
                    ? {
                          reason: row.policy_deferral_reason,
                          until: row.policy_deferral_until,
                          blockedPriceWei:
                              row.policy_deferral_blocked_price_wei,
                      }
                    : null,
            cancellationRequestedAt: row.cancellation_requested_at,
            cancellationCompletedAt: row.cancellation_completed_at,
            cancellationError: row.cancellation_error,
            updatedAt: row.runtime_updated_at,
        };
    }

    private mapCommandRow(row: TradingJobCommandRow): TradingJobCommandRecord {
        return {
            commandId: row.command_id,
            jobId: row.job_id,
            botKind: row.bot_kind,
            commandKind: row.command_kind,
            status: row.status,
            requestedRevision: row.requested_revision,
            payload: this.parseCommandPayload(row.payload_json, row.command_id),
            attempts: row.attempts,
            lastError: row.last_error,
            createdAt: row.created_at,
            claimedAt: row.claimed_at,
            completedAt: row.completed_at,
        };
    }

    private parseTraitCriteriaJson(
        value: string | null,
    ): TradingTraitCriterion[] {
        if (!value) {
            return [];
        }

        try {
            const parsed = JSON.parse(value);
            if (!Array.isArray(parsed)) {
                return [];
            }
            return parsed.flatMap((entry) => {
                const record = entry as { type?: unknown; value?: unknown };
                if (
                    typeof record.type !== "string" ||
                    typeof record.value !== "string"
                ) {
                    return [];
                }
                return [
                    {
                        type: record.type,
                        value: record.value,
                    },
                ];
            });
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            throw new Error(
                `Invalid persisted bidding trait JSON: ${message}. value=${value}`,
            );
        }
    }

    private biddingPricingPayload(input: {
        priceTierId?: string | null;
        pricingSource?: TradingBiddingJobPricingSource | null;
    }): {
        priceTierId: string | null;
        pricingSourceJson: string | null;
    } {
        const pricingSource = input.pricingSource ?? {
            kind: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual,
        };
        return {
            priceTierId: input.priceTierId ?? null,
            pricingSourceJson: JSON.stringify(pricingSource),
        };
    }

    private parsePricingSourceJson(
        value: string | null,
        jobId: string,
    ): TradingBiddingJobPricingSource | null {
        if (!value) {
            return null;
        }
        try {
            const parsed = JSON.parse(value) as TradingBiddingJobPricingSource;
            if (
                parsed.kind !==
                    TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual &&
                parsed.kind !==
                    TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.PriceTier
            ) {
                throw new Error("unsupported kind");
            }
            return parsed;
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            throw new Error(
                `Invalid persisted bidding pricing source JSON for jobId=${jobId}: ${message}. value=${value}`,
            );
        }
    }

    private parseCommandPayload(
        payloadJson: string,
        commandId: number,
    ): Record<string, unknown> {
        try {
            const parsed = JSON.parse(payloadJson);
            return parsed && typeof parsed === "object"
                ? (parsed as Record<string, unknown>)
                : {};
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            throw new Error(
                `Invalid trading job command payload for commandId=${commandId}: ${message}`,
            );
        }
    }
}

function parseRuntimeBidPosition(
    value: string | null,
): TradingBiddingJobRuntimeBidPosition | null {
    return isTradingBiddingJobRuntimeBidPosition(value) ? value : null;
}

function parseRuntimeBidConstraints(
    value: string | null,
): TradingBiddingJobRuntimeConstraint[] {
    if (!value) {
        return [];
    }

    try {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed.flatMap((entry) =>
            isTradingBiddingJobRuntimeConstraint(entry) ? [entry] : [],
        );
    } catch {
        return [];
    }
}
