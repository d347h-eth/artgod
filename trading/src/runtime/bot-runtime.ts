import { flushPendingLogReports } from "@artgod/shared/observability/log-reporting";
import process from "node:process";
import {
    initRuntimeMetrics,
    noopMetrics,
    type RuntimeMetricsHandle,
} from "@artgod/shared/observability/trading-metrics";
import { TRADING_BOT_KIND } from "@artgod/shared/types";
import {
    loadTradingConfig,
    type TradingConfig,
} from "../config/trading-config.js";
import { biddingLog, toErrorLogFields } from "../utils/bidding-log.js";
import {
    startBiddingRuntime,
    type BiddingRuntimeBootstrapPhase,
} from "./bidding-runtime.js";
import { readSecretEnvelopeFromParent } from "./parent-secret-channel.js";
import {
    type TradingBotKind,
    type TradingSecretEnvelopeMetadata,
} from "./secret-envelope.js";
import { consumeTradingSigningAuthority } from "./trading-signing-authority.js";
import { assertBiddingPolicyMatchesConfig } from "./bidding-policy-agreement.js";
import {
    TRADING_METRICS_LOG_ACTION,
    TRADING_METRICS_LOG_COMPONENT,
    TRADING_METRICS_PREFIX,
    TRADING_METRICS_WORKER,
} from "./observability.js";

type BaseLifecyclePayload = {
    botKind: TradingBotKind;
    walletId: string;
    address: string;
    chainId: number;
};

type BootstrappingPayload = BaseLifecyclePayload & {
    event: "bot_bootstrapping";
    phase: BiddingRuntimeBootstrapPhase;
    completed: number;
    total: number;
    detail: string;
};

type BootstrapProgressPayload = BaseLifecyclePayload & {
    event: "bot_bootstrap_progress";
    phase: BiddingRuntimeBootstrapPhase;
    completed: number;
    total: number;
    detail: string;
};

type ReadyPayload = BaseLifecyclePayload & {
    event: "bot_ready";
};

type TradingBotLifecyclePayload =
    | BootstrappingPayload
    | BootstrapProgressPayload
    | ReadyPayload;

const PARENT_LIVENESS_FAILURE_EXIT_CODE = 1;

export async function bootstrapTradingBot(
    botKind: TradingBotKind,
): Promise<void> {
    const parentSecretChannel = await readSecretEnvelopeFromParent(
        process.stdin,
        exitAfterParentChannelFailure,
    );

    try {
        // Consume and erase the exact frame before config or long-running runtime bootstrap begins.
        const { metadata, signingAccount } = consumeTradingSigningAuthority(
            parentSecretChannel.envelope,
            botKind,
        );

        if (botKind === TRADING_BOT_KIND.Bidding) {
            const config = loadTradingConfig();
            if (!config.bidding.enabled) {
                throw new Error(
                    "BIDDING_ENABLED is false; bidding runtime is disabled",
                );
            }
            if (config.chainId !== metadata.chainId) {
                throw new Error(
                    `Secret envelope chain mismatch: expected ${config.chainId}, received ${metadata.chainId}`,
                );
            }
            if (!metadata.biddingStartPolicy) {
                throw new Error(
                    "Bidding secret envelope start policy is missing",
                );
            }
            assertBiddingPolicyMatchesConfig(
                config.bidding,
                metadata.biddingStartPolicy,
            );

            const lifecycle = createBiddingLifecyclePort(
                metadata,
                signingAccount.address,
            );
            const runtimeMetrics = await initBiddingRuntimeMetrics(config);
            try {
                // Bootstrap the real bidder runtime before emitting bot_ready to the desktop supervisor.
                const runtime = await startBiddingRuntime({
                    config,
                    biddingConfig: config.bidding,
                    signingAccount,
                    walletId: metadata.walletId,
                    lifecycle,
                    metrics: runtimeMetrics.metrics,
                    biddingStartPolicy: metadata.biddingStartPolicy,
                });

                try {
                    await announceReadyAndWaitForShutdown(
                        metadata,
                        signingAccount.address,
                    );
                } finally {
                    await runtime.shutdown();
                }
            } finally {
                flushPendingLogReports();
                await stopBiddingRuntimeMetrics(runtimeMetrics);
            }
            return;
        }

        await announceReadyAndWaitForShutdown(metadata, signingAccount.address);
    } finally {
        // Release stdin only after runtime and metrics cleanup so graceful SIGTERM can exit.
        parentSecretChannel.releaseAfterCleanup();
    }
}

