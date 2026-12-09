import { createServer, request, type Server } from "node:http";
import { writeFile } from "node:fs/promises";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createPublicWebFixture } from "../../backend/src/testing/public-web-fixture.js";
import { createBackendApp } from "../../backend/src/index.js";
import { PUBLIC_WEB_FIXTURE } from "../../shared/testing/public-web.js";
import { TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX } from "../../shared/media/token-image-cache-paths.js";

// This maintained harness serves the built adapter-node handler and production
// backend over disposable prepared data. The edge mirrors documented Caddy paths;
// it does not qualify a deployed proxy or contact an operator's infrastructure.
const fixture = await createPublicWebFixture();
const rpc = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const respond = (call: {
        method: string;
        id: number;
        params: string[];
    }) => {
        if (call.method === "eth_blockNumber")
            return { jsonrpc: "2.0", id: call.id, result: "0x30d40" };
        if (call.method === "eth_getBlockByNumber") {
            const block = Number.parseInt(call.params[0]!, 16);
            return {
                jsonrpc: "2.0",
                id: call.id,
                result: {
                    number: call.params[0],
                    timestamp: `0x${(block * 12).toString(16)}`,
                },
            };
        }
        return {
            jsonrpc: "2.0",
            id: call.id,
            error: { code: -32601, message: "Unsupported fixture RPC method" },
        };
    };
    outgoing.setHeader("content-type", "application/json");
    outgoing.end(
        JSON.stringify(
            Array.isArray(input) ? input.map(respond) : respond(input),
        ),
    );
});
const rpcOrigin = await listen(rpc);
const config = fixture.config();
config.rpc.endpoints = [{ url: rpcOrigin, weight: 1 }];
const backend = createBackendApp(config);
const coveredScopes = new Set<string>();
let recordedMemory = false;
backend.addHook("onResponse", async (incoming, outgoing) => {
    if (
        outgoing.statusCode !== 200 ||
        incoming.routeOptions.url !== "/api/:chain_ref/blockspace"
    )
        return;
    const collection = new URL(
        incoming.url,
        "http://fixture.localhost",
    ).searchParams.get("collection");
    if (collection) coveredScopes.add(collection);
    if (!recordedMemory && coveredScopes.size === 2) {
        recordedMemory = true;
        await writeFile(
            resolve("tmp/public-web-memory.json"),
            JSON.stringify(
                {
                    scopes: [...coveredScopes],
                    memoryBytes: process.memoryUsage(),
                    context:
                        "One in-process SSR/backend fixture; not deployment sizing",
                },
                null,
                2,
            ),
        );
    }
});
const backendOrigin = await backend.listen({ host: "127.0.0.1", port: 0 });
process.env.INTERNAL_BACKEND_ORIGIN = backendOrigin;
const { handler } = await import(
    pathToFileURL(resolve("frontend/build-web/handler.js")).href
);
const frontend = createServer(handler);
const frontendOrigin = await listen(frontend);
const edge = createServer((incoming, outgoing) => {
    const path = incoming.url ?? "/";
    const target =
        path.startsWith("/api/") ||
        path.startsWith("/health/") ||
        path.startsWith(`${TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX}/`)
            ? backendOrigin
            : frontendOrigin;
    const upstream = request(
        new URL(path, target),
        { method: incoming.method, headers: incoming.headers },
        (response) => {
            outgoing.writeHead(response.statusCode ?? 502, response.headers);
            response.pipe(outgoing);
        },
    );
    upstream.on("error", () => {
        outgoing.writeHead(502);
        outgoing.end();
    });
    incoming.pipe(upstream);
});
await listen(edge, PUBLIC_WEB_FIXTURE.port);
console.info(`Public web fixture ready on ${PUBLIC_WEB_FIXTURE.port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, async () => {
        await Promise.all([
            close(edge),
            close(frontend),
            backend.close(),
            close(rpc),
        ]);
        fixture.close();
        process.exit(0);
    });
async function listen(server: Server, port = 0): Promise<string> {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
        throw new Error("Missing fixture listener address");
    return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server): Promise<void> {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
    );
}
