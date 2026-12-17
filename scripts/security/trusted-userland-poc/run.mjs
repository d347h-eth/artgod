// Maintained Linux Playwright experiment; all state is synthetic and retained.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import {
    mkdtempSync,
    mkdirSync,
    writeFileSync,
    readFileSync,
    chmodSync,
} from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import https from "node:https";
import http from "node:http";
import { createHash } from "node:crypto";
import {
    HOST,
    PAIR_COOKIE,
    SESSION_COOKIE,
    SCOPES,
    ROUTES,
} from "./contracts.mjs";

const source = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(source, "../../..");
const require = createRequire(join(workspace, "frontend/package.json"));
const { chromium } = require("playwright");
if (process.platform !== "linux")
    throw new Error(
        "This experiment requires Linux and bubblewrap; other platforms are not silently skipped.",
    );
process.umask(0o077);
mkdirSync(join(workspace, "tmp/trusted-userland-poc"), { recursive: true });
const run = mkdtempSync(join(workspace, "tmp/trusted-userland-poc/run-"));
const browserTmpMount = join(homedir(), ".artgod-test-tmp");
const evidence = {
    date: new Date().toISOString(),
    platform: process.platform,
    architecture: process.arch,
    node: process.version,
    playwright: require("playwright/package.json").version,
    certificateValidation: true,
    personalProfilesUsed: false,
    hostTrustModified: false,
    assertions: [],
    limitations: [
        "Linux Chromium experiment, not a packaged Tauri installer or cross-platform result.",
        "Native admission is driven over the Rust private control pipe by a test operator.",
        "No real wallet extension, ArtGod data, NATS, marketplace or P2P runtime is started.",
    ],
};
evidence.sources = Object.fromEntries(
    [
        "run.mjs",
        "gateway.mjs",
        "native.rs",
        "contracts.mjs",
        "certificates.py",
        "scopes.tsv",
    ].map((name) => [
        name,
        createHash("sha256")
            .update(readFileSync(join(source, name)))
            .digest("hex"),
    ]),
);
evidence.browserSandbox = true;
evidence.distribution = readFileSync("/etc/os-release", "utf8")
    .split("\n")
    .find((line) => line.startsWith("PRETTY_NAME="))
    ?.slice("PRETTY_NAME=".length)
    .replaceAll('"', "");
