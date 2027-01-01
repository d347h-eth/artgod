import { resolveOpenSeaIntegrationStatus } from "@artgod/shared/config/opensea-integration";
import { runtimeSecurityRequired } from "@artgod/shared/security/runtime-bootstrap";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";

/** Collection activation and periodic scheduling only need availability.
 * Readers always require the actual key and ignore this indication. */
export function schedulingOpenSeaStatus(env: NodeJS.ProcessEnv) {
    const configured =
        runtimeSecurityRequired(env) &&
        env[RUNTIME_SECURITY.env.openSeaApiKeyConfigured] === "true";
    return resolveOpenSeaIntegrationStatus(env, configured || undefined);
}
