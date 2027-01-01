// Production identity/enrollment exercised in isolated Linux browser stores.
// Run from workspace root: yarn node src-tauri/crates/artgod-runtime-identity/tests/browser-trust.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { browserTmp, browserWrapper, withFirefoxTab } from "../../../../scripts/security/isolated-linux-browser.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync } from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import https from "node:https";
import { createHash } from "node:crypto";

const source = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(source, "../../../..");
const require = createRequire(join(workspace, "frontend/package.json"));
const { chromium } = require("playwright");
if (process.platform !== "linux") throw new Error("This harness requires Linux, certutil, bubblewrap and Firefox.");
process.umask(0o077);
const base = join(workspace, "tmp/runtime-identity");
mkdirSync(base, { recursive: true });
const run = mkdtempSync(join(base, "browser-"));
const fixture = join(run, "fixture");
const manifest = join(workspace, "src-tauri/crates/artgod-runtime-identity/Cargo.toml");
const data = JSON.parse(execFileSync("cargo", ["run", "--offline", "--locked", "--quiet", "--manifest-path", manifest, "--target-dir", join(base, "target"), "--example", "browser_fixture", "--", fixture], { encoding: "utf8" }));
const evidence = { date: new Date().toISOString(), platform: process.platform, architecture: process.arch,
    hostname: data.hostname, bundledCertutil: !!process.env.ARTGOD_TEST_APPIMAGE_USR,
    productionIdentity: true, productionNssEnrollment: true, hostTrustModified: false, personalProfilesUsed: false,
    ignoreHTTPSErrors: false, browsers: {}, assertions: [],
    limitations: ["No macOS, installer, wallet extension or browser session authorization tested."] };
evidence.sources = Object.fromEntries(["Cargo.toml", "Cargo.lock", "src/certificates.rs", "src/storage.rs", "src/trust.rs", "examples/browser_fixture.rs", "tests/support/mod.rs", "tests/browser-trust.mjs"]
    .map(name => [name, createHash("sha256").update(readFileSync(join(source, "..", name))).digest("hex")]));
evidence.sources["scripts/security/isolated-linux-browser.mjs"] = createHash("sha256").update(readFileSync(join(workspace, "scripts/security/isolated-linux-browser.mjs"))).digest("hex");
const cleanup = [];
const check = (name, value = true) => { assert.ok(value, name); evidence.assertions.push(name); console.log(`PASS ${name}`); };
mkdirSync(join(run, "browser-tmp"));
async function server(label) {
    const service = https.createServer({ cert: readFileSync(join(fixture, `${label}.pem`)), key: readFileSync(join(fixture, `${label}-key.pem`)) }, (_, res) => {
        res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><title>ArtGod certificate fixture</title><p>Trusted certificate fixture</p>");
    });
    await new Promise(resolve => service.listen(0, label === "ip6" ? "::1" : "127.0.0.1", resolve));
    cleanup.push(() => new Promise(resolve => service.close(resolve)));
    return service.address().port;
}
async function chromiumRun(nss, control) {
    const context = await chromium.launchPersistentContext(join(run, `chromium-profile-${control}`), {
        executablePath: browserWrapper(run, chromium.executablePath(), nss, `chromium-${control}`), chromiumSandbox: true,
        headless: true, ignoreHTTPSErrors: false, env: { ...process.env, TMPDIR: browserTmp, XDG_CACHE_HOME: join(run, "cache") },
    });
    evidence.browsers.chromium = context.browser().version();
    try {
        const page = await context.newPage();
        for (const [label, host] of targets) {
            let error;
            try { await page.goto(`https://${host}:${ports[label]}`, { timeout: 15000, waitUntil: "domcontentloaded" }); }
            catch (caught) { error = caught; }
            if (control || label === "server") {
                check(`Chromium ${control ? "unconstrained control" : "production constrained"}: ${label} accepted`, !error);
                check(`Chromium ${label}: secure context`, await page.evaluate(() => window.isSecureContext));
            } else check(`Chromium production constrained: ${label} rejected by certificate validation`, error?.message.includes("ERR_CERT_"));
        }
    } finally { await context.close(); }
}

async function firefoxRun(profile, control) {
    await withFirefoxTab({ run, profile, nss: data.chromiumNss, label: `firefox-${control}` }, async (request, context, version) => {
        evidence.browsers.firefox = version;
        for (const [label, host] of targets) {
            let error;
            try { await request("browsingContext.navigate", { context, url: `https://${host}:${ports[label]}`, wait: "complete" }); }
            catch (caught) { error = caught; }
            if (control || label === "server") {
                check(`Firefox ${control ? "unconstrained control" : "production constrained"}: ${label} accepted`, !error);
                const result = await request("script.evaluate", { expression: "window.isSecureContext && document.title === 'ArtGod certificate fixture'", target: { context }, awaitPromise: false });
                check(`Firefox ${label}: secure context and expected document`, result.result?.value === true);
            } else {
                const result = await request("script.evaluate", { expression: "document.documentURI", target: { context }, awaitPromise: false });
                const diagnostic = { error: String(error), document: result.result?.value };
                evidence.firefoxRejections ??= {}; evidence.firefoxRejections[label] = diagnostic;
                check(`Firefox production constrained: ${label} rejected by name constraints`, (error?.message ?? "").includes("SEC_ERROR_CERT_NOT_IN_NAME_SPACE") && diagnostic.document?.startsWith("about:certerror?"));
            }
        }
    });
}

const targets = [["server", data.hostname], ["other", "unrelated.localhost"], ["subdomain", `child.${data.hostname}`], ["ip", "127.0.0.1"], ["ip6", "[::1]"]];
const ports = {};
try {
    for (const [label] of targets) ports[label] = await server(label);
    await chromiumRun(data.chromiumNss, false);
    await chromiumRun(data.controlNss, true);
    await firefoxRun(data.firefoxProfile, false);
    const profile = join(run, "firefox-control"); cpSync(data.controlNss, profile, { recursive: true });
    await firefoxRun(profile, true);
    evidence.passed = true;
} catch (error) { evidence.passed = false; evidence.error = String(error); throw error; }
finally {
    for (const close of cleanup.reverse()) await close();
    writeFileSync(join(run, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
    console.log(`Evidence: ${relative(workspace, join(run, "evidence.json"))}`);
}
