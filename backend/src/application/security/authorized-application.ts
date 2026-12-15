import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import {
    ApplicationAuthorizationError,
    ApplicationOperationConflictError,
    type AcceptedOperation,
    type ApplicationAuthorityPort,
} from "@artgod/shared/security/application-authority";
import {
    RUNTIME_SECURITY,
    type OperationOutcome,
    type SessionScope,
} from "@artgod/shared/security/runtime-contract";

const callerContext = new AsyncLocalStorage<{
    sessionToken: string;
    operationId?: string;
    recoveryOnly: boolean;
    outcome: OperationOutcome;
}>();
const acceptedContext = new AsyncLocalStorage<AcceptedOperation>();

/** Admission is asynchronous even when the underlying use case is synchronous. */
export type AuthorizedApplicationPort<T extends object> = {
    [K in keyof T]: T[K] extends (...args: infer A) => infer R
        ? (...args: A) => Promise<Awaited<R>>
        : T[K];
};

/** Only authenticated ingress adapters install a caller; no request principal is trusted. */
export function withApplicationCaller<T>(
    sessionToken: string,
    operation: () => T,
    operationId?: string,
    recoveryOnly = false,
): T {
    return callerContext.run(
        {
            sessionToken,
            operationId,
            recoveryOnly,
            // Until an admitted write begins, a rejection has no effect. A receipt
            // lookup must never claim that an earlier attempt had no effect.
            outcome: recoveryOnly
                ? RUNTIME_SECURITY.operationOutcomes.unknown
                : RUNTIME_SECURITY.operationOutcomes.rejected,
        },
        operation,
    );
}

export function currentOperationOutcome(): OperationOutcome | undefined {
    const caller = callerContext.getStore();
    return caller?.operationId ? caller.outcome : undefined;
}

export function recordOperationOutcome(outcome: OperationOutcome): void {
    const caller = callerContext.getStore();
    if (caller) caller.outcome = outcome;
}

export function isOperationRecovery(): boolean {
    return callerContext.getStore()?.recoveryOnly === true;
}

export function currentAcceptedOperation(): AcceptedOperation | undefined {
    return acceptedContext.getStore();
}

/** Applied once at composition to every application port exposed to inbound adapters. */
export function authorizeApplicationPort<T extends object>(
    port: T,
    action: SessionScope,
    authority: ApplicationAuthorityPort,
    resource: string,
    execute?: (operation: () => unknown, input: unknown) => unknown,
): AuthorizedApplicationPort<T> {
    return new Proxy(port, {
        get(target, property, receiver) {
            const value: unknown = Reflect.get(target, property, receiver);
            if (typeof value !== "function") return value;
            return async (...args: unknown[]) => {
                const caller = callerContext.getStore();
                if (!caller?.sessionToken)
                    throw new ApplicationAuthorizationError();
                // Admission and execution must refer to the same DTO snapshot,
                // including when a programmatic caller mutates its own object.
                // Output reporters are trusted adapter callbacks, not command DTOs.
                // Keep them callable while snapshotting every data argument.
                const admittedArgs = args.map((argument) =>
                    typeof argument === "function"
                        ? argument
                        : structuredClone(argument),
                );
                const commandArgs = admittedArgs.map((argument) =>
                    typeof argument === "function" ? undefined : argument,
                );
                // An omitted optional reporter and a supplied reporter bind the same DTO.
                while (commandArgs.length && commandArgs.at(-1) === undefined)
                    commandArgs.pop();
                const operation = await authority.accept({
                    sessionToken: caller.sessionToken,
                    action,
                    resource: `${resource}.${String(property)}`,
                    operationId: caller.operationId ?? randomUUID(),
                    // Optional output callbacks never change command identity.
                    payloadDigest: digestApplicationInput(commandArgs),
                });
                // A read-only POST must never become a fallback executor for a
                // receipt lookup, even when the authenticated role can read it.
                if (caller.recoveryOnly && !execute)
                    throw new ApplicationOperationConflictError();
                const invoke = () => Reflect.apply(value, target, admittedArgs);
                return acceptedContext.run(operation, () =>
                    execute ? execute(invoke, admittedArgs[0]) : invoke(),
                );
            };
        },
    }) as AuthorizedApplicationPort<T>;
}

/** Stable serialization binds the accepted invocation, including bigint domain values. */
export function digestApplicationInput(input: unknown): string {
    function canonical(value: unknown): unknown {
        if (typeof value === "bigint") return { bigint: value.toString() };
        if (Array.isArray(value)) return value.map(canonical);
        if (value && typeof value === "object") {
            return Object.fromEntries(
                Object.entries(value)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([key, item]) => [key, canonical(item)]),
            );
        }
        return value;
    }
    return createHash("sha256")
        .update(JSON.stringify(canonical(input)))
        .digest("hex");
}
