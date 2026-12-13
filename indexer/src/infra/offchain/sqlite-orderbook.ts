import { MARKET_DATA_STORAGE_POLICY as storagePolicy } from "@artgod/shared/market-data/storage-policy";
import { bindMarket } from "./sqlite-orderbook-markets.js";
import { logger } from "@artgod/shared/utils";
import { checkMarketAttemptDeadline } from "../../application/market-work-deadline.js";
import { admitsOrderObservation } from "../../domain/order-retention.js";
import { correlateStreamListing } from "../../domain/activities.js";
import {
    ACTIVITY_JOB_KIND,
    type ActivityUpsertPayload,
} from "../../domain/activity-jobs.js";
import type { JobEnvelope } from "../../domain/jobs.js";
import { db } from "@artgod/shared/database";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    offchainObservationSeconds,
    isSnapshotSecond,
    isReceivedSnapshotSecond,
    type OffchainOrderRawPayload,
} from "../../domain/offchain-jobs.js";
import {
    MARKET_PENDING_LIMITS,
    InvalidMarketEvidence,
    MARKET_WORK_STAGE,
    type MarketWorkStage,
    type MarketWork,
    type DueMarketWork,
    MarketIntakePaused,
    type MarketPendingLimits,
    ORDERBOOK_POLICY as POLICY,
    ORDERBOOK_VENUE,
    type Market,
    type MarketBinding,
    type MarketChange,
    type PlacementTerms,
    type SourceIntake,
    type SourceRead,
} from "../../domain/orderbook.js";
import {
    describeSighting,
    snapshotListing,
    isPlacementWithdrawal,
} from "../../application/offchain/source-observation.js";
import { SqliteQueueOutbox } from "../queue/sqlite-queue-outbox.js";
import { NOOP_ORDERBOOK_OBSERVER } from "../../application/offchain/orderbook-observability.js";
import { QUEUE_OUTBOX_RETRY_POLICY } from "../../domain/queue-outbox.js";

let nextRead = 0;
type SourceState = {
    material_position: number;
    observed_at: number;
    position: number;
    present: number;
    fingerprint: string;
    confirmed_at: number;
    change_id: number;
    seller_target: string | null;
    pending: number;
};
const changeSelect = `SELECT c.*,m.chain_id,m.collection_id,m.venue,m.contract FROM orderbook_changes c
    JOIN orderbook_markets m USING(market_id)`;

const outstanding = "settled_at IS NULL AND quarantined_at IS NULL";
const stageCondition = {
    [MARKET_WORK_STAGE.Prepare]: "c.present=1 AND c.terms_json IS NULL",
    [MARKET_WORK_STAGE.Settle]: `(c.present=0 OR c.terms_json IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM orderbook_changes r WHERE r.change_id=c.replacement_id
            AND r.settled_at IS NULL AND r.quarantined_at IS NULL AND r.terms_json IS NULL
            AND NOT EXISTS (SELECT 1 FROM orderbook_placements p WHERE p.market_id=r.market_id
                AND p.native_id=r.native_id AND (p.position,p.change_id)>(r.position,r.change_id)))`,
};

