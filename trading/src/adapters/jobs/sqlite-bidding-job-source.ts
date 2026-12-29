import {
    isBiddingQuantity,
    isBiddingWeiAmount,
} from "@artgod/shared/config/bidding";
import {
    isOpenSeaBiddingCollectionReady,
    isReservedOpenSeaCollectionAddress,
} from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import { db } from "@artgod/shared/database";
import {
    BIDDING_COMPETITION_PRESET_SQL,
    mapBiddingCompetitionPresetRow,
    type BiddingCompetitionPresetRow,
} from "@artgod/shared/database/bidding-competition-presets";
import type { BetterSqlite3NamedStatement } from "@artgod/shared/database";
import {
    TRADING_BOT_KIND,
    TRADING_JOB_STATUS,
    TRADING_JOB_TARGET_KIND,
    isTradingBiddingPolicyDeferralReason,
    type TradingJobStatus,
} from "@artgod/shared/types";
import type {
    BiddingJobSource,
    BiddingJobSourceRecord,
} from "../../application/use-cases/bidding/bidding-job-source.js";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
    type TraitSelector,
    type TraitTarget,
} from "../../domain/market/strategy/job.js";
import {
    BIDDING_LOG_COMPONENT,
    createBiddingComponentLogger,
} from "../../utils/bidding-log.js";

const log = createBiddingComponentLogger(
    BIDDING_LOG_COMPONENT.SqliteBiddingJobSource,
);

type EnabledRevisionRow = {
    job_id: string;
    revision: number;
    collection_status: string;
    collection_opensea_slug: string | null;
    opensea_ready_at: string | null;
    collection_address: string;
};

function collectionAllowsPlacement(row: EnabledRevisionRow): boolean {
    return (
        isOpenSeaBiddingCollectionReady({
            status: row.collection_status,
            openseaSlug: row.collection_opensea_slug,
            openseaReadyAt: row.opensea_ready_at,
        }) && !isReservedOpenSeaCollectionAddress(row.collection_address)
    );
}

type BiddingJobRow = BiddingCompetitionPresetRow &
    EnabledRevisionRow & {
        collection_id: number;
        collection_slug: string;
        token_scope_kind: BidderJob["tokenScopeKind"];
        status: TradingJobStatus;
        target_kind:
            | keyof typeof TRADING_JOB_TARGET_KIND
            | (typeof TRADING_JOB_TARGET_KIND)[keyof typeof TRADING_JOB_TARGET_KIND];
        token_id: string | null;
        floor_wei: string;
        ceiling_wei: string;
        delta_wei: string;
        quantity: number | null;
        target_traits_json: string | null;
        competitor_traits_json: string | null;
        current_price_wei: string | null;
        runtime_job_revision: number | null;
        active_order_id: string | null;
        active_protocol_address: string | null;
        active_order_placed_at: string | null;
        active_order_verified_at: string | null;
        active_expiration_time_ms: number | null;
        policy_deferral_reason: string | null;
        policy_deferral_until: string | null;
        policy_deferral_blocked_price_wei: string | null;
        runtime_updated_at: string | null;
    };

type JobLookup = { botKind: typeof TRADING_BOT_KIND.Bidding; chainId: number };
type EnabledLookup = JobLookup & { status: typeof TRADING_JOB_STATUS.Enabled };

export class SqliteBiddingJobSource implements BiddingJobSource {
    private readonly selectEnabledJobs: BetterSqlite3NamedStatement<EnabledLookup>;
    private readonly selectJobById: BetterSqlite3NamedStatement<
        JobLookup & { jobId: string }
    >;
    private readonly selectRevisions: BetterSqlite3NamedStatement<EnabledLookup>;
    private readonly selectRevision: BetterSqlite3NamedStatement<
        EnabledLookup & { jobId: string }
    >;
    private readonly enabled: EnabledLookup;

