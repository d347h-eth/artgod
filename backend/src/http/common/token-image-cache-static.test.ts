import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerTokenImageCacheStaticRoutes } from "./token-image-cache-static.js";
import { buildTokenImageCachePublicPath } from "@artgod/shared/media/token-image-cache";
import { TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY } from "./userland-content-security.js";

const tempDirs: string[] = [];

afterEach(async () => {
    await Promise.all(
        tempDirs
            .splice(0)
            .map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
});

describe("registerTokenImageCacheStaticRoutes", () => {
    it("serves cached token images and rejects traversal", async () => {
        const cacheDir = await fs.mkdtemp(
            path.join(os.tmpdir(), "artgod-token-image-static-"),
        );
        tempDirs.push(cacheDir);
        await fs.mkdir(path.join(cacheDir, "1", "2", "3"), {
            recursive: true,
        });
        await fs.writeFile(
            path.join(cacheDir, "1", "2", "3", "token.webp"),
            "cached",
            "utf8",
        );

        const app = Fastify({ logger: false });
        registerTokenImageCacheStaticRoutes(app, cacheDir);
        await app.ready();

        const image = await app.inject({
            method: "GET",
            url: "/media/token-images/1/2/3/token.webp",
        });
        expect(image.statusCode).toBe(200);
        expect(image.headers["content-type"]).toContain("image/webp");
        expect(image.body).toBe("cached");
        expect(image.headers["content-security-policy"]).toBe(
            TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY,
        );
        expect(image.headers["x-content-type-options"]).toBe("nosniff");
        expect(image.headers["referrer-policy"]).toBe("no-referrer");
        expect(image.headers["permissions-policy"]).toContain("camera=()");

        const traversal = await app.inject({
            method: "GET",
            url: "/media/token-images/..%2Fsecret.webp",
        });
        expect(traversal.statusCode).toBe(404);

        await app.close();
    });

    it("allows a late-created cache but rejects linked private files and collections", async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), "artgod-cache-"));
        tempDirs.push(root);
        const cache = path.join(root, "cache");
        const visible = path.join(cache, "1", "2", "3");
        const app = Fastify();
        const local = Fastify();
        registerTokenImageCacheStaticRoutes(local, cache);
        registerTokenImageCacheStaticRoutes(app, cache, {
            isPublished: (chain, collection) => chain === 1 && collection === 2,
        });
        const read = (name: string) =>
            app.inject(buildTokenImageCachePublicPath("1/2/3/" + name));
        try {
            expect((await read("ok.webp")).statusCode).toBe(404);
            await fs.mkdir(visible, { recursive: true });
            await fs.writeFile(path.join(visible, "ok.webp"), "public");
            expect((await read("ok.webp")).body).toBe("public");
            for (const [name, dir] of [
                ["outside", path.join(root, "cache-private")],
                ["hidden", path.join(cache, "1", "4", "3")],
            ] as const) {
                await fs.mkdir(dir, { recursive: true });
                const file = path.join(dir, "private.webp");
                await fs.writeFile(file, "private");
                await fs.symlink(file, path.join(visible, name + ".webp"));
                await fs.symlink(dir, path.join(visible, name), "dir");
                if (name === "outside") {
                    const response = await local.inject(
                        buildTokenImageCachePublicPath(
                            "1/2/3/outside/private.webp",
                        ),
                    );
                    expect(response.statusCode).toBe(404);
                }
                expect((await read(name + ".webp")).statusCode).toBe(404);
                expect((await read(name + "/private.webp")).statusCode).toBe(
                    404,
                );
            }
        } finally {
            await app.close();
            await local.close();
        }
    });

    it("keeps original SVG bytes while denying active document authority", async () => {
        const cacheDir = await fs.mkdtemp(
            path.join(os.tmpdir(), "artgod-token-image-static-"),
        );
        tempDirs.push(cacheDir);
        const svg =
            '<svg xmlns="http://www.w3.org/2000/svg"><script>globalThis.cachedSvgExecuted = true</script><rect width="16" height="16"/></svg>';
        await fs.writeFile(path.join(cacheDir, "original.svg"), svg);
        const app = Fastify({ logger: false });
        registerTokenImageCacheStaticRoutes(app, cacheDir);
        try {
            const response = await app.inject({
                url: buildTokenImageCachePublicPath("original.svg"),
                headers: { "sec-fetch-dest": "document" },
            });
            expect(response.statusCode).toBe(200);
            expect(response.headers["content-type"]).toContain("image/svg+xml");
            expect(response.body).toBe(svg);
            const policy = response.headers["content-security-policy"];
            expect(policy).toBe(TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY);
            // These assertions deliberately verify the browser wire contract.
            expect(policy).toMatch(/(?:^|;)\s*sandbox\s*(?:;|$)/);
            expect(policy).toContain("script-src 'none'");
            expect(response.headers["x-content-type-options"]).toBe("nosniff");
        } finally {
            await app.close();
        }
    });
});