// Intake compares pending and applied observations. Each processing stage owns only
// its fenced row; a missing row after purge or settlement carries no work.
export class SqliteOrderbook implements SourceIntake {
    private readonly conn = db.raw;
    private readonly outbox = new SqliteQueueOutbox();
    private readonly latest = this.conn
        .prepare(`SELECT s.material_position,s.observed_at,s.position,s.present,s.fingerprint,
        MAX(s.confirmed_at,CASE WHEN s.present AND s.position<=m.cutoff THEN m.confirmed_at ELSE 0 END) AS confirmed_at,
        s.change_id,s.seller_target,s.pending FROM (
        SELECT * FROM (
        SELECT material_position,observed_at,position,present,fingerprint,confirmed_at,change_id,seller_target,0 AS pending
        FROM orderbook_placements WHERE market_id=@marketId AND native_id=@nativeId
        UNION ALL SELECT material_position,observed_at,position,present,fingerprint,confirmed_at,change_id,seller_target,1
        FROM (SELECT * FROM orderbook_changes WHERE market_id=@marketId AND native_id=@nativeId AND settled_at IS NULL
              ORDER BY position DESC,change_id DESC LIMIT 1))
        ORDER BY position DESC,change_id DESC,pending DESC LIMIT 1) s
        JOIN orderbook_markets m ON m.market_id=@marketId`);
    private readonly getChange = this.conn.prepare(
        changeSelect + " WHERE c.change_id=? AND m.collection_id=?",
    );
    private readonly insert = this.conn.prepare(`INSERT INTO orderbook_changes
        (market_id,native_id,position,material_position,present,fingerprint,observed_at,confirmed_at,raw_json,seller_target,replacement_id,delivered_at)
        VALUES (@marketId,@nativeId,@position,@material,@present,@fingerprint,@time,@confirmation,@raw,@sellerTarget,@replacement,@now)`);
    private readonly warnedAt = new Map<number, number>();
    private readonly saturated = this.conn.prepare(
        "SELECT 1 FROM orderbook_changes WHERE market_id=? AND settled_at IS NULL LIMIT 1 OFFSET ?",
    );
    private readonly activeSaturated = this.conn.prepare(
        "SELECT 1 FROM orderbook_changes WHERE market_id=? AND settled_at IS NULL AND quarantined_at IS NULL LIMIT 1 OFFSET ?",
    );
    constructor(
        private readonly now = Date.now,
        private readonly limits: MarketPendingLimits = MARKET_PENDING_LIMITS,
        private readonly observer = NOOP_ORDERBOOK_OBSERVER,
    ) {}

    due(stage: MarketWorkStage, chainId: number): DueMarketWork[] {
        return this.conn
            .prepare(
                `SELECT c.change_id AS changeId,c.generation,m.collection_id AS collectionId,m.chain_id AS chainId,
                    m.venue,c.market_id AS marketId,c.position,c.delivered_at AS deliveredAt,c.observed_at AS observedAt
            FROM orderbook_changes c JOIN orderbook_markets m USING(market_id)
            WHERE m.chain_id=? AND c.settled_at IS NULL AND c.quarantined_at IS NULL AND c.retry_at<=?
            AND ${stageCondition[stage]} ORDER BY c.change_id LIMIT ?`,
            )
            .all(chainId, this.now(), POLICY.pageRows) as DueMarketWork[];
    }

    /** Reserve only the observation about to run. The generation fences a late
     * preparer after replay, expiry or takeover. Crashes also spend an attempt. */
    claim(stage: MarketWorkStage, work: MarketWork): MarketWork | undefined {
        const now = this.now();
        const row = this.conn
            .prepare(
                `UPDATE orderbook_changes AS c SET generation=generation+1,
            retry_at=?,quarantined_at=CASE WHEN failed_attempts>=? THEN ? END,
            last_error=CASE WHEN failed_attempts>=? THEN 'Orderbook attempt expired' ELSE last_error END,
            failed_attempts=MIN(failed_attempts+1,?)
            WHERE c.change_id=? AND c.generation=? AND ${outstanding} AND c.retry_at<=?
            AND c.market_id IN (SELECT market_id FROM orderbook_markets WHERE chain_id=? AND collection_id=?) AND ${stageCondition[stage]} RETURNING generation,quarantined_at`,
            )
            .get(
                now + POLICY.attemptMs,
                POLICY.attempts,
                now,
                POLICY.attempts,
                POLICY.attempts,
                work.changeId,
                work.generation,
                now,
                work.chainId,
                work.collectionId,
            ) as
            | { generation: number; quarantined_at: number | null }
            | undefined;
        if (!row) return;
        if (row.quarantined_at !== null) {
            logger.warn("Orderbook work exhausted after worker interruption", {
                ...work,
                stage,
            });
            return;
        }
        return { ...work, generation: row.generation };
    }