const cleanup = [];
function check(name, condition = true) {
    assert.ok(condition, name);
    evidence.assertions.push(name);
    console.log(`PASS ${name}`);
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, label, timeout = 5000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const result = await fn();
        if (result) return result;
        await delay(25);
    }
    throw new Error(`Timed out: ${label}`);
}
function command(executable, args) {
    return execFileSync(executable, args, { encoding: "utf8", cwd: workspace });
}
const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
function browserWrapper(nss) {
    const executable = chromium.executablePath();
    const wrapper = join(
        run,
        `chromium-${relative(run, nss).replaceAll("/", "-")}.sh`,
    );
    // Hide the entire personal home. Restore only this run and the browser binary.
    // HOME is never reassigned. NSS is an isolated namespace mount, not host trust.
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
        dirname(executable),
        dirname(executable),
        "--bind",
        nss,
        join(homedir(), ".pki/nssdb"),
        "--bind",
        join(run, "browser-tmp"),
        browserTmpMount,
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
        executable,
    ];
    writeFileSync(
        wrapper,
        "#!/bin/sh\nexec bwrap " + args.map(quote).join(" ") + ' "$@"\n',
        { mode: 0o700 },
    );
    return wrapper;
}
async function launch(nss, label) {
    const profile = join(run, `profile-${label}`);
    mkdirSync(profile);
    const context = await chromium.launchPersistentContext(profile, {
        executablePath: browserWrapper(nss),
        headless: true,
        chromiumSandbox: true,
        args: ["--enable-logging=stderr"],
        ignoreHTTPSErrors: false,
        viewport: { width: 1100, height: 780 },
        env: {
            ...process.env,
            TMPDIR: browserTmpMount,
            XDG_CACHE_HOME: join(run, "browser-cache"),
            DBUS_SESSION_BUS_ADDRESS: "",
            DISPLAY: "",
            WAYLAND_DISPLAY: "",
        },
    });
    cleanup.push(() => context.close());
    return context;
}
async function native(port = 0) {
    const child = spawn(
        join(run, "native-authority"),
        [
            process.execPath,
            join(source, "gateway.mjs"),
            join(run, "server.pem"),
            join(run, "server-key.pem"),
            String(port),
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
    );
    const pending = new Map();
    let next = 0;
    let error = "";
    child.stderr.on("data", (chunk) => {
        error += chunk.toString();
    });
    const exited = new Promise((resolve) =>
        child.once("exit", (code) => {
            for (const reject of pending.values())
                reject(["ERR", "PROCESS_EXIT"]);
            pending.clear();
            resolve(code);
        }),
    );
    createInterface({ input: child.stdout }).on("line", (line) => {
        const [id, ...reply] = line.split("\t");
        const callback = pending.get(id);
        pending.delete(id);
        callback?.(reply);
    });
    const control = (...fields) => {
        if (child.exitCode !== null || child.signalCode !== null)
            return Promise.resolve(["ERR", "PROCESS_EXIT"]);
        const id = String(++next);
        return new Promise((resolve) => {
            pending.set(id, resolve);
            child.stdin.write([id, ...fields].join("\t") + "\n");
        });
    };
    const instance = {
        child,
        control,
        exited,
        stop: async () => {
            if (child.exitCode === null && child.signalCode === null)
                await control("STOP");
            await exited;
        },
    };
    cleanup.push(instance.stop);
    const status = await until(async () => {
        if (child.exitCode !== null)
            throw new Error(`Native process exited: ${error}`);
        const response = await control("STATUS");
        return response[0] === "OK" && response[2] !== "-" ? response : false;
    }, "native ready");
    instance.origin = status[2];
    instance.generation = status[1];
    return instance;
}
async function openLocked(context, instance) {
    const page = await context.newPage();
    const response = await page.goto(instance.origin);
    assert.equal(response.status(), 200);
    await page.waitForFunction(() => window.poc?.ready);
    return page;
}
async function admit(
    instance,
    page,
    ttl = 60000,
    scopes = Object.values(SCOPES),
) {
    const challenge = await page.locator("#pair-code").textContent();
    const response = await instance.control(
        "ADMIT",
        challenge,
        String(ttl),
        scopes.join(","),
    );
    assert.equal(response[0], "OK");
    return response[1];
}
async function redeem(page, ticket) {
    return page.evaluate(
        async ({ route, ticket }) => {
            const response = await fetch(route, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ ticket }),
            });
            return { status: response.status, body: await response.json() };
        },
        { route: ROUTES.redeem, ticket },
    );
}
const write = (
    page,
    scope = SCOPES.bidding,
    value = "synthetic configuration",
) =>
    page.evaluate(({ scope, value }) => window.poc.write(scope, value), {
        scope,
        value,
    });