// Prevents optional exporter cleanup from replacing an authoritative runtime failure.
async function stopBiddingRuntimeMetrics(
    runtimeMetrics: RuntimeMetricsHandle,
): Promise<void> {
    try {
        await runtimeMetrics.stop();
    } catch (error) {
        biddingLog.warn(
            "Metrics endpoint did not close cleanly; the bidding runtime result remains authoritative.",
            {
                ...toErrorLogFields(error),
                component: TRADING_METRICS_LOG_COMPONENT,
                action: TRADING_METRICS_LOG_ACTION.EndpointShutdownFailed,
            },
        );
    }
}

// Keeps optional diagnostics from preventing the fund-sensitive bidding runtime from starting.
async function initBiddingRuntimeMetrics(
    config: Pick<TradingConfig, "chainId" | "metrics">,
): Promise<RuntimeMetricsHandle> {
    try {
        return await initRuntimeMetrics({
            enabled: config.metrics.enabled,
            host: config.metrics.host,
            port: config.metrics.ports.biddingBot,
            prefix: TRADING_METRICS_PREFIX,
            worker: TRADING_METRICS_WORKER.BiddingBot,
            chainId: config.chainId,
            logComponent: TRADING_METRICS_LOG_COMPONENT,
        });
    } catch (error) {
        biddingLog.warn(
            "Metrics endpoint unavailable; bidding will continue. Check the configured loopback port and metrics settings, or disable the endpoint, then restart the bidding bot.",
            {
                ...toErrorLogFields(error),
                component: TRADING_METRICS_LOG_COMPONENT,
                action: TRADING_METRICS_LOG_ACTION.EndpointUnavailable,
                host: config.metrics.host,
                port: config.metrics.ports.biddingBot,
            },
        );
        return {
            metrics: noopMetrics,
            stop: async () => {},
        };
    }
}

function exitAfterParentChannelFailure(_error: Error): never {
    process.exit(PARENT_LIVENESS_FAILURE_EXIT_CODE);
}

function waitForShutdownSignal(): Promise<void> {
    return new Promise<void>((resolve) => {
        const shutdown = () => {
            process.off("SIGTERM", shutdown);
            process.off("SIGINT", shutdown);
            resolve();
        };

        process.once("SIGTERM", shutdown);
        process.once("SIGINT", shutdown);
    });
}

function createBiddingLifecyclePort(
    metadata: TradingSecretEnvelopeMetadata,
    address: string,
): {
    bootstrapping(payload: {
        phase: BiddingRuntimeBootstrapPhase;
        completed: number;
        total: number;
        detail: string;
    }): void;
    progress(payload: {
        phase: BiddingRuntimeBootstrapPhase;
        completed: number;
        total: number;
        detail: string;
    }): void;
} {
    return {
        // Emit the first bootstrapping handshake before long snapshot/price warmup work continues.
        bootstrapping(payload) {
            writeLifecyclePayload({
                event: "bot_bootstrapping",
                botKind: metadata.botKind,
                walletId: metadata.walletId,
                address,
                chainId: metadata.chainId,
                phase: payload.phase,
                completed: payload.completed,
                total: payload.total,
                detail: payload.detail,
            });
        },
        // Emit incremental bootstrap progress so the supervisor can treat stalls as runtime failures instead of startup failures.
        progress(payload) {
            writeLifecyclePayload({
                event: "bot_bootstrap_progress",
                botKind: metadata.botKind,
                walletId: metadata.walletId,
                address,
                chainId: metadata.chainId,
                phase: payload.phase,
                completed: payload.completed,
                total: payload.total,
                detail: payload.detail,
            });
        },
    };
}

function announceReadyAndWaitForShutdown(
    metadata: TradingSecretEnvelopeMetadata,
    address: string,
): Promise<void> {
    // The supervisor can send SIGTERM as soon as it reads bot_ready.
    const shutdown = waitForShutdownSignal();
    writeLifecyclePayload({
        event: "bot_ready",
        botKind: metadata.botKind,
        walletId: metadata.walletId,
        address,
        chainId: metadata.chainId,
    });
    return shutdown;
}

function writeLifecyclePayload(payload: TradingBotLifecyclePayload): void {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
}