    failAttempt(stage: MarketWorkStage, work: MarketWork, error: unknown) {
        const invalid = error instanceof InvalidMarketEvidence;
        const now = this.now();
        const failure = this.conn
            .prepare(
                `UPDATE orderbook_changes AS c SET last_error=?, parked=?,
            quarantined_at=CASE WHEN ? OR failed_attempts>=? THEN ? END,
            retry_at=?+1000*(1 << MIN(5,MAX(0,failed_attempts-1)))
            WHERE change_id=? AND generation=? AND ${outstanding} AND ${stageCondition[stage]} AND market_id IN (SELECT market_id FROM orderbook_markets WHERE chain_id=? AND collection_id=?) RETURNING quarantined_at,market_id,native_id,failed_attempts`,
            )
            .get(
                String(error).slice(0, 512),
                Number(invalid),
                Number(invalid),
                POLICY.attempts,
                now,
                now,
                work.changeId,
                work.generation,
                work.chainId,
                work.collectionId,
            ) as
            | {
                  quarantined_at: number | null;
                  market_id: number;
                  native_id: string;
                  failed_attempts: number;
              }
            | undefined;
        if (
            failure &&
            (failure.failed_attempts === 1 || failure.quarantined_at !== null)
        )
            logger.warn("Orderbook change processing failed", {
                ...work,
                stage,
                error: String(error),
                ...failure,
            });
    }

    bind(binding: MarketBinding) {
        return bindMarket(binding);
    }

    private advance(id: number) {
        return this.conn
            .prepare(
                "UPDATE orderbook_markets SET position=position+1 WHERE market_id=? RETURNING position,cutoff,listing_baseline_at,confirmed_at,polled_at,successful_at",
            )
            .get(id) as {
            position: number;
            cutoff: number;
            listing_baseline_at: number | null;
            confirmed_at: number;
            polled_at: number;
            successful_at: number;
        };
    }

    change(id: number, collectionId: number) {
        return this.getChange.get(id, collectionId) as MarketChange | undefined;
    }

    pendingChange(work: MarketWork) {
        const change = this.change(work.changeId, work.collectionId);
        return change &&
            change.chain_id === work.chainId &&
            change.settled_at === null &&
            change.generation === work.generation &&
            change.quarantined_at === null
            ? change
            : undefined;
    }

    saveTerms(change: MarketChange, terms: PlacementTerms) {
        db.writeTransaction(() => {
            checkMarketAttemptDeadline();
            this.conn
                .prepare(
                    "UPDATE orderbook_changes SET terms_json=?,retry_at=0,failed_attempts=0,last_error=NULL WHERE change_id=? AND generation=? AND quarantined_at IS NULL AND settled_at IS NULL AND terms_json IS NULL",
                )
                .run(
                    JSON.stringify(terms),
                    change.change_id,
                    change.generation,
                );
            checkMarketAttemptDeadline();
        })();
    }

    // Resolve against this exact binding before admitting the stream price.
    // The daily row's order_id can already refer to a different seller price.
    private readonly listingOrigin = this.conn
        .prepare(
            `
        SELECT COALESCE(
            (SELECT listing_posted_at FROM orderbook_placements WHERE market_id=@marketId AND native_id=@nativeId),
            (SELECT json_extract(raw_json,'$.snapshotListing') FROM orderbook_changes
             WHERE market_id=@marketId AND native_id=@nativeId AND settled_at IS NULL AND present=1
             AND json_valid(raw_json) AND json_type(raw_json,'$.snapshotListing')='integer'
             ORDER BY position DESC,change_id DESC LIMIT 1)
        )`,
        )
        .pluck();

    private correlateActivity(market: Market, job: JobEnvelope) {
        if (
            job.kind !== ACTIVITY_JOB_KIND.Upsert ||
            market.venue !== ORDERBOOK_VENUE.OpenSea
        )
            return job;
        const activity = job.payload as ActivityUpsertPayload;
        if (!activity.orderId) return job;
        const posted = this.listingOrigin.get({
            marketId: market.marketId,
            nativeId: activity.orderId.toLowerCase(),
        });
        if (!isSnapshotSecond(posted)) return job;
        return { ...job, payload: correlateStreamListing(activity, posted) };
    }

