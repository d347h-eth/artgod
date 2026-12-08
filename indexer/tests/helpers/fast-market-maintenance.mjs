import { MARKET_DATA_STORAGE_POLICY } from "@artgod/shared/market-data/storage-policy";

// Advance only the ordinary maintenance cadence in the isolated worker process.
const schedule = globalThis.setTimeout;
globalThis.setTimeout = (callback, delay, ...args) =>
    schedule(
        callback,
        delay === MARKET_DATA_STORAGE_POLICY.maintenanceIntervalMs
            ? 250
            : delay,
        ...args,
    );
