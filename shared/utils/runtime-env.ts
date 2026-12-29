import { runtimeSecurityRequired } from "../security/runtime-bootstrap.js";
import { resolveProjectPath } from "./paths.js";

/**
 * Resolves which env file should be loaded for runtime startup.
 *
 * `ARTGOD_ENV_FILE` lets non-installed launchers
 * point backend/indexer processes to an explicit env file outside the repo.
 * If unset, runtimes keep using the project-local default file.
 */
export function resolveRuntimeEnvPath(
    env: Record<string, string | undefined> = process.env,
    defaultRelativePath = ".env",
): string {
    const explicitPath = env.ARTGOD_ENV_FILE?.trim();
    if (explicitPath) {
        return explicitPath;
    }
    return resolveProjectPath(defaultRelativePath);
}

/** Installed children receive a frozen, role-filtered map. A dotenv read
 * could restore omitted credentials, even after a child environment reset. */
export function hydrateRuntimeEnv(
    load: (options: { path: string }) => unknown,
    explicitPath?: string,
): void {
    if (!runtimeSecurityRequired())
        load({ path: explicitPath ?? resolveRuntimeEnvPath() });
}
