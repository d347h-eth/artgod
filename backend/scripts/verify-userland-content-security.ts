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
import { registerTokenImageCacheStaticRoutes } from "../src/http/common/token-image-cache-static.js";
import { SharpTokenImageCache } from "../../indexer/src/infra/media/sharp-token-image-cache.js";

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
const cachedSvgEffectPath = "/api/fixture/cached-svg-effect";
const unprotectedSvgControlPath = "/fixture/cached-svg-control.svg";
const cachedSvgMarker = "data-cached-svg-executed";
const cachedSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="green"/><script><![CDATA[document.documentElement.setAttribute(${JSON.stringify(cachedSvgMarker)}, 'true'); fetch(${JSON.stringify(cachedSvgEffectPath)}, {method:'POST', credentials:'include'});]]></script></svg>`;
const imageCacheDir = path.join(run, "image-cache");
// Use the real keep-original writer: rasterization would hide the unsafe document.
const imageCache = new SharpTokenImageCache({
    rootDir: imageCacheDir,
    ipfsGatewayOrigin: "https://example.invalid",
    maxSourceBytes: 16 * 1024,
});
const cachedImage = await imageCache.cacheTokenImage({
    chainId: 1,
    collectionId: 999,
    tokenId: "1",
    sourceImageUrl: `data:image/svg+xml;base64,${Buffer.from(cachedSvg).toString("base64")}`,
    requestedMaxDimension: null,
});

const fixtureScript = `
window.results = [];
window.violations = [];
addEventListener('securitypolicyviolation', e => window.violations.push(e.violatedDirective));
addEventListener('message', e => {
    if (e.data?.fixtureArtworkResult) window.results.push({origin:e.origin, data:e.data});
});
window.renderArtwork = (source, allowScripts = true) => {
    document.querySelector('iframe')?.remove();
    window.mediaLoaded = null;
    const frame = document.createElement('iframe');
    frame.title = 'Isolated token artwork';
    frame.sandbox = 'allow-scripts';
    frame.referrerPolicy = 'no-referrer';
    frame.src = ${JSON.stringify(TOKEN_MEDIA_FRAME.path)};
    frame.addEventListener('load', () => {
        const {port1, port2} = new MessageChannel();
        port1.onmessage = event => {
            if (frame.isConnected) window.mediaLoaded = event.data;
            port1.close();
        };
        frame.contentWindow.postMessage({type:${JSON.stringify(TOKEN_MEDIA_FRAME.messageType)}, source, allowScripts}, '*', [port2]);
    }, {once:true});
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
let acceptedFixtureEffects = 0;
app.post(cachedSvgEffectPath, async () => ({
    accepted: ++acceptedFixtureEffects,
}));
// Deliberately unsafe, fixture-only control proves the payload/browser can act
// when the response sandbox is absent. Production responses use the real owner.
app.get(unprotectedSvgControlPath, async (_request, reply) =>
    reply
        .type("image/svg+xml")
        .send(
            await fs.readFile(
                path.join(imageCacheDir, cachedImage.relativePath),
            ),
        ),
);
registerTokenImageCacheStaticRoutes(app, imageCacheDir);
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
    const controlDocument = await context.newPage();
    await controlDocument.goto(`${origin}${unprotectedSvgControlPath}`);
    await controlDocument.waitForLoadState("networkidle");
    check(
        "Unsandboxed original-SVG control executes and reaches the fixture effect",
        (await controlDocument.locator("svg").getAttribute(cachedSvgMarker)) ===
            "true" && acceptedFixtureEffects === 1,
    );
    await controlDocument.close();
    check(
        "Trusted application can perform the cached-SVG effect positive control",
        await page.evaluate(
            async (url: string) => (await fetch(url, { method: "POST" })).ok,
            cachedSvgEffectPath,
        ),
    );
    const effectsBeforeSvg = acceptedFixtureEffects;
    await page.evaluate((source: string) => {
        const image = document.createElement("img");
        image.id = "cached-original-svg";
        image.src = source;
        document.body.append(image);
    }, cachedImage.publicPath);
    await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>(
            "#cached-original-svg",
        );
        return image?.complete && image.naturalWidth > 0;
    });
    check(
        "Real original SVG cache entry remains renderable as an image",
        await page
            .locator("#cached-original-svg")
            .evaluate(
                (image: HTMLImageElement) =>
                    image.naturalWidth === 32 && image.naturalHeight === 32,
            ),
    );
    await page
        .locator("#cached-original-svg")
        .screenshot({ path: path.join(run, "cached-original-svg.png") });
    const cachedDocument = await context.newPage();
    const cachedResponse = await cachedDocument.goto(
        `${origin}${cachedImage.publicPath}`,
    );
    await cachedDocument.waitForLoadState("networkidle");
    check(
        "Direct cached SVG navigation retains original bytes",
        (await cachedResponse?.text()) === cachedSvg,
    );
    check(
        "Direct cached SVG document cannot execute its supplied script",
        (await cachedDocument.locator("svg").getAttribute(cachedSvgMarker)) ===
            null,
    );
    check(
        "Direct cached SVG cannot issue an application-effect request",
        acceptedFixtureEffects === effectsBeforeSvg,
    );
    check(
        "Direct cached SVG has an opaque origin without iframe sandbox attributes",
        await cachedDocument.evaluate(() => {
            try {
                return (Boolean(document.cookie), false);
            } catch {
                return true;
            }
        }),
    );
    await cachedDocument.close();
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
        await page.waitForFunction(
            () =>
                (window as any).results.length > 0 &&
                (window as any).mediaLoaded === true,
        );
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
    await page.evaluate(
        async ({ path, kind }) => {
            const value = await (await fetch(path)).blob();
            (window as any).renderArtwork({ kind, value, title: "Cached SVG" });
        },
        { path: cachedImage.publicPath, kind: TOKEN_MEDIA_FRAME.cachedImage },
    );
    await page.waitForFunction(() => (window as any).mediaLoaded === 1);
    check(
        "Isolated renderer decodes an original cached SVG as a passive image",
        (await relay
            .getByRole("img", { name: "Cached SVG" })
            .evaluate((img: HTMLImageElement) => img.naturalWidth)) === 32 &&
            (await relay.locator("iframe").count()) === 0 &&
            acceptedFixtureEffects === effectsBeforeSvg,
    );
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
    await page.waitForFunction(
        () => (window as any).mediaLoaded === false,
        undefined,
        { timeout: 3000 },
    );
    check(
        "Renderer rejects executable navigation schemes",
        page.frames().length === 2 &&
            (await page.evaluate(() => !(window as any).fixtureEscaped)),
    );
    for (const invalid of [
        null,
        {
            kind: TOKEN_MEDIA_FRAME.cachedImage,
            value: "not a blob",
            title: "Image",
        },
        { kind: "srcdoc", value: 123 },
        { kind: "unknown", value: "" },
    ]) {
        await page.evaluate(
            (source) => (window as any).renderArtwork(source),
            invalid,
        );
        await page.waitForFunction(
            () => (window as any).mediaLoaded === false,
            undefined,
            { timeout: 3000 },
        );
    }
    check(
        "Invalid renderer inputs settle promptly without loading a child",
        (await relay.locator("iframe").count()) === 0,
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
        "backend/src/http/common/static-file.ts",
        "backend/src/http/common/userland-content-security.ts",
        "backend/src/http/common/token-image-cache-static.ts",
        "indexer/src/infra/media/sharp-token-image-cache.ts",
        "shared/media/token-image-cache-source.ts",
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
