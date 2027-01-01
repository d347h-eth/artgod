import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { resolveProjectPath } from "@artgod/shared/utils/paths";

it("reports a rejected maintenance bootstrap while the parent still owns stdin", async () => {
    const child = spawn(
        process.execPath,
        ["--import", "tsx", "src/runtime/nats-job-stream-maintenance.ts"],
        {
            cwd: resolveProjectPath("indexer"),
            env: {
                ...process.env,
                ARTGOD_ENV_FILE: resolveProjectPath("tmp/no-maintenance-env"),
                [RUNTIME_SECURITY.env.runtimeMode]:
                    RUNTIME_SECURITY.modes.installed,
            },
            timeout: 5_000,
        },
    );
    let logs = "";
    for (const output of [child.stdout, child.stderr]) {
        output.setEncoding("utf8").on("data", (chunk: string) => {
            logs += chunk;
        });
    }
    // Invalid frame length. Keep the liveness pipe open as the supervisor does.
    child.stdin.write(Buffer.alloc(4));
    const [code, signal] = await once(child, "close");
    expect(signal, logs).toBeNull();
    expect(code, logs).toBe(1);
    expect(logs).toContain("Invalid native runtime bootstrap frame size");
}, 10_000);
