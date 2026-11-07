import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSONCodec, type Msg } from "nats";
import type { RuntimeBootstrap } from "@artgod/shared/security/runtime-bootstrap";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { runtimeNatsInboxPrefix } from "@artgod/shared/security/nats-runtime";
import {
    NATS_RPC_BUDGET,
    natsRpcBudgetSubject,
} from "@artgod/shared/queue/nats-rpc-budget";
import {
    GAP_FILL_MODE,
    RpcBudgetScheduler,
    rpcEndpointBudgetKey,
} from "@artgod/shared/evm/rpc-budget";
import { RPC_RATE_LIMIT_MODE } from "@artgod/shared/evm/rpc-resilience";
import { SYNC_WORK_CLASS } from "@artgod/shared/types/sync-work-class";
import { NatsRpcBudget } from "../src/infra/rpc/nats-budget.js";

const state = vi.hoisted(() => ({
    bootstrap: undefined as RuntimeBootstrap | undefined,
    callbacks: new Map<string, (error: unknown, message: Msg) => void>(),
    connect: vi.fn(),
}));
vi.mock("@artgod/shared/security/runtime-bootstrap", async (load) => ({
    ...(await load<
        typeof import("@artgod/shared/security/runtime-bootstrap")
    >()),
    getRuntimeBootstrap: () => state.bootstrap,
}));
vi.mock("nats", async (load) => ({
    ...(await load<typeof import("nats")>()),
    connect: (...args: unknown[]) => state.connect(...args),
}));

const epoch = "current-epoch";
const endpoint = "http://fixture.invalid";
const config = {
    natsUrl: "nats://environment.invalid:1",
    streamPrefix: "security-fixture",
    chainId: 1,
    endpoints: [{ url: endpoint }],
    endpointLimit: { mode: RPC_RATE_LIMIT_MODE.Unlimited },
    gap: { mode: GAP_FILL_MODE.Unlimited },
    requestTimeoutMs: 100,
} as const;
const codec = JSONCodec();
const destination = (role = NATS_RPC_BUDGET.ownerRole) =>
    `${runtimeNatsInboxPrefix({ epoch, role }, NATS_RPC_BUDGET.scope)}.nuid.request`;
let budget: NatsRpcBudget | undefined;

function deliver(
    action: (typeof NATS_RPC_BUDGET.actions)[keyof typeof NATS_RPC_BUDGET.actions],
    reply: string | undefined,
    data: unknown,
) {
    const respond = vi.fn();
    const subject = natsRpcBudgetSubject(
        config.streamPrefix,
        config.chainId,
        action,
    );
    state.callbacks.get(subject)!(null, {
        reply,
        data: codec.encode(data),
        respond,
    } as unknown as Msg);
    return respond;
}

beforeEach(() => {
    state.bootstrap = {
        epoch,
        role: NATS_RPC_BUDGET.ownerRole,
        nats: {
            url: "tls://127.0.0.1:1",
            serverName: "fixture.artgod.internal",
        },
        tls: {
            caPem: "fixture-ca",
            client: {
                certificatePem: "fixture-cert",
                privateKeyPem: "fixture-key",
            },
        },
    } as RuntimeBootstrap;
    state.callbacks.clear();
    state.connect.mockReset().mockResolvedValue({
        subscribe: (
            subject: string,
            options: { callback: (error: unknown, msg: Msg) => void },
        ) => {
            state.callbacks.set(subject, options.callback);
            return { unsubscribe: vi.fn() };
        },
        flush: async () => {},
        drain: async () => {},
    });
});
afterEach(async () => {
    await budget?.close();
    budget = undefined;
    vi.restoreAllMocks();
});

