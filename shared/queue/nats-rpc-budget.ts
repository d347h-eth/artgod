import { RPC_BUDGET_POLICY } from "../evm/rpc-budget.js";
import { runtimeNatsInboxPrefix } from "../security/nats-runtime.js";
import { RUNTIME_SECURITY } from "../security/runtime-contract.js";

/** The transient allocation protocol uses a distinct inbox from queue delivery. */
export const NATS_RPC_BUDGET = {
    scope: "rpc-budget",
    actions: {
        Acquire: "acquire",
        Release: "release",
        Cancel: "cancel",
        Probe: "probe",
    },
    ownerRole: RUNTIME_SECURITY.roles.indexerScheduler,
    participantRoles: [
        RUNTIME_SECURITY.roles.indexerScheduler,
        RUNTIME_SECURITY.roles.indexerSync,
        RUNTIME_SECURITY.roles.indexerReorg,
        RUNTIME_SECURITY.roles.indexerDomain,
        RUNTIME_SECURITY.roles.indexerBootstrap,
        RUNTIME_SECURITY.roles.indexerCollectionExtension,
    ],
    // The coordinator may finish a bounded allocation wait just after client timeout.
    responsePermission: {
        max: 1,
        expires: `${RPC_BUDGET_POLICY.WaitMs + RPC_BUDGET_POLICY.LeaseGraceMs}ms`,
    },
} as const;

export type NatsRpcBudgetAction =
    (typeof NATS_RPC_BUDGET.actions)[keyof typeof NATS_RPC_BUDGET.actions];

export function natsRpcBudgetSubject(
    prefix: string,
    chainId: string | number,
    action: NatsRpcBudgetAction,
): string {
    return `${prefix}.${NATS_RPC_BUDGET.scope}.${chainId}.${action}`;
}

/** A publisher controls msg.reply. Never turn a grant into a queue or API write. */
export function isNatsRpcBudgetReplySubject(
    subject: string | undefined,
    epoch: string,
): boolean {
    if (!subject) return false;
    return NATS_RPC_BUDGET.participantRoles.some((role) => {
        const prefix = runtimeNatsInboxPrefix(
            { epoch, role },
            NATS_RPC_BUDGET.scope,
        )!;
        if (!subject.startsWith(`${prefix}.`)) return false;
        // NATS request muxes append concrete NUID/request tokens, never wildcards.
        return /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(
            subject.slice(prefix.length + 1),
        );
    });
}
