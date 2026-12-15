import assert from "node:assert/strict";
import test from "node:test";
import {
    APP_DEPLOYMENT_MODE,
    parseAppDeploymentConfig,
    PUBLIC_APP_DEPLOYMENT_ENV_KEY,
} from "../../../shared/config/deployment.ts";
import { resolveNatsRuntimeConfig } from "../../../shared/config/nats.ts";
import { RUNTIME_SECURITY } from "../../../shared/security/runtime-contract.ts";
import { runtimeSecurityRequired } from "../../../shared/security/runtime-bootstrap.ts";
import {
    RUNTIME_READY_MESSAGE,
    isRuntimeReadyLog,
} from "../../../shared/runtime/readiness.ts";
import {
    PRODUCTION_RUNTIME_PROCESSES,
    PRODUCTION_BOOTSTRAP_PROCESSES,
    resolveRuntimeLayout,
} from "./runtime-manifest.mjs";
import { runtimeFixtureEnvironment } from "./data-plane.mjs";
import { RUNTIME_PROFILE } from "./scenario-contract.mjs";
import { BASELINE_ADDRESSES } from "../world/ledger.mjs";

test("all guest rate profiles select standalone transport and allow operator actions", () => {
    const natsUrl = "nats://127.0.0.1:44222";
    for (const runtimeProfile of Object.values(RUNTIME_PROFILE)) {
        const env = runtimeFixtureEnvironment({
            root: "/workbench",
            databasePath: "/workbench/state/artgod.sqlite",
            rpcUrl: "http://127.0.0.1:8545",
            natsUrl,
            addresses: BASELINE_ADDRESSES,
            runtimeProfile,
        });
        assert.equal(
            env[RUNTIME_SECURITY.env.runtimeMode],
            RUNTIME_SECURITY.modes.development,
        );
        assert.equal(runtimeSecurityRequired(env), false);
        assert.equal(resolveNatsRuntimeConfig(env).natsUrl, natsUrl);
        assert.equal(
            env[PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode],
            APP_DEPLOYMENT_MODE.Standard,
        );
        assert.equal(
            parseAppDeploymentConfig(env).mode,
            APP_DEPLOYMENT_MODE.Standard,
        );
    }
});

test("every selected long-running production actor uses its owning structured readiness signal", () => {
    const actors = [
        ...PRODUCTION_RUNTIME_PROCESSES,
        ...PRODUCTION_BOOTSTRAP_PROCESSES,
    ];
    assert.equal(new Set(actors.map(({ id }) => id)).size, actors.length);
    for (const actor of actors) {
        assert.ok(
            Object.values(RUNTIME_READY_MESSAGE).includes(actor.readyMessage),
        );
        assert.ok(
            isRuntimeReadyLog(
                JSON.stringify({
                    level: "info",
                    msg: actor.readyMessage,
                    component: "actual-runtime",
                }),
                actor.readyMessage,
            ),
        );
    }
    const layout = resolveRuntimeLayout("/workbench");
    assert.deepEqual(
        layout.processes.map(({ readyMessage }) => readyMessage),
        PRODUCTION_RUNTIME_PROCESSES.map(({ readyMessage }) => readyMessage),
    );
});

test("quoted errors, another actor and plain output cannot falsely acknowledge production startup", () => {
    const expected = RUNTIME_READY_MESSAGE.DomainWorker;
    for (const line of [
        expected,
        JSON.stringify({ level: "error", msg: expected }),
        JSON.stringify({
            level: "info",
            msg: RUNTIME_READY_MESSAGE.SyncWorker,
        }),
        JSON.stringify({
            level: "info",
            msg: "Worker startup failed",
            error: expected,
        }),
        JSON.stringify({
            level: "info",
            msg: `Earlier log contained ${expected}`,
        }),
        "Applied migration: schema.sql",
    ])
        assert.equal(isRuntimeReadyLog(line, expected), false);
});
