import { db } from "@artgod/shared/database";
import { OFFCHAIN_OBSERVATION_CHANNEL, type OffchainOrderRawPayload } from "../../domain/offchain-jobs.js";
import { ORDERBOOK_POLICY as POLICY, ORDERBOOK_VENUE, changeEnvelope, type ChangeRef, type Market,
    type MarketBinding, type MarketChange, type PlacementTerms, type SourceIntake, type SourceRead } from "../../domain/orderbook.js";
import { describeSighting } from "../../application/offchain/source-observation.js";
import { SqliteQueueOutbox } from "../queue/sqlite-queue-outbox.js";

let nextRead = 0;
type SourceState = {position: number; present: number; fingerprint: string; confirmed_at: number;
    change_id: number; seller_target: string | null; pending: number};
const changeSelect = `SELECT c.*,m.chain_id,m.collection_id,m.venue,m.contract FROM orderbook_changes c
    JOIN orderbook_markets m USING(market_id)`;

// Intake alone reads pending and applied state together. Handlers below resolve only an
// explicitly delivered reference. A missing row after purge or settlement is obsolete.
export class SqliteOrderbook implements SourceIntake {
    private readonly conn = db.raw;
    private readonly outbox = new SqliteQueueOutbox();
    private readonly latest = this.conn.prepare(`SELECT * FROM (
        SELECT position,present,fingerprint,confirmed_at,change_id,seller_target,0 AS pending
        FROM orderbook_placements WHERE market_id=?1 AND native_id=?2
        UNION ALL SELECT position,present,fingerprint,confirmed_at,change_id,seller_target,1
        FROM (SELECT * FROM orderbook_changes WHERE market_id=?1 AND native_id=?2 AND settled_at IS NULL
              ORDER BY position DESC LIMIT 1))
        ORDER BY position DESC,pending DESC LIMIT 1`.replaceAll("?1","@marketId").replaceAll("?2","@nativeId"));
    private readonly getChange = this.conn.prepare(changeSelect + " WHERE c.change_id=? AND m.collection_id=?");
    private readonly insert = this.conn.prepare(`INSERT INTO orderbook_changes
        (market_id,native_id,position,present,fingerprint,observed_at,confirmed_at,raw_json,seller_target,replacement_id,delivered_at)
        VALUES (@marketId,@nativeId,@position,@present,@fingerprint,@time,@confirmation,@raw,@sellerTarget,@replacement,@now)`);
    constructor(private readonly now = Date.now) {}

    bind(binding: MarketBinding): Market | undefined {
        const collection = this.conn.prepare("SELECT address,opensea_slug FROM collections WHERE chain_id=? AND collection_id=?")
            .get(binding.chainId,binding.collectionId) as {address: string; opensea_slug: string | null} | undefined;
        if (!collection || collection.address.toLowerCase() !== binding.contract.toLowerCase() ||
            (binding.venue === ORDERBOOK_VENUE.OpenSea && binding.slug !== collection.opensea_slug)) return;
        const key = {...binding, contract: binding.contract.toLowerCase()};
        this.conn.prepare(`INSERT INTO orderbook_markets(chain_id,collection_id,venue,slug,contract)
            VALUES(@chainId,@collectionId,@venue,@slug,@contract) ON CONFLICT DO NOTHING`).run(key);
        const row = this.conn.prepare(`SELECT market_id FROM orderbook_markets WHERE collection_id=@collectionId
            AND chain_id=@chainId AND venue=@venue AND slug=@slug AND contract=@contract`).get(key) as {market_id: number};
        return {...key,marketId:row.market_id};
    }

    private advance(id: number) {
        return (this.conn.prepare("UPDATE orderbook_markets SET position=position+1 WHERE market_id=? RETURNING position")
            .get(id) as {position:number}).position;
    }

    change(id: number, collectionId: number) {
        return this.getChange.get(id,collectionId) as MarketChange | undefined;
    }

    delivery(ref: ChangeRef, collectionId: number) {
        if (!Number.isSafeInteger(ref?.changeId) || !Number.isSafeInteger(ref.generation)) throw new Error("Invalid orderbook change reference");
        const change = this.change(ref.changeId,collectionId);
        return change && change.settled_at === null && change.generation === ref.generation ? change : undefined;
    }

    saveTerms(change: MarketChange, terms: PlacementTerms) {
        this.conn.prepare("UPDATE orderbook_changes SET terms_json=? WHERE change_id=? AND settled_at IS NULL AND terms_json IS NULL")
            .run(JSON.stringify(terms),change.change_id);
    }

    observeStream(binding: MarketBinding, raw: OffchainOrderRawPayload) {
        const description = describeSighting(raw);
        db.writeTransaction(() => {
            const market = this.bind(binding);
            if (market) this.accept(market,raw.orderId!.toLowerCase(),this.advance(market.marketId),
                raw.receivedAt, raw, description);
        })();
    }

