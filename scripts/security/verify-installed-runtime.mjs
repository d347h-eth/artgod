// Maintained Linux production-composition gate; use only fresh synthetic state.
// Run after build:userland and build:desktop-runtime with yarn node --import tsx.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    newOperationId,
    OPERATION_REPLAY_MS,
} from "../../shared/security/application-authority.ts";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import {
    browserTmp,
    browserWrapper,
    withFirefoxTab,
} from "./isolated-linux-browser.mjs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import https from "node:https";
import http from "node:http";
import {
    API_CSRF_ROUTE_PATH,
    API_CSRF_HEADER_NAME,
} from "../../shared/http/api-security.ts";
import { BLOCKSPACE_CONTEXT_ANY } from "../../shared/config/blockspace.ts";
import { RUNTIME_API_ROUTES } from "../../shared/http/runtime-routes.ts";
import { COLLECTION_STATUS } from "../../shared/types/browse.ts";
import {
    TRADING_JOB_COMMAND_STATUS,
    TRADING_JOB_STATUS,
} from "../../shared/types/trading.ts";
import { TOKEN_MEDIA_FRAME } from "../../shared/media/token-media-frame.ts";
import { verifyInstalledBiddingCommands } from "../../backend/scripts/verify-installed-bidding-commands.ts";
import {
    startInstalledFixture,
    fixtureGatewayOptions,
    fixtureBrokerVersion,
} from "./installed-fixture.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(join(root, "package.json"));
const frontendRequire = createRequire(join(root, "frontend/package.json"));
const { chromium } = frontendRequire("playwright");
const Database = require("better-sqlite3");
const contract = JSON.parse(
    readFileSync(join(root, "shared/security/runtime-contract.json"), "utf8"),
);
if (process.platform !== "linux")
    throw new Error("This maintained gate requires Linux browser namespaces");
const natsBinary = process.argv[2];
const brokerVersion = fixtureBrokerVersion(natsBinary);
const brokerSha256 = createHash("sha256")
    .update(readFileSync(resolve(natsBinary)))
    .digest("hex");
