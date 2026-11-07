#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runRedactedCommand } from "./secret-output-redaction.mjs";

const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
);
const tauriManifestPath = path.join(rootDir, "src-tauri", "Cargo.toml");

// Exact native tests that own the installed desktop listener contract.
export const DESKTOP_LISTENER_BOUNDARY_TESTS = Object.freeze([
    "runtime::config::tests::desktop_listener_configuration_requires_numeric_ipv4_loopback",
    "runtime::supervisor::tests::nats_launch_uses_native_generated_tls_configuration",
]);

// Avoid requiring already-built external sidecars for source-only listener tests.
const testTauriConfig = JSON.stringify({ bundle: { externalBin: [] } });

export async function runExactCargoTest(
    testName,
    { runCommand = runRedactedCommand } = {},
) {
    const result = await runCommand(
        "cargo",
        [
            "test",
            "--manifest-path",
            tauriManifestPath,
            "--locked",
            testName,
            "--lib",
            "--",
            "--exact",
            "--format",
            "pretty",
            "--color",
            "never",
        ],
        {
            cwd: rootDir,
            env: {
                ...process.env,
                TAURI_CONFIG: testTauriConfig,
            },
            stream: true,
        },
    );
    const lines = result.stdout.split(/\r?\n/);
    // Cargo also exits zero when an exact selector matches no tests, or only an
    // ignored test. Require the selected test's pass and its one-test summary.
    if (
        !lines.includes(`test ${testName} ... ok`) ||
        !lines.some((line) =>
            line.startsWith("test result: ok. 1 passed; 0 failed; 0 ignored;"),
        )
    ) {
        throw new Error(
            `Desktop listener boundary test ${testName} did not execute and pass exactly once.`,
        );
    }
    return result;
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
    for (const testName of DESKTOP_LISTENER_BOUNDARY_TESTS) {
        await runExactCargoTest(testName);
    }
    console.log("Verified native desktop listener boundaries.");
}
