import {it,expect} from "vitest";
import {zeroAddress} from "viem";
import {db} from "@artgod/shared/database";
import {createBackendApp} from "../src/index.js";
import {createBaseEnv} from "../src/config.test-fixture.js";
import {QUERY_CACHE_PROVIDERS} from "../src/ports/query-cache.js";
import {loadBackendConfig} from "../src/config.js";
import {createBlockspaceFixture,BLOCKSPACE_FIXTURE_SLUG} from "../src/testing/blockspace-fixture.js";
import {SqliteOrderbook} from "../../indexer/src/infra/offchain/sqlite-orderbook.js";
import {SqliteOrdersDomain} from "../../indexer/src/infra/domain/orders.js";
import {SqliteQueueOutbox} from "../../indexer/src/infra/queue/sqlite-queue-outbox.js";
import {SqliteTokenSetRegistry} from "../../indexer/src/infra/token-sets/sqlite.js";
import {drainQueueOutbox} from "../../indexer/src/application/queue-outbox/drainer.js";
import {forwardPlacement} from "../../indexer/src/application/offchain/placement-terms.js";
import {OFFCHAIN_OBSERVATION_CHANNEL,OPENSEA_REST_EVENT_TYPE} from "../../indexer/src/domain/offchain-jobs.js";
import {ORDERBOOK_JOB,ORDERBOOK_VENUE,type ChangeRef} from "../../indexer/src/domain/orderbook.js";
import type {JobEnvelope} from "../../indexer/src/domain/jobs.js";

it("publishes the listing before the last cursor and converges after an overlapping omission", async()=>{
    const fixture=await createBlockspaceFixture();
    const env=createBaseEnv();
    const app=createBackendApp(loadBackendConfig({...env,ARTGOD_DB_PATH:fixture.path,BACKEND_QUERY_CACHE_PROVIDER:QUERY_CACHE_PROVIDERS.Disabled}));
    const contract="0x"+"1".repeat(40), hash="0x"+"a".repeat(64),maker="0x"+"2".repeat(40);
    try {
        const collectionId=fixture.collectionId,chainId=1;
        db.raw.prepare("UPDATE collections SET opensea_slug=? WHERE collection_id=?").run(BLOCKSPACE_FIXTURE_SLUG,collectionId);
        db.raw.prepare("INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,'1')").run(collectionId,contract);
        const binding={chainId,collectionId,venue:ORDERBOOK_VENUE.OpenSea,slug:BLOCKSPACE_FIXTURE_SLUG,contract};
        const book=new SqliteOrderbook(), sets=new SqliteTokenSetRegistry(), outbox=new SqliteQueueOutbox();
        const orders=new SqliteOrdersDomain(env.WETH_ADDRESS!,async()=>{throw Error("Unexpected validation RPC");});
        const handoffs:JobEnvelope<ChangeRef>[]=[];
        const queue={publish:async<T>(_:unknown,job:JobEnvelope<T>)=>{handoffs.push(job as JobEnvelope<ChangeRef>);}};
        const raw={source:binding.venue,chainId,collectionId,orderId:hash,eventType:OPENSEA_REST_EVENT_TYPE.Listing,
            channel:OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,receivedAt:Date.now(),dedupeKey:hash,payload:{order_hash:hash,
                price:{current:{value:"800"}},protocol_data:{parameters:{offerer:maker,startTime:"1",endTime:"2100000000",
                    offer:[{itemType:2,token:contract,identifierOrCriteria:"1"}],
                    consideration:[{itemType:0,token:zeroAddress,startAmount:"800"}]}}}};
        const normalize=async()=>{
            await drainQueueOutbox(outbox,queue);
            const jobs=handoffs.splice(0);
            for (const job of jobs) {
                expect(job.kind).toBe(ORDERBOOK_JOB.Raw);
                await forwardPlacement(job,book,sets,queue,env.WETH_ADDRESS!);
            }
            return handoffs.splice(0);
        };
        const price=async()=>{
            const response=await app.inject({url:`/api/ethereum/${BLOCKSPACE_FIXTURE_SLUG}/1/card`});
            expect(response.statusCode,response.body).toBe(200);
            return response.json().token.listingPrice;
        };
        const first=book.beginRead(binding);
        first.observe(raw);
        const [created]=await normalize();
        orders.settlePlacement(created!,book);
        expect(await price()).toBe("800");
        first.close(); // offers endpoint failed
        expect(db.raw.prepare("SELECT cutoff FROM orderbook_markets").pluck().get()).toBe(0);
        const missing=book.beginRead(binding);
        await missing.complete();missing.close();
        const [withdrawal]=await normalize();
        orders.settlePlacement(withdrawal!,book);
        expect(await price()).toBeNull();

        const later=book.beginRead(binding);
        later.observe(raw);later.close();
        const [relisted]=await normalize();
        const empty=book.beginRead(binding);await empty.complete();empty.close();
        const [again]=await normalize();
        for (const job of [again!,relisted!,again!,relisted!]) orders.settlePlacement(job,book);
        expect(await price()).toBeNull();
        expect(db.raw.prepare("SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL").pluck().get()).toBe(0);
    } finally {await app.close();fixture.close();}
});
