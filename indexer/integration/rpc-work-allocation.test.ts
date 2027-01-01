import { RPC_RATE_LIMIT_MODE } from "@artgod/shared/evm/rpc-resilience";
import { mkdir, mkdtemp } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { resolveProjectPath } from "@artgod/shared/utils/paths";
import {
    RPC_BUDGET_POLICY,
    GAP_FILL_MODE,
    RpcBudgetDeferred,
    rpcEndpointBudgetKey,
} from "@artgod/shared/evm/rpc-budget";
import { SYNC_WORK_CLASS as CLASS } from "@artgod/shared/types/sync-work-class";
import {
    RPC_BUDGET_METRIC_POLICY,
    RPC_BUDGET_METRIC_LABEL,
    RPC_BUDGET_PROBE_TARGET,
    RPC_BUDGET_PROBE_RESULT,
    RPC_BUDGET_TRANSPORT_EVENT,
} from "../src/infra/rpc/budget-metrics.js";
import { NatsRpcBudget } from "../src/infra/rpc/nats-budget.js";
import { NatsJetStreamQueue } from "../src/infra/queue/nats.js";
import { runWorker } from "../src/application/worker-runner.js";
import { RpcWorkScope } from "../src/infra/rpc/work-scope.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
import {
    IsolatedNats,
    waitForFixture,
} from "../tests/helpers/isolated-nats.js";
import { loadReorgRecoveryTestConfig } from "../tests/helpers/reorg-recovery-test-config.js";
import { loadTestEnv } from "../tests/helpers/test-env.js";
import { processingTelemetry } from "../tests/helpers/processing-observability.js";
import { RPC_OBSERVABILITY_LABEL } from "@artgod/shared/observability/rpc";