    observeStream(
        binding: MarketBinding,
        raw: OffchainOrderRawPayload,
        eventJob?: JobEnvelope,
    ) {
        const withdrawal = isPlacementWithdrawal(raw);
        const description = withdrawal
            ? { fingerprint: "", sellerTarget: null }
            : describeSighting(raw);
        // A paused price rolls back its position; an applicable stream event job
        // can still commit in the enclosing transaction.
        const acceptPrice = db.writeTransaction((market: Market) => {
            this.accept(
                market,
                raw.orderId!.toLowerCase(),
                this.advance(market.marketId).position,
                raw.receivedAt,
                raw,
                description,
                undefined,
                withdrawal,
            );
        });
        const commit = db.writeTransaction(() => {
            const market = this.bind(binding);
            if (!market) return false;
            const publication =
                eventJob && this.correlateActivity(market, eventJob);
            let deferred = false;
            try {
                acceptPrice(market);
            } catch (error) {
                if (!(error instanceof MarketIntakePaused)) throw error;
                this.refreshWhenReady(market.marketId);
                deferred = true;
            }
            // A snapshot can recover the price. It cannot reconstruct a stream-only
            // activity or seller recheck. Keep its outgoing job until JetStream accepts it.
            if (publication)
                this.outbox.enqueueDisposable(
                    publication,
                    QUEUE_OUTBOX_RETRY_POLICY.Required,
                );
            return deferred;
        });
        this.observer.streamPrice(
            {
                venue: binding.venue,
                collectionId: binding.collectionId,
                observedAt: raw.receivedAt,
            },
            commit,
        );
    }

    /** Intake can promote a successful read's confirmation once its outstanding
     * omissions can no longer be exposed by an older delivery. Prices settle independently. */
    promoteConfirmations(venue: string, chainId: number) {
        this.conn
            .prepare(
                `UPDATE orderbook_markets AS m SET confirmed_at=polled_at WHERE chain_id=? AND venue=?
            AND confirmed_at<polled_at AND NOT EXISTS(SELECT 1 FROM orderbook_changes c
                LEFT JOIN orderbook_placements p ON p.market_id=c.market_id AND p.native_id=c.native_id
                WHERE c.market_id=m.market_id AND c.position<=m.cutoff AND c.settled_at IS NULL AND c.present=0
                AND (p.position IS NULL OR p.position<c.position))`,
            )
            .run(chainId, venue);
    }

