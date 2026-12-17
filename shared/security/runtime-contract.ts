import { runtimeContract as contract } from "./runtime-contract-data.js";

/** Browser-safe vocabulary. The JSON is also consumed by the Rust composition root. */
export const RUNTIME_SECURITY = {
    ...contract,
    scopes: contract.scopes as {
        [Key in keyof typeof contract.scopes]: SessionScope;
    },
};

/** Values are validated at trust boundaries with isSessionScope. */
export type SessionScope = keyof typeof contract.scopeLabels;
export type OperationOutcome =
    (typeof contract.operationOutcomes)[keyof typeof contract.operationOutcomes];

export function isSessionScope(value: unknown): value is SessionScope {
    return (
        typeof value === "string" && Object.hasOwn(contract.scopeLabels, value)
    );
}
