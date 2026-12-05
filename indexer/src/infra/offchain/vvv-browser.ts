import {type Browser,type Page} from "playwright-core";
import {asRecord,tryParseHash} from "@artgod/shared/offchain/normalizer-utils";
import {ORDERBOOK_POLICY, type SourceIntake} from "../../domain/orderbook.js";
import {OFFCHAIN_OBSERVATION_CHANNEL} from "../../domain/offchain-jobs.js";
import type {MarketReader} from "../../application/offchain/market-fetch.js";

const origin="https://www.vvv.so";
export class VvvBrowserReader {
    private browser?:Browser;
    private page?:Page;
    constructor(private readonly intake:SourceIntake,
        private readonly launch:()=>Promise<Browser>=async()=>(await import("playwright-core")).chromium.launch({headless:true,timeout:ORDERBOOK_POLICY.attemptMs})) {}
    readonly read:MarketReader=async({market,fetchId},current,signal)=>{
        const read=this.intake.beginRead(market,current);
        const stop=()=>{void this.close();};
        signal.addEventListener("abort",stop,{once:true});
        try {
            signal.throwIfAborted();
            if(!this.browser?.isConnected()) {this.browser=await this.launch();this.page=undefined;}
            signal.throwIfAborted();
            if(!this.page || this.page.isClosed()) {
                this.page=await this.browser.newPage();
                const seed=await this.page.goto(`${origin}/api/${encodeURIComponent(market.slug)}/artists`,{waitUntil:"domcontentloaded",timeout:ORDERBOOK_POLICY.attemptMs});
                if(!seed?.ok()) throw new Error(`VVV origin returned HTTP ${seed?.status()}`);
            }
            const result=await this.page.evaluate(async({path,timeout})=>{
                const response=await fetch(path,{headers:{Accept:"application/json"},cache:"no-store",signal:AbortSignal.timeout(timeout)});
                if(!response.ok) throw new Error(`VVV orderbook returned HTTP ${response.status}`);
                const {chainId,contract,orders}=await response.json();
                return {chainId,contract,orders};
            },{path:`/api/${encodeURIComponent(market.slug)}/state?orders=1`,timeout:ORDERBOOK_POLICY.attemptMs});
            if(Number(result.chainId)!==market.chainId || String(result.contract).toLowerCase()!==market.contract || !Array.isArray(result.orders))
                throw new Error("VVV returned an incomplete or mismatched orderbook");
            for(const [index,entry] of result.orders.entries()) {
                if(index%ORDERBOOK_POLICY.pageRows===0) {
                    await new Promise<void>(resolve=>setImmediate(resolve));
                    signal.throwIfAborted();
                    if(!current()) throw new Error("Orderbook fetch claim expired");
                }
                const body=asRecord(entry),nativeId=tryParseHash(body.hash);
                if(!nativeId) throw new Error("VVV order missing a venue identity");
                read.observe({source:market.venue,chainId:market.chainId,collectionId:market.collectionId,receivedAt:Date.now(),
                    channel:OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,orderId:nativeId,dedupeKey:`${fetchId}:${nativeId}`,
                    eventType:String(body.side),runId:fetchId,payload:body});
            }
            await read.complete();
        } finally {signal.removeEventListener("abort",stop);read.close();}
    };
    async close(){const browser=this.browser;this.page=undefined;this.browser=undefined;await browser?.close();}
}
