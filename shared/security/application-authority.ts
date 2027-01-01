import type { SessionScope } from "./runtime-contract.js";

/** Browser operation IDs carry their creation time so deleting an old
 * receipt cannot make its ID eligible for a second execution. */
export const OPERATION_REPLAY_MS = 30 * 86_400_000;
const DATED_OPERATION = /^(\d{13})_([a-f0-9-]{36})$/;
const UUID =
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function newOperationId(now = Date.now()): string {
    return now + "_" + crypto.randomUUID();
}

export function operationIssuedAt(id: string): number | null {
    const match = DATED_OPERATION.exec(id);
    return match && UUID.test(match[2]) ? Number(match[1]) : null;
}

export function isStoredOperationId(id: string): boolean {
    return operationIssuedAt(id) !== null || UUID.test(id);
}

/** The browser and Backend hash different DTOs but must both ignore key
 * insertion order. Array order is significant. Reserve a prefix for bigint
 * scalars and escape that same prefix on ordinary strings. */
export function canonicalCommandInput(value: unknown): unknown {
    return orderedFields(value, false);
}

/** Compatibility only for the undated JSON operations of earlier tabs.
 * Never use their locale-dependent ordering to identify a new operation,
 * or their ambiguous bigint representation to match a receipt. */
export function legacyCommandInput(value: unknown): unknown {
    return orderedFields(value, true);
}

function orderedFields(value: unknown, legacy: boolean): unknown {
    if (typeof value === "bigint") return "\0n" + value.toString();
    if (!legacy && typeof value === "string" && value.startsWith("\0"))
        return "\0" + value;
    if (Array.isArray(value))
        return value.map((item) => orderedFields(item, legacy));
    if (value && typeof value === "object") {
        const fields = value as Record<string, unknown>;
        return Object.fromEntries(
            Object.keys(fields)
                .sort(legacy ? (a, b) => a.localeCompare(b) : undefined)
                .map((key) => [key, orderedFields(fields[key], legacy)]),
        );
    }
    return value;
}

/** Immutable acceptance, not a transferable session credential or an automation stop. */
export type AcceptedOperation = Readonly<{
    principalId: string;
    sessionHandle: string;
    epoch: string;
    operationId: string;
    action: SessionScope;
    resource: string;
    payloadDigest: string;
    acceptedAt: string;
}>;

export type AcceptOperationInput = Readonly<{
    sessionToken: string;
    operationId: string;
    action: SessionScope;
    resource: string;
    payloadDigest: string;
}>;

/** Native acceptance is the linearization point; accepted work can finish after revoke. */
export interface ApplicationAuthorityPort {
    accept(input: AcceptOperationInput): Promise<AcceptedOperation>;
}

export type ValidateApplicationSessionInput = Readonly<{
    sessionToken: string;
    action: SessionScope;
}>;
export type ValidatedApplicationSession = Readonly<{
    sessionHandle: string;
    epoch: string;
    action: SessionScope;
}>;

/** Read/stream rechecks create no effect receipt and do not extend idle lifetime. */
export interface ApplicationSessionValidationPort {
    validate(
        input: ValidateApplicationSessionInput,
    ): Promise<ValidatedApplicationSession>;
}

export class ApplicationAuthorizationError extends Error {
    constructor(readonly statusCode: 401 | 403 = 401) {
        super(
            statusCode === 401
                ? "Connect this browser in Admin"
                : "This session does not allow this action",
        );
        this.name = "ApplicationAuthorizationError";
    }
}

export class ApplicationOperationConflictError extends Error {
    constructor() {
        super("This operation identifier was already used for different input");
        this.name = "ApplicationOperationConflictError";
    }
}