process.umask(0o077);
const base = join(root, "tmp/installed-runtime-security");
mkdirSync(base, { recursive: true });
const run = mkdtempSync(join(base, "run-"));
const directory = join(run, "runtime");
execFileSync(
    "yarn",
    [
        "node",
        "--import",
        "tsx",
        "backend/scripts/prepare-installed-runtime-fixture.ts",
        directory,
    ],
    { cwd: root, stdio: "pipe" },
);
const fixture = JSON.parse(
    readFileSync(join(directory, "backend-fixture.json"), "utf8"),
);
const config = {
    directory,
    nodeBinary: process.execPath,
    backendArtifact: join(root, "backend/dist-desktop/server.mjs"),
    maintenanceArtifact: join(
        root,
        "indexer/dist-desktop/nats-job-stream-maintenance.mjs",
    ),
    natsBinary: resolve(natsBinary),
    chainId: 1,
    streamPrefix: fixture.environment.NATS_STREAM_PREFIX,
    environment: {
        ...fixture.environment,
        USERLAND_UI_DIST_DIR: join(root, "frontend/dist-userland"),
        NODE_OPTIONS: `--require ${JSON.stringify(join(root, ".pnp.cjs"))} --experimental-loader ${JSON.stringify(join(root, ".pnp.loader.mjs"))}`,
    },
};
const { child, next, command, diagnostics, executable } = startInstalledFixture(
    run,
    config,
);
const checks = [];
function check(name, value = true) {
    assert.ok(value, name);
    checks.push(name);
    console.log(`PASS ${name}`);
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function browserFetch(page, path, options = {}) {
    return page.evaluate(
        async ({ path, options, headers }) => {
            const response = await fetch(path, {
                credentials: "same-origin",
                cache: "no-store",
                ...options,
            });
            let body;
            try {
                body = await response.json();
            } catch {
                body = null;
            }
            return {
                status: response.status,
                body,
                outcome: response.headers.get(headers.operationOutcome),
                recovery: response.headers.get(headers.operationRecovery),
            };
        },
        { path, options, headers: contract.headers },
    );
}
async function mutate(
    page,
    id,
    body = fixture.mutation.body,
    mutation = fixture.mutation,
    recovery,
) {
    const csrf = await browserFetch(page, API_CSRF_ROUTE_PATH);
    return browserFetch(page, mutation.path, {
        method: mutation.method,
        headers: {
            "content-type": "application/json",
            [API_CSRF_HEADER_NAME]: csrf.body?.token ?? "",
            [fixture.mutation.operationHeader]: id,
            ...(recovery
                ? { [contract.headers.operationRecovery]: recovery }
                : {}),
        },
        body: JSON.stringify(body),
    });
}
async function createCode(page, status) {
    await page.goto(status.origin, { waitUntil: "networkidle" });
    assert.equal(page.url(), status.origin + contract.browser.connectPath);
    await page.getByRole("button", { name: "create connection code" }).click();
    return page.getByLabel("connection code", { exact: true }).inputValue();
}
async function admit(page, status, scopes) {
    const challenge = await createCode(page, status);
    const original = page.url();
    const pages = page.context().pages().length;
    await command("admit", { challenge, scopes });
    await page.getByText("Browser connected.", { exact: true }).waitFor();
    assert.equal(page.url(), original);
    assert.equal(page.context().pages().length, pages);
    const session = await browserFetch(page, contract.routes.session);
    assert.equal(session.body?.authenticated, true);
    assert.deepEqual(session.body.session.scopes, scopes);
    return session.body.session.id;
}

// Inspect public deadlines and expiry only. Never include a cookie value
// in assertion failures or in the fixture's saved evidence.
async function checkSessionLifetime(
    page,
    status,
    { absoluteSeconds, idleSeconds },
) {
    const { body } = await browserFetch(page, contract.routes.session);
    const session = body.session;
    const cookie = (await page.context().cookies(status.origin)).find(
        (entry) => entry.name === contract.cookies.session,
    );
    const absolute = Date.parse(session.expiresAt);
    const idle = session.idleExpiresAt;
    check(
        `Browser cookie and native expiry agree for ${absoluteSeconds} seconds with idle ${idleSeconds} seconds`,
        !!cookie &&
            cookie.httpOnly &&
            cookie.secure &&
            Math.abs(cookie.expires * 1000 - absolute) < 5000 &&
            Math.abs(absolute - Date.now() - absoluteSeconds * 1000) < 15_000 &&
            (idleSeconds === 0
                ? idle === null
                : Math.abs(
                      absolute -
                          Date.parse(idle) -
                          (absoluteSeconds - idleSeconds) * 1000,
                  ) < 5000),
    );
}

// Independent cookie jars, one real native gateway. Pause the intended profile's
// first claim until a different profile has attempted to use the displayed code.
async function checkPairingProfiles(page, status) {
    const other = await page
        .context()
        .browser()
        .newContext({ ignoreHTTPSErrors: false });
    const stale = await page.context().newPage();
    const release = Promise.withResolvers();
    const redeem = `**${contract.routes.redeem}`;
    try {
        const foreign = await other.newPage();
        const old = await createCode(stale, status);
        await createCode(foreign, status);
        await page.route(redeem, async (route) => {
            await release.promise;
            await route.continue();
        });
        const challenge = await createCode(page, status);
        const scopes = [contract.scopes.catalogRead];
        await assert.rejects(command("admit", { challenge: old, scopes }));
        await stale.getByText(/This code is no longer valid/).waitFor();
        check("Generating a new code in another tab retires the earlier code");
        await command("admit", { challenge, scopes });
        const rejected = await browserFetch(foreign, contract.routes.redeem, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ challenge }),
        });
        check(
            "Another profile cannot claim the displayed code",
            rejected.status === 401 &&
                !(await browserFetch(foreign, contract.routes.session)).body
                    .authenticated,
        );
        release.resolve();
        await page.getByText("Browser connected.", { exact: true }).waitFor();
        const active = await browserFetch(page, contract.routes.session);
        assert.deepEqual(active.body.session.scopes, scopes);
        const sessions = (await command("status")).sessions;
        check(
            "Only the initiating profile receives the approved session in place",
            sessions.length === 1 &&
                sessions[0].id === active.body.session.id &&
                page.url() === status.origin + contract.browser.connectPath &&
                !(await browserFetch(foreign, contract.routes.session)).body
                    .authenticated,
        );
        await command("revokeAll");
    } finally {
        release.resolve();
        await page.unroute(redeem);
        await stale.close();
        await other.close();
    }
}
// Optional Linux cross-browser check. Use the same isolated Firefox driver
// as the certificate gate, with a separate profile and no trust bypass.
async function verifyFirefoxPairing(chromiumPage, status, nss) {
    const profile = join(run, "firefox");
    mkdirSync(profile);
    execFileSync("certutil", [
        "-N",
        "--empty-password",
        "-d",
        `sql:${profile}`,
    ]);
    execFileSync("certutil", [
        "-A",
        "-d",
        `sql:${profile}`,
        "-n",
        "ArtGod Firefox fixture",
        "-t",
        "C,,",
        "-i",
        status.rootCertificate,
    ]);
    await withFirefoxTab(
        { run, nss, profile, label: "firefox" },
        async (request, context, version) => {
            evidence.firefox = version;
            const url = status.origin + contract.browser.connectPath;
            await request("browsingContext.navigate", {
                context,
                url: status.origin,
                wait: "complete",
            });
            async function evaluate(expression) {
                const reply = await request("script.evaluate", {
                    expression,
                    target: { context },
                    awaitPromise: true,
                });
                if (reply.type !== "success")
                    throw Error("Firefox session check failed");
                return reply.result.value;
            }
            const challenge = await evaluate(`(async () => {
            const deadline = Date.now()+10000;
            let created = false;
            while(Date.now()<deadline) {
                const code = document.querySelector('#browser-connection-code');
                if (code) return code.value;
                const create = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'create connection code');
                if (create && !created) { create.click(); created = true; }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        })()`);
            assert.ok(challenge, "Firefox did not display a connection code");
            await command("admit", {
                challenge,
                scopes: [contract.scopes.catalogRead],
            });
            const connected = await evaluate(`(async () => {
            const deadline = Date.now()+10000;
            while(Date.now()<deadline) {
                if (document.querySelector('a[href="/"]') && document.body.textContent.includes('Browser connected.')) return location.href;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        })()`);
            const sessions = (await command("status")).sessions;
            check(
                "Firefox can connect in place while Chromium remains disconnected",
                connected === url &&
                    sessions.length === 1 &&
                    sessions[0].scopes.length === 1 &&
                    sessions[0].scopes[0] === contract.scopes.catalogRead &&
                    !(await browserFetch(chromiumPage, contract.routes.session))
                        .body.authenticated,
            );
            await command("revokeAll");
        },
    );
}

