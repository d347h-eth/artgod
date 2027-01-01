import { describe, expect, it } from "vitest";
import { RUNTIME_SECURITY } from "../security/runtime-contract.js";
import { runtimeNatsInboxPrefix } from "../security/nats-runtime.js";
import {
    NATS_RPC_BUDGET,
    isNatsRpcBudgetReplySubject,
    natsRpcBudgetSubject,
} from "./nats-rpc-budget.js";

const epoch = "current-epoch";
const participant = NATS_RPC_BUDGET.participantRoles[0];
const inbox = runtimeNatsInboxPrefix(
    { epoch, role: participant },
    NATS_RPC_BUDGET.scope,
)!;

describe("RPC allocation broker contract", () => {
    it("admits only concrete current-epoch participant protocol inboxes", () => {
        for (const role of NATS_RPC_BUDGET.participantRoles) {
            const prefix = runtimeNatsInboxPrefix(
                { epoch, role },
                NATS_RPC_BUDGET.scope,
            )!;
            expect(
                isNatsRpcBudgetReplySubject(
                    `${prefix}.nuid.request`,
                    epoch,
                    role,
                ),
            ).toBe(true);
            expect(
                isNatsRpcBudgetReplySubject(`${prefix}.nuid`, epoch, role),
            ).toBe(true);
        }
    });

    it.each([
        undefined,
        "",
        "artgod.jobs.orders-domain",
        "$JS.API.STREAM.PURGE.artgod-jobs",
        `${inbox}.>`,
        `${inbox}.*`,
        `${inbox}.nuid..request`,
        `${inbox}.nuid request`,
        `${inbox}.`,
        inbox,
        `${runtimeNatsInboxPrefix({ epoch: "old-epoch", role: participant }, NATS_RPC_BUDGET.scope)}.nuid`,
        `${runtimeNatsInboxPrefix({ epoch, role: RUNTIME_SECURITY.roles.backend }, NATS_RPC_BUDGET.scope)}.nuid`,
        `${runtimeNatsInboxPrefix({ epoch, role: participant })}.nuid`,
        `${runtimeNatsInboxPrefix({ epoch, role: participant }, "other-protocol")}.nuid`,
    ])("rejects injected reply destination %j", (subject) => {
        expect(isNatsRpcBudgetReplySubject(subject, epoch, participant)).toBe(
            false,
        );
    });

    it("never accepts another participant's reply destination", () => {
        for (const role of NATS_RPC_BUDGET.participantRoles)
            expect(
                isNatsRpcBudgetReplySubject(`${inbox}.nuid`, epoch, role),
            ).toBe(role === participant);
    });

    it("separates installed request subjects by participant and preserves source subjects", () => {
        for (const role of NATS_RPC_BUDGET.participantRoles)
            expect(
                natsRpcBudgetSubject(
                    "artgod",
                    1,
                    NATS_RPC_BUDGET.actions.Acquire,
                    role,
                ),
            ).toBe(`artgod.rpc-budget.1.${role}.acquire`);
        expect(
            natsRpcBudgetSubject("artgod", 1, NATS_RPC_BUDGET.actions.Acquire),
        ).toBe("artgod.rpc-budget.1.acquire");
    });
});
