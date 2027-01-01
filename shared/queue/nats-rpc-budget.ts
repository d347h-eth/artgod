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
} as const;

export type NatsRpcBudgetAction =
    (typeof NATS_RPC_BUDGET.actions)[keyof typeof NATS_RPC_BUDGET.actions];

export function isNatsRpcBudgetParticipant(role: string): boolean {
    return NATS_RPC_BUDGET.participantRoles.some(
        (participant) => participant === role,
    );
}

/** Installed request subjects bind the requester through its broker publish grant.
 * Source and public workers have no role credentials and retain the original subject. */
export function natsRpcBudgetSubject(
    prefix: string,
    chainId: string | number,
    action: NatsRpcBudgetAction,
    role?: string,
): string {
    if (role !== undefined && !isNatsRpcBudgetParticipant(role))
        throw new Error("Unknown RPC allocation role");
    const base = `${prefix}.${NATS_RPC_BUDGET.scope}.${chainId}`;
    return role === undefined
        ? `${base}.${action}`
        : `${base}.${role}.${action}`;
}

/** A publisher controls msg.reply. Never turn a grant into a queue or API write. */
export function isNatsRpcBudgetReplySubject(
    subject: string | undefined,
    epoch: string,
    role: string,
): boolean {
    if (!subject || !isNatsRpcBudgetParticipant(role)) return false;
    const prefix = runtimeNatsInboxPrefix(
        { epoch, role },
        NATS_RPC_BUDGET.scope,
    )!;
    if (!subject.startsWith(`${prefix}.`)) return false;
    // NATS request muxes append concrete NUID/request tokens, never wildcards.
    return /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(
        subject.slice(prefix.length + 1),
    );
}