    constructor(private readonly chainId: number) {
        this.enabled = {
            botKind: TRADING_BOT_KIND.Bidding,
            chainId,
            status: TRADING_JOB_STATUS.Enabled,
        };
        // Schedule pruning and the last check before placement need no trait,
        // competition or runtime data. Every spec edit advances the revision.
        const revisionFields =
            "SELECT j.job_id, j.revision, c.status AS collection_status, c.opensea_slug AS collection_opensea_slug, c.opensea_ready_at, c.address AS collection_address ";
        const jobs =
            "FROM trading_jobs j " +
            "JOIN trading_bidding_job_specs s ON s.job_id = j.job_id " +
            "JOIN collections c ON c.collection_id = j.collection_id AND c.chain_id = j.chain_id ";
        const where = "WHERE j.bot_kind = @botKind AND j.chain_id = @chainId ";
        const enabled = where + "AND j.status = @status ";
        const jobId = "AND j.job_id = @jobId";
        this.selectRevisions = db.prepare<EnabledLookup>(
            revisionFields + jobs + enabled,
        );
        this.selectRevision = db.prepare<EnabledLookup & { jobId: string }>(
            revisionFields + jobs + enabled + jobId,
        );

        const selectFields =
            revisionFields +
            ", j.status, c.collection_id, c.slug AS collection_slug, c.token_scope_kind, " +
            "j.target_kind, j.token_id, s.floor_wei, s.ceiling_wei, s.delta_wei, s.quantity, s.target_traits_json, s.competitor_traits_json, " +
            BIDDING_COMPETITION_PRESET_SQL.fields +
            "r.current_price_wei, r.job_revision AS runtime_job_revision, r.active_order_id, r.active_protocol_address, r.active_order_placed_at, r.active_order_verified_at, r.active_expiration_time_ms, r.policy_deferral_reason, r.policy_deferral_until, r.policy_deferral_blocked_price_wei, r.updated_at AS runtime_updated_at " +
            jobs +
            BIDDING_COMPETITION_PRESET_SQL.joins +
            "LEFT JOIN trading_bidding_job_runtime_state r ON r.job_id = j.job_id ";

        this.selectEnabledJobs = db.prepare<EnabledLookup>(
            selectFields + enabled + "ORDER BY j.job_id ASC",
        );
        this.selectJobById = db.prepare<JobLookup & { jobId: string }>(
            selectFields + where + jobId,
        );
    }

    getEnabledRevision(jobId: string): number | null {
        const row = this.selectRevision.get({ ...this.enabled, jobId }) as
            | EnabledRevisionRow
            | undefined;
        return row && collectionAllowsPlacement(row) ? row.revision : null;
    }

    getEnabledRevisions(): Map<string, number> {
        const revisions = new Map<string, number>();
        for (const value of this.selectRevisions.iterate(this.enabled)) {
            const row = value as EnabledRevisionRow;
            if (collectionAllowsPlacement(row))
                revisions.set(row.job_id, row.revision);
        }
        return revisions;
    }

    async loadEnabledJobs(): Promise<BidderJob[]> {
        const rows = this.selectEnabledJobs.iterate(this.enabled);
        // A missing marketplace identity prevents placement but must not hide tracked cancellations.
        const jobs: BidderJob[] = [];
        for (const value of rows) {
            const job = this.mapForPlacement(value as BiddingJobRow);
            if (job) jobs.push(job);
        }
        return jobs;
    }

    async loadJobById(jobId: string): Promise<BiddingJobSourceRecord | null> {
        // Read one declared bidding job by id so command reconciliation can resolve archived or paused jobs too.
        const row = this.selectJobById.get({
            botKind: TRADING_BOT_KIND.Bidding,
            chainId: this.chainId,
            jobId,
        }) as BiddingJobRow | undefined;
        return row ? this.mapJobRecord(row) : null;
    }

    async loadEnabledJobById(jobId: string): Promise<BidderJob | null> {
        const row = this.selectJobById.get({
            botKind: TRADING_BOT_KIND.Bidding,
            chainId: this.chainId,
            jobId,
        }) as BiddingJobRow | undefined;
        return row?.status === TRADING_JOB_STATUS.Enabled
            ? this.mapForPlacement(row)
            : null;
    }

    private mapForPlacement(row: BiddingJobRow): BidderJob | null {
        // A previously accepted job may no longer be safe to schedule. The
        // cancellation read must still expose its order ID and placing revision.
        if (!collectionAllowsPlacement(row)) {
            log.warn(
                "collectionNotEligible",
                "Skipped bidding job without an eligible live OpenSea collection",
                {
                    jobId: row.job_id,
                    collectionStatus: row.collection_status,
                    openSeaReadyAt: row.opensea_ready_at,
                    reservedAddress: isReservedOpenSeaCollectionAddress(
                        row.collection_address,
                    ),
                },
            );
            return null;
        }
        const pricing = this.parsePricing(row);
        if (
            !isBiddingWeiAmount(pricing.floor) ||
            !isBiddingWeiAmount(pricing.ceiling) ||
            !isBiddingWeiAmount(pricing.delta) ||
            pricing.floor > pricing.ceiling ||
            (row.target_kind !== TRADING_JOB_TARGET_KIND.Token &&
                !isBiddingQuantity(row.quantity))
        ) {
            log.warn(
                "invalidBiddingLimits",
                "Skipped bidding job with out-of-range pricing or quantity",
                { jobId: row.job_id },
            );
            return null;
        }
        return this.mapJobRow(row, true, pricing);
    }