describe("shared RPC work allocation through the broker", () => {
    loadTestEnv();
    const { natsBinary } = loadReorgRecoveryTestConfig();
    const endpoint = "http://fixture.invalid";
    const endpointKey = rpcEndpointBudgetKey(endpoint);
    let broker: IsolatedNats;
    let owner: NatsRpcBudget, main: NatsRpcBudget, gap: NatsRpcBudget;
    let ownerTelemetry: Awaited<ReturnType<typeof processingTelemetry>>;
    let clientTelemetry: Awaited<ReturnType<typeof processingTelemetry>>;
    let queue: NatsJetStreamQueue;
    const stops: Array<() => Promise<void>> = [];
    beforeAll(async () => {
        const parent = resolveProjectPath("tmp/rpc-allocation-nats");
        await mkdir(parent, { recursive: true });
        const artifacts = await mkdtemp(path.join(parent, "run-"));
        broker = await IsolatedNats.start(
            natsBinary,
            artifacts,
            path.join(artifacts, "jetstream"),
        );
        const config = {
            natsUrl: broker.url,
            streamPrefix: "rpc_allocation_fixture",
            chainId: 1,
            endpoints: [{ url: endpoint }],
            endpointLimit: {
                mode: RPC_RATE_LIMIT_MODE.Limited,
                requestsPerSecond: 6,
                burst: 1,
            },
            gap: {
                mode: GAP_FILL_MODE.Limited,
                requestsPerSecond: 2,
                maxInFlight: 1,
            },
            requestTimeoutMs: 100,
        };
        ownerTelemetry = await processingTelemetry();
        owner = await NatsRpcBudget.connect({
            ...config,
            metrics: ownerTelemetry.metrics,
        });
        await owner.serve();
        clientTelemetry = await processingTelemetry();
        main = await NatsRpcBudget.connect({
            ...config,
            metrics: clientTelemetry.metrics,
        });
        gap = await NatsRpcBudget.connect(config);
        queue = await NatsJetStreamQueue.connect(config);
        // Qualify the same restart fence used by production, without overriding it.
        await delay(
            config.requestTimeoutMs + RPC_BUDGET_POLICY.LeaseGraceMs + 20,
        );
    });
    afterAll(async () => {
        main?.stopWaiting();
        gap?.stopWaiting();
        for (const stop of stops) await stop();
        await queue?.close();
        await Promise.all([main?.close(), gap?.close()]);
        await owner?.close();
        await broker?.stop();
    });

    it("exports owner pressure across independent clients and clears it after requests finish", async () => {
        const release = Promise.withResolvers<void>();
        const gapEntered = Promise.withResolvers<void>(),
            mainEntered = Promise.withResolvers<void>();
        const first = gap.run(
            { endpointKey, workClass: CLASS.GapRepair },
            async () => {
                gapEntered.resolve();
                await release.promise;
            },
        );
        const foreground = main.run(
            { endpointKey, workClass: CLASS.Main },
            async () => {
                mainEntered.resolve();
                await release.promise;
            },
        );
        await Promise.all([gapEntered.promise, mainEntered.promise]);
        const waiting = gap.run(
            { endpointKey, workClass: CLASS.GapRepair },
            async () => {},
        );
        const backgroundLabels = {
            [RPC_OBSERVABILITY_LABEL.WorkClass]: CLASS.GapRepair,
        };
        const mainLabels = { [RPC_OBSERVABILITY_LABEL.WorkClass]: CLASS.Main };
        try {
            await waitForFixture(
                async () =>
                    (await ownerTelemetry.value(
                        "rpc_budget_waiting_requests",
                        backgroundLabels,
                    )) === 1,
                "sampled background waiter",
            );
            expect(
                await ownerTelemetry.value(
                    "rpc_budget_in_flight_requests",
                    backgroundLabels,
                ),
            ).toBe(1);
            expect(
                await ownerTelemetry.value(
                    "rpc_budget_in_flight_requests",
                    mainLabels,
                ),
            ).toBe(1);
        } finally {
            release.resolve();
            await Promise.all([first, foreground, waiting]);
        }
        await waitForFixture(
            async () =>
                (await ownerTelemetry.value(
                    "rpc_budget_in_flight_requests",
                    backgroundLabels,
                )) === 0 &&
                (await ownerTelemetry.value(
                    "rpc_budget_waiting_requests",
                    backgroundLabels,
                )) === 0,
            "cleared background pressure",
        );
    });

    it("samples broker and owner replies while an independent client waits for quota", async () => {
        const config = {
            natsUrl: broker.url,
            streamPrefix: "probe_allocation_fixture",
            chainId: 1,
            endpoints: [{ url: endpoint }],
            endpointLimit: {
                mode: RPC_RATE_LIMIT_MODE.Limited,
                requestsPerSecond: 0.01,
                burst: 1,
            },
            gap: { mode: GAP_FILL_MODE.Disabled },
            requestTimeoutMs: 100,
        };
        const telemetry = await processingTelemetry();
        const probeOwner = await NatsRpcBudget.connect(config);
        const client = await NatsRpcBudget.connect({
            ...config,
            metrics: telemetry.metrics,
        });
        await probeOwner.serve();
        await client.run(
            { endpointKey, workClass: CLASS.Main },
            async () => {},
        );
        let sent = false;
        const waiting = client.run(
            { endpointKey, workClass: CLASS.Main },
            async () => {
                sent = true;
            },
        );
        const rejected =
            expect(waiting).rejects.toBeInstanceOf(RpcBudgetDeferred);
        const labels = {
            [RPC_BUDGET_METRIC_LABEL.Target]:
                RPC_BUDGET_PROBE_TARGET.Coordinator,
            [RPC_BUDGET_METRIC_LABEL.Result]: RPC_BUDGET_PROBE_RESULT.Success,
        };
        try {
            await waitForFixture(
                async () => {
                    try {
                        return (
                            (await telemetry.value(
                                "rpc_budget_probes_total",
                                labels,
                            )) > 0
                        );
                    } catch {
                        return false;
                    }
                },
                "quota-independent owner probe",
                RPC_BUDGET_METRIC_POLICY.ProbeIntervalMs + 2000,
            );
            expect(sent).toBe(false);
            expect(
                await telemetry.value("rpc_budget_probes_total", {
                    ...labels,
                    [RPC_BUDGET_METRIC_LABEL.Target]:
                        RPC_BUDGET_PROBE_TARGET.Broker,
                }),
            ).toBeGreaterThan(0);
            expect(
                await telemetry.value("rpc_budget_transport_events_total", {
                    [RPC_BUDGET_METRIC_LABEL.Event]:
                        RPC_BUDGET_TRANSPORT_EVENT.Granted,
                    [RPC_OBSERVABILITY_LABEL.WorkClass]: CLASS.Main,
                }),
            ).toBe(1);
            expect(await telemetry.metrics.metricsText()).not.toContain(
                "rpc_budget_waiting_requests",
            );
        } finally {
            client.stopWaiting();
            await rejected;
            await client.close();
            await probeOwner.close();
        }
    });

    it("shares rate and in-flight limits between independent clients under main load", async () => {
        const times: number[] = [];
        let active = 0,
            peak = 0,
            mainCalls = 0;
        const gaps = Array.from({ length: 4 }, () =>
            gap.run({ endpointKey, workClass: CLASS.GapRepair }, async () => {
                times.push(Date.now());
                peak = Math.max(peak, ++active);
                await delay(40);
                active--;
                return true;
            }),
        );
        const mains = Array.from({ length: 10 }, () =>
            main.run({ endpointKey, workClass: CLASS.Main }, async () => {
                mainCalls++;
            }),
        );
        await Promise.all([...gaps, ...mains]);
        expect(peak).toBe(1);
        expect(mainCalls).toBe(10);
        expect(times).toHaveLength(4);
        expect(
            times.slice(1).every((time, index) => time - times[index]! >= 450),
        ).toBe(true);
    });

    it("releases capacity after a failed request and cancels blocked clients on shutdown", async () => {
        await expect(
            gap.run({ endpointKey, workClass: CLASS.GapRepair }, async () => {
                throw new Error("request failed");
            }),
        ).rejects.toThrow("request failed");
        const held = Promise.withResolvers<void>();
        const entered = Promise.withResolvers<void>();
        const first = gap.run(
            { endpointKey, workClass: CLASS.GapRepair },
            async () => {
                entered.resolve();
                await held.promise;
            },
        );
        await entered.promise;
        const extra = await NatsRpcBudget.connect({
            natsUrl: broker.url,
            streamPrefix: "rpc_allocation_fixture",
            chainId: 1,
            endpoints: [{ url: endpoint }],
            endpointLimit: {
                mode: RPC_RATE_LIMIT_MODE.Limited,
                requestsPerSecond: 6,
                burst: 1,
            },
            gap: {
                mode: GAP_FILL_MODE.Limited,
                requestsPerSecond: 2,
                maxInFlight: 1,
            },
            requestTimeoutMs: 100,
        });
        let sent = false;
        const waiting = extra.run(
            { endpointKey, workClass: CLASS.GapRepair },
            async () => {
                sent = true;
            },
        );
        const rejected =
            expect(waiting).rejects.toBeInstanceOf(RpcBudgetDeferred);
        await delay(40);
        extra.stopWaiting();
        await rejected;
        held.resolve();
        await first;
        await extra.close();
        expect(sent).toBe(false);
        await main.run({ endpointKey, workClass: CLASS.Main }, async () => {});
    });

    it("lets main use the established limiter when no owner exists and keeps gaps retained", async () => {
        const telemetry = await processingTelemetry();
        const orphan = await NatsRpcBudget.connect({
            natsUrl: broker.url,
            streamPrefix: "no_owner_fixture",
            chainId: 1,
            endpoints: [{ url: endpoint }],
            endpointLimit: {
                mode: RPC_RATE_LIMIT_MODE.Limited,
                requestsPerSecond: 6,
                burst: 1,
            },
            gap: {
                mode: GAP_FILL_MODE.Limited,
                requestsPerSecond: 2,
                maxInFlight: 1,
            },
            requestTimeoutMs: 100,
            metrics: telemetry.metrics,
        });
        try {
            expect(
                await orphan.run(
                    { endpointKey, workClass: CLASS.Main },
                    async () => "main",
                ),
            ).toBe("main");
            await expect(
                orphan.run(
                    { endpointKey, workClass: CLASS.GapRepair },
                    async () => "gap",
                ),
            ).rejects.toBeInstanceOf(RpcBudgetDeferred);
            expect(
                await telemetry.value("rpc_budget_transport_events_total", {
                    [RPC_BUDGET_METRIC_LABEL.Event]:
                        RPC_BUDGET_TRANSPORT_EVENT.MainFallback,
                    [RPC_OBSERVABILITY_LABEL.WorkClass]: CLASS.Main,
                }),
            ).toBe(1);
            for (const workClass of [CLASS.Main, CLASS.GapRepair])
                expect(
                    await telemetry.value("rpc_budget_transport_events_total", {
                        [RPC_BUDGET_METRIC_LABEL.Event]:
                            RPC_BUDGET_TRANSPORT_EVENT.OwnerUnavailable,
                        [RPC_OBSERVABILITY_LABEL.WorkClass]: workClass,
                    }),
                ).toBe(1);
        } finally {
            await orphan.close();
        }
    });

    it("keeps the logical request waiting across transport deadlines at a low rate", async () => {
        const telemetry = await processingTelemetry();
        const slowOwner = await NatsRpcBudget.connect({
            natsUrl: broker.url,
            streamPrefix: "slow_allocation_fixture",
            chainId: 1,
            endpoints: [{ url: endpoint }],
            endpointLimit: {
                mode: RPC_RATE_LIMIT_MODE.Limited,
                requestsPerSecond: 0.01,
                burst: 1,
            },
            gap: { mode: GAP_FILL_MODE.Disabled },
            requestTimeoutMs: 100,
            metrics: telemetry.metrics,
        });
        try {
            await slowOwner.serve();
            await slowOwner.run(
                { endpointKey, workClass: CLASS.Main },
                async () => {},
            );
            let sent = false,
                settled = false;
            const waiting = slowOwner.run(
                { endpointKey, workClass: CLASS.Main },
                async () => {
                    sent = true;
                },
            );
            const rejected =
                expect(waiting).rejects.toBeInstanceOf(RpcBudgetDeferred);
            void waiting.then(
                () => {
                    settled = true;
                },
                () => {
                    settled = true;
                },
            );
            await delay(RPC_BUDGET_POLICY.WaitMs + 1500);
            expect(settled).toBe(false);
            expect(sent).toBe(false);
            expect(
                await telemetry.value("rpc_budget_transport_events_total", {
                    [RPC_BUDGET_METRIC_LABEL.Event]:
                        RPC_BUDGET_TRANSPORT_EVENT.WaitTimeout,
                    [RPC_OBSERVABILITY_LABEL.WorkClass]: CLASS.Main,
                }),
            ).toBeGreaterThan(0);
            slowOwner.stopWaiting();
            await rejected;
        } finally {
            await slowOwner.close();
        }
    }, 45_000);

    it("retains disabled background requests without consuming main capacity", async () => {
        const pausedOwner = await NatsRpcBudget.connect({
            natsUrl: broker.url,
            streamPrefix: "paused_allocation_fixture",
            chainId: 1,
            endpoints: [{ url: endpoint }],
            endpointLimit: {
                mode: RPC_RATE_LIMIT_MODE.Limited,
                requestsPerSecond: 6,
                burst: 1,
            },
            gap: { mode: GAP_FILL_MODE.Disabled },
            requestTimeoutMs: 100,
        });
        try {
            await pausedOwner.serve();
            let sent = false;
            await expect(
                pausedOwner.run(
                    { endpointKey, workClass: CLASS.GapRepair },
                    async () => {
                        sent = true;
                    },
                ),
            ).rejects.toBeInstanceOf(RpcBudgetDeferred);
            expect(sent).toBe(false);
            await pausedOwner.run(
                { endpointKey, workClass: CLASS.Main },
                async () => {},
            );
        } finally {
            await pausedOwner.close();
        }
    });

    it("allows unlimited gap concurrency across independent clients and endpoints", async () => {
        const secondEndpoint = "http://second-fixture.invalid";
        const config = {
            natsUrl: broker.url,
            streamPrefix: "unlimited_allocation_fixture",
            chainId: 1,
            endpoints: [{ url: endpoint }, { url: secondEndpoint }],
            endpointLimit: { mode: RPC_RATE_LIMIT_MODE.Unlimited },
            gap: { mode: GAP_FILL_MODE.Unlimited },
            requestTimeoutMs: 100,
        };
        const unlimitedOwner = await NatsRpcBudget.connect(config);
        const clients = await Promise.all([
            NatsRpcBudget.connect(config),
            NatsRpcBudget.connect(config),
        ]);
        const held = Promise.withResolvers<void>();
        const requests: Promise<void>[] = [];
        let active = 0;
        try {
            await unlimitedOwner.serve();
            await delay(
                config.requestTimeoutMs + RPC_BUDGET_POLICY.LeaseGraceMs + 20,
            );
            for (let i = 0; i < 8; i++) {
                requests.push(
                    clients[i % clients.length]!.run(
                        {
                            endpointKey: rpcEndpointBudgetKey(
                                i % 2 ? secondEndpoint : endpoint,
                            ),
                            workClass: CLASS.GapRepair,
                        },
                        async () => {
                            active++;
                            await held.promise;
                            active--;
                        },
                    ),
                );
            }
            await waitForFixture(
                () => active === 8,
                "unlimited gap requests admitted",
                2000,
            );
            expect(
                await clients[0]!.run(
                    { endpointKey, workClass: CLASS.Main },
                    async () => "main",
                ),
            ).toBe("main");
        } finally {
            held.resolve();
            for (const client of clients) client.stopWaiting();
            await Promise.allSettled(requests);
            await Promise.all(clients.map((client) => client.close()));
            await unlimitedOwner.close();
        }
        expect(active).toBe(0);
    });

    it("delivers main work while a background job occupies its separate durable slot", async () => {
        const scope = new RpcWorkScope();
        const entered = Promise.withResolvers<void>(),
            release = Promise.withResolvers<void>();
        let mainDone = false,
            gapDone = false;
        stops.push(
            await runWorker(
                queue,
                {
                    queue: QUEUE_NAMES.MetadataRefresh,
                    consumerName: "allocation-metadata",
                    maxInFlight: 1,
                    acceptGapWork: true,
                },
                async (job) => {
                    if (scope.current() === CLASS.GapRepair) {
                        entered.resolve();
                        await release.promise;
                        gapDone = true;
                    } else mainDone = true;
                },
                { workScope: scope },
            ),
        );
        const job = {
            jobId: "allocation-gap",
            kind: "fixture",
            queue: QUEUE_NAMES.MetadataRefresh,
            attempt: 0,
            chainId: 1,
            scheduledAt: 0,
            payload: {},
            workClass: CLASS.GapRepair,
        };
        await queue.publish(job.queue, job);
        await entered.promise;
        await queue.publish(job.queue, {
            ...job,
            jobId: "allocation-main",
            workClass: CLASS.Main,
        });
        await waitForFixture(
            () => mainDone,
            "main queue work alongside blocked gap",
        );
        expect(gapDone).toBe(false);
        release.resolve();
        await waitForFixture(() => gapDone, "background queue completion");
    });
});
