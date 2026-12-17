import { db } from "@artgod/shared/database";
import { runtimeSecurityRequired } from "@artgod/shared/security/runtime-bootstrap";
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
    BiddingJobPolicyReadPort,
} from "../../application/use-cases/bidding/bidding-job-source.js";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
    type TraitSelector,
    type TraitTarget,
} from "../../domain/market/strategy/job.js";
import { BiddingMandate } from "../../domain/bidding-mandate.js";
import { canonicalBiddingJobIdentityMatches } from "../../domain/canonical-bidding-policy.js";

type BiddingJobRow = BiddingCompetitionPresetRow & {
    job_id: string;
    collection_id: number;
    collection_slug: string;
    collection_opensea_slug: string | null;
    collection_address: string;
    status: TradingJobStatus;
    revision: number;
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

export class SqliteBiddingJobSource implements BiddingJobSource {
    private readonly chainId: number;
    private readonly selectEnabledJobs: BetterSqlite3NamedStatement<{
        botKind: typeof TRADING_BOT_KIND.Bidding;
        chainId: number;
        status: typeof TRADING_JOB_STATUS.Enabled;
    }>;
    private readonly selectJobById: BetterSqlite3NamedStatement<{
        botKind: typeof TRADING_BOT_KIND.Bidding;
        chainId: number;
        jobId: string;
    }>;

    constructor(
        private readonly biddingMandate: BiddingMandate,
        private readonly canonicalPolicy?: BiddingJobPolicyReadPort,
    ) {
        this.chainId = biddingMandate.chainId;
        const selectFields =
            "SELECT j.job_id, j.status, j.revision, c.collection_id, c.slug AS collection_slug, c.opensea_slug AS collection_opensea_slug, c.address AS collection_address, " +
            "j.target_kind, j.token_id, s.floor_wei, s.ceiling_wei, s.delta_wei, s.quantity, s.target_traits_json, s.competitor_traits_json, " +
            BIDDING_COMPETITION_PRESET_SQL.fields +
            "r.current_price_wei, r.job_revision AS runtime_job_revision, r.active_order_id, r.active_protocol_address, r.active_order_placed_at, r.active_order_verified_at, r.active_expiration_time_ms, r.policy_deferral_reason, r.policy_deferral_until, r.policy_deferral_blocked_price_wei, r.updated_at AS runtime_updated_at " +
            "FROM trading_jobs j " +
            "JOIN trading_bidding_job_specs s ON s.job_id = j.job_id " +
            BIDDING_COMPETITION_PRESET_SQL.joins +
            "JOIN collections c ON c.collection_id = j.collection_id " +
            "LEFT JOIN trading_bidding_job_runtime_state r ON r.job_id = j.job_id ";

        this.selectEnabledJobs = db.prepare<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            status: typeof TRADING_JOB_STATUS.Enabled;
        }>(
            selectFields +
                "WHERE j.bot_kind = @botKind AND j.chain_id = @chainId AND j.status = @status " +
                "ORDER BY j.job_id ASC",
        ) as BetterSqlite3NamedStatement<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            status: typeof TRADING_JOB_STATUS.Enabled;
        }>;

        this.selectJobById = db.prepare<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            jobId: string;
        }>(
            selectFields +
                "WHERE j.bot_kind = @botKind AND j.chain_id = @chainId AND j.job_id = @jobId " +
                "LIMIT 1",
        ) as BetterSqlite3NamedStatement<{
            botKind: typeof TRADING_BOT_KIND.Bidding;
            chainId: number;
            jobId: string;
        }>;
    }

    async loadEnabledJobs(): Promise<BidderJob[]> {
        const admitted = await this.workloadAdmission();
        const rows = this.selectEnabledJobs.iterate({
            botKind: TRADING_BOT_KIND.Bidding,
            chainId: this.chainId,
            status: TRADING_JOB_STATUS.Enabled,
        });

        // Exclude unauthorized identities before decoding their specs or admitting any market work.
        const jobs: BidderJob[] = [];
        for (const value of rows) {
            const row = value as BiddingJobRow;
            if (admitted(row)) {
                jobs.push(this.mapJobRow(row, true));
            }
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
        const admitted = await this.workloadAdmission(jobId);
        const row = this.selectJobById.get({
            botKind: TRADING_BOT_KIND.Bidding,
            chainId: this.chainId,
            jobId,
        }) as BiddingJobRow | undefined;
        return row?.status === TRADING_JOB_STATUS.Enabled && admitted(row)
            ? this.mapJobRow(row, true)
            : null;
    }

    private async workloadAdmission(
        jobId?: string,
    ): Promise<(row: BiddingJobRow) => boolean> {
        if (!this.canonicalPolicy && runtimeSecurityRequired())
            throw new Error(
                "Installed bidding workload requires current canonical policy",
            );
        if (!this.canonicalPolicy)
            return (row) =>
                this.biddingMandate.authorizesCollection({
                    collectionId: row.collection_id,
                    collectionAddress: row.collection_address,
                    collectionSlug: row.collection_opensea_slug,
                });
        const policy =
            jobId === undefined
                ? await this.canonicalPolicy.readWorkload()
                : await this.canonicalPolicy.readJob(jobId);
        if (policy.chain.chainId !== this.chainId)
            throw new Error("Bidding workload policy chain changed");
        return (row) =>
            canonicalBiddingJobIdentityMatches(
                "job" in policy ? policy.job : policy.jobs.get(row.job_id),
                {
                    id: row.job_id,
                    revision: row.revision,
                    collectionId: row.collection_id,
                    collectionAddress: row.collection_address,
                    collectionSlug: row.collection_opensea_slug,
                },
            );
    }

    private mapJobRecord(row: BiddingJobRow): BiddingJobSourceRecord {
        return {
            // Cancellation must still resolve tracked orders when marketplace identity is unavailable.
            job: this.mapJobRow(row, false),
            status: row.status,
            revision: row.revision,
            activeOrderJobRevision: row.active_order_id
                ? row.runtime_job_revision
                : null,
        };
    }

    private mapJobRow(row: BiddingJobRow, forBidding: boolean): BidderJob {
        const floor = this.parseWei(row.floor_wei, "floor_wei", row.job_id);
        const ceiling = this.parseWei(
            row.ceiling_wei,
            "ceiling_wei",
            row.job_id,
        );
        const delta = this.parseWei(row.delta_wei, "delta_wei", row.job_id);
        if (floor < 0n || ceiling < 0n) {
            throw new Error(
                `Invalid persisted bidding config: floor and ceiling must be >= 0 for jobId=${row.job_id}`,
            );
        }
        if (delta <= 0n) {
            throw new Error(
                `Invalid persisted bidding config: delta must be > 0 for jobId=${row.job_id}`,
            );
        }
        if (floor > ceiling) {
            throw new Error(
                `Invalid persisted bidding config: floor must be <= ceiling for jobId=${row.job_id}`,
            );
        }

        return {
            id: this.parseNonEmptyString(row.job_id, "job_id"),
            revision: row.revision,
            network: "eth",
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
                floor,
                ceiling,
                delta,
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