    private mapJobRecord(row: BiddingJobRow): BiddingJobSourceRecord {
        return {
            // Cancellation must still resolve tracked orders when marketplace identity is unavailable.
            job: this.mapJobRow(row, false, this.parsePricing(row)),
            status: row.status,
            revision: row.revision,
            activeOrderJobRevision: row.active_order_id
                ? row.runtime_job_revision
                : null,
        };
    }

    private parsePricing(row: BiddingJobRow): BidderJob["config"] {
        return {
            floor: this.parseWei(row.floor_wei, "floor_wei", row.job_id),
            ceiling: this.parseWei(row.ceiling_wei, "ceiling_wei", row.job_id),
            delta: this.parseWei(row.delta_wei, "delta_wei", row.job_id),
        };
    }

    private mapJobRow(
        row: BiddingJobRow,
        forBidding: boolean,
        pricing: BidderJob["config"],
    ): BidderJob {
        return {
            id: this.parseNonEmptyString(row.job_id, "job_id"),
            revision: row.revision,
            network: "eth",
            tokenScopeKind: row.token_scope_kind,
            collectionId: this.parseCollectionId(row.collection_id, row.job_id),
            collectionAddress: this.parseAddress(
                row.collection_address,
                `collection_address for jobId=${row.job_id}`,
            ),
            collectionSlug: forBidding
                ? this.parseNonEmptyString(
                      row.collection_opensea_slug,
                      `collection_opensea_slug for jobId=${row.job_id}`,
                  )
                : (this.parseOptionalCollectionSlug(
                      row.collection_opensea_slug,
                  ) ??
                  this.parseNonEmptyString(
                      row.collection_slug,
                      `collection_slug for jobId=${row.job_id}`,
                  )),
            target: this.mapTarget(row),
            config: {
                ...pricing,
                ...(row.target_kind === TRADING_JOB_TARGET_KIND.Collection
                    ? {
                          extraCompetitionTraits:
                              mapBiddingCompetitionPresetRow(
                                  row,
                                  {
                                      chainId: this.chainId,
                                      collectionId: row.collection_id,
                                  },
                                  this.parseTraitTargets(
                                      row.target_traits_json,
                                      `target_traits_json for jobId=${row.job_id}`,
                                  ).map((trait) => ({
                                      type: trait.type,
                                      value: trait.value,
                                  })),
                              )?.extraCompetitionTraits ?? [],
                      }
                    : {}),
            },
            state: this.mapRuntimeState(row, forBidding),
        };
    }

    private parseCollectionId(value: number, jobId: string): number {
        if (!Number.isSafeInteger(value) || value <= 0) {
            throw new Error(
                `Invalid collection_id for jobId=${jobId}: ${value}`,
            );
        }
        return value;
    }

    private parseOptionalCollectionSlug(value: string | null): string | null {
        const normalized = value?.trim();
        return normalized ? normalized : null;
    }

    private mapRuntimeState(
        row: BiddingJobRow,
        requireCurrentRevision: boolean,
    ): BidderJob["state"] {
        if (
            !row.runtime_updated_at ||
            (requireCurrentRevision &&
                row.runtime_job_revision !== row.revision)
        ) {
            return {};
        }

        const policyDeferral =
            isTradingBiddingPolicyDeferralReason(row.policy_deferral_reason) &&
            row.policy_deferral_until &&
            row.policy_deferral_until.trim() !== ""
                ? {
                      reason: row.policy_deferral_reason,
                      until: row.policy_deferral_until,
                      blockedPriceWei: row.policy_deferral_blocked_price_wei,
                  }
                : undefined;

        return {
            activeOrderId:
                row.active_order_id && row.active_order_id.trim() !== ""
                    ? row.active_order_id
                    : undefined,
            activeProtocolAddress:
                row.active_protocol_address &&
                row.active_protocol_address.trim() !== ""
                    ? row.active_protocol_address
                    : undefined,
            activeOrderPlacedAt:
                row.active_order_placed_at &&
                row.active_order_placed_at.trim() !== ""
                    ? row.active_order_placed_at
                    : undefined,
            activeOrderVerifiedAt:
                row.active_order_verified_at &&
                row.active_order_verified_at.trim() !== ""
                    ? row.active_order_verified_at
                    : undefined,
            currentPrice: this.parseOptionalWei(
                row.current_price_wei,
                "current_price_wei",
                row.job_id,
            ),
            activeExpirationTimeMs:
                typeof row.active_expiration_time_ms === "number"
                    ? row.active_expiration_time_ms
                    : undefined,
            ...(policyDeferral ? { policyDeferral } : {}),
        };
    }

