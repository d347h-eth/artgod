// Shared by the Linux certificate and installed-session browser fixtures.
// The child sees disposable browser storage instead of the operator's home.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
export const browserTmp = join(homedir(), ".artgod-identity-test-tmp");
export function browserWrapper(run, binary, nss, label) {
    const file = join(run, `${label}.sh`);
    const args = [
        "--ro-bind",
        "/",
        "/",
        "--tmpfs",
        homedir(),
        "--bind",
        run,
        run,
        "--ro-bind",
        dirname(binary),
        dirname(binary),
        "--bind",
        nss,
        join(homedir(), ".pki/nssdb"),
        "--bind",
        join(run, "browser-tmp"),
        browserTmp,
        "--dev-bind",
        "/dev",
        "/dev",
        "--proc",
        "/proc",
        "--unshare-pid",
        "--die-with-parent",
        "--chdir",
        run,
        "--",
        binary,
    ];
    writeFileSync(
        file,
        "#!/bin/sh\nexec bwrap " + args.map(quote).join(" ") + ' "$@"\n',
        { mode: 0o700 },
    );
    return file;
}
export async function withFirefoxTab({ run, profile, nss, label }, exercise) {
    // Firefox has a maintained built-in WebDriver BiDi endpoint, no geckodriver
    // download and no personal profile or host display automation is involved.
    writeFileSync(
        join(profile, "user.js"),
        'user_pref("security.enterprise_roots.enabled", false);\nuser_pref("browser.shell.checkDefaultBrowser", false);\n',
    );
    const child = spawn(
        browserWrapper(run, "/usr/bin/firefox", nss, label),
        [
            "--headless",
            "--no-remote",
            "--profile",
            profile,
            "--remote-debugging-port",
            "0",
        ],
        {
            env: {
                ...process.env,
                TMPDIR: browserTmp,
                XDG_CACHE_HOME: join(run, "cache"),
            },
            stdio: ["ignore", "pipe", "pipe"],
        },
    );
    let ws;
    try {
        const endpoint = await Promise.race([
            new Promise((resolve, reject) => {
                const lines = createInterface({ input: child.stderr });

                lines.on("line", (line) => {
                    const match = line.match(
                        /WebDriver BiDi listening on (ws:\/\/\S+)/,
                    );
                    if (match) resolve(match[1]);
                });
                child.once("exit", (code) =>
                    reject(new Error(`Firefox exited ${code}`)),
                );
            }),
            delay(15000, undefined, { ref: false }).then(() => {
                throw new Error("Firefox BiDi endpoint timed out");
            }),
        ]);
        const pending = new Map();
        let id = 0;
        ws = new WebSocket(`${endpoint}/session`);
        await new Promise((resolve, reject) => {
            ws.onopen = resolve;
            ws.onerror = reject;
        });
        ws.onmessage = ({ data }) => {
            const message = JSON.parse(data);
            const item = pending.get(message.id);
            if (item) {
                pending.delete(message.id);
                clearTimeout(item.timer);
                message.type === "error"
                    ? item.reject(
                          new Error(`${message.error}: ${message.message}`),
                      )
                    : item.resolve(message.result);
            }
        };
        const request = (method, params) =>
            new Promise((resolve, reject) => {
                const next = ++id;
                const timer = setTimeout(() => {
                    pending.delete(next);
                    reject(new Error(`BiDi timeout: ${method}`));
                }, 15000);
                pending.set(next, { resolve, reject, timer });
                ws.send(JSON.stringify({ id: next, method, params }));
            });
        const session = await request("session.new", {
            capabilities: { alwaysMatch: { acceptInsecureCerts: false } },
        });
        const { context } = await request("browsingContext.create", {
            type: "tab",
        });
        await exercise(request, context, session.capabilities.browserVersion);
        await request("session.end", {});
    } finally {
        ws?.close();
        child.kill("SIGTERM");
        await Promise.race([
            new Promise((resolve) => child.once("exit", resolve)),
            delay(3000, undefined, { ref: false }),
        ]);
        if (child.exitCode === null) child.kill("SIGKILL");
    }
}
