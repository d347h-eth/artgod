import {embeddedPassiveMarkets} from "@artgod/shared/extensions/built-ins";
import {BOOTSTRAP_RUN_STATUS} from "@artgod/shared/bootstrap/pipeline";
import {COLLECTION_STATUS} from "@artgod/shared/types";
import {FETCH_STATUS, type MarketFetch,type MarketRunsPort,type FetchClaim} from "../../application/offchain/market-fetch.js";
import {ORDERBOOK_POLICY as POLICY, ORDERBOOK_VENUE, type Market} from "../../domain/orderbook.js";
import {SqliteOrderbook} from "./sqlite-orderbook.js";
import { db } from "@artgod/shared/database";
import type {
    OpenSeaOrderbookRunInput,
    OpenSeaOrderbookRunsPort,
} from "../../ports/opensea-orderbook-runs.js";

export class SqliteOpenSeaOrderbookRuns implements OpenSeaOrderbookRunsPort, MarketRunsPort {
    private readonly conn=db.raw;
    private readonly book=new SqliteOrderbook();
    activateCompleted(chainId:number, collectionId?:number) {
        for(const definition of embeddedPassiveMarkets(chainId)) {
            const rows=this.conn.prepare(`SELECT DISTINCT c.collection_id FROM bootstrap_runs b JOIN collections c USING(chain_id,collection_id)
                WHERE b.status=? AND c.status=? AND b.request_extension_key=? AND c.chain_id=? AND c.address=?
                AND (? IS NULL OR c.collection_id=?) AND NOT EXISTS(SELECT 1 FROM orderbook_markets m
                    WHERE m.collection_id=c.collection_id AND m.venue=? AND m.slug=? AND m.contract=c.address)`)
                .all(BOOTSTRAP_RUN_STATUS.Completed,COLLECTION_STATUS.Live,definition.extensionKey,chainId,definition.contract,
                    collectionId??null,collectionId??null,definition.venue,definition.slug) as {collection_id:number}[];
            for(const row of rows) this.book.bind({...definition,chainId,collectionId:row.collection_id});
        }
    }
    schedule(chainId:number,venue:string,now:number,collectionId?:number):MarketFetch[] {
        return db.writeTransaction(()=>{
            const due=this.conn.prepare(`SELECT m.market_id AS marketId,m.chain_id AS chainId,m.collection_id AS collectionId,m.venue,m.slug,m.contract
                FROM orderbook_markets m JOIN collections c USING(chain_id,collection_id) WHERE m.chain_id=? AND m.venue=?
                AND c.status=? AND (m.venue<>? OR (m.slug=c.opensea_slug AND c.opensea_status IS NOT NULL))
                AND (? IS NULL OR m.collection_id=?) AND m.next_fetch_at<=?
                AND NOT EXISTS(SELECT 1 FROM opensea_orderbook_runs r WHERE r.market_id=m.market_id AND r.status IN (?,?,?))
                ORDER BY m.next_fetch_at,m.market_id LIMIT ?`).all(chainId,venue,COLLECTION_STATUS.Live,ORDERBOOK_VENUE.OpenSea,collectionId??null,collectionId??null,
                    now,FETCH_STATUS.Pending,FETCH_STATUS.Running,FETCH_STATUS.Exhausted,POLICY.pageRows) as Market[];
            const insert=this.conn.prepare("INSERT INTO opensea_orderbook_runs(chain_id,collection_id,market_id,kind,status,retry_at) VALUES(?,?,?,?,?,?)");
            return due.map(market=>({market,fetchId:Number(insert.run(chainId,market.collectionId,market.marketId,"reconcile",FETCH_STATUS.Pending,now).lastInsertRowid)}));
        })();
    }
    claim(chainId:number,venue:string,id:number|undefined,now:number):FetchClaim|undefined {
        return db.writeTransaction(()=>{
            const row=this.conn.prepare(`SELECT m.market_id AS marketId,m.chain_id AS chainId,m.collection_id AS collectionId,m.venue,m.slug,m.contract,
                r.run_id AS fetchId,r.attempt FROM opensea_orderbook_runs r JOIN orderbook_markets m USING(market_id)
                JOIN collections c ON c.collection_id=m.collection_id WHERE m.venue=? AND m.chain_id=? AND c.status=?
                AND (m.venue<>? OR (m.slug=c.opensea_slug AND c.opensea_status IS NOT NULL))
                AND r.status IN (?,?) AND r.retry_at<=? AND (? IS NULL OR r.run_id=?) ORDER BY r.retry_at,r.run_id LIMIT 1`)
                .get(venue,chainId,COLLECTION_STATUS.Live,ORDERBOOK_VENUE.OpenSea,FETCH_STATUS.Pending,FETCH_STATUS.Running,now,id??null,id??null) as
                    (Market&{fetchId:number;attempt:number})|undefined;
            if(!row) return;
            if(row.attempt>=POLICY.attempts) {
                this.conn.prepare("UPDATE opensea_orderbook_runs SET status=?,error_message=? WHERE run_id=?")
                    .run(FETCH_STATUS.Exhausted,"Fetch claim expired",row.fetchId);return;
            }
            const expiresAt=now+POLICY.fetchTimeoutMs;
            this.conn.prepare("UPDATE opensea_orderbook_runs SET status=?,attempt=attempt+1,retry_at=? WHERE run_id=?").run(FETCH_STATUS.Running,expiresAt,row.fetchId);
            return {fetchId:row.fetchId,market:row,attempt:row.attempt+1,expiresAt};
        })();
    }
    current(claim:FetchClaim,now:number) {
        return now<claim.expiresAt && !!this.conn.prepare("SELECT 1 FROM opensea_orderbook_runs WHERE run_id=? AND status=? AND attempt=?")
            .get(claim.fetchId,FETCH_STATUS.Running,claim.attempt);
    }
    finish(claim:FetchClaim,now:number,interval:number,error?:string) {
        db.writeTransaction(()=>{
            const status=error?(claim.attempt>=POLICY.attempts?FETCH_STATUS.Exhausted:FETCH_STATUS.Pending):FETCH_STATUS.Completed;
            const updated=this.conn.prepare(`UPDATE opensea_orderbook_runs SET status=?,retry_at=?,error_message=?,completed_at=CASE WHEN ? THEN CURRENT_TIMESTAMP END
                WHERE run_id=? AND status=? AND attempt=? AND retry_at>?`)
                .run(status,now+Math.min(60000,1000*2**(claim.attempt-1)),error??null,Number(!error),claim.fetchId,FETCH_STATUS.Running,claim.attempt,now);
            if(updated.changes && !error) this.conn.prepare("UPDATE orderbook_markets SET next_fetch_at=? WHERE market_id=?").run(now+interval,claim.market.marketId);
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