describe("installed RPC allocation boundary", () => {
    it("opens an authenticated, protocol-scoped connection", async () => {
        budget = await NatsRpcBudget.connect(config);
        expect(state.connect).toHaveBeenCalledWith(
            expect.objectContaining({
                servers: state.bootstrap!.nats.url,
                inboxPrefix: runtimeNatsInboxPrefix(
                    state.bootstrap,
                    NATS_RPC_BUDGET.scope,
                ),
                tls: expect.objectContaining({
                    rejectUnauthorized: true,
                    handshakeFirst: true,
                }),
            }),
        );
    });

    it.each([
        undefined,
        "security-fixture.jobs.orders-domain",
        "$JS.API.INFO",
        `${destination()}.>`,
        `${destination()}.*`,
        `${destination()}..tail`,
        destination().replace(epoch, "old-epoch"),
        destination().replace(
            NATS_RPC_BUDGET.ownerRole,
            RUNTIME_SECURITY.roles.backend,
        ),
        `${runtimeNatsInboxPrefix({ epoch, role: NATS_RPC_BUDGET.ownerRole })}.nuid.request`,
    ])(
        "rejects reply injection %j before scheduling or probing",
        async (reply) => {
            budget = await NatsRpcBudget.connect(config);
            await budget.serve();
            const acquire = vi.spyOn(RpcBudgetScheduler.prototype, "acquire");
            const input = {
                id: randomUUID(),
                endpointKey: rpcEndpointBudgetKey(endpoint),
                workClass: SYNC_WORK_CLASS.Main,
            };
            const rejected = deliver(
                NATS_RPC_BUDGET.actions.Acquire,
                reply,
                input,
            );
            const probe = deliver(NATS_RPC_BUDGET.actions.Probe, reply, {});
            expect(acquire).not.toHaveBeenCalled();
            expect(rejected).not.toHaveBeenCalled();
            expect(probe).not.toHaveBeenCalled();
            const accepted = deliver(
                NATS_RPC_BUDGET.actions.Acquire,
                destination(),
                input,
            );
            await vi.waitFor(() => expect(accepted).toHaveBeenCalled());
            expect(codec.decode(accepted.mock.calls[0][0])).toEqual({
                permitId: input.id,
            });
        },
    );

    it("rejects reply-bearing one-way commands without mutating scheduler state", async () => {
        budget = await NatsRpcBudget.connect(config);
        await budget.serve();
        for (const action of [
            NATS_RPC_BUDGET.actions.Release,
            NATS_RPC_BUDGET.actions.Cancel,
        ]) {
            const mutation = vi.spyOn(RpcBudgetScheduler.prototype, action);
            deliver(action, "security-fixture.jobs.orders-domain", {
                id: randomUUID(),
            });
            expect(mutation).not.toHaveBeenCalled();
            const id = randomUUID();
            deliver(action, undefined, { id });
            expect(mutation).toHaveBeenCalledWith(id);
        }
    });

    it("denies a nonparticipant and refuses coordinator ownership for ordinary workers", async () => {
        state.bootstrap = {
            ...state.bootstrap!,
            role: RUNTIME_SECURITY.roles.backend,
        };
        await expect(NatsRpcBudget.connect(config)).rejects.toThrow(
            "cannot participate",
        );
        expect(state.connect).not.toHaveBeenCalled();
        state.bootstrap = {
            ...state.bootstrap!,
            role: RUNTIME_SECURITY.roles.indexerSync,
        };
        budget = await NatsRpcBudget.connect(config);
        await expect(budget.serve()).rejects.toThrow("Only the scheduler");
        expect(state.callbacks.size).toBe(0);
    });

    it("retains source/public broker and reply behavior without native bootstrap", async () => {
        state.bootstrap = undefined;
        budget = await NatsRpcBudget.connect(config);
        expect(state.connect).toHaveBeenCalledWith({ servers: config.natsUrl });
        await budget.serve();
        const responded = deliver(
            NATS_RPC_BUDGET.actions.Probe,
            "_INBOX.source.nuid",
            {},
        );
        expect(responded).toHaveBeenCalledOnce();
    });
});