    beginRead(
        binding: MarketBinding,
        guard: () => boolean = () => true,
        finish?: () => void,
    ): SourceRead {
        if (!guard()) throw new Error("Orderbook fetch claim expired");
        const read = db.writeTransaction(() => {
            const market = this.bind(binding);
            if (!market) return;
            this.promoteConfirmations(binding.venue, binding.chainId);
            return { market, freshness: this.advance(market.marketId) };
        })();
        if (!read)
            return {
                observe() {},
                async complete() {
                    return 0;
                },
                close() {},
            };
        const { market, freshness } = read;
        const startedAt = this.now();
        const id = market.marketId;
        const { position } = freshness;
        // Pre-085 markets have a cutoff but no source horizon. Use the
        // previous completed poll once, then keep the first source horizon.
        // A cached source build cannot postdate the completed read that
        // saved it. Compare with the recorded clock, never the current one.
        const stored = isReceivedSnapshotSecond(
            freshness.listing_baseline_at,
            freshness.successful_at,
        )
            ? freshness.listing_baseline_at
            : undefined;
        const horizon = stored ?? Math.floor(freshness.polled_at / 1000);
        const baseline =
            freshness.cutoff > 0 && isSnapshotSecond(horizon)
                ? horizon
                : undefined;
        const table = `source_read_${++nextRead}`;
        this.conn
            .exec(`CREATE TEMP TABLE ${table}(native_id TEXT PRIMARY KEY, change_id INTEGER, seller_target TEXT) WITHOUT ROWID;
            CREATE INDEX ${table}_seller ON ${table}(seller_target,change_id)`);
        const seen = this.conn.prepare(
            `INSERT OR REPLACE INTO ${table} VALUES (?,?,?)`,
        );
        const exists = this.conn.prepare(
            "SELECT 1 FROM orderbook_markets WHERE market_id=? AND cutoff<?",
        );
        const check = () => {
            if (!guard()) throw new Error("Orderbook fetch claim expired");
            return !!exists.get(id, position);
        };
        const candidates = this.conn.prepare(`SELECT native_id FROM (
            SELECT native_id FROM orderbook_placements WHERE market_id=@id AND native_id>@after AND present=1
            UNION SELECT native_id FROM orderbook_changes WHERE market_id=@id AND native_id>@after AND settled_at IS NULL)
            WHERE native_id NOT IN (SELECT native_id FROM ${table}) ORDER BY native_id LIMIT @limit`);
        const replacement = this.conn
            .prepare(`SELECT s.change_id FROM ${table} s LEFT JOIN orderbook_changes ch ON ch.change_id=s.change_id
            LEFT JOIN orderbook_placements p ON p.market_id=? AND p.native_id=s.native_id AND p.change_id=s.change_id
            WHERE s.seller_target=? AND s.change_id IS NOT NULL AND ch.quarantined_at IS NULL AND
              ((p.present=1 AND p.price IS NOT NULL) OR (ch.settled_at IS NULL AND ch.present=1 AND
                (ch.terms_json IS NULL OR json_extract(ch.terms_json,'$.price') IS NOT NULL)))
            ORDER BY s.change_id DESC LIMIT 1`);
        return {
            position,
            observe: (raw) => {
                if (!raw.orderId)
                    throw new Error(
                        "Orderbook observation missing venue order ID",
                    );
                const nativeId = raw.orderId.toLowerCase();
                const description = describeSighting(raw);
                const previous = this.latest.get({ marketId: id, nativeId }) as
                    | SourceState
                    | undefined;
                // The usual identical page performs indexed reads and connection-local writes only.
                const sameApplied =
                    previous?.present &&
                    !previous.pending &&
                    previous.fingerprint === description.fingerprint;
                // A parked omission must not let other, genuinely confirmed undated
                // orders expire. A clean repeat poll still has no per-order work.
                const needsConfirmation =
                    !!sameApplied &&
                    freshness.polled_at > freshness.confirmed_at &&
                    startedAt -
                        Math.max(
                            freshness.confirmed_at,
                            previous!.confirmed_at,
                        ) >=
                        storagePolicy.unknownOrderLifetimeSeconds * 1000 -
                            (market.refreshMs ?? POLICY.refreshMs) &&
                    !!this.conn
                        .prepare(
                            "SELECT 1 FROM orderbook_placements p JOIN orders o ON o.id=p.order_id WHERE p.market_id=? AND p.native_id=? AND o.valid_until IS NULL",
                        )
                        .get(id, nativeId);
                if (sameApplied && !needsConfirmation) {
                    seen.run(
                        nativeId,
                        previous.change_id,
                        description.sellerTarget,
                    );
                    return;
                }
                const changeId = db.writeTransaction(() =>
                    check()
                        ? this.accept(
                              market,
                              nativeId,
                              position,
                              startedAt,
                              raw,
                              description,
                              undefined,
                              false,
                              needsConfirmation,
                              baseline,
                          )
                        : null,
                )();
                seen.run(nativeId, changeId, description.sellerTarget);
            },
            complete: async (sourceTime) => {
                // Reject a bad build time before inferring any withdrawals,
                // including when a caller supplies its own reader.
                if (
                    sourceTime !== undefined &&
                    !isReceivedSnapshotSecond(sourceTime, this.now())
                )
                    throw new Error("Invalid orderbook snapshot build time");
                let after = "",
                    withdrawn = 0;
                while (check()) {
                    const page = candidates.all({
                        id,
                        after,
                        limit: POLICY.pageRows,
                    }) as { native_id: string }[];
                    if (!page.length) break;
                    withdrawn += db.writeTransaction(() => {
                        if (!check()) return 0;
                        let count = 0;
                        for (const { native_id: nativeId } of page) {
                            const previous = this.latest.get({
                                marketId: id,
                                nativeId,
                            }) as SourceState | undefined;
                            if (!previous || previous.position >= position)
                                continue;
                            const pair = previous.seller_target
                                ? (replacement.get(
                                      id,
                                      previous.seller_target,
                                  ) as { change_id: number } | undefined)
                                : undefined;
                            this.accept(
                                market,
                                nativeId,
                                position,
                                startedAt,
                                null,
                                {
                                    fingerprint: "",
                                    sellerTarget: previous.seller_target,
                                },
                                pair?.change_id,
                            );
                            if (previous.present) count++;
                        }
                        return count;
                    })();
                    after = page[page.length - 1]!.native_id;
                    await new Promise<void>((resolve) => setImmediate(resolve));
                }
                db.writeTransaction(() => {
                    if (!check()) return;
                    // A shared confirmation may advance only when every older price it
                    // could expose was genuinely present. Partial reads never reach here.
                    const unconfirmed = this.conn
                        .prepare(
                            `SELECT 1 FROM (
                        SELECT native_id FROM orderbook_placements WHERE market_id=? AND present=1 AND position<=?
                        UNION ALL SELECT native_id FROM orderbook_changes WHERE market_id=? AND present=1 AND settled_at IS NULL AND position<=?)
                        WHERE native_id NOT IN (SELECT native_id FROM ${table}) LIMIT 1`,
                        )
                        .get(id, position, id, position);
                    // Keep a horizon established by a concurrent complete read.
                    this.conn
                        .prepare(
                            `UPDATE orderbook_markets SET cutoff=?,
                                listing_baseline_at=CASE WHEN listing_baseline_at IS ? THEN ? ELSE listing_baseline_at END,
                                polled_at=?,successful_at=?,next_fetch_at=?+refresh_ms,
                                confirmed_at=CASE WHEN ? THEN confirmed_at ELSE ? END WHERE market_id=? AND cutoff<?`,
                        )
                        .run(
                            position,
                            freshness.listing_baseline_at,
                            stored ??
                                sourceTime ??
                                Math.floor(startedAt / 1000),
                            startedAt,
                            this.now(),
                            this.now(),
                            Number(!!unconfirmed),
                            startedAt,
                            id,
                            position,
                        );
                    finish?.();
                })();
                return withdrawn;
            },
            close: () => this.conn.exec(`DROP TABLE IF EXISTS ${table}`),
        };
    }

