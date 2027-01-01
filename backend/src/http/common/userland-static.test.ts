import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { registerUserlandStaticRoutes } from "./userland-static.js";
import { TOKEN_MEDIA_FRAME } from "@artgod/shared/media/token-media-frame";

const tempRoot = fileURLToPath(new URL("../../../../tmp/userland-static-tests/", import.meta.url));

describe("registerUserlandStaticRoutes", () => {
    it("serves static assets and falls back to index for SPA paths", async () => {
        const userlandDir = await createUserlandFixture();
        const app = Fastify({ logger: false });
        app.get("/api/ping", async () => ({ ok: true }));
        app.get("/health/runtime", async () => ({ ok: true }));
        registerUserlandStaticRoutes(app, userlandDir);
        await app.ready();

        const root = await app.inject({ method: "GET", url: "/" });
        expect(root.statusCode).toBe(200);
        expect(root.headers["content-type"]).toContain("text/html");
        expect(root.body).toContain('<div id="app">userland</div>');
        expect(root.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
        expect(root.headers["content-security-policy"]).not.toContain("script-src 'unsafe-inline'");
        expect(root.headers["x-content-type-options"]).toBe("nosniff");

        const asset = await app.inject({
            method: "GET",
            url: "/assets/app.js",
        });
        expect(asset.statusCode).toBe(200);
        expect(asset.headers["content-type"]).toContain("text/javascript");
        expect(asset.body).toContain("console.log('userland')");

        const spaRoute = await app.inject({
            method: "GET",
            url: "/ethereum/milady",
        });
        expect(spaRoute.statusCode).toBe(200);
        expect(spaRoute.headers["content-type"]).toContain("text/html");

        const api = await app.inject({ method: "GET", url: "/api/ping" });
        expect(api.statusCode).toBe(200);
        expect(api.json()).toEqual({ ok: true });

        const health = await app.inject({
            method: "GET",
            url: "/health/runtime",
        });
        expect(health.statusCode).toBe(200);
        expect(health.json()).toEqual({ ok: true });

        await app.close();
    });

    it("fails fast when static dist is missing", () => {
        const app = Fastify({ logger: false });
        const missingPath = path.join(
            tempRoot,
            `artgod-userland-missing-${Date.now()}`,
        );
        expect(() => registerUserlandStaticRoutes(app, missingPath)).toThrow(
            "USERLAND_UI_DIST_DIR is missing static assets",
        );
    });

    it("hashes only trusted HTML bootstrap scripts and isolates the media policy", async () => {
        const dir = await createUserlandFixture();
        const script = "window.booted = true;";
        await fs.writeFile(path.join(dir, "index.html"), `<script>${script}</script>`);
        const app = Fastify();
        registerUserlandStaticRoutes(app, dir);
        const root = await app.inject("/");
        expect(root.headers["content-security-policy"]).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
        const media = await app.inject(TOKEN_MEDIA_FRAME.path);
        expect(media.headers["content-security-policy"]).toContain("sandbox allow-scripts;");
        expect(media.headers["content-security-policy"]).not.toContain("allow-same-origin");
        expect(media.headers["content-security-policy"]).toContain("frame-ancestors 'self'");
        expect(media.headers["cache-control"]).toBe("no-store");
        await app.close();
    });

    it("does not expose sibling-prefix paths or symlinks outside the static root", async () => {
        const dir = await createUserlandFixture();
        const sibling = `${dir}-private`;
        await fs.mkdir(sibling);
        await fs.writeFile(path.join(sibling, "secret.txt"), "fixture-private-content");
        await fs.symlink(path.join(sibling, "secret.txt"), path.join(dir, "escape.txt"));
        const app = Fastify();
        registerUserlandStaticRoutes(app, dir);
        for (const url of ["/escape.txt", `/../${path.basename(sibling)}/secret.txt`, `/%2e%2e%2f${path.basename(sibling)}%2fsecret.txt`]) {
            const response = await app.inject(url);
            expect(response.body).not.toContain("fixture-private-content");
        }
        await app.close();
    });
});

async function createUserlandFixture(): Promise<string> {
    await fs.mkdir(tempRoot, { recursive: true });
    const dir = await fs.mkdtemp(path.join(tempRoot, "fixture-"));
    await fs.mkdir(path.join(dir, "assets"), { recursive: true });
    await fs.writeFile(
        path.join(dir, "index.html"),
        '<!doctype html><html><body><div id="app">userland</div></body></html>',
        "utf8",
    );
    await fs.writeFile(
        path.join(dir, "assets", "app.js"),
        "console.log('userland')",
        "utf8",
    );
    return dir;
}
