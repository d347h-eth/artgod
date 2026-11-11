import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX } from "../../shared/media/token-image-cache-paths.ts";

test("deploy Node images match the workspace engine", async () => {
    const pkg = JSON.parse(
        await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    );
    const dockerfile = await readFile(
        new URL("../../Dockerfile.deploy", import.meta.url),
        "utf8",
    );
    const images = [...dockerfile.matchAll(/^FROM node:([^ -]+)-/gm)].map(
        (match) => match[1],
    );
    assert.equal(images.length, 2);
    assert.deepEqual(images, [pkg.engines.node, pkg.engines.node]);
});

test("bundled ingress includes the backend-owned image path and preserves page Host", async () => {
    const caddy = await readFile(
        new URL("../../Caddyfile.deploy", import.meta.url),
        "utf8",
    );
    assert.ok(
        caddy.includes(
            `@backend path /api/* /health/* ${TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX}/*`,
        ),
    );
    assert.ok(caddy.includes("reverse_proxy frontend-web:42700"));
    assert.ok(!caddy.includes("header_up Host"));
});