    private accept(
        market: Market,
        nativeId: string,
        position: number,
        time: number,
        raw: OffchainOrderRawPayload | null,
        description: { fingerprint: string; sellerTarget: string | null },
        replacement?: number,
        withdrawal = false,
        forceConfirmation = false,
        baseline?: number,
    ) {
        const previous = this.latest.get({
            marketId: market.marketId,
            nativeId,
        }) as SourceState | undefined;
        const stream = raw?.channel === OFFCHAIN_OBSERVATION_CHANNEL.Stream;
        if (
            stream &&
            this.conn
                .prepare(
                    "SELECT 1 FROM orderbook_markets WHERE market_id=? AND reset_at>0 AND reset_at>=?",
                )
                .get(
                    market.marketId,
                    (raw?.sourceEventAt ?? time / 1000) * 1000,
                )
        )
            return null;
        if (
            previous &&
            (previous.position > position ||
                (stream &&
                    !withdrawal &&
                    !previous.present &&
                    (!raw?.sourceEventAt ||
                        raw.sourceEventAt * 1000 <= previous.observed_at)))
        )
            return null;
        if (
            stream &&
            previous &&
            raw?.sourceEventAt &&
            raw.sourceEventAt * 1000 < previous.confirmed_at
        )
            return null;
        const present = raw && !withdrawal ? 1 : 0;
        const same =
            previous &&
            previous.present === present &&
            previous.fingerprint === description.fingerprint;
        if (same && !stream && !forceConfirmation) {
            return previous.change_id;
        }
        const confirmation =
            raw && present
                ? stream && raw.sourceEventAt
                    ? Math.min(time, raw.sourceEventAt * 1000)
                    : time
                : (previous?.confirmed_at ?? 0);
        if (same && stream && confirmation <= previous.confirmed_at)
            return previous.change_id;
        const replacementCandidate =
            description.sellerTarget &&
            !previous &&
            !!this.conn
                .prepare(
                    `SELECT 1 FROM orderbook_placements WHERE market_id=? AND seller_target=? AND present=1
            UNION ALL SELECT 1 FROM orderbook_changes WHERE market_id=? AND seller_target=? AND present=1 AND settled_at IS NULL LIMIT 1`,
                )
                .get(
                    market.marketId,
                    description.sellerTarget,
                    market.marketId,
                    description.sellerTarget,
                );
        const limit =
            previous || !present || replacementCandidate
                ? this.limits.total
                : this.limits.newOrders;
        const full = !!this.saturated.get(
            market.marketId,
            this.limits.total - 1,
        );
        if (
            full ||
            (limit === this.limits.newOrders &&
                this.activeSaturated.get(market.marketId, limit - 1))
        ) {
            if (
                this.now() - (this.warnedAt.get(market.marketId) ?? 0) >=
                60000
            ) {
                this.warnedAt.set(market.marketId, this.now());
                logger.warn("Orderbook intake waiting for settlement", {
                    marketId: market.marketId,
                    venue: market.venue,
                    collectionId: market.collectionId,
                    limit: full ? this.limits.total : limit,
                    ...this.diagnostics(market.marketId),
                });
            }
            throw new MarketIntakePaused(market.marketId, !full);
        }
        // Only snapshots can start an introduction. Any winning positive
        // revision can carry it, including a stream price without an event job.
        let introduction: OffchainOrderRawPayload["snapshotListing"];
        if (raw && present) {
            if (!previous && !stream && baseline !== undefined)
                introduction = snapshotListing(raw, baseline);
            else if (previous?.pending && previous.present) {
                const prior = this.change(
                    previous.change_id,
                    market.collectionId,
                );
                if (prior?.raw_json)
                    introduction = (
                        JSON.parse(prior.raw_json) as OffchainOrderRawPayload
                    ).snapshotListing;
                // Normalization would turn a rejected stream clock into an
                // unpriced placement and discard the pending ask it overtook.
                if (
                    stream &&
                    introduction !== undefined &&
                    !admitsOrderObservation(
                        null,
                        offchainObservationSeconds(raw),
                        Math.floor(time / 1000),
                    )
                )
                    return previous.change_id;
            }
        }
        const result = this.insert.run({
            marketId: market.marketId,
            nativeId,
            position,
            material: same ? previous.material_position : position,
            present,
            time,
            confirmation,
            raw: raw
                ? JSON.stringify({ ...raw, snapshotListing: introduction })
                : null,
            sellerTarget:
                description.sellerTarget ?? previous?.seller_target ?? null,
            replacement: replacement ?? null,
            fingerprint: description.fingerprint,
            now: this.now(),
        });
        return Number(result.lastInsertRowid);
    }
    replayQuarantined(changeId: number, collectionId: number) {
        return db.writeTransaction(() => {
            const change = this.change(changeId, collectionId);
            if (
                !change ||
                change.settled_at !== null ||
                change.quarantined_at === null
            )
                return false;
            this.conn
                .prepare(
                    "UPDATE orderbook_changes SET generation=generation+1,retry_at=0,delivered_at=?,failed_attempts=0,last_error=NULL,quarantined_at=NULL,parked=0 WHERE change_id=?",
                )
                .run(this.now(), changeId);
            return true;
        })();
    }

