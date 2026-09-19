import type { SessionScope } from "./runtime-contract.js";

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
