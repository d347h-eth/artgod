import dotenv from "dotenv";
import { resolveNatsRuntimeConfig } from "@artgod/shared/config/nats";
import { hydrateRuntimeEnv } from "@artgod/shared/utils/runtime-env";

hydrateRuntimeEnv(dotenv.config);

export type NatsJobStreamMaintenanceConfig = {
    natsUrl: string;
    streamPrefix: string;
};

// Loads only the queue settings needed before backend and worker startup.
export function loadNatsJobStreamMaintenanceConfig(
    env: Record<string, string | undefined> = process.env,
): NatsJobStreamMaintenanceConfig {
    return resolveNatsRuntimeConfig(env);
}
