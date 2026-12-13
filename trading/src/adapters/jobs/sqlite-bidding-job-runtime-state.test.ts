import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import { beforeEach, describe, it } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND } from "@artgod/shared/extensions";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    COLLECTION_STANDARD,
    COLLECTION_STATUS,
    TRADING_BIDDING_CANCEL_ORIGIN,
    TRADING_BIDDING_POLICY_DEFERRAL_REASON,
    TRADING_BOT_KIND,
    TRADING_JOB_COMMAND_KIND,
    TRADING_JOB_COMMAND_STATUS,
    TRADING_JOB_STATUS,
    TRADING_JOB_TARGET_KIND,
} from "@artgod/shared/types";
import { SqliteBiddingJobRuntimeState } from "./sqlite-bidding-job-runtime-state.js";

const RECOVERABLE_RETRY_CUTOFF = "9999-01-01T00:00:00.000Z";
const BEFORE_RECORDED_RETRY_CUTOFF = "1970-01-01T00:00:00.000Z";

// Runtime-state tests use a local collection and assert its real generated id.
const JOB_RUNTIME_FIXTURE_SLUG = "job-runtime-fixture";

async function createTempDbPath(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "artgod-runtime-state-"));
    return join(dir, "main.sqlite");
}

function seedCollection(): number {
    const result = db
        .prepare<{
            chainId: number;
            slug: string;
            address: string;
            standard: string;
            status: string;
            tokenScopeKind: string;
        }>(
            "INSERT INTO collections " +
                "(chain_id, slug, address, standard, status, token_scope_kind) " +
                "VALUES (@chainId, @slug, @address, @standard, @status, @tokenScopeKind)",
        )
        .run({
            chainId: 1,
            slug: JOB_RUNTIME_FIXTURE_SLUG,
            address: "0x1111111111111111111111111111111111111111",
            standard: COLLECTION_STANDARD.Erc721,
            status: COLLECTION_STATUS.Live,
            tokenScopeKind:
                EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.AllContractTokens,
        });
    return Number(result.lastInsertRowid);
}

function seedBiddingJob(collectionId: number): void {
    db.prepare<{
        jobId: string;
        botKind: string;
        chainId: number;
        collectionId: number;
        status: string;
        targetKind: string;
        tokenId: string | null;
    }>(
        "INSERT INTO trading_jobs " +
            "(job_id, bot_kind, chain_id, collection_id, status, target_kind, token_id) " +
            "VALUES (@jobId, @botKind, @chainId, @collectionId, @status, @targetKind, @tokenId)",
    ).run({
        jobId: "job-token",
        botKind: TRADING_BOT_KIND.Bidding,
        chainId: 1,
        collectionId,
        status: TRADING_JOB_STATUS.Archived,
        targetKind: TRADING_JOB_TARGET_KIND.Token,
        tokenId: "123",
    });
}

