import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
} from "@artgod/shared/queue/nats-job-stream";
import { NATS_RPC_BUDGET } from "@artgod/shared/queue/nats-rpc-budget";
import { NATS_BIDDING_SIGNAL_CONSUMER } from "@artgod/shared/queue/nats-trading-signals";
import { runtimeNatsInboxPrefix } from "@artgod/shared/security/nats-runtime";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    tradingBiddingJobsChangedSubject,
    tradingJobSignalStreamName,
} from "@artgod/shared/types/trading";
import {
    NATS_JOB_CONSUMERS,
    natsJobConsumerName,
} from "../src/domain/nats-consumers.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";

// Assert the wire contract consumed by the Rust broker renderer.
const { roles } = JSON.parse(
    readFileSync(
        new URL(
            "../../shared/security/nats-role-permissions.json",
            import.meta.url,
        ),
        "utf8",
    ),
) as { roles: Record<string, { publish: string[]; subscribe: string[] }> };
const prefix = "{prefix}";
const jobs = resolveNatsJobStreamName(prefix);
const { participantRoles, ownerRole, scope, actions } = NATS_RPC_BUDGET;
const maintenance = RUNTIME_SECURITY.roles.maintenance;

describe("installed NATS permissions", () => {
    it("only grants static publishing rights and scopes scheduler replies to the budget protocol", () => {
        for (const rule of Object.values(roles))
            expect(Object.keys(rule).sort()).toEqual(["publish", "subscribe"]);
        const replies = participantRoles.map(
            (role) =>
                `${runtimeNatsInboxPrefix({ epoch: "{epoch}", role }, scope)}.>`,
        );
        expect([...roles[ownerRole].publish].sort()).toEqual(
            [
                "$JS.API.INFO",
                `$JS.API.STREAM.INFO.${jobs}`,
                resolveNatsJobSubject(prefix, QUEUE_NAMES.RealtimeSync),
                `${prefix}.${scope}.{chainId}.${ownerRole}.${actions.Probe}`,
                ...replies,
            ].sort(),
        );
    });

    it("only allows a participant's own budget request subjects and only the scheduler to answer", () => {
        const root = `${prefix}.${scope}.{chainId}.`;
        for (const role of participantRoles) {
            const subjects = (
                role === ownerRole ? [actions.Probe] : Object.values(actions)
            ).map((action) => root + role + "." + action);
            expect(
                roles[role].publish.filter((subject) =>
                    subject.startsWith(root),
                ),
            ).toEqual(subjects);
            for (const subject of subjects) {
                expect(roles[ownerRole].subscribe).toContain(subject);
            }
        }
        for (const [role, rule] of Object.entries(roles)) {
            if (role === ownerRole) continue;
            expect(
                rule.subscribe.some((subject) => subject.startsWith(root)),
            ).toBe(false);
            expect(
                rule.publish.some((subject) => subject.startsWith("_INBOX.")),
            ).toBe(false);
        }
    });

    it("keeps all consumer provisioning in maintenance and each ACK with the owning role", () => {
        const durables = [
            ...NATS_JOB_CONSUMERS.map(({ role, queue, workClass }) => ({
                role,
                stream: jobs,
                name: natsJobConsumerName(queue, "{chainId}", workClass),
                filter: resolveNatsJobSubject(prefix, queue, workClass),
            })),
            {
                role: RUNTIME_SECURITY.roles.tradingBidding,
                stream: tradingJobSignalStreamName(prefix),
                name: NATS_BIDDING_SIGNAL_CONSUMER,
                filter: tradingBiddingJobsChangedSubject(prefix),
            },
        ];
        for (const [role, rule] of Object.entries(roles)) {
            const consumerGrants = rule.publish.filter(
                (subject) =>
                    subject.startsWith("$JS.API.CONSUMER.") ||
                    subject.startsWith("$JS.ACK."),
            );
            const expected =
                role === maintenance
                    ? [
                          `$JS.API.CONSUMER.LIST.${jobs}`,
                          ...durables.flatMap(({ stream, name, filter }) => [
                              `$JS.API.CONSUMER.INFO.${stream}.${name}`,
                              `$JS.API.CONSUMER.CREATE.${stream}.${name}.${filter}`,
                          ]),
                      ]
                    : durables
                          .filter((owner) => owner.role === role)
                          .flatMap(({ stream, name }) => [
                              `$JS.API.CONSUMER.INFO.${stream}.${name}`,
                              `$JS.ACK.${stream}.${name}.>`,
                          ]);
            expect(consumerGrants.sort(), role).toEqual(expected.sort());
        }
    });
});