    beginRead(binding: MarketBinding, guard: () => boolean = () => true): SourceRead {
        const market = db.writeTransaction(() => this.bind(binding))();
        if (!market) return {observe() {}, async complete() {return 0;}, close() {}};
        const id = market.marketId;
        const startedAt = this.now();
        const position = this.advance(id);
        const table = `source_read_${++nextRead}`;
        this.conn.exec(`CREATE TEMP TABLE ${table}(native_id TEXT PRIMARY KEY, change_id INTEGER, seller_target TEXT) WITHOUT ROWID;
            CREATE INDEX ${table}_seller ON ${table}(seller_target,change_id)`);
        const seen = this.conn.prepare(`INSERT OR REPLACE INTO ${table} VALUES (?,?,?)`);
        const exists = this.conn.prepare("SELECT 1 FROM orderbook_markets WHERE market_id=?");
        const check = () => {if (!guard()) throw new Error("Orderbook fetch claim expired"); return !!exists.get(id);};
        const candidates = this.conn.prepare(`SELECT native_id FROM (
            SELECT native_id FROM orderbook_placements WHERE market_id=@id AND native_id>@after AND present=1
            UNION SELECT native_id FROM orderbook_changes WHERE market_id=@id AND native_id>@after AND settled_at IS NULL)
            WHERE native_id NOT IN (SELECT native_id FROM ${table}) ORDER BY native_id LIMIT @limit`);
        const replacement = this.conn.prepare(`SELECT change_id FROM ${table}
            WHERE seller_target=? AND change_id IS NOT NULL ORDER BY change_id DESC LIMIT 1`);
        return {
            observe: raw => {
                if (!raw.orderId) throw new Error("Orderbook observation missing venue order ID");
                const nativeId = raw.orderId.toLowerCase();
                const description = describeSighting(raw);
                const previous = this.latest.get({marketId:id,nativeId}) as SourceState | undefined;
                // The usual identical page performs indexed reads and connection-local writes only.
                if (previous?.present && !previous.pending && previous.fingerprint === description.fingerprint) {
                    seen.run(nativeId,previous.change_id,description.sellerTarget);
                    return;
                }
                const changeId = db.writeTransaction(() => check() ? this.accept(market,nativeId,position,startedAt,raw,description) : null)();
                seen.run(nativeId,changeId,description.sellerTarget);
            },
            complete: async () => {
                let after="", withdrawn=0;
                while (check()) {
                    const page = candidates.all({id,after,limit:POLICY.pageRows}) as {native_id:string}[];
                    if (!page.length) break;
                    withdrawn += db.writeTransaction(() => {
                        if (!check()) return 0;
                        let count=0;
                        for (const {native_id:nativeId} of page) {
                            const previous = this.latest.get({marketId:id,nativeId}) as SourceState | undefined;
                            if (!previous || previous.position >= position) continue;
                            const pair = previous.seller_target ? replacement.get(previous.seller_target) as {change_id:number} | undefined : undefined;
                            this.accept(market,nativeId,position,startedAt,null,{fingerprint:"",sellerTarget:previous.seller_target},pair?.change_id);
                            if (previous.present) count++;
                        }
                        return count;
                    })();
                    after=page[page.length-1]!.native_id;
                    await new Promise<void>(resolve => setImmediate(resolve));
                }
                db.writeTransaction(() => {
                    if (check()) this.conn.prepare("UPDATE orderbook_markets SET cutoff=?,confirmed_at=? WHERE market_id=? AND cutoff<?")
                        .run(position,startedAt,id,position);
                })();
                return withdrawn;
            },
            close: () => this.conn.exec(`DROP TABLE IF EXISTS ${table}`),
        };
    }

    private accept(market: Market,nativeId: string,position: number,time: number,raw: OffchainOrderRawPayload | null,
        description: {fingerprint:string;sellerTarget:string|null}, replacement?:number) {
        const previous = this.latest.get({marketId:market.marketId,nativeId}) as SourceState | undefined;
        const stream = raw?.channel === OFFCHAIN_OBSERVATION_CHANNEL.Stream;
        if (previous && (previous.position > position || (stream && !previous.present &&
            (!raw?.sourceEventAt || raw.sourceEventAt * 1000 <= previous.confirmed_at)))) return null;
        const present = raw ? 1 : 0;
        const same = previous && previous.present === present && previous.fingerprint === description.fingerprint;
        if (same && !stream) {
            if (previous.pending) {
                const due = this.conn.prepare(`UPDATE orderbook_changes SET generation=generation+1,delivered_at=?
                    WHERE change_id=? AND delivered_at<=? AND quarantined_at IS NULL RETURNING change_id`)
                    .get(this.now(),previous.change_id,this.now()-POLICY.refreshMs);
                if (due) this.publish(previous.change_id,market.collectionId);
            }
            return previous.change_id;
        }
        const confirmation = raw ? (stream && raw.sourceEventAt ? Math.min(time,raw.sourceEventAt*1000) : time) : previous?.confirmed_at ?? 0;
        if (same && stream && confirmation <= previous.confirmed_at) return previous.change_id;
        const result = this.insert.run({marketId:market.marketId,nativeId,position,present,time,confirmation,
            raw: raw ? JSON.stringify(raw) : null, sellerTarget:description.sellerTarget,
            replacement:replacement??null,fingerprint:description.fingerprint,now:this.now()});
        const changeId=Number(result.lastInsertRowid);
        this.publish(changeId,market.collectionId);
        return changeId;
    }
    private publish(id:number,collectionId:number) {
        this.outbox.enqueueDisposable(changeEnvelope(this.change(id,collectionId)!,false));
    }
}
