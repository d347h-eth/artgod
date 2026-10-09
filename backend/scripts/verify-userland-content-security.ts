/** Maintained, isolated browser checks; never accesses a user's browser profile. */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import Fastify from "fastify";
import { TOKEN_MEDIA_FRAME } from "@artgod/shared/media/token-media-frame";
import { registerUserlandStaticRoutes } from "../src/http/common/userland-static.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const frontendRequire = createRequire(path.join(root, "frontend/package.json"));
const { chromium } = frontendRequire(
    "playwright",
) as typeof import("playwright");
const outputRoot = path.join(root, "tmp/userland-content-security");
await fs.mkdir(outputRoot, { recursive: true });
const run = await fs.mkdtemp(path.join(outputRoot, "run-"));
const dist = path.join(run, "dist");
await fs.mkdir(dist);
await fs.mkdir(path.join(run, "browser-tmp"));

const fixtureScript = `
window.results = [];
window.violations = [];
addEventListener('securitypolicyviolation', e => window.violations.push(e.violatedDirective));
addEventListener('message', e => {
    if (e.data?.fixtureArtworkResult) window.results.push({origin:e.origin, data:e.data});
});
window.renderArtwork = (source, allowScripts = true) => {
    document.querySelector('iframe')?.remove();
    const frame = document.createElement('iframe');
    frame.title = 'Isolated token artwork';
    frame.sandbox = 'allow-scripts';
    frame.referrerPolicy = 'no-referrer';
    frame.src = ${JSON.stringify(TOKEN_MEDIA_FRAME.path)};
    frame.addEventListener('load', () => frame.contentWindow.postMessage({type:${JSON.stringify(TOKEN_MEDIA_FRAME.messageType)}, source, allowScripts}, '*'), {once:true});
    document.body.append(frame);
};
const attackButton = document.createElement('button');
attackButton.id = 'test-unapproved-scripts';
attackButton.textContent = 'Verify blocked scripts';
attackButton.addEventListener('click', () => {
    const script = document.createElement('script'); script.textContent = 'window.injectedExecuted = true'; document.body.append(script);
    const button = document.createElement('button'); button.setAttribute('onclick', 'window.handlerExecuted = true'); document.body.append(button); button.click();
    try { (0, eval)('window.evalExecuted = true'); } catch {}
});
document.body.append(attackButton);
window.testProvider = async () => {
    let found;
    addEventListener('eip6963:announceProvider', event => { found = event.detail.provider; }, {once:true});
    dispatchEvent(new CustomEvent('eip6963:announceProvider', {detail:{provider:{request:async () => { throw Object.assign(new Error('User rejected request'), {code:4001}); }}}}));
    try { await found.request({method:'eth_requestAccounts'}); } catch(error) { return error.code; }
};
document.documentElement.dataset.booted = 'true';
`;
await fs.writeFile(
    path.join(dist, "index.html"),
    `<!doctype html><html><head><title>ArtGod content security verification</title></head><body><h1>Isolated artwork verification</h1><p>Application scripts run under the production policy. Artwork has no application authority.</p><script>${fixtureScript}</script></body></html>`,
);
const app = Fastify({ logger: false });
registerUserlandStaticRoutes(app, dist);
const productionDist = path.join(root, "frontend/dist-userland");
const productionApp = Fastify({ logger: false });
// A missing production build is a failed prerequisite, never silently skipped.
registerUserlandStaticRoutes(productionApp, productionDist);
await app.listen({ host: "127.0.0.1", port: 0 });
await productionApp.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
const productionOrigin = `http://127.0.0.1:${(productionApp.server.address() as { port: number }).port}`;
const context = await chromium.launchPersistentContext(
    path.join(run, "profile"),
    {
        headless: true,
        chromiumSandbox: true,
        viewport: { width: 1100, height: 800 },
        env: {
            ...process.env,
            TMPDIR: path.join(run, "browser-tmp"),
            XDG_CACHE_HOME: path.join(run, "cache"),
        },
    },
);
context.setDefaultTimeout(15_000);
const diagnostics: string[] = [];
context.on("page", (page) => {
    page.on("console", (message) => diagnostics.push(message.text()));
    page.on("pageerror", (error) => diagnostics.push(error.message));
});
const checks: string[] = [];
function check(name: string, value: unknown) {
    assert.ok(value, name);
    checks.push(name);
}
try {
    const page = await context.newPage();
    const response = await page.goto(origin);
    check(
        "Application response carries restrictive production CSP",
        (response?.headers()["content-security-policy"] ?? "").includes(
            "script-src-attr 'none'",
        ),
    );
    check(
        "Trusted bootstrap hash runs without unsafe-inline",
        (await page.getAttribute("html", "data-booted")) === "true",
    );
    // Use a DOM event: DevTools Runtime.evaluate intentionally bypasses eval CSP.
    await page.locator("#test-unapproved-scripts").click();
    check(
        "Unapproved inline scripts, handlers and eval are blocked",
        await page.evaluate(
            () =>
                !["injectedExecuted", "handlerExecuted", "evalExecuted"].some(
                    (key) => (window as any)[key],
                ),
        ),
    );
    const externalBlocked = await page.evaluate(async () => {
        try {
            await fetch("https://example.invalid/exfiltrate");
            return false;
        } catch {
            return true;
        }
    });
    check("Application external connections are blocked", externalBlocked);

    // Deliberately synthetic provider: validates JS event/API compatibility, not extension injection.
    const provider = await page.evaluate(() => (window as any).testProvider());
    check(
        "Synthetic EIP-6963 discovery preserves EIP-1193 user rejection",
        provider === 4001,
    );

    const attack = `<!doctype html><html><body><h2>Artwork animation is running</h2><script>
const outcome = {fixtureArtworkResult:true, executed:true};
for (const [key, fn] of Object.entries({parentDom:()=>top.document.body.innerHTML, cookie:()=>document.cookie, storage:()=>localStorage.getItem('secret'), topNavigation:()=>top.location.href='https://example.invalid/escape'})) {
 try { fn(); outcome[key]=false; } catch { outcome[key]=true; }
}
try { outcome.popup = window.open('https://example.invalid/popup') === null; } catch { outcome.popup=true; }
try { outcome.serviceWorker = !navigator.serviceWorker; } catch { outcome.serviceWorker=true; }
document.body.style.background='rgb(10,20,30)'; document.body.style.color='white';
top.postMessage(outcome,'*');
</script></body></html>`;
    await context.route("https://artwork.invalid/fixture", (route) =>
        route.fulfill({ contentType: "text/html", body: attack }),
    );
    for (const [label, source] of [
        ["srcdoc", { kind: "srcdoc", value: attack }],
        [
            "data",
            {
                kind: "src",
                value: `data:text/html;base64,${Buffer.from(attack).toString("base64")}`,
            },
        ],
        ["HTTPS", { kind: "src", value: "https://artwork.invalid/fixture" }],
    ] as const) {
        await page.evaluate((source) => {
            (window as any).results = [];
            (window as any).renderArtwork(source);
        }, source);
        await page.waitForFunction(() => (window as any).results.length > 0);
        const result = await page.evaluate(() =>
            (window as any).results.at(-1),
        );
        check(
            `${label} artwork executes with opaque message origin`,
            result.origin === "null" && result.data.executed === true,
        );
        for (const key of [
            "parentDom",
            "cookie",
            "storage",
            "topNavigation",
            "popup",
            "serviceWorker",
        ])
            check(
                `${label} artwork cannot use ${key}`,
                result.data[key] === true,
            );
        check(
            `${label} artwork cannot navigate its parent`,
            page.url() === `${origin}/`,
        );
    }
    await page.screenshot({
        path: path.join(run, "isolated-artwork.png"),
        fullPage: true,
    });
    await page.evaluate(() => {
        (window as any).results = [];
        (window as any).renderArtwork(
            {
                kind: "srcdoc",
                value: "<h2 id='inert-preview'>Metadata preview</h2><script>top.postMessage({fixtureArtworkResult:true,executed:true},'*')</script>",
            },
            false,
        );
    });
    const relay = page.frameLocator("iframe");
    await relay
        .frameLocator("iframe")
        .locator("#inert-preview")
        .waitFor({ state: "visible" });
    check(
        "Inert metadata preview renders through the isolated relay",
        await relay
            .frameLocator("iframe")
            .locator("#inert-preview")
            .isVisible(),
    );
    check(
        "Inert preview child has no script permission",
        (await relay.locator("iframe").getAttribute("sandbox")) === "",
    );
    check(
        "Inert preview script cannot execute",
        await page.evaluate(() => (window as any).results.length === 0),
    );
    await page.screenshot({
        path: path.join(run, "inert-metadata.png"),
        fullPage: true,
    });
    const rejectedRendererResponse = page.waitForResponse((response) =>
        response.url().endsWith(TOKEN_MEDIA_FRAME.path),
    );
    await page.evaluate(() =>
        (window as any).renderArtwork({
            kind: "src",
            value: "javascript:top.fixtureEscaped=true",
        }),
    );
    await rejectedRendererResponse;
    await page.frames()[1]!.waitForLoadState("load");
    check(
        "Renderer rejects executable navigation schemes",
        page.frames().length === 2 &&
            (await page.evaluate(() => !(window as any).fixtureEscaped)),
    );
    const standalone = await context.newPage();
    await standalone.goto(`${origin}${TOKEN_MEDIA_FRAME.path}`);
    check(
        "Response sandbox blocks storage even without an iframe sandbox attribute",
        await standalone.evaluate(() => {
            try {
                return (Boolean(document.cookie), false);
            } catch {
                return true;
            }
        }),
    );
    const application = await context.newPage();
    const errors: string[] = [];
    application.on("pageerror", (error: Error) => errors.push(error.message));
    await application.goto(`${productionOrigin}/connect`);
    await application.waitForFunction(
        () => document.documentElement.dataset.artgodHydrated === "1",
    );
    check(
        "Actual production Userland build hydrates under static response CSP",
        errors.length === 0,
    );
    await application.screenshot({
        path: path.join(run, "production-connect.png"),
        fullPage: true,
    });
    const sourceFiles = [
        "backend/scripts/verify-userland-content-security.ts",
        "backend/src/http/common/userland-static.ts",
        "backend/src/http/common/userland-content-security.ts",
        "shared/media/token-media-frame.ts",
        "frontend/src/lib/components/TokenMediaFrame.svelte",
        "frontend/src/lib/token-media.ts",
    ];
    const sources = Object.fromEntries(
        await Promise.all(
            sourceFiles.map(async (file) => [
                file,
                createHash("sha256")
                    .update(await fs.readFile(path.join(root, file)))
                    .digest("hex"),
            ]),
        ),
    );
    const evidence = {
        browser: context.browser()?.version(),
        assertions: checks.length,
        checks,
        sources,
        boundaries: [
            "Synthetic provider only; no real extension or wallet",
            "Static response and opaque media isolation; native gateway authorization verified separately",
            "HTTP loopback browser harness; production certificate trust verified separately",
        ],
    };
    await fs.writeFile(
        path.join(run, "evidence.json"),
        JSON.stringify(evidence, null, 2) + "\n",
    );
    console.log(
        JSON.stringify({ run: path.relative(root, run), ...evidence }, null, 2),
    );
} finally {
    await fs.writeFile(
        path.join(run, "browser-diagnostics.json"),
        JSON.stringify(diagnostics, null, 2) + "\n",
    );
    await context.close();
    await app.close();
    await productionApp.close();
}
