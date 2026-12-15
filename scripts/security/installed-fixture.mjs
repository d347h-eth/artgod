import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DEFAULT_DESKTOP_NATS_VERSION } from "../build/native-runtime-dependencies.mjs";
import {
    buildRuntimeAuthorityFixture,
    fixtureRoot,
} from "../build/runtime-authority-fixture.mjs";

export function fixtureBrokerVersion(binary) {
    if (!binary || !existsSync(resolve(binary)))
        throw new Error(
            `Supply the verified NATS ${DEFAULT_DESKTOP_NATS_VERSION} binary path`,
        );
    const version = execFileSync(resolve(binary), ["--version"], {
        encoding: "utf8",
    }).trim();
    assert.equal(version, `nats-server: v${DEFAULT_DESKTOP_NATS_VERSION}`);
    return version;
}

// Keep the installation hostname for TLS verification, bypassing external DNS.
export function fixtureGatewayOptions(status) {
    return {
        ca: readFileSync(status.rootCertificate),
        rejectUnauthorized: true,
        lookup: (_hostname, options, callback) =>
            options.all
                ? callback(null, [{ address: "127.0.0.1", family: 4 }])
                : callback(null, "127.0.0.1", 4),
    };
}

// Stdout is a private, sequential protocol. Tickets and test credentials never
// enter diagnostics, child environments or the synthetic fixture configuration.
export function startInstalledFixture(run, config) {
    const executable = buildRuntimeAuthorityFixture(
        "installed_fixture",
        join(fixtureRoot, "tmp/installed-runtime-security/target"),
    );
    const configPath = join(run, "config.json");
    writeFileSync(configPath, JSON.stringify(config), {
        flag: "wx",
        mode: 0o600,
    });
    const child = spawn(executable, [configPath], {
        cwd: fixtureRoot,
        stdio: ["pipe", "pipe", "pipe"],
    });
    const diagnostics = [];
    child.stderr.on("data", (data) => diagnostics.push(data.toString()));
    const replies = createInterface({ input: child.stdout });
    const messages = replies[Symbol.asyncIterator]();
    // An unexpected shutdown can close either end of the control pipe first.
    const disconnect = () => replies.close();
    child.once("error", disconnect);
    child.stdin.on("error", disconnect);
    async function next() {
        const timer = setTimeout(disconnect, 150_000);
        try {
            const line = await messages.next();
            if (line.done)
                throw new Error(
                    "Installed fixture exited or timed out; inspect redacted diagnostics",
                );
            try {
                return JSON.parse(line.value);
            } catch {
                throw new Error("Malformed private fixture response");
            }
        } finally {
            clearTimeout(timer);
        }
    }
    async function command(command, args = {}) {
        child.stdin.write(JSON.stringify({ command, ...args }) + "\n");
        const message = await next();
        if (!message.ok) throw new Error("Native fixture command failed");
        return message.result;
    }
    return { child, executable, next, command, diagnostics };
}