    refreshWhenReady(marketId: number) {
        this.conn
            .prepare(
                "UPDATE orderbook_markets SET next_fetch_at=0 WHERE market_id=? AND next_fetch_at<>0",
            )
            .run(marketId);
    }
    diagnostics(marketId: number) {
        return this.conn
            .prepare(
                `SELECT count(*) AS pending,count(DISTINCT native_id) AS distinctIds,COALESCE(sum(octet_length(raw_json)),0) AS rawBytes,COALESCE(sum(octet_length(terms_json)),0) AS normalizedBytes,
            min(observed_at) AS oldest,sum(quarantined_at IS NOT NULL) AS quarantined
            FROM orderbook_changes WHERE market_id=? AND settled_at IS NULL`,
            )
            .get(marketId) as {
            pending: number;
            distinctIds: number;
            oldest: number | null;
            quarantined: number | null;
        };
    }
    private maintenanceAfter = 0;
    private cleanupWarnedAt = 0;

    maintain(now: number) {
        const batch = POLICY.pageRows,
            age = now - POLICY.receiptLifetimeMs;
        // Run the count-bound index walks outside the writer. A settled receipt never
        // becomes pending again. Its live placement retains the original change ID.
        const prune = (ids: unknown[]) => {
            if (!ids.length) return 0;
            return this.conn
                .prepare(
                    "DELETE FROM orderbook_changes WHERE settled_at IS NOT NULL AND change_id IN (SELECT value FROM json_each(?))",
                )
                .run(JSON.stringify(ids)).changes;
        };
        let removed = prune(
            this.conn
                .prepare(
                    "SELECT change_id FROM orderbook_changes WHERE settled_at<=? ORDER BY settled_at,change_id LIMIT ?",
                )
                .pluck()
                .all(age, batch),
        );
        const markets = this.conn
            .prepare(
                "SELECT market_id FROM orderbook_markets WHERE market_id>? ORDER BY market_id LIMIT ?",
            )
            .pluck()
            .all(this.maintenanceAfter, batch) as number[];
        for (const id of markets) {
            removed += prune(
                this.conn
                    .prepare(
                        "SELECT change_id FROM orderbook_changes WHERE market_id=? AND settled_at IS NOT NULL ORDER BY settled_at DESC,change_id DESC LIMIT ? OFFSET ?",
                    )
                    .pluck()
                    .all(id, batch, POLICY.receiptsPerMarket),
            );
            removed += this.conn
                .prepare(
                    `DELETE FROM orderbook_placements WHERE rowid IN(
                SELECT p.rowid FROM orderbook_placements p WHERE p.market_id=? AND p.present=0 AND p.observed_at<=?
                AND NOT EXISTS(SELECT 1 FROM orderbook_changes c WHERE c.market_id=p.market_id AND c.native_id=p.native_id AND c.settled_at IS NULL)
                ORDER BY p.observed_at LIMIT ?)`,
                )
                .run(id, age, batch).changes;
            const stats = this.diagnostics(id);
            if (
                stats.quarantined ||
                (stats.oldest !== null &&
                    now - stats.oldest >= POLICY.stalledMs)
            )
                logger.warn("Orderbook settlement needs attention", {
                    marketId: id,
                    ...stats,
                });
        }
        removed += prune(
            this.conn
                .prepare(
                    "SELECT change_id FROM orderbook_changes WHERE settled_at IS NOT NULL ORDER BY settled_at DESC,change_id DESC LIMIT ? OFFSET ?",
                )
                .pluck()
                .all(batch, POLICY.receiptsTotal),
        );
        removed += this.conn
            .prepare(
                `DELETE FROM opensea_orderbook_runs WHERE run_id IN(
            SELECT run_id FROM opensea_orderbook_runs WHERE market_id IS NOT NULL AND status IN ('completed','exhausted') AND completed_at<datetime(?/1000,'unixepoch') LIMIT ?)`,
            )
            .run(age, batch).changes;
        if (removed >= batch && now - this.cleanupWarnedAt >= 60000) {
            this.cleanupWarnedAt = now;
            logger.warn("Orderbook receipt cleanup continuing", {
                removed,
                batch,
                oldestReceiptMs: this.conn
                    .prepare(
                        "SELECT MIN(settled_at) FROM orderbook_changes WHERE settled_at IS NOT NULL",
                    )
                    .pluck()
                    .get(),
            });
        }
        this.maintenanceAfter = markets.length === batch ? markets.at(-1)! : 0;
        // The maintenance loop yields between calls and revisits a remaining page.
        return removed || Number(this.maintenanceAfter !== 0);
    }
}
