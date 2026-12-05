import { forwardPlacement } from "../src/application/offchain/placement-terms.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import { drainQueueOutbox } from "../src/application/queue-outbox/drainer.js";
import type { ChangeRef } from "../src/domain/orderbook.js";
import type { JobEnvelope } from "../src/domain/jobs.js";
// Compare accepted obligations using captured public REST responses on disposable SQLite.
import { readFileSync, mkdtempSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import {
    MARKET_PENDING_LIMITS,
    ORDERBOOK_VENUE,
} from "../src/domain/orderbook.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OPENSEA_REST_EVENT_TYPE,
    type OffchainOrderRawPayload,
} from "../src/domain/offchain-jobs.js";
const [osPath, vvvPath, mode] = process.argv.slice(2);
if (!osPath || !vvvPath)
    throw Error(
        "Supply an OpenSea offers capture and VVV public state capture",
    );
const os = JSON.parse(readFileSync(resolve(osPath), "utf8")),
    vvv = JSON.parse(readFileSync(resolve(vvvPath), "utf8"));
const samples = Number(process.env.ORDERBOOK_MEASURE_ROWS || 4096);
for (const [venue, items, contract] of [
    [ORDERBOOK_VENUE.Vvv, vvv.orders, vvv.contract],
    [
        ORDERBOOK_VENUE.OpenSea,
        os.offers,
        os.classifications[0].nftItems[0].token,
    ],
] as const) {
    const at =
        venue === ORDERBOOK_VENUE.Vvv
            ? Math.max(
                  ...vvv.orders.map((o: { createdAt: number }) => o.createdAt),
              )
            : Math.max(
                  ...os.offers.map(
                      (o: {
                          protocol_data: { parameters: { startTime: string } };
                      }) => 1000 * Number(o.protocol_data.parameters.startTime),
                  ),
              );
    for (const pattern of ["duplicates", "revisions", "unique"]) {
        const path = join(
            mkdtempSync(join(tmpdir(), "orderbook-measure-")),
            "fixture.sqlite",
        );
        setDbPath(path);
        await createMigrationRunner().runMigrations();
        const collectionId = Number(
            db.raw
                .prepare(
                    "INSERT INTO collections(chain_id,slug,opensea_slug,address,standard,status,token_scope_kind) VALUES(1,'fixture','fixture',?,'erc721','live','contract_all_tokens')",
                )
                .run(contract.toLowerCase()).lastInsertRowid,
        );
        const binding = {
            chainId: 1,
            collectionId,
            venue,
            contract: contract.toLowerCase(),
            slug: "fixture",
        };
        const limit = Number(
            process.env.ORDERBOOK_MEASURE_LIMIT ||
                MARKET_PENDING_LIMITS.newOrders,
        );
        const book = new SqliteOrderbook(() => at, {
            newOrders: limit,
            total: 2 * limit,
        });
        const footprint = () =>
            Number(db.raw.pragma("page_count", { simple: true })) *
            Number(db.raw.pragma("page_size", { simple: true }));
        const before = footprint(),
            start = performance.now();
        const read = book.beginRead(binding);
        let accepted = 0;
        try {
            for (let i = 0; i < samples; i++) {
                const base = items[pattern === "unique" ? i % items.length : 0];
                const id =
                    pattern === "unique"
                        ? "0x" + (i + 1).toString(16).padStart(64, "0")
                        : (base.hash ?? base.order_hash).toLowerCase();
                const raw: OffchainOrderRawPayload = {
                    source: venue,
                    collectionId,
                    chainId: 1,
                    receivedAt: at,
                    channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
                    orderId: id,
                    dedupeKey: id,
                    eventType:
                        venue === ORDERBOOK_VENUE.Vvv
                            ? base.side
                            : OPENSEA_REST_EVENT_TYPE.ItemOffer,
                    payload:
                        pattern === "revisions"
                            ? venue === ORDERBOOK_VENUE.Vvv
                                ? { ...base, fillable: !!(i % 2) }
                                : {
                                      ...base,
                                      price: {
                                          ...base.price,
                                          value: String(
                                              BigInt(base.price.value) +
                                                  BigInt(i),
                                          ),
                                      },
                                  }
                            : base,
                };
                read.observe(raw);
                accepted++;
            }
        } catch (error) {
            if (
                !(error instanceof Error && error.name === "MarketIntakePaused")
            )
                throw error;
        } finally {
            read.close();
        }
        const stats = db.raw
            .prepare(
                "SELECT count(*) AS pending,count(DISTINCT native_id) AS distinctIds,sum(length(raw_json)) AS evidence FROM orderbook_changes WHERE settled_at IS NULL",
            )
            .get();
        const outbox = db.raw
            .prepare(
                "SELECT count(*) AS count,sum(length(job_json)) AS bytes FROM queue_outbox",
            )
            .get();
        const intakeMs = Math.round(performance.now() - start),
            rawAllocation = footprint() - before;
        const publications = new SqliteQueueOutbox(),
            sets = new SqliteTokenSetRegistry();
        let normalizedTransportBytes = 0;
        const normalize = async (_: unknown, job: JobEnvelope) =>
            forwardPlacement(
                job as JobEnvelope<ChangeRef>,
                book,
                sets,
                {
                    publish: async (_, next) => {
                        normalizedTransportBytes += Buffer.byteLength(
                            JSON.stringify(next),
                        );
                    },
                },
                "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
            );
        while (await drainQueueOutbox(publications, { publish: normalize })) {}
        const normalized = db.raw
            .prepare(
                "SELECT count(*) AS pending,sum(octet_length(terms_json)) AS normalizedBytes,sum(octet_length(raw_json)) AS rawBytes FROM orderbook_changes WHERE settled_at IS NULL",
            )
            .get();
        console.log(
            JSON.stringify({
                mode: mode ?? "default",
                venue,
                pattern,
                samples,
                accepted,
                ms: intakeMs,
                allocatedBytes: rawAllocation,
                afterNormalizationBytes: footprint() - before,
                normalized,
                normalizedTransportBytes,
                walBytes: statSync(path + "-wal").size,
                stats,
                outbox,
            }),
        );
        db.raw.close();
    }
}
