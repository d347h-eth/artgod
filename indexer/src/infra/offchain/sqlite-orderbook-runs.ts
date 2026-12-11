import { embeddedPassiveMarkets } from "@artgod/shared/extensions/built-ins";
import { BOOTSTRAP_RUN_STATUS } from "@artgod/shared/bootstrap/pipeline";
import { COLLECTION_STATUS } from "@artgod/shared/types";
import {
    FETCH_STATUS,
    type MarketFetch,
    type MarketRunsPort,
    type FetchClaim,
} from "../../application/offchain/market-fetch.js";
import {
    ORDERBOOK_POLICY as POLICY,
    ORDERBOOK_VENUE,
    type Market,
} from "../../domain/orderbook.js";
import { bindMarket } from "./sqlite-orderbook-markets.js";
import { db } from "@artgod/shared/database";
import {
    BOOK_BACKLOG,
    type BookHealth,
} from "../../application/offchain/orderbook-observability.js";
import type {
    OpenSeaOrderbookRunInput,
    OpenSeaOrderbookRunsPort,
} from "../../ports/opensea-orderbook-runs.js";

export class SqliteOpenSeaOrderbookRuns
    implements OpenSeaOrderbookRunsPort, MarketRunsPort
{
    private readonly conn = db.raw;
    readonly bind = bindMarket;
    /** Sample unfinished changes through the partial outstanding index. Receipt
     * history and the full set of open orders are outside this query. */
    health(chainId: number, venue: string): BookHealth {
        const fresh = this.conn
            .prepare(
                `SELECT min(nullif(m.successful_at,0)) AS oldestSuccess,
                count(*) FILTER(WHERE m.successful_at=0) AS unread
            FROM orderbook_markets m JOIN collections c USING(chain_id,collection_id)
            WHERE m.chain_id=? AND m.venue=? AND c.status=?
            AND (m.venue<>? OR (m.slug=c.opensea_slug AND c.opensea_status IS NOT NULL))`,
            )
            .get(
                chainId,
                venue,
                COLLECTION_STATUS.Live,
                ORDERBOOK_VENUE.OpenSea,
            ) as Pick<BookHealth, "oldestSuccess" | "unread">;
        const pending = this.conn
            .prepare(
                `SELECT CASE WHEN c.quarantined_at IS NOT NULL THEN ?
                WHEN c.present AND c.terms_json IS NULL THEN ? ELSE ? END AS stage,
                count(*) AS count,min(c.delivered_at) AS oldest
            FROM orderbook_markets m JOIN orderbook_changes c USING(market_id)
            WHERE m.chain_id=? AND m.venue=? AND c.settled_at IS NULL GROUP BY stage`,
            )
            .all(
                BOOK_BACKLOG.Quarantined,
                BOOK_BACKLOG.Prepare,
                BOOK_BACKLOG.Settle,
                chainId,
                venue,
            ) as BookHealth["pending"];
        return { ...fresh, pending };
    }
    activateCompleted(chainId: number, collectionId?: number) {
        for (const definition of embeddedPassiveMarkets(chainId)) {
            const rows = this.conn
                .prepare(
                    `SELECT c.collection_id FROM collections c WHERE c.status=@live AND c.chain_id=@chainId AND c.address=@contract
                AND (@collectionId IS NULL OR c.collection_id=@collectionId) AND NOT EXISTS(SELECT 1 FROM orderbook_markets m
                    WHERE m.collection_id=c.collection_id AND m.venue=@venue AND m.slug=@slug AND m.contract=c.address)
                AND EXISTS(SELECT 1 FROM bootstrap_runs b WHERE b.collection_id=c.collection_id AND b.chain_id=c.chain_id
                    AND b.status=@completed AND b.request_extension_key=@extensionKey)`,
                )
                .all({
                    ...definition,
                    chainId,
                    collectionId: collectionId ?? null,
                    live: COLLECTION_STATUS.Live,
                    completed: BOOTSTRAP_RUN_STATUS.Completed,
                }) as { collection_id: number }[];
            for (const row of rows)
                this.bind({
                    ...definition,
                    chainId,
                    collectionId: row.collection_id,
                });
        }
    }
    schedule(
        chainId: number,
        venue: string,
        now: number,
        collectionId?: number,
    ): MarketFetch[] {
        return db.writeTransaction(() => {
            const due = this.conn
                .prepare(
                    `SELECT m.market_id AS marketId,m.chain_id AS chainId,m.collection_id AS collectionId,m.venue,m.slug,m.contract
                FROM orderbook_markets m JOIN collections c USING(chain_id,collection_id) WHERE m.chain_id=? AND m.venue=?
                AND c.status=? AND (m.venue<>? OR (m.slug=c.opensea_slug AND c.opensea_status IS NOT NULL))
                AND (? IS NULL OR m.collection_id=?) AND m.next_fetch_at<=?
                AND NOT EXISTS(SELECT 1 FROM opensea_orderbook_runs r WHERE r.market_id=m.market_id AND (r.status IN (?,?) OR (r.status=? AND r.retry_at>?)))
                ORDER BY m.next_fetch_at,m.market_id LIMIT ?`,
                )
                .all(
                    chainId,
                    venue,
                    COLLECTION_STATUS.Live,
                    ORDERBOOK_VENUE.OpenSea,
                    collectionId ?? null,
                    collectionId ?? null,
                    now,
                    FETCH_STATUS.Pending,
                    FETCH_STATUS.Running,
                    FETCH_STATUS.Exhausted,
                    now,
                    POLICY.pageRows,
                ) as Market[];
            const insert = this.conn.prepare(
                "INSERT INTO opensea_orderbook_runs(chain_id,collection_id,market_id,kind,status,retry_at) VALUES(?,?,?,?,?,?)",
            );
            return due.map((market) => ({
                market,
                fetchId: Number(
                    insert.run(
                        chainId,
                        market.collectionId,
                        market.marketId,
                        "reconcile",
                        FETCH_STATUS.Pending,
                        now,
                    ).lastInsertRowid,
                ),
            }));
        })();
    }
    requestLegacy(market: Market, requestedAt: number) {
        return db.writeTransaction(() => {
            // A duplicated manual wake cannot reopen a successful newer read.
            const eligible = this.conn
                .prepare(
                    "UPDATE orderbook_markets SET next_fetch_at=0 WHERE market_id=? AND successful_at<? RETURNING market_id",
                )
                .get(market.marketId, requestedAt);
            if (!eligible) return;
            const active = this.conn
                .prepare(
                    "SELECT run_id FROM opensea_orderbook_runs WHERE market_id=? AND status IN (?,?)",
                )
                .pluck()
                .get(
                    market.marketId,
                    FETCH_STATUS.Pending,
                    FETCH_STATUS.Running,
                );
            return active
                ? Number(active)
                : this.schedule(
                      market.chainId,
                      market.venue,
                      Date.now(),
                      market.collectionId,
                  )[0]?.fetchId;
        })();
    }
    claim(
        chainId: number,
        venue: string,
        id: number | undefined,
        now: number,
    ): FetchClaim | undefined {
        return db.writeTransaction(() => {
            const row = this.conn
                .prepare(
                    `SELECT m.market_id AS marketId,m.chain_id AS chainId,m.collection_id AS collectionId,m.venue,m.slug,m.contract,
                r.run_id AS fetchId,r.attempt,r.retry_at AS eligibleAt FROM opensea_orderbook_runs r JOIN orderbook_markets m USING(market_id)
                JOIN collections c ON c.collection_id=m.collection_id WHERE m.venue=? AND m.chain_id=? AND c.status=?
                AND (m.venue<>? OR (m.slug=c.opensea_slug AND c.opensea_status IS NOT NULL))
                AND r.status IN (?,?) AND r.retry_at<=? AND (? IS NULL OR r.run_id=?) ORDER BY r.retry_at,r.run_id LIMIT 1`,
                )
                .get(
                    venue,
                    chainId,
                    COLLECTION_STATUS.Live,
                    ORDERBOOK_VENUE.OpenSea,
                    FETCH_STATUS.Pending,
                    FETCH_STATUS.Running,
                    now,
                    id ?? null,
                    id ?? null,
                ) as
                | (Market & {
                      fetchId: number;
                      attempt: number;
                      eligibleAt: number;
                  })
                | undefined;
            if (!row) return;
            if (row.attempt >= POLICY.attempts) {
                this.conn
                    .prepare(
                        "UPDATE opensea_orderbook_runs SET status=?,retry_at=?,error_message=?,completed_at=CURRENT_TIMESTAMP WHERE run_id=?",
                    )
                    .run(
                        FETCH_STATUS.Exhausted,
                        now + POLICY.refreshMs,
                        "Fetch claim expired",
                        row.fetchId,
                    );
                return;
            }
            const expiresAt = now + POLICY.fetchTimeoutMs;
            this.conn
                .prepare(
                    "UPDATE opensea_orderbook_runs SET status=?,attempt=attempt+1,retry_at=? WHERE run_id=?",
                )
                .run(FETCH_STATUS.Running, expiresAt, row.fetchId);
            return {
                fetchId: row.fetchId,
                market: row,
                attempt: row.attempt + 1,
                eligibleAt: row.eligibleAt,
                expiresAt,
            };
        })();
    }
    current(claim: FetchClaim, now: number) {
        return (
            now < claim.expiresAt &&
            !!this.conn
                .prepare(
                    "SELECT 1 FROM opensea_orderbook_runs WHERE run_id=? AND status=? AND attempt=? AND retry_at=?",
                )
                .get(
                    claim.fetchId,
                    FETCH_STATUS.Running,
                    claim.attempt,
                    claim.expiresAt,
                )
        );
    }
    finish(
        claim: FetchClaim,
        now: number,
        interval: number,
        error?: string,
        paused = false,
        retryAfterMs?: number,
    ) {
        return db.writeTransaction(() => {
            const status = error
                ? !paused && claim.attempt >= POLICY.attempts
                    ? FETCH_STATUS.Exhausted
                    : FETCH_STATUS.Pending
                : FETCH_STATUS.Completed;
            // Settlement pressure uses the first retry delay even when earlier
            // attempts to read this venue failed. Those failures still count.
            const backoffAttempt = paused ? 1 : claim.attempt;
            const backoffMs = Math.min(60000, 1000 * 2 ** (backoffAttempt - 1));
            const retryDelayMs = Math.max(
                status === FETCH_STATUS.Exhausted ? interval : backoffMs,
                Number.isSafeInteger(retryAfterMs) && retryAfterMs! > 0
                    ? retryAfterMs!
                    : 0,
            );
            const retryAt = now + retryDelayMs;
            const updated = this.conn
                .prepare(
                    `UPDATE opensea_orderbook_runs SET status=?,retry_at=?,error_message=?,attempt=attempt-?,completed_at=CASE WHEN ? THEN CURRENT_TIMESTAMP END
                WHERE run_id=? AND status=? AND attempt=? AND retry_at=? AND retry_at>?`,
                )
                .run(
                    status,
                    retryAt,
                    error ?? null,
                    Number(paused),
                    Number(status !== FETCH_STATUS.Pending),
                    claim.fetchId,
                    FETCH_STATUS.Running,
                    claim.attempt,
                    claim.expiresAt,
                    now,
                );
            if (updated.changes && !error)
                this.conn
                    .prepare(
                        "UPDATE orderbook_markets SET next_fetch_at=? WHERE market_id=?",
                    )
                    .run(now + interval, claim.market.marketId);
            return updated.changes
                ? { status, nextEligibleAt: error ? retryAt : now + interval }
                : undefined;
        })();
    }
    private insertRun = db.prepare<{
        chainId: number;
        collectionId: number;
        kind: string;
        status: string;
    }>(
        "INSERT INTO opensea_orderbook_runs " +
            "(chain_id, collection_id, kind, status) " +
            "VALUES (@chainId, @collectionId, @kind, @status)",
    );
    private completeRunStmt = db.prepare<{ runId: number }>(
        "UPDATE opensea_orderbook_runs SET " +
            "status = 'completed', " +
            "completed_at = CURRENT_TIMESTAMP, " +
            "error_message = NULL " +
            "WHERE run_id = @runId",
    );
    private failRunStmt = db.prepare<{ runId: number; errorMessage: string }>(
        "UPDATE opensea_orderbook_runs SET " +
            "status = 'failed', " +
            "completed_at = CURRENT_TIMESTAMP, " +
            "error_message = @errorMessage " +
            "WHERE run_id = @runId",
    );

    startRun(input: OpenSeaOrderbookRunInput): number {
        const result = this.insertRun.run({
            chainId: input.chainId,
            collectionId: input.collectionId,
            kind: input.kind,
            status: "running",
        });
        return Number(result.lastInsertRowid);
    }

    completeRun(runId: number): boolean {
        return this.completeRunStmt.run({ runId }).changes > 0;
    }

    failRun(runId: number, errorMessage: string): boolean {
        return (
            this.failRunStmt.run({
                runId,
                errorMessage,
            }).changes > 0
        );
    }
}