let context;
let database;
let hostile;
const evidence = {
    date: new Date().toISOString(),
    platform: process.platform,
    architecture: process.arch,
    hostTrustModified: false,
    personalProfilesUsed: false,
    ignoreHTTPSErrors: false,
    broker: { version: brokerVersion, sha256: brokerSha256 },
    checks,
    boundaries: [
        "Disposable SQLite, native gateway and authenticated NATS. The Trading command listener, reconciler and strategy run in this harness with an in-memory marketplace. No wallet, external orders, RPC or indexer work.",
        "Linux browser fixtures only. Packaged native/macOS and real extensions require separate QA",
        "Receipt replay models retry after response loss by reusing the original operation ID; this gate does not interrupt a response stream",
    ],
};
function checkBackendTempEnvironment(status, phase) {
    const backend = status.children.find((item) => item.role === "backend");
    assert.ok(
        Number.isInteger(backend?.pid),
        "Fixture reports its backend PID",
    );
    // Linux-only gate, restricted to our own driver's reported child. Never
    // print or persist the rest of its environment, including failure paths.
    const entries = readFileSync(`/proc/${backend.pid}/environ`, "utf8").split(
        "\0",
    );
    for (const key of ["TMPDIR", "SQLITE_TMPDIR"]) {
        const expected = fixture.environment[key];
        assert.ok(
            typeof expected === "string" &&
                expected.startsWith(directory + "/"),
            `${key} must belong to this disposable fixture`,
        );
        const actual = entries
            .find((entry) => entry.startsWith(`${key}=`))
            ?.slice(key.length + 1);
        assert.equal(actual, expected, `${phase} backend must receive ${key}`);
    }
    check(`${phase} backend temp paths belong to its worktree fixture`);
}
try {
    const ready = await next();
    assert.equal(ready.event, "ready");
    let status = ready.status;
    check(
        "Production native authority, installed backend and authenticated broker become ready",
    );
    checkBackendTempEnvironment(status, "Initial");
    database = new Database(fixture.database, { readonly: true });
    // Exercise the fresh-install option to remove the prepared collection.
    // Keep the live collection for the bidding and restart checks below.
    const prepared = database
        .prepare(
            "SELECT collection_id, slug FROM collections WHERE chain_id=1 AND status=?",
        )
        .get(COLLECTION_STATUS.Prepared);
    assert.ok(
        prepared,
        "Expected the seeded collection in the disposable database",
    );
    const purge = { method: "DELETE", path: `/api/ethereum/${prepared.slug}` };
    const confirmation = { confirmation: "purge" };
    const hasPrepared = () =>
        !!database
            .prepare(
                "SELECT 1 FROM collections WHERE chain_id=1 AND collection_id=?",
            )
            .get(prepared.collection_id);
    const tokenJobPath = `/api/ethereum/${fixture.collectionSlug}/1/bidding/job`;
    const receipts = () =>
        database
            .prepare(
                "SELECT client_operation_id,action,resource,payload_digest FROM runtime_accepted_operations WHERE action = ? ORDER BY rowid",
            )
            .all(contract.scopes.biddingConfigure);
    const commands = () =>
        database
            .prepare(
                "SELECT command_id,job_id,command_kind,requested_revision,status FROM trading_job_commands ORDER BY command_id",
            )
            .all();
    assert.deepEqual(commands(), []);
    assert.deepEqual(receipts(), []);
    const nss = join(run, "nss");
    mkdirSync(nss);
    mkdirSync(join(run, "browser-tmp"));
    execFileSync("certutil", ["-N", "--empty-password", "-d", `sql:${nss}`]);
    execFileSync("certutil", [
        "-A",
        "-d",
        `sql:${nss}`,
        "-n",
        "Isolated installed ArtGod fixture",
        "-t",
        "C,,",
        "-i",
        status.rootCertificate,
    ]);
    context = await chromium.launchPersistentContext(join(run, "profile"), {
        headless: true,
        executablePath: browserWrapper(
            run,
            chromium.executablePath(),
            nss,
            "chromium",
        ),
        chromiumSandbox: true,
        ignoreHTTPSErrors: false,
        viewport: { width: 1100, height: 850 },
        env: {
            ...process.env,
            TMPDIR: browserTmp,
            XDG_CACHE_HOME: join(run, "browser-cache"),
        },
    });
    evidence.browser = context.browser().version();
    context.setDefaultTimeout(15_000);
    const page = await context.newPage();
    await page.goto(status.origin, { waitUntil: "networkidle" });
    assert.equal(page.url(), status.origin + contract.browser.connectPath);
    check(
        "Built Userland hydrates over trusted HTTPS without certificate bypass",
        await page.evaluate(
            () =>
                window.isSecureContext &&
                document.documentElement.dataset.artgodHydrated === "1",
        ),
    );
    const anonymous = await mutate(page, newOperationId());
    assert.equal(
        anonymous.status,
        401,
        `Anonymous mutation response: ${JSON.stringify(anonymous.body)}`,
    );
    check("Anonymous browser cannot mutate SQLite", receipts().length === 0);
    // Test the rendered paths as they actually traverse the HTTPS gateway.
    const healthPaths = [
        RUNTIME_API_ROUTES.Health,
        "/%68ealth/runtime",
        "/health/runtim%65",
    ];
    async function checkHealthAccess(expected) {
        for (const path of healthPaths) {
            const result = await browserFetch(page, path);
            assert.equal(result.status, expected, path);
            assert.equal(result.body?.readinessNonce, undefined);
        }
    }
    await checkHealthAccess(401);
    check("Runtime health requires a browser session on every path spelling");
    await checkPairingProfiles(page, status);
    if (process.argv.includes("--firefox"))
        await verifyFirefoxPairing(page, status, nss);
    const readOnlyId = await admit(page, status, [contract.scopes.biddingRead]);
    await checkSessionLifetime(page, status, contract.lifetimes);
    await checkHealthAccess(403);
    check(
        "Runtime health requires inspection permission even on encoded paths",
    );
    const disconnect = page.getByRole("button", {
        name: "disconnect",
        exact: true,
    });
    const workspace = page.getByRole("link", { name: "open workspace" });
    await disconnect.waitFor();
    check(
        "Bidding-only admission shows its grant and how to reconnect without offering workspace entry",
        (await page
            .getByText(contract.scopeLabels[contract.scopes.biddingRead], {
                exact: true,
            })
            .isVisible()) && (await workspace.count()) === 0,
    );
    await page.goto(status.origin, { waitUntil: "networkidle" });
    await disconnect.waitFor();
    check(
        "Direct workspace navigation keeps the restricted session on connection controls",
        (await workspace.count()) === 0,
    );
    check(
        "Scope-limited session reads a bidding job",
        (await browserFetch(page, tokenJobPath)).status === 200,
    );
    const denied = await mutate(page, newOperationId());
    check(
        "Scope-limited session receives a definitive rejection without a write",
        denied.status === 403 &&
            denied.outcome === contract.operationOutcomes.rejected &&
            receipts().length === 0,
    );
    check(
        "A session without collection management cannot purge a collection",
        (await mutate(page, newOperationId(), confirmation, purge)).status ===
            403 && hasPrepared(),
    );
    const recoveryHeaders = {
        [contract.headers.operationRecovery]: contract.operationRecovery.lookup,
    };
    const capability = await browserFetch(page, API_CSRF_ROUTE_PATH, {
        headers: recoveryHeaders,
    });
    check(
        "Authenticated CSRF exchange confirms receipt lookup through the gateway",
        capability.status === 200 &&
            capability.recovery === contract.operationRecovery.lookup,
    );
    check(
        "Browser access to the reserved internal namespace stays forbidden",
        (await browserFetch(page, "/v1/internal/bidding-policy")).status ===
            403,
    );
    await command("revoke", { sessionId: readOnlyId });
    const catalogId = await admit(page, status, [contract.scopes.catalogRead]);
    const browsing = await context.newPage();
    try {
        const collection = `${status.origin}/ethereum/${fixture.collectionSlug}`;
        const owner = "0x" + "2".repeat(40);
        const visits = [
            [
                collection,
                `.breadcrumbs-current:text-is("${fixture.collectionSlug}")`,
            ],
            [`${collection}/1`, `iframe[src="${TOKEN_MEDIA_FRAME.path}"]`],
            [
                `${collection}/holders/${owner}`,
                `.breadcrumbs-current:text-is("${owner}")`,
            ],
        ];
        for (const [index, [url, selector]] of visits.entries()) {
            await browsing.goto(url, { waitUntil: "networkidle" });
            await browsing.locator(selector).first().waitFor({ timeout: 5000 });
            await browsing.screenshot({
                path: join(run, `catalog-${index}.png`),
            });
            check(
                `View collections alone can browse ${new URL(url).pathname}`,
                (await browserFetch(browsing, tokenJobPath)).status === 403,
            );
        }
    } finally {
        await browsing.close();
        await command("revoke", { sessionId: catalogId });
    }
    const sessionId = await admit(page, status, [
        contract.scopes.biddingRead,
        contract.scopes.biddingConfigure,
        contract.scopes.catalogRead,
        contract.scopes.catalogConfigure,
        contract.scopes.runtimeInspect,
    ]);
    await workspace.click();
    await checkHealthAccess(200);
    check(
        "Authorized runtime inspection works without exposing the readiness nonce",
    );
    const encodedMutation = {
        ...fixture.mutation,
        path: fixture.mutation.path.replace("/api/", "/ap%69/"),
    };
    const missingId = await browserFetch(page, encodedMutation.path, {
        method: encodedMutation.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(fixture.mutation.body),
    });
    const missingCsrf = await browserFetch(page, encodedMutation.path, {
        method: encodedMutation.method,
        headers: {
            "content-type": "application/json",
            [contract.headers.operationId]: newOperationId(),
        },
        body: JSON.stringify(fixture.mutation.body),
    });
    check(
        "Encoded API routes enforce operation identity, CSRF and definitive rejection",
        missingId.status === 400 &&
            missingCsrf.status === 403 &&
            missingCsrf.outcome === contract.operationOutcomes.rejected &&
            receipts().length === 0,
    );
    await page
        .getByRole("link", { name: fixture.collectionSlug, exact: true })
        .waitFor();
    check(
        "The approved tab opens the collection list at the workspace address",
        page.url() === status.origin + "/",
    );

    const cachedDocument = await context.newPage();
    const cachedResponse = await cachedDocument.goto(
        `${status.origin}${fixture.cachedSvg.publicPath}`,
        { waitUntil: "networkidle" },
    );
    check(
        "Installed gateway preserves original SVG bytes and passive sandbox headers",
        cachedResponse.status() === 200 &&
            createHash("sha256")
                .update(await cachedResponse.body())
                .digest("hex") === fixture.cachedSvg.sha256 &&
            /^image\/svg\+xml/.test(
                cachedResponse.headers()["content-type"] ?? "",
            ) &&
            /(?:^|;)\s*sandbox\s*(?:;|$)/.test(
                cachedResponse.headers()["content-security-policy"] ?? "",
            ) &&
            cachedResponse.headers()["x-content-type-options"] === "nosniff",
    );
    check(
        "Admitted-profile SVG navigation cannot execute script or commit its valid command",
        (await cachedDocument
            .locator("svg")
            .getAttribute(fixture.cachedSvg.markerAttribute)) === null &&
            receipts().length === 0,
    );
    await cachedDocument.close();
    await page.evaluate((source) => {
        const image = document.createElement("img");
        image.id = "installed-cached-svg";
        image.src = source;
        document.body.append(image);
    }, fixture.cachedSvg.publicPath);
    await page.waitForFunction(() => {
        const image = document.querySelector("#installed-cached-svg");
        return (
            image?.complete &&
            image.naturalWidth === 32 &&
            image.naturalHeight === 32
        );
    });
    check("Admitted profile still renders the original cached SVG as an image");
    await page
        .locator("#installed-cached-svg")
        .screenshot({ path: join(run, "cached-original-svg.png") });
    // The opaque renderer has no session. Exercise the compiled page's real
    // handoff under the gateway's cookie, fetch metadata and CSP checks.
    const tokenPage = await context.newPage();
    try {
        const cacheRequests = [];
        tokenPage.on("response", (response) => {
            if (response.url() === status.origin + fixture.cachedSvg.publicPath)
                cacheRequests.push(response.status());
        });
        await tokenPage.goto(
            `${status.origin}/ethereum/${fixture.collectionSlug}/1`,
            {
                waitUntil: "networkidle",
            },
        );
        const renderer = tokenPage.frameLocator(
            `iframe[src="${TOKEN_MEDIA_FRAME.path}"]`,
        );
        const image = renderer.getByRole("img");
        await image.waitFor({ state: "visible" });
        await tokenPage.screenshot({ path: join(run, "token-detail.png") });
        assert.deepEqual(
            await image.evaluate((element) => ({
                opaque: self.origin === "null",
                passiveBlob: element.src.startsWith("blob:"),
                width: element.naturalWidth,
                height: element.naturalHeight,
            })),
            { opaque: true, passiveBlob: true, width: 32, height: 32 },
        );
        assert.deepEqual(cacheRequests, [200]);
        check(
            "Installed token detail hands one authenticated image read to the opaque renderer",
            receipts().length === 0,
        );
    } finally {
        await tokenPage.close();
    }
    const absent = await mutate(
        page,
        newOperationId(),
        undefined,
        encodedMutation,
        contract.operationRecovery.lookup,
    );
    check(
        "Encoded receipt lookup cannot issue a fresh command",
        absent.status >= 400 &&
            absent.outcome === contract.operationOutcomes.unknown &&
            receipts().length === 0,
    );
    const expired = await mutate(
        page,
        newOperationId(Date.now() - OPERATION_REPLAY_MS - 1000),
    );
    check(
        "An expired submission cannot create a fresh command",
        expired.status === 404 &&
            expired.outcome === contract.operationOutcomes.expired &&
            receipts().length === 0 &&
            commands().length === 0,
    );
    const invalidLookup = await mutate(
        page,
        newOperationId(),
        undefined,
        encodedMutation,
        "invalid",
    );
    check(
        "An invalid recovery mode fails before execution",
        invalidLookup.status === 400 && receipts().length === 0,
    );
    const oversized = await mutate(page, newOperationId(), {
        ...fixture.mutation.body,
        padding: "x".repeat(contract.limits.requestBodyBytes),
    });
    check(
        "A gateway body refusal is definitive before Backend receives the command",
        oversized.status === 413 &&
            oversized.outcome === contract.operationOutcomes.rejected &&
            receipts().length === 0,
    );
    const invalid = await mutate(page, newOperationId(), {
        ...fixture.mutation.body,
        quantity: 0,
    });
    check(
        "Backend certifies a first-attempt validation rejection",
        invalid.status === 400 &&
            invalid.outcome === contract.operationOutcomes.rejected &&
            receipts().length === 0,
    );
    const operationId = newOperationId();
    const first = await mutate(page, operationId);
    check(
        "Authorized browser mutation commits desired state and durable command",
        first.status >= 200 &&
            first.status < 300 &&
            first.outcome === contract.operationOutcomes.committed &&
            receipts().length === 1,
    );
    const initialReceipt = receipts()[0];
    const recovered = await mutate(
        page,
        operationId,
        undefined,
        undefined,
        contract.operationRecovery.lookup,
    );
    check(
        "A receipt-only lookup returns the committed result without repeating its effect",
        recovered.status === first.status &&
            recovered.outcome === contract.operationOutcomes.committed &&
            JSON.stringify(recovered.body) === JSON.stringify(first.body) &&
            JSON.stringify(receipts()) === JSON.stringify([initialReceipt]),
    );
    const retry = await mutate(page, operationId);
    check(
        "Retry of a committed operation returns the same result without another command or revision",
        retry.status === first.status &&
            JSON.stringify(retry.body) === JSON.stringify(first.body) &&
            JSON.stringify(receipts()) === JSON.stringify([initialReceipt]),
    );
    const changed = await mutate(page, operationId, {
        ...fixture.mutation.body,
        ceilingEth: "0.003",
    });
    check(
        "Reusing an operation ID with different input is rejected",
        changed.status === 409 && receipts().length === 1,
    );
    check(
        "Retries leave a single command for the saved job revision",
        commands().length === 1 &&
            commands()[0].job_id === first.body.job.jobId &&
            commands()[0].requested_revision === first.body.job.revision &&
            first.body.job.revision === 1,
    );
    // Exercise the public wire route with no domain worker running. The publisher
    // must receive a real broker acknowledgment before completing this outbox row.
    const catalogMutation = {
        method: "POST",
        path: "/api/ethereum/blockspace/backfill",
    };
    const catalogInput = {
        collectionRef: BLOCKSPACE_CONTEXT_ANY,
        fromBlock: 1,
        toBlock: 1,
    };
    const catalogOperationId = newOperationId();
    const catalogRows = () =>
        database
            .prepare(
                "SELECT o.command_id,o.payload_json,o.state,a.result_json FROM backend_command_outbox o JOIN runtime_accepted_operations a ON a.operation_id=o.accepted_operation_id WHERE a.client_operation_id=? ORDER BY o.enqueue_sequence",
            )
            .all(catalogOperationId);
    const catalogReply = await mutate(
        page,
        catalogOperationId,
        catalogInput,
        catalogMutation,
    );
    assert.equal(
        catalogReply.status,
        200,
        `Catalog mutation response: ${JSON.stringify(catalogReply.body)}`,
    );
    const publishDeadline = Date.now() + 20_000;
    while (
        catalogRows()[0]?.state !== "completed" &&
        Date.now() < publishDeadline
    )
        await delay(50);
    const publishedRows = catalogRows();
    check(
        "Accepted catalog command is published through authenticated NATS before outbox completion",
        publishedRows.length === 1 &&
            publishedRows[0].state === "completed" &&
            typeof JSON.parse(publishedRows[0].payload_json).jobId === "string",
    );
    const catalogRetry = await mutate(
        page,
        catalogOperationId,
        catalogInput,
        catalogMutation,
    );
    check(
        "Catalog retry preserves the accepted result and sole durable command",
        catalogRetry.status === catalogReply.status &&
            JSON.stringify(catalogRetry.body) ===
                JSON.stringify(catalogReply.body) &&
            JSON.stringify(catalogRows()) === JSON.stringify(publishedRows),
    );
    await page.goto(`${status.origin}/ethereum`, { waitUntil: "networkidle" });
    await page
        .getByRole("link", { name: fixture.collectionSlug, exact: true })
        .waitFor({ state: "visible" });
    await page.screenshot({ path: join(run, "connected.png"), fullPage: true });
    const preparedLink = page.getByRole("link", {
        name: prepared.slug,
        exact: true,
    });
    const purgeButton = { name: "purge", exact: true };
    await page
        .getByRole("row")
        .filter({ has: preparedLink })
        .getByRole("button", purgeButton)
        .click();
    const dialog = page.getByRole("dialog", { name: "purge collection" });
    const submit = dialog.getByRole("button", purgeButton);
    const input = dialog.getByLabel("type purge");
    await input.fill("wrong");
    check(
        "Purge identifies the selected collection and requires explicit confirmation",
        (await dialog.getByText(prepared.slug, { exact: true }).isVisible()) &&
            (await submit.isDisabled()) &&
            hasPrepared(),
    );
    await page.screenshot({ path: join(run, "purge-confirmation.png") });
    await input.fill(confirmation.confirmation);
    await page.screenshot({ path: join(run, "purge-ready.png") });
    const [removed] = await Promise.all([
        page.waitForResponse(
            (response) =>
                response.request().method() === purge.method &&
                response.url() === status.origin + purge.path,
        ),
        submit.click(),
    ]);
    assert.equal(removed.status(), 200, await removed.text());
    await dialog.waitFor({ state: "hidden" });
    await preparedLink.waitFor({ state: "hidden" });
    await page.reload({ waitUntil: "networkidle" });
    await page
        .getByRole("link", { name: fixture.collectionSlug, exact: true })
        .waitFor();
    check(
        "Confirmed purge removes only the selected collection and survives reload",
        !hasPrepared() && (await preparedLink.count()) === 0,
    );
    await page.screenshot({ path: join(run, "purged.png"), fullPage: true });
    const purgeId = await removed
        .request()
        .headerValue(contract.headers.operationId);
    assert.ok(purgeId);
    const purgeReplay = await mutate(page, purgeId, confirmation, purge);
    const cleanup = () =>
        database
            .prepare(
                "SELECT o.state FROM backend_command_outbox o JOIN runtime_accepted_operations a ON a.operation_id=o.accepted_operation_id WHERE a.client_operation_id=?",
            )
            .all(purgeId);
    const cleanupDeadline = Date.now() + 10_000;
    while (cleanup()[0]?.state !== "completed" && Date.now() < cleanupDeadline)
        await delay(50);
    check(
        "A retry after deletion returns the saved result and completes only one media cleanup",
        purgeReplay.status === 200 &&
            purgeReplay.outcome === contract.operationOutcomes.committed &&
            JSON.stringify(purgeReplay.body) ===
                JSON.stringify(await removed.json()) &&
            cleanup().length === 1 &&
            cleanup()[0].state === "completed",
    );

    hostile = http.createServer((_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end("<!doctype html><title>Hostile fixture</title>");
    });
    await new Promise((resolve) => hostile.listen(0, "127.0.0.1", resolve));
    const attack = await context.newPage();
    await attack.goto(`http://127.0.0.1:${hostile.address().port}`);
    const beforeHostile = await browserFetch(page, tokenJobPath);
    assert.equal(beforeHostile.status, 200);
    await attack.evaluate(
        async ({ origin, path, body }) => {
            try {
                await fetch(origin + path, {
                    method: "PUT",
                    credentials: "include",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body),
                });
            } catch {
                /* Browser or gateway rejection is expected. */
            }
        },
        {
            origin: status.origin,
            path: fixture.mutation.path,
            body: { ...fixture.mutation.body, ceilingEth: "0.004" },
        },
    );
    const afterHostile = await browserFetch(page, tokenJobPath);
    assert.equal(afterHostile.status, 200);
    check(
        "Hostile browser origin cannot change the accepted database state",
        receipts().length === 1 &&
            JSON.stringify(afterHostile.body) ===
                JSON.stringify(beforeHostile.body),
    );
    const anonymousStatus = await new Promise((resolve, reject) => {
        const request = https.get(
            `${status.origin}${tokenJobPath}`,
            fixtureGatewayOptions(status),
            (response) => {
                response.resume();
                resolve(response.statusCode);
            },
        );
        request.setTimeout(5000, () =>
            request.destroy(new Error("Unauthenticated client timed out")),
        );
        request.on("error", reject);
    });
    check(
        "Local HTTPS client without credentials cannot read bidding jobs",
        anonymousStatus === 401,
    );
    await command("revoke", { sessionId });
    const expiredLookup = await mutate(
        page,
        operationId,
        undefined,
        undefined,
        contract.operationRecovery.lookup,
    );
    check(
        "Revocation also denies reading a prior command receipt",
        expiredLookup.status === 401 &&
            !expiredLookup.body?.job &&
            receipts().length === 1,
    );
    check(
        "Native revocation denies subsequent browser mutation without deleting accepted work",
        (await mutate(page, newOperationId())).status === 401 &&
            receipts().length === 1,
    );
    await admit(page, status, [
        contract.scopes.biddingRead,
        contract.scopes.biddingConfigure,
    ]);
    const priorEpoch = status.epoch;
    const customSession = { absoluteSeconds: 2 * 86_400, idleSeconds: 90 * 60 };
    status = await command("restart", customSession);
    check(
        "Restart changes runtime epoch while retaining synthetic database",
        status.epoch !== priorEpoch && receipts().length === 1,
    );
    checkBackendTempEnvironment(status, "Restarted");
    check(
        "Previous epoch browser cookies cannot authorize new work",
        (await mutate(page, newOperationId())).status === 401 &&
            receipts().length === 1,
    );
    await admit(page, status, [
        contract.scopes.biddingRead,
        contract.scopes.biddingConfigure,
        contract.scopes.catalogConfigure,
    ]);
    await checkSessionLifetime(page, status, customSession);
    const afterRestart = await mutate(
        page,
        operationId,
        undefined,
        undefined,
        contract.operationRecovery.lookup,
    );
    check(
        "Re-admission recovers the same committed operation across runtime restart",
        afterRestart.status === first.status &&
            JSON.stringify(afterRestart.body) === JSON.stringify(first.body) &&
            receipts().length === 1,
    );
    const catalogRestart = await mutate(
        page,
        catalogOperationId,
        catalogInput,
        catalogMutation,
    );
    check(
        "Catalog receipt and command identity survive restart and re-admission",
        catalogRestart.status === catalogReply.status &&
            JSON.stringify(catalogRestart.body) ===
                JSON.stringify(catalogReply.body) &&
            JSON.stringify(catalogRows()) === JSON.stringify(publishedRows),
    );
    // Token commands validate a canonical token and return the public job view.
    // Ensure neither the async call boundary nor a retry can outlive its receipt.
    const tokenCommand = {
        method: "PUT",
        path: tokenJobPath,
    };
    const tokenBody = {
        status: fixture.mutation.body.status,
        floorEth: fixture.mutation.body.floorEth,
        ceilingEth: fixture.mutation.body.ceilingEth,
        deltaEth: fixture.mutation.body.deltaEth,
    };
    for (const [method, input] of [
        ["PUT", tokenBody],
        ["DELETE", {}],
    ]) {
        const tokenOperationId = newOperationId();
        const command = { ...tokenCommand, method };
        const saved = await mutate(page, tokenOperationId, input, command);
        const committed = receipts();
        const pending = commands();
        const replay = await mutate(
            page,
            tokenOperationId,
            input,
            command,
            contract.operationRecovery.lookup,
        );
        check(
            `Token job ${method} returns its final public result and replays exactly one committed operation`,
            saved.status === 200 &&
                saved.outcome === contract.operationOutcomes.committed &&
                saved.body?.tokenId === "1" &&
                saved.body?.job?.jobId &&
                replay.status === saved.status &&
                replay.outcome === contract.operationOutcomes.committed &&
                JSON.stringify(replay.body) === JSON.stringify(saved.body) &&
                committed.some(
                    (row) => row.client_operation_id === tokenOperationId,
                ) &&
                JSON.stringify(receipts()) === JSON.stringify(committed) &&
                JSON.stringify(commands()) === JSON.stringify(pending),
        );
    }
    evidence.biddingCommands = await verifyInstalledBiddingCommands({
        database: fixture.database,
        epoch: status.epoch,
        streamPrefix: config.streamPrefix,
        bootstrap: await command("biddingBootstrap"),
        save: (jobStatus) =>
            mutate(
                page,
                newOperationId(),
                { ...tokenBody, status: jobStatus },
                tokenCommand,
            ),
        read: () => browserFetch(page, tokenJobPath),
        purge: async () => {
            assert.ok(
                commands().some(
                    (row) => row.status === TRADING_JOB_COMMAND_STATUS.Pending,
                ),
            );
            const purgeLive = await mutate(
                page,
                newOperationId(),
                confirmation,
                {
                    ...purge,
                    path: `/api/ethereum/${fixture.collectionSlug}`,
                },
            );
            check(
                "Confirmed purge also removes a live collection with a pending bidding command",
                purgeLive.status === 200 &&
                    purgeLive.body.collection.slug === fixture.collectionSlug &&
                    commands().length === 0 &&
                    !database
                        .prepare(
                            "SELECT 1 FROM collections WHERE collection_id=?",
                        )
                        .get(fixture.collectionId),
            );
        },
        commands,
        check,
    });
    status = await command("restart");
    checkBackendTempEnvironment(status, "After bidding");
    const session = await browserFetch(page, contract.routes.session);
    check(
        "The restarted gateway responds to the browser and denies the old session before shutdown",
        session.status === 200 &&
            session.body?.authenticated === false &&
            session.body.epoch === status.epoch,
    );
    const children = [
        ...status.children,
        { role: "actual-nats-broker", pid: status.brokerPid },
    ];
    assert.ok(
        Number.isInteger(status.brokerPid),
        "Native fixture reports the actual broker PID",
    );
    child.kill("SIGKILL");
    const deadline = Date.now() + 12000;
    function alive(pid) {
        try {
            process.kill(pid, 0);
            return true;
        } catch {
            return false;
        }
    }
    while (children.some((item) => alive(item.pid)) && Date.now() < deadline)
        await delay(50);
    check(
        "Hard native owner death contains managed backend and broker guard processes",
        children.every((item) => !alive(item.pid)),
    );
    let gatewayClosed = false;
    try {
        await browserFetch(page, contract.routes.session);
    } catch {
        gatewayClosed = true;
    }
    check("Hard native owner death closes browser authority", gatewayClosed);
    evidence.passed = true;
} catch (error) {
    evidence.passed = false;
    // Keep browser and native diagnostics out of persisted evidence.
    evidence.failure = checks.length
        ? `Gate failed after ${checks.at(-1)}`
        : "Fixture startup failed";
    throw error;
} finally {
    await context?.close();
    hostile?.closeAllConnections();
    if (hostile) await new Promise((resolve) => hostile.close(resolve));
    database?.close();
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
        await delay(300);
        if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGTERM");
    }
    const sources = [
        "scripts/security/verify-installed-runtime.mjs",
        "scripts/security/installed-fixture.mjs",
        "scripts/security/isolated-linux-browser.mjs",
        "scripts/build/runtime-authority-fixture.mjs",
        "scripts/build/cargo-projects.mjs",
        "scripts/build/native-runtime-dependencies.mjs",
        "backend/scripts/prepare-installed-runtime-fixture.ts",
        "backend/scripts/verify-installed-bidding-commands.ts",
        "backend/src/infra/trading/sqlite-bidding-jobs-repository.ts",
        "trading/src/adapters/jobs/nats-bidding-job-command-signal-listener.ts",
        "trading/src/adapters/jobs/sqlite-bidding-job-command-repository.ts",
        "trading/src/adapters/jobs/sqlite-bidding-job-runtime-state.ts",
        "trading/src/adapters/jobs/sqlite-bidding-job-source.ts",
        "trading/src/application/use-cases/bidding/bidding-job-command-reconciler.ts",
        "trading/src/application/use-cases/bidding/bidder.ts",
        "src-tauri/crates/artgod-runtime-authority/examples/installed_fixture.rs",
        "shared/security/runtime-contract.json",
        "shared/security/runtime-bootstrap.ts",
        "backend/src/http-app.ts",
        "backend/src/http/common/runtime-security.ts",
        "backend/src/application/security/installed-command-executor.ts",
        "backend/src/application/security/command-targets.ts",
        "backend/src/application/use-cases/collections/purge-collection.ts",
        "backend/src/infra/collections/sqlite-collection-purge-repository.ts",
        "backend/src/infra/media/sqlite-token-image-cache-maintenance.ts",
        "backend/src/http/common/token-image-cache-static.ts",
        "backend/src/http/common/static-file.ts",
        "backend/src/http/common/userland-content-security.ts",
        "shared/media/token-media-frame.ts",
        "frontend/src/lib/components/TokenMediaFrame.svelte",
        "frontend/src/lib/token-media.ts",
        "indexer/src/infra/media/sharp-token-image-cache.ts",
        "shared/media/token-image-cache-source.ts",
        "backend/src/application/security/authorized-application.ts",
        "shared/security/application-authority.ts",
        "backend/src/infra/security/sqlite-accepted-operation.ts",
        "backend/src/infra/queue/sqlite-backend-command-outbox.ts",
        "backend/src/infra/queue/backend-command-publisher.ts",
        "database/migrations/076_backend_command_outbox.sql",
        "database/migrations/087_retire_bidding_authorization.sql",
        "database/migrations/088_trading_command_retry.sql",
        "database/migrations/089_backend_delivery_retention.sql",
        "frontend/src/routes/connect/+page.svelte",
        "frontend/src/lib/session/browser-session-context.ts",
        "frontend/src/lib/catalog-bidding.ts",
        "frontend/src/routes/[chain_ref]/[collection_ref]/+page.ts",
        "frontend/src/routes/[chain_ref]/[collection_ref]/[token_ref]/+page.ts",
        "frontend/src/routes/[chain_ref]/[collection_ref]/holders/[owner_ref]/+page.ts",
        "frontend/src/lib/session/browser-session-http.ts",
        "frontend/src/lib/backend-api.ts",
        "frontend/src/lib/session/browser-operation-recovery.ts",
        "frontend/src/lib/session/browser-session-controller.ts",
        "frontend/src/lib/session/BrowserConnection.svelte",
        "frontend/src/lib/session/BrowserSessionBoundary.svelte",
        "frontend/src/lib/runtime/frontend-target.ts",
        "frontend/src/lib/components/CollectionsPageView.svelte",
        "frontend/src/routes/+layout.svelte",
        "src-tauri/crates/artgod-runtime-authority/Cargo.toml",
        "src-tauri/crates/artgod-runtime-authority/Cargo.lock",
        "shared/security/nats-role-permissions.json",
        ...readdirSync(
            join(root, "src-tauri/crates/artgod-runtime-authority/src"),
        )
            .filter((file) => file.endsWith(".rs"))
            .map(
                (file) =>
                    `src-tauri/crates/artgod-runtime-authority/src/${file}`,
            ),
    ];
    evidence.sources = Object.fromEntries(
        sources.map((file) => [
            file,
            createHash("sha256")
                .update(readFileSync(join(root, file)))
                .digest("hex"),
        ]),
    );
    evidence.nativeFixtureBinarySha256 = createHash("sha256")
        .update(readFileSync(executable))
        .digest("hex");
    const userland = join(root, "frontend/dist-userland");
    const userlandHash = createHash("sha256");
    for (const file of readdirSync(userland, {
        recursive: true,
        withFileTypes: true,
    })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(userland, join(entry.parentPath, entry.name)))
        .sort()) {
        userlandHash
            .update(file)
            .update("\0")
            .update(readFileSync(join(userland, file)))
            .update("\0");
    }
    evidence.userlandArtifactTreeSha256 = userlandHash.digest("hex");
    evidence.runtimeArtifacts = Object.fromEntries(
        ["backend/dist-desktop", "indexer/dist-desktop"].flatMap((directory) =>
            readdirSync(join(root, directory), {
                recursive: true,
                withFileTypes: true,
            })
                .filter(
                    (entry) => entry.isFile() && entry.name.endsWith(".mjs"),
                )
                .map((entry) => {
                    const file = join(entry.parentPath, entry.name);
                    return [
                        relative(root, file),
                        createHash("sha256")
                            .update(readFileSync(file))
                            .digest("hex"),
                    ];
                }),
        ),
    );
    writeFileSync(
        join(run, "evidence.json"),
        JSON.stringify(evidence, null, 2) + "\n",
    );
    writeFileSync(join(run, "native-diagnostics.log"), diagnostics.join(""));
    console.log(`Evidence: ${relative(root, join(run, "evidence.json"))}`);
}