describe("SqliteBiddingJobRuntimeState", () => {
    let collectionId = 0;

    beforeEach(async () => {
        setDbPath(await createTempDbPath());
        await createMigrationRunner().runMigrations();
        collectionId = seedCollection();
        seedBiddingJob(collectionId);
    });

    it("records placed order timing with runtime state", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();

        runtimeState.persistJobRuntimeState({
            jobId: "job-token",
            jobRevision: 1,
            currentPriceWei: "150000000000000000",
            activeOrderId: "0xmine",
            activeProtocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            activeOrderPlacedAt: "2026-05-17T00:00:00Z",
            activeOrderVerifiedAt: "2026-05-17T00:00:02Z",
            activeExpirationTimeMs: 1_900_000_000_000,
            bidPosition: null,
            bidConstraints: [],
            competitorPriceWei: null,
            lastRunAt: "2026-05-17T00:00:01Z",
            lastError: null,
        });

        const row = db
            .prepare(
                "SELECT job_revision, active_order_placed_at, active_order_verified_at FROM trading_bidding_job_runtime_state WHERE job_id = ?",
            )
            .get("job-token") as {
            job_revision: number;
            active_order_placed_at: string;
            active_order_verified_at: string;
        };

        assert.equal(row.job_revision, 1);
        assert.equal(row.active_order_placed_at, "2026-05-17T00:00:00Z");
        assert.equal(row.active_order_verified_at, "2026-05-17T00:00:02Z");
    });

    it("marks enabled active-order evidence unverified on bot startup", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();
        db.prepare("UPDATE trading_jobs SET status = ? WHERE job_id = ?").run(
            TRADING_JOB_STATUS.Enabled,
            "job-token",
        );

        runtimeState.persistJobRuntimeState({
            jobId: "job-token",
            jobRevision: 1,
            currentPriceWei: "150000000000000000",
            activeOrderId: "0xmine",
            activeProtocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            activeOrderPlacedAt: "2026-05-17T00:00:00Z",
            activeOrderVerifiedAt: "2026-05-17T00:00:02Z",
            activeExpirationTimeMs: 1_900_000_000_000,
            bidPosition: null,
            bidConstraints: [],
            competitorPriceWei: null,
            lastRunAt: "2026-05-17T00:00:01Z",
            lastError: null,
        });

        runtimeState.invalidateEnabledActiveOrderVerification({ chainId: 1 });

        const row = db
            .prepare(
                "SELECT active_order_id, active_order_verified_at FROM trading_bidding_job_runtime_state WHERE job_id = ?",
            )
            .get("job-token") as {
            active_order_id: string;
            active_order_verified_at: string | null;
        };

        assert.equal(row.active_order_id, "0xmine");
        assert.equal(row.active_order_verified_at, null);
    });

    it("records completed offer cancellations with the owning collection scope", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();

        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xmine",
            priceWei: "150000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-05-17T00:00:00Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-05-17T00:00:00Z",
            completedAt: null,
            cancellationError: null,
        });
        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xmine",
            priceWei: "150000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-05-17T00:00:00Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-05-17T00:00:00Z",
            completedAt: "2026-05-17T00:00:01Z",
            cancellationError: null,
        });
        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xmine",
            priceWei: "150000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-05-17T00:00:00Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-05-17T00:00:02Z",
            completedAt: null,
            cancellationError: null,
        });

        const row = db
            .prepare<{
                orderId: string;
            }>(
                "SELECT order_id, job_id, job_revision, chain_id, collection_id, maker, price_wei, protocol_address, placed_at, expiration_time_ms, requested_at, completed_at, cancellation_error " +
                    "FROM trading_bidding_order_cancellations WHERE order_id = @orderId",
            )
            .get({ orderId: "0xmine" }) as
            | {
                  order_id: string;
                  job_id: string;
                  job_revision: number;
                  chain_id: number;
                  collection_id: number;
                  maker: string;
                  price_wei: string;
                  protocol_address: string;
                  placed_at: string;
                  expiration_time_ms: number;
                  requested_at: string;
                  completed_at: string | null;
                  cancellation_error: string | null;
              }
            | undefined;

        assert.deepEqual(row, {
            order_id: "0xmine",
            job_id: "job-token",
            job_revision: 1,
            chain_id: 1,
            collection_id: collectionId,
            maker: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            price_wei: "150000000000000000",
            protocol_address: "0x0000000000000068f116a894984e2db1123eb395",
            placed_at: "2026-05-17T00:00:00Z",
            expiration_time_ms: 1_900_000_000_000,
            requested_at: "2026-05-17T00:00:02Z",
            completed_at: "2026-05-17T00:00:01Z",
            cancellation_error: null,
        });
    });

    it("marks pending offer cancellations as failed", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();

        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xmine",
            priceWei: "150000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-05-17T00:00:00Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-05-17T00:00:00Z",
            completedAt: null,
            cancellationError: null,
        });

        runtimeState.markOfferCancellationFailed({
            jobId: "job-token",
            orderId: "0xmine",
            cancellationError: "OpenSea unavailable",
        });

        const row = db
            .prepare<{
                orderId: string;
            }>(
                "SELECT completed_at, cancellation_error FROM trading_bidding_order_cancellations WHERE order_id = @orderId",
            )
            .get({ orderId: "0xmine" }) as
            | {
                  completed_at: string | null;
                  cancellation_error: string | null;
              }
            | undefined;

        assert.deepEqual(row, {
            completed_at: null,
            cancellation_error: "OpenSea unavailable",
        });
    });

    it("lists recoverable offer cancellations and marks proven-absent rows completed", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();

        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xmine",
            priceWei: "150000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-05-17T00:00:00Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-05-17T00:00:00Z",
            completedAt: null,
            cancellationError: null,
        });
        runtimeState.markOfferCancellationFailed({
            jobId: "job-token",
            orderId: "0xmine",
            cancellationError: "OpenSea unavailable",
        });

        assert.deepEqual(
            runtimeState.listRecoverableOfferCancellations({
                chainId: 1,
                limit: 10,
                retryCutoff: BEFORE_RECORDED_RETRY_CUTOFF,
            }),
            [],
        );

        assert.deepEqual(
            runtimeState.listRecoverableOfferCancellations({
                chainId: 1,
                limit: 10,
                retryCutoff: RECOVERABLE_RETRY_CUTOFF,
            }),
            [
                {
                    jobId: "job-token",
                    orderId: "0xmine",
                    protocolAddress:
                        "0x0000000000000068f116a894984e2db1123eb395",
                    placedAt: "2026-05-17T00:00:00Z",
                    expirationTimeMs: 1_900_000_000_000,
                    collectionAddress:
                        "0x1111111111111111111111111111111111111111",
                    collectionSlug: JOB_RUNTIME_FIXTURE_SLUG,
                    tokenId: "123",
                    cancellationError: "OpenSea unavailable",
                    terminalCommandError: null,
                    hasTerminalCommand: false,
                },
            ],
        );

        runtimeState.markOfferCancellationCompleted({
            jobId: "job-token",
            orderId: "0xmine",
            completedAt: "2026-05-17T00:00:05Z",
        });

        const row = db
            .prepare<{
                orderId: string;
            }>(
                "SELECT completed_at, cancellation_error FROM trading_bidding_order_cancellations WHERE order_id = @orderId",
            )
            .get({ orderId: "0xmine" }) as
            | {
                  completed_at: string | null;
                  cancellation_error: string | null;
              }
            | undefined;

        assert.deepEqual(row, {
            completed_at: "2026-05-17T00:00:05Z",
            cancellation_error: null,
        });
        assert.deepEqual(
            runtimeState.listRecoverableOfferCancellations({
                chainId: 1,
                limit: 10,
                retryCutoff: RECOVERABLE_RETRY_CUTOFF,
            }),
            [],
        );

        runtimeState.markOfferCancellationFailed({
            jobId: "job-token",
            orderId: "0xmine",
            cancellationError: "stale terminal failure",
        });

        const afterStaleFailure = db
            .prepare<{
                orderId: string;
            }>(
                "SELECT completed_at, cancellation_error FROM trading_bidding_order_cancellations WHERE order_id = @orderId",
            )
            .get({ orderId: "0xmine" }) as
            | {
                  completed_at: string | null;
                  cancellation_error: string | null;
              }
            | undefined;

        assert.deepEqual(afterStaleFailure, {
            completed_at: "2026-05-17T00:00:05Z",
            cancellation_error: null,
        });
    });

    it("lists unresolved cancellation rows when their cancel command is terminal", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();

        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xmine",
            priceWei: "150000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-05-17T00:00:00Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-05-17T00:00:00Z",
            completedAt: null,
            cancellationError: null,
        });
        db.prepare<{
            jobId: string;
            botKind: string;
            commandKind: string;
            status: string;
            requestedRevision: number;
            payloadJson: string;
            attempts: number;
            lastError: string;
        }>(
            "INSERT INTO trading_job_commands " +
                "(job_id, bot_kind, command_kind, status, requested_revision, payload_json, attempts, last_error) " +
                "VALUES (@jobId, @botKind, @commandKind, @status, @requestedRevision, @payloadJson, @attempts, @lastError)",
        ).run({
            jobId: "job-token",
            botKind: TRADING_BOT_KIND.Bidding,
            commandKind: TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            status: TRADING_JOB_COMMAND_STATUS.FailedTerminal,
            requestedRevision: 2,
            payloadJson: "{}",
            attempts: 5,
            lastError: "Unable to confirm tracked active offer",
        });

        assert.deepEqual(
            runtimeState.listRecoverableOfferCancellations({
                chainId: 1,
                limit: 10,
                retryCutoff: RECOVERABLE_RETRY_CUTOFF,
            }),
            [
                {
                    jobId: "job-token",
                    orderId: "0xmine",
                    protocolAddress:
                        "0x0000000000000068f116a894984e2db1123eb395",
                    placedAt: "2026-05-17T00:00:00Z",
                    expirationTimeMs: 1_900_000_000_000,
                    collectionAddress:
                        "0x1111111111111111111111111111111111111111",
                    collectionSlug: JOB_RUNTIME_FIXTURE_SLUG,
                    tokenId: "123",
                    cancellationError: null,
                    terminalCommandError:
                        "Unable to confirm tracked active offer",
                    hasTerminalCommand: true,
                },
            ],
        );

        db.prepare(
            "UPDATE trading_job_commands SET status = ?, last_error = NULL WHERE job_id = ?",
        ).run(TRADING_JOB_COMMAND_STATUS.Completed, "job-token");

        assert.deepEqual(
            runtimeState.listRecoverableOfferCancellations({
                chainId: 1,
                limit: 10,
                retryCutoff: RECOVERABLE_RETRY_CUTOFF,
            }),
            [
                {
                    jobId: "job-token",
                    orderId: "0xmine",
                    protocolAddress:
                        "0x0000000000000068f116a894984e2db1123eb395",
                    placedAt: "2026-05-17T00:00:00Z",
                    expirationTimeMs: 1_900_000_000_000,
                    collectionAddress:
                        "0x1111111111111111111111111111111111111111",
                    collectionSlug: JOB_RUNTIME_FIXTURE_SLUG,
                    tokenId: "123",
                    cancellationError: null,
                    terminalCommandError: null,
                    hasTerminalCommand: true,
                },
            ],
        );
    });

    it("preserves cancellation order details when settling from partial tracked state", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();

        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xmine",
            priceWei: "150000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-05-17T00:00:00Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-05-17T00:00:00Z",
            completedAt: null,
            cancellationError: null,
        });
        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xmine",
            priceWei: null,
            protocolAddress: null,
            placedAt: null,
            expirationTimeMs: null,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-05-17T00:00:02Z",
            completedAt: "2026-05-17T00:00:03Z",
            cancellationError: null,
        });

        const row = db
            .prepare<{
                orderId: string;
            }>(
                "SELECT price_wei, protocol_address, placed_at, expiration_time_ms, requested_at, completed_at " +
                    "FROM trading_bidding_order_cancellations WHERE order_id = @orderId",
            )
            .get({ orderId: "0xmine" }) as
            | {
                  price_wei: string | null;
                  protocol_address: string | null;
                  placed_at: string | null;
                  expiration_time_ms: number | null;
                  requested_at: string;
                  completed_at: string | null;
              }
            | undefined;

        assert.deepEqual(row, {
            price_wei: "150000000000000000",
            protocol_address: "0x0000000000000068f116a894984e2db1123eb395",
            placed_at: "2026-05-17T00:00:00Z",
            expiration_time_ms: 1_900_000_000_000,
            requested_at: "2026-05-17T00:00:00Z",
            completed_at: "2026-05-17T00:00:03Z",
        });
    });

    it("persists policy deferrals and loads OfferPolicyGate seed data across restarts", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();
        runtimeState.persistJobRuntimeState({
            jobId: "job-token",
            jobRevision: 1,
            currentPriceWei: null,
            activeOrderId: null,
            activeProtocolAddress: null,
            activeOrderPlacedAt: null,
            activeOrderVerifiedAt: null,
            activeExpirationTimeMs: null,
            bidPosition: null,
            bidConstraints: [],
            competitorPriceWei: null,
            lastRunAt: "2026-12-12T10:00:00.000Z",
            lastError: null,
            policyDeferral: {
                reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
                until: "2026-12-12T12:00:00.000Z",
                blockedPriceWei: "1000000000000000000",
            },
        });
        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xcancelled-item",
            priceWei: "1000000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-12-12T09:50:00.000Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-12-12T09:59:00.000Z",
            completedAt: "2026-12-12T10:00:00.000Z",
            cancellationError: null,
        });

        const seed = runtimeState.loadPolicyGateSeedData({
            chainId: 1,
            makerAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            sinceIso: "2026-12-12T08:00:00.000Z",
            nowIso: "2026-12-12T10:05:00.000Z",
        });

        assert.equal(seed.recentItemCancellations.length, 1);
        assert.deepEqual(seed.recentItemCancellations[0], {
            collectionAddress: "0x1111111111111111111111111111111111111111",
            tokenId: "123",
            priceWei: "1000000000000000000",
            completedAt: "2026-12-12T10:00:00.000Z",
        });
        assert.equal(seed.activeJobDeferrals.length, 1);
        assert.deepEqual(seed.activeJobDeferrals[0], {
            collectionAddress: "0x1111111111111111111111111111111111111111",
            tokenId: "123",
            targetKind: "token",
            hasTraits: false,
            deferral: {
                reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
                until: "2026-12-12T12:00:00.000Z",
                blockedPriceWei: "1000000000000000000",
            },
        });
    });

    it("gates recoverable offer cancellations by next_retry_at when scheduled for the 5-minute window", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();
        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xdeferred-5m",
            priceWei: "1000000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-12-12T10:00:00.000Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xmaker",
            requestedAt: "2026-12-12T10:01:00.000Z",
            completedAt: null,
            cancellationError:
                "Orders created recently must be cancelled onchain",
            cancelOrigin: TRADING_BIDDING_CANCEL_ORIGIN.Strategy,
            nextRetryAt: "2026-12-12T10:05:15.000Z",
        });

        const beforeEligible = runtimeState.listRecoverableOfferCancellations({
            chainId: 1,
            limit: 10,
            retryCutoff: RECOVERABLE_RETRY_CUTOFF,
            nowIso: "2026-12-12T10:04:00.000Z",
        });
        assert.deepEqual(beforeEligible, []);

        const afterEligible = runtimeState.listRecoverableOfferCancellations({
            chainId: 1,
            limit: 10,
            retryCutoff: BEFORE_RECORDED_RETRY_CUTOFF,
            nowIso: "2026-12-12T10:05:15.000Z",
        });
        assert.deepEqual(
            afterEligible.map((row) => row.orderId),
            ["0xdeferred-5m"],
        );
    });

    it("excludes strategy cancels superseded by a strictly higher active offer from cooldown seeding", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();
        db.prepare(
            "UPDATE trading_jobs SET status = @status WHERE job_id = 'job-token'",
        ).run({ status: TRADING_JOB_STATUS.Enabled });
        runtimeState.persistJobRuntimeState({
            jobId: "job-token",
            jobRevision: 2,
            currentPriceWei: "1100000000000000000",
            activeOrderId: "0xhigher-live",
            activeProtocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            activeOrderPlacedAt: "2026-12-12T10:00:00.000Z",
            activeOrderVerifiedAt: "2026-12-12T10:00:00.000Z",
            activeExpirationTimeMs: 1_900_000_000_000,
            bidPosition: "winning",
            bidConstraints: [],
            competitorPriceWei: "1050000000000000000",
            lastRunAt: "2026-12-12T10:00:00.000Z",
            lastError: null,
            policyDeferral: null,
        });
        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 2,
            orderId: "0xold-lower",
            priceWei: "1000000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-12-12T09:40:00.000Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            requestedAt: "2026-12-12T10:00:01.000Z",
            completedAt: "2026-12-12T10:00:02.000Z",
            cancellationError: null,
            cancelOrigin: TRADING_BIDDING_CANCEL_ORIGIN.Strategy,
        });

        const seed = runtimeState.loadPolicyGateSeedData({
            chainId: 1,
            makerAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            sinceIso: "2026-12-12T08:00:00.000Z",
            nowIso: "2026-12-12T10:05:00.000Z",
        });

        assert.deepEqual(seed.recentItemCancellations, []);
    });

    it("reports retired order IDs and evaluates settled cancellation policy context accurately", () => {
        const runtimeState = new SqliteBiddingJobRuntimeState();
        db.prepare(
            "UPDATE trading_jobs SET status = @status WHERE job_id = 'job-token'",
        ).run({ status: TRADING_JOB_STATUS.Enabled });
        runtimeState.persistJobRuntimeState({
            jobId: "job-token",
            jobRevision: 2,
            currentPriceWei: "1100000000000000000",
            activeOrderId: "0xhigher-live",
            activeProtocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            activeOrderPlacedAt: "2026-12-12T10:00:00.000Z",
            activeOrderVerifiedAt: "2026-12-12T10:00:00.000Z",
            activeExpirationTimeMs: 1_900_000_000_000,
            bidPosition: "winning",
            bidConstraints: [],
            competitorPriceWei: "1050000000000000000",
            lastRunAt: "2026-12-12T10:00:00.000Z",
            lastError: null,
            policyDeferral: null,
        });
        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 1,
            orderId: "0xretiring-lower",
            priceWei: "1000000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-12-12T09:58:00.000Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xmaker",
            requestedAt: "2026-12-12T10:00:01.000Z",
            completedAt: null,
            cancellationError: "deferred 5m",
            cancelOrigin: TRADING_BIDDING_CANCEL_ORIGIN.Strategy,
            nextRetryAt: "2026-12-12T10:03:15.000Z",
        });

        assert.deepEqual(
            [
                ...runtimeState.listRetiredOfferOrderIds([
                    "0xretiring-lower",
                    "0xhigher-live",
                    "0xunknown",
                ]),
            ],
            ["0xretiring-lower"],
        );

        // Lower order cancelled while strictly higher enabled active order is live -> superseded.
        assert.deepEqual(
            runtimeState.resolveSettledCancellationPolicyContext({
                jobId: "job-token",
                orderId: "0xretiring-lower",
                cancelledPriceWei: "1000000000000000000",
            }),
            {
                targetKind: "token",
                hasStrictlyHigherLiveOwnOffer: true,
            },
        );

        // Higher order cancelled while active order is lower -> NOT superseded (cooldown applies).
        assert.deepEqual(
            runtimeState.resolveSettledCancellationPolicyContext({
                jobId: "job-token",
                orderId: "0xretiring-higher",
                cancelledPriceWei: "1200000000000000000",
            }),
            {
                targetKind: "token",
                hasStrictlyHigherLiveOwnOffer: false,
            },
        );

        // If the higher active order itself enters cancellation, it no longer supersedes lower cancels.
        runtimeState.recordJobOfferCancellation({
            jobId: "job-token",
            jobRevision: 2,
            orderId: "0xhigher-live",
            priceWei: "1100000000000000000",
            protocolAddress: "0x0000000000000068f116a894984e2db1123eb395",
            placedAt: "2026-12-12T10:00:00.000Z",
            expirationTimeMs: 1_900_000_000_000,
            makerAddress: "0xmaker",
            requestedAt: "2026-12-12T10:01:00.000Z",
            completedAt: null,
            cancellationError: null,
            cancelOrigin: TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand,
        });
        assert.deepEqual(
            runtimeState.resolveSettledCancellationPolicyContext({
                jobId: "job-token",
                orderId: "0xretiring-lower",
                cancelledPriceWei: "1000000000000000000",
            }),
            {
                targetKind: "token",
                hasStrictlyHigherLiveOwnOffer: false,
            },
        );
    });
});
