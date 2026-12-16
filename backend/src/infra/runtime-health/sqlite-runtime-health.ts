import { observeBackendDelivery } from "../queue/sqlite-backend-command-outbox.js";
import { logger } from "@artgod/shared/utils";
import type { Metrics } from "@artgod/shared/observability/metrics";
import {
    observeSqliteAllocation,
    MarketDataObservability,
} from "@artgod/shared/observability/sqlite-storage";
import { MARKET_DATA_STORAGE_POLICY as policy } from "@artgod/shared/market-data/storage-policy";
import { db } from "@artgod/shared/database";
import type { RuntimeHealthDatabasePort } from "../../application/use-cases/health/get-runtime-health.js";

export class SqliteRuntimeHealthAdapter implements RuntimeHealthDatabasePort {
    pingDatabase(): void {
        db.prepare("SELECT 1").get();
    }
}

export function startSqliteHealthSampling(
    databasePath: string,
    metrics: Metrics,
) {
    const observer = new MarketDataObservability(metrics);
    let stopped = false,
        running = false;
    const sample = async () => {
        if (stopped || running) return;
        running = true;
        try {
            const allocation = await observeSqliteAllocation(databasePath);
            if (!stopped) observeBackendDelivery(metrics);
            if (
                !stopped &&
                observer.observe(allocation, Math.floor(Date.now() / 1000))
            )
                logger.warn("SQLite storage pressure", {
                    component: "RuntimeHealth",
                    ...allocation,
                    minimumFreeBytes: policy.diskFreeWarningBytes,
                    walSizeWarningBytes: policy.walSizeWarningBytes,
                });
        } catch (error) {
            if (!stopped)
                logger.warn("SQLite storage observation failed", {
                    component: "RuntimeHealth",
                    error: String(error),
                });
        } finally {
            running = false;
        }
    };
    const timer = setInterval(
        () => void sample(),
        policy.maintenanceIntervalMs,
    );
    timer.unref();
    void sample();
    return () => {
        stopped = true;
        clearInterval(timer);
    };
}
