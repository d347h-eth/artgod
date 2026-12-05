import { parseArgs } from "node:util";
import { setDbPath } from "@artgod/shared/database";
import { parseRequiredString } from "@artgod/shared/utils/env";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";

const { values } = parseArgs({
    options: {
        db: { type: "string" },
        collection: { type: "string" },
        change: { type: "string" },
    },
});
const id = (value: string | undefined, option: string) => {
    const text = parseRequiredString(value, option),
        number = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(number) || number < 1)
        throw Error(`Invalid ${option}`);
    return number;
};
setDbPath(parseRequiredString(values.db, "--db"));
const changeId = id(values.change, "--change"),
    collectionId = id(values.collection, "--collection");
if (!new SqliteOrderbook().replayQuarantined(changeId, collectionId))
    throw Error("No matching quarantined change for this collection");
console.log(JSON.stringify({ collectionId, changeId, requeued: true }));
