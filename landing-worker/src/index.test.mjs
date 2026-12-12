import assert from "node:assert/strict";
import test from "node:test";
import worker from "./index.ts";

function createMockEnv() {
    const requests = [];
    return {
        requests,
        env: {
            ASSETS: {
                async fetch(req) {
                    requests.push(new URL(req.url).pathname);
                    return new Response(`asset:${new URL(req.url).pathname}`, {
                        status: 200,
                    });
                },
            },
        },
    };
}

test("GET / renders landing HTML with public instance and new-tab timeline callouts", async () => {
    const { env } = createMockEnv();
    const res = await worker.fetch(new Request("https://artgod.network/"), env);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(
        html,
        /<a href="https:\/\/terraforms\.artgod\.network" target="_blank" rel="noreferrer noopener">Terraforms<\/a>/,
    );
    assert.match(
        html,
        /<a href="https:\/\/111k\.artgod\.network" target="_blank" rel="noreferrer noopener">111K<\/a>/,
    );
    assert.match(
        html,
        /<a href="\/timeline\/" target="_blank" rel="noreferrer noopener">Interactive 3D development timeline<\/a>/,
    );
});

test("GET /timeline redirects permanently to /timeline/ preserving query string", async () => {
    const { env, requests } = createMockEnv();
    const res = await worker.fetch(
        new Request("https://artgod.network/timeline?ref=test"),
        env,
    );
    assert.equal(res.status, 308);
    assert.equal(res.headers.get("location"), "/timeline/?ref=test");
    assert.equal(requests.length, 0);
});

test("GET /timeline/ and nested assets delegate directly to ASSETS", async () => {
    const { env, requests } = createMockEnv();
    const resIndex = await worker.fetch(
        new Request("https://artgod.network/timeline/"),
        env,
    );
    assert.equal(resIndex.status, 200);
    const resData = await worker.fetch(
        new Request("https://artgod.network/timeline/data/timeline.json"),
        env,
    );
    assert.equal(resData.status, 200);
    assert.deepEqual(requests, ["/timeline/", "/timeline/data/timeline.json"]);
});

test("POST requests are rejected with 405 Method Not Allowed", async () => {
    const { env } = createMockEnv();
    const res = await worker.fetch(
        new Request("https://artgod.network/timeline", { method: "POST" }),
        env,
    );
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
});