    private mapTarget(row: BiddingJobRow): BidderJob["target"] {
        if (row.target_kind === TRADING_JOB_TARGET_KIND.Token) {
            return {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: this.parseNonEmptyString(
                    row.token_id,
                    `token_id for jobId=${row.job_id}`,
                ),
            };
        }

        if (row.target_kind === TRADING_JOB_TARGET_KIND.Collection) {
            const traits = this.parseTraitTargets(
                row.target_traits_json,
                `target_traits_json for jobId=${row.job_id}`,
            );
            return {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: this.parseQuantity(row.quantity, row.job_id),
                ...(traits.length > 0 ? { traits } : {}),
            };
        }

        if (row.target_kind === TRADING_JOB_TARGET_KIND.CompetitiveTrait) {
            const targetTraits = this.parseTraitTargets(
                row.target_traits_json,
                `target_traits_json for jobId=${row.job_id}`,
            );
            if (targetTraits.length !== 1) {
                throw new Error(
                    `Invalid competitive-trait bidding job: expected exactly one target trait for jobId=${row.job_id}`,
                );
            }

            return {
                type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                quantity: this.parseQuantity(row.quantity, row.job_id),
                targetTrait: targetTraits[0],
                competitorTraits: this.parseTraitSelectors(
                    row.competitor_traits_json,
                    `competitor_traits_json for jobId=${row.job_id}`,
                ),
            };
        }

        throw new Error(
            `Unsupported persisted bidding job target_kind=${String(row.target_kind)} for jobId=${row.job_id}`,
        );
    }

    private parseAddress(value: string | null, name: string): string {
        const normalized = this.parseNonEmptyString(value, name).toLowerCase();
        if (!/^0x[a-f0-9]{40}$/.test(normalized)) {
            throw new Error(`Invalid ${name}: ${value}`);
        }
        return normalized;
    }

    private parseNonEmptyString(value: string | null, name: string): string {
        if (typeof value !== "string" || value.trim() === "") {
            throw new Error(`Invalid ${name}: expected a non-empty string`);
        }
        return value.trim();
    }

    private parseWei(value: string, field: string, jobId: string): bigint {
        try {
            return BigInt(value);
        } catch {
            throw new Error(
                `Invalid persisted bidding ${field}: expected wei string for jobId=${jobId}`,
            );
        }
    }

    private parseOptionalWei(
        value: string | null,
        field: string,
        jobId: string,
    ): bigint | undefined {
        if (value === null) {
            return undefined;
        }
        return this.parseWei(value, field, jobId);
    }

    // Only cancellation can reach this mapping with an older, oversized
    // quantity. Placement requires the stricter shared bound above.
    private parseQuantity(value: number | null, jobId: string): number {
        if (value === null || !Number.isInteger(value) || value <= 0) {
            throw new Error(
                `Invalid persisted bidding quantity: expected integer > 0 for jobId=${jobId}`,
            );
        }
        return value;
    }

    private parseTraitTargets(
        value: string | null,
        name: string,
    ): TraitTarget[] {
        return this.parseTraitRecords(value, name).map((trait) => ({
            type: trait.type,
            value: trait.value,
        }));
    }

    private parseTraitSelectors(
        value: string | null,
        name: string,
    ): TraitSelector[] {
        return this.parseTraitRecords(value, name).map((trait) => ({
            type: trait.type,
            value: trait.value,
        }));
    }

    private parseTraitRecords(
        value: string | null,
        name: string,
    ): Array<{ type: string; value: string }> {
        if (!value) {
            return [];
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(value);
        } catch (error) {
            const message =
                error instanceof Error ? error.message : String(error);
            throw new Error(`Invalid ${name}: ${message}`);
        }

        if (!Array.isArray(parsed)) {
            throw new Error(`Invalid ${name}: expected an array`);
        }

        return parsed.map((entry, index) => {
            if (!entry || typeof entry !== "object") {
                throw new Error(
                    `Invalid ${name}[${index}]: expected an object`,
                );
            }

            const record = entry as { type?: unknown; value?: unknown };
            if (
                typeof record.type !== "string" ||
                record.type.trim() === "" ||
                typeof record.value !== "string" ||
                record.value.trim() === ""
            ) {
                throw new Error(
                    `Invalid ${name}[${index}]: expected non-empty type and value`,
                );
            }

            return {
                type: record.type.trim(),
                value: record.value.trim(),
            };
        });
    }
}