async function raw(
    origin,
    path,
    { method = "GET", headers = {}, data, servername = HOST } = {},
) {
    return new Promise((resolve, reject) => {
        const request = https.request(
            {
                hostname: HOST,
                lookup: (_host, options, cb) =>
                    options.all
                        ? cb(null, [{ address: "127.0.0.1", family: 4 }])
                        : cb(null, "127.0.0.1", 4),
                port: new URL(origin).port,
                servername,
                ca: readFileSync(join(run, "root.pem")),
                path,
                method,
                agent: false,
                headers: { host: new URL(origin).host, ...headers },
                timeout: 3000,
            },
            (response) => {
                let body = "";
                response.on("data", (chunk) => (body += chunk));
                response.on("end", () =>
                    resolve({
                        status: response.statusCode,
                        headers: response.headers,
                        body,
                    }),
                );
            },
        );
        request.on("error", reject);
        request.on("timeout", () => request.destroy(new Error("raw timeout")));
        request.end(data);
    });
}
async function tlsFixture(label) {
    const server = https.createServer(
        {
            cert: readFileSync(join(run, `${label}.pem`)),
            key: readFileSync(join(run, `${label}-key.pem`)),
        },
        (_req, res) => res.end("untrusted runtime fixture"),
    );
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(
        () =>
            new Promise((resolve) => {
                server.closeAllConnections();
                server.close(resolve);
            }),
    );
    return server.address().port;
}
try {
    for (const dir of [
        "nss-trusted",
        "nss-untrusted",
        "nss-control",
        "browser-tmp",
        "browser-cache",
    ])
        mkdirSync(join(run, dir));
    command("python3", [join(source, "certificates.py"), run]);
    for (const label of ["trusted", "untrusted", "control"])
        command("certutil", [
            "-N",
            "--empty-password",
            "-d",
            `sql:${join(run, `nss-${label}`)}`,
        ]);
    command("certutil", [
        "-A",
        "-d",
        `sql:${join(run, "nss-trusted")}`,
        "-n",
        "ArtGod disposable experiment root",
        "-t",
        "C,,",
        "-i",
        join(run, "root.pem"),
    ]);
    command("certutil", [
        "-A",
        "-d",
        `sql:${join(run, "nss-control")}`,
        "-n",
        "ArtGod disposable constraint positive control",
        "-t",
        "C,,",
        "-i",
        join(run, "root-control.pem"),
    ]);
    command("rustc", [
        "--edition=2021",
        "--test",
        join(source, "native.rs"),
        "-o",
        join(run, "native-tests"),
    ]);
    evidence.nativeTests = command(join(run, "native-tests"), []);
    command("rustc", [
        "--edition=2021",
        join(source, "native.rs"),
        "-o",
        join(run, "native-authority"),
    ]);
    let instance = await native();
    const context = await launch(join(run, "nss-trusted"), "trusted");
    evidence.browser = context.browser().version();
    const page = await openLocked(context, instance);
    await page.screenshot({ path: join(run, "locked.png") });
    check(
        "trusted HTTPS page with real certificate validation and secure context",
        await page.evaluate(
            () => window.isSecureContext && location.protocol === "https:",
        ),
    );
    evidence.tls = await (await page.goto(instance.origin)).securityDetails();
    await page.waitForFunction(() => window.poc?.ready);
    check(
        "unadmitted browser write rejected",
        (await write(page)).status === 401,
    );
    const ordinary = await launch(join(run, "nss-untrusted"), "untrusted");
    const noTrust = await ordinary.newPage();
    await assert.rejects(
        noTrust.goto(instance.origin),
        /ERR_CERT_AUTHORITY_INVALID/,
    );
    check("clean browser without enrolled trust rejects initial HTTPS");
    await ordinary.close();
    const nameProbe = await context.newPage();
    await assert.rejects(
        nameProbe.goto(instance.origin.replace(HOST, "other-poc.localhost")),
        /ERR_CERT_COMMON_NAME_INVALID/,
    );
    check("valid constrained server certificate rejected at wrong hostname");
    await nameProbe.close();
    for (const [label, expected] of [
        ["untrusted", /ERR_CERT_AUTHORITY_INVALID/],
        ["expired", /ERR_CERT_DATE_INVALID/],
    ]) {
        const port = await tlsFixture(label);
        const probe = await context.newPage();
        await assert.rejects(probe.goto(`https://${HOST}:${port}`), expected);
        check(`${label} certificate rejected in real browser`);
        await probe.close();
    }
    const controlProfile = await launch(
        join(run, "nss-control"),
        "constraint-control",
    );
    for (const [label, hostname] of [
        ["wrong-name", "other-poc.localhost"],
        ["wrong-ip", "127.0.0.1"],
        ["wrong-subdomain", "sub." + HOST],
    ]) {
        const port = await tlsFixture(label);
        const probe = await context.newPage();
        await assert.rejects(
            probe.goto(`https://${hostname}:${port}`),
            /ERR_CERT_NAME_CONSTRAINT_VIOLATION|ERR_CERT_INVALID/,
        );
        const controlPage = await controlProfile.newPage();
        assert.equal(
            (await controlPage.goto(`https://${hostname}:${port}`)).status(),
            200,
        );
        check(
            `${label} certificate rejected only when root constraints present`,
        );
        await controlPage.close();
        await probe.close();
    }
    await controlProfile.close();
    const headers = {
        origin: instance.origin,
        "content-type": "application/json",
    };
    check(
        "raw local client with forged valid Host and Origin cannot write",
        (
            await raw(instance.origin, ROUTES.write, {
                method: "POST",
                headers,
                data: JSON.stringify({
                    scope: SCOPES.bidding,
                    value: "forged",
                }),
            })
        ).status === 401,
    );
    check(
        "wrong Host rejected on GET",
        (
            await raw(instance.origin, ROUTES.root, {
                headers: { host: "hostile.invalid" },
            })
        ).status === 403,
    );
    check(
        "missing SNI rejected on authenticated TLS connection",
        (await raw(instance.origin, ROUTES.root, { servername: "" })).status ===
            403,
    );
    const ticket = await admit(instance, page);
    // Exercise the actual fragment bootstrap; no token is sent in a request URL.
    const requested = [];
    page.on("request", (request) => requested.push(request.url()));
    await page.goto(instance.origin + ROUTES.connect + "#ticket=" + ticket);
    await page.waitForFunction(() => window.poc?.ready);
    check(
        "native-approved fragment exchanged and removed",
        (await page.locator("#status").textContent()) ===
            "Browser session approved." && new URL(page.url()).hash === "",
    );
    check(
        "bootstrap secret absent from all browser request URLs",
        requested.every((url) => !url.includes(ticket)),
    );
    const session = (await context.cookies(instance.origin)).find(
        (cookie) => cookie.name === SESSION_COOKIE,
    );
    check(
        "session cookie is Secure HttpOnly Strict and host-only",
        session.secure &&
            session.httpOnly &&
            session.sameSite === "Strict" &&
            session.domain === HOST &&
            session.path === "/",
    );
    check(
        "page script cannot read session or pairing cookies",
        !(await page.evaluate(() => document.cookie)).includes("__Host-artgod"),
    );
    check(
        "authorized harmless bidding configuration write",
        (await write(page)).status === 200,
    );
    check(
        "same native session authorizes second subsystem",
        (await write(page, SCOPES.chat, "hello synthetic peer")).status === 200,
    );
    await page.screenshot({ path: join(run, "approved.png") });
    check(
        "bootstrap reuse rejected",
        (await redeem(page, ticket)).status === 401,
    );
    check(
        "domain validation still rejects empty configuration",
        (await write(page, SCOPES.bidding, " ")).status === 403,
    );
    const admittedCookie = `${SESSION_COOKIE}=${session.value}`;
    check(
        "authenticated raw request with wrong Origin rejected",
        (
            await raw(instance.origin, ROUTES.write, {
                method: "POST",
                headers: {
                    ...headers,
                    cookie: admittedCookie,
                    origin: "https://hostile.invalid",
                },
                data: "{}",
            })
        ).status === 403,
    );
    check(
        "authenticated raw request with no Origin rejected",
        (
            await raw(instance.origin, ROUTES.write, {
                method: "POST",
                headers: {
                    cookie: admittedCookie,
                    "content-type": "application/json",
                },
                data: "{}",
            })
        ).status === 403,
    );
    // Separately demonstrate the explicit stolen-credential limit: Origin is not client identity.
    check(
        "credential theft assumption: copied live cookie permits raw client with forged Origin",
        (
            await raw(instance.origin, ROUTES.write, {
                method: "POST",
                headers: { ...headers, cookie: admittedCookie },
                data: JSON.stringify({
                    scope: SCOPES.bidding,
                    value: "test stolen credential",
                }),
            })
        ).status === 200,
    );
    const hostile = http.createServer((_req, res) => {
        res.setHeader("content-type", "text/html");
        res.end("<!doctype html><title>Hostile website fixture</title>");
    });
    await new Promise((resolve) => hostile.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise((resolve) => hostile.close(resolve)));
    const hostilePage = await context.newPage();
    await hostilePage.goto(`http://127.0.0.1:${hostile.address().port}`);
    const readState = () =>
        page.evaluate(
            async (route) => (await fetch(route)).json(),
            ROUTES.read + "?scope=" + encodeURIComponent(SCOPES.bidding),
        );
    const beforeAttack = await readState();
    const attack = await hostilePage.evaluate(
        async ({ origin, scope }) => {
            try {
                const r = await fetch(origin + "/write", {
                    method: "POST",
                    credentials: "include",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({
                        scope,
                        value: "hostile website configuration",
                    }),
                });
                return r.status;
            } catch {
                return "blocked";
            }
        },
        { origin: instance.origin, scope: SCOPES.bidding },
    );
    assert.deepEqual(await readState(), beforeAttack);
    check(
        "hostile website valid JSON write rejected and backend state unchanged",
        attack === "blocked" || attack === 403,
    );
    await hostilePage.evaluate(
        async ({ origin, scope }) => {
            try {
                await fetch(origin + "/write", {
                    method: "POST",
                    mode: "no-cors",
                    credentials: "include",
                    headers: { "content-type": "text/plain" },
                    body: JSON.stringify({
                        scope,
                        value: "hostile simple request",
                    }),
                });
            } catch {}
        },
        { origin: instance.origin, scope: SCOPES.bidding },
    );
    assert.deepEqual(await readState(), beforeAttack);
    check("hostile simple browser request leaves backend state unchanged");
    await page.evaluate(() => {
        window.renderPeer(
            '<img src=x onerror="window.peerExecuted=true"><script>window.peerExecuted=true</script>',
        );
    });
    check(
        "hostile peer markup remains text",
        (await page
            .locator("#peer-content img, #peer-content script")
            .count()) === 0 &&
            !(await page.evaluate(() => window.peerExecuted)),
    );
    check(
        "Trusted Types blocks string HTML injection sink",
        await page.evaluate(() => {
            try {
                document.querySelector("#peer-content").innerHTML =
                    "<b>hostile</b>";
                return false;
            } catch (error) {
                return error instanceof TypeError;
            }
        }),
    );
    await page.screenshot({ path: join(run, "hostile-content.png") });
    await page.evaluate(
        (route) => {
            window.streamFrames = 0;
            window.streamClosed = false;
            window.stream = new EventSource(route);
            window.stream.onmessage = () => window.streamFrames++;
            window.stream.onerror = () => {
                window.streamClosed = true;
                window.stream.close();
            };
        },
        ROUTES.stream + "?scope=" + encodeURIComponent(SCOPES.chat),
    );
    await until(
        () => page.evaluate(() => window.streamFrames > 0),
        "persistent stream starts",
    );
    assert.equal((await instance.control("REVOKE", session.value))[0], "OK");
    check(
        "native revocation rejects subsequent backend write",
        (await write(page)).status === 403,
    );
    await until(
        () => page.evaluate(() => window.streamClosed),
        "revoked persistent stream closes",
    );
    check("persistent SSE closes after revocation");
    const revokedRead = await page.evaluate(
        async (route) => (await fetch(route)).status,
        ROUTES.read + "?scope=" + encodeURIComponent(SCOPES.bidding),
    );
    check("revocation also rejects private reads", revokedRead === 403);
    await page.screenshot({ path: join(run, "revoked.png") });
    const scopedTicket = await admit(instance, page, 60000, [SCOPES.bidding]);
    assert.equal((await redeem(page, scopedTicket)).status, 200);
    check(
        "scope denial across subsystems",
        (await write(page, SCOPES.chat)).status === 403,
    );
    const expiryTicket = await admit(instance, page, 300);
    assert.equal((await redeem(page, expiryTicket)).status, 200);
    await delay(350);
    check(
        "absolute session expiry rejects subsequent write",
        (await write(page)).status === 403,
    );
    const bootstrapExpiry = await admit(instance, page, 100);
    await delay(150);
    check(
        "expired bootstrap rejected",
        (await redeem(page, bootstrapExpiry)).status === 401,
    );
    const mismatchTicket = await admit(instance, page);
    const separate = await context.newPage();
    // An independent raw client obtains a pairing cookie but not this browser's proof.
    const stranger = await raw(instance.origin, ROUTES.pair);
    const strangerCookie = stranger.headers["set-cookie"][0].split(";")[0];
    const mismatch = await raw(instance.origin, ROUTES.redeem, {
        method: "POST",
        headers: { ...headers, cookie: strangerCookie },
        data: JSON.stringify({ ticket: mismatchTicket }),
    });
    check(
        "stolen bootstrap without browser proof rejected",
        mismatch.status === 401 && mismatch.body.includes("CHALLENGE_MISMATCH"),
    );
    check(
        "failed proof consumes bootstrap",
        (await redeem(page, mismatchTicket)).status === 401,
    );
    await separate.close();
    const renewed = await admit(instance, page);
    assert.equal((await redeem(page, renewed)).status, 200);
    check(
        "fresh native admission renews expired session",
        (await write(page)).status === 200,
    );
    const staleTicket = await admit(instance, page);
    const otherRuntime = await native();
    const otherHeaders = {
        origin: otherRuntime.origin,
        "content-type": "application/json",
        cookie: (await context.cookies(instance.origin))
            .filter((c) => c.name === PAIR_COOKIE)
            .map((c) => `${c.name}=${c.value}`)
            .join(";"),
    };
    check(
        "different runtime using valid same-name TLS identity rejects original ticket",
        (
            await raw(otherRuntime.origin, ROUTES.redeem, {
                method: "POST",
                headers: otherHeaders,
                data: JSON.stringify({ ticket: staleTicket }),
            })
        ).status === 401,
    );
    await otherRuntime.stop();
    const oldGeneration = instance.generation;
    const oldPort = Number(new URL(instance.origin).port);
    await instance.stop();
    instance = await native(oldPort);
    check(
        "runtime restart creates new authority generation",
        instance.generation !== oldGeneration,
    );
    await page.reload();
    await page.waitForFunction(() => window.poc?.ready);
    check(
        "browser cookie from previous runtime rejected after restart",
        (await write(page)).status === 403,
    );
    check(
        "unconsumed ticket from previous runtime rejected after restart",
        (await redeem(page, staleTicket)).status === 401,
    );
    const afterRestart = await admit(instance, page);
    assert.equal((await redeem(page, afterRestart)).status, 200);
    check(
        "fresh native admission recovers after restart",
        (await write(page)).status === 200,
    );
    instance.child.kill("SIGKILL");
    await instance.exited;
    await until(async () => {
        try {
            await raw(instance.origin, "/");
            return false;
        } catch (error) {
            return ["ECONNREFUSED", "ECONNRESET"].includes(error.code);
        }
    }, "gateway listener closes on native hard death");
    check("native hard death closes owned gateway listener");
    evidence.result = "passed";
} catch (error) {
    evidence.result = "failed";
    evidence.error = String(error.stack)
        .replaceAll(workspace, "<workspace>")
        .replaceAll(homedir(), "<user-home>")
        .replace(/\b[a-f0-9]{64}\b/g, "<redacted-token>");
    console.error(evidence.error);
    process.exitCode = 1;
} finally {
    for (const close of cleanup.reverse()) {
        try {
            await close();
        } catch {}
    }
    writeFileSync(
        join(run, "evidence.json"),
        JSON.stringify(evidence, null, 2) + "\n",
    );
    console.log(`Evidence retained: ${relative(workspace, run)}/evidence.json`);
}
