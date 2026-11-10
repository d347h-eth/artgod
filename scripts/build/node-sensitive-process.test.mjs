import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
);
const packageManifestPath = path.join(rootDir, "package.json");
const runtimeContract = JSON.parse(
    await readFile(
        path.join(rootDir, "shared/security/runtime-contract.json"),
        "utf8",
    ),
);
const recoveryContract = JSON.parse(
    await readFile(
        path.join(rootDir, "shared/market-data/recovery-runtime.json"),
        "utf8",
    ),
);
const nativeRoles = new Set([
    runtimeContract.roles.gateway,
    runtimeContract.roles.supervisor,
    runtimeContract.roles.authority,
    runtimeContract.roles.nats,
]);
const nodeRoles = Object.values(runtimeContract.roles).filter(
    (role) => !nativeRoles.has(role),
);
assert.ok(
    nodeRoles.length > 0,
    "Runtime contract must declare protected Node roles",
);
const childReadyTimeoutMs = 10_000;
const postSignalInspectionDelayMs = 500;
// Owns the test-only IPC vocabulary shared with the synthetic Node child.
const NODE_CHILD_MESSAGE_KIND = Object.freeze({
    inspect: "inspect",
    inspection: "inspection",
    ready: "ready",
    shutdown: "shutdown",
});
const childSource = `
    import inspector from "node:inspector";

    process.on("message", (message) => {
        if (message?.kind === ${JSON.stringify(NODE_CHILD_MESSAGE_KIND.inspect)}) {
            process.send?.({ kind: ${JSON.stringify(NODE_CHILD_MESSAGE_KIND.inspection)}, url: inspector.url() ?? null });
            return;
        }
        if (message?.kind === ${JSON.stringify(NODE_CHILD_MESSAGE_KIND.shutdown)}) {
            process.exit(0);
        }
    });
    process.send?.({
        kind: ${JSON.stringify(NODE_CHILD_MESSAGE_KIND.ready)},
        argv: process.argv.slice(2),
        execArgv: process.execArgv,
        url: inspector.url() ?? null,
    });
    setInterval(() => {}, 1_000);
`;

// This boundary proof intentionally spells the Node CLI value Rust must own.
const NODE_DISABLE_SIGNAL_INSPECTOR_ARG = "--disable-sigusr1";

let artifactPromise;
function syntheticArtifact() {
    artifactPromise ??= (async () => {
        const temporaryRoot = path.join(rootDir, "tmp");
        await mkdir(temporaryRoot, { recursive: true });
        const run = await mkdtemp(
            path.join(temporaryRoot, "node-sensitive-process-"),
        );
        const artifact = path.join(run, "synthetic-service.mjs");
        // Keep this credential-free fixture for review; tests never launch a real app artifact.
        await writeFile(artifact, childSource, "utf8");
        return artifact;
    })();
    return artifactPromise;
}

for (const role of nodeRoles)
    test(
        `keeps ${role} alive without an inspector after SIGUSR1`,
        {
            skip:
                process.platform === "win32"
                    ? "SIGUSR1 is available only on Unix platforms."
                    : false,
        },
        async (context) => {
            const packageManifest = JSON.parse(
                await readFile(packageManifestPath, "utf8"),
            );
            assert.equal(process.versions.node, packageManifest.engines.node);

            const artifact = await syntheticArtifact();
            const applicationArgs = [role];
            if (role === runtimeContract.roles.sqliteCompaction) {
                applicationArgs.push(recoveryContract.cliArguments.compactOnly);
            }
            const child = spawn(
                process.execPath,
                [
                    NODE_DISABLE_SIGNAL_INSPECTOR_ARG,
                    // A regression must not use a fixed or existing inspector listener.
                    "--inspect-port=0",
                    artifact,
                    ...applicationArgs,
                ],
                { stdio: ["ignore", "ignore", "pipe", "ipc"] },
            );
            context.after(() => {
                if (child.exitCode === null && child.signalCode === null) {
                    child.kill("SIGKILL");
                }
            });

            let stderr = "";
            child.stderr.setEncoding("utf8");
            child.stderr.on("data", (chunk) => {
                stderr += chunk;
            });

            const [ready] = await once(child, "message", {
                signal: AbortSignal.timeout(childReadyTimeoutMs),
            });
            assert.equal(ready?.kind, NODE_CHILD_MESSAGE_KIND.ready);
            assert.deepEqual(ready.argv, applicationArgs);
            assert.equal(ready.url, null);
            assert.equal(
                ready.execArgv.filter(
                    (arg) => arg === NODE_DISABLE_SIGNAL_INSPECTOR_ARG,
                ).length,
                1,
            );
            assert.equal(child.kill("SIGUSR1"), true);
            await delay(postSignalInspectionDelayMs);
            assert.equal(
                child.exitCode,
                null,
                `Node exited after SIGUSR1: ${stderr}`,
            );

            const inspectionMessage = once(child, "message", {
                signal: AbortSignal.timeout(childReadyTimeoutMs),
            });
            child.send({ kind: NODE_CHILD_MESSAGE_KIND.inspect });
            const [inspection] = await inspectionMessage;
            assert.equal(inspection?.kind, NODE_CHILD_MESSAGE_KIND.inspection);
            assert.equal(inspection.url, null);
            assert.doesNotMatch(stderr, /Debugger listening on/i);

            const exitEvent = once(child, "exit", {
                signal: AbortSignal.timeout(childReadyTimeoutMs),
            });
            child.send({ kind: NODE_CHILD_MESSAGE_KIND.shutdown });
            const [code, signal] = await exitEvent;
            assert.equal(signal, null);
            assert.equal(code, 0, stderr);
        },
    );
