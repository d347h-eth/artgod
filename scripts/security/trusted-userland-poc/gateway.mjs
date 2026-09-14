// Isolated synthetic gateway. Its only authority channel is inherited from Rust.
import https from "node:https";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import {
    HOST,
    PAIR_COOKIE,
    SESSION_COOKIE,
    SCOPES,
    ROUTES,
    CSP,
} from "./contracts.mjs";

const [certFile, keyFile, configuredPort] = process.argv.slice(2);
if (!certFile || !keyFile || configuredPort === undefined)
    throw new Error("certificate, key and port required");
const pending = new Map();
let sequence = 0;
let origin;
const sockets = new Set();
const rpcInput = createInterface({ input: process.stdin });
rpcInput.on("line", (line) => {
    const [id, ...reply] = line.split("\t");
    const complete = pending.get(id);
    if (!complete) return process.exit(3);
    pending.delete(id);
    complete(reply);
});
const failClosed = () => {
    for (const socket of sockets) socket.destroy();
    process.exit(0);
};
process.stdin.on("end", failClosed);
process.stdin.on("error", failClosed);
process.stdout.on("error", failClosed);
function rpc(...fields) {
    const id = String(++sequence);
    return new Promise((resolve) => {
        pending.set(id, resolve);
        process.stdout.write([id, ...fields].join("\t") + "\n");
    });
}
function cookies(req) {
    const entries = (req.headers.cookie || "")
        .split(";")
        .filter(Boolean)
        .map((part) => part.trim().split("="));
    const result = new Map();
    for (const [key, value] of entries) {
        if (result.has(key)) throw new Error("duplicate cookie");
        result.set(key, value);
    }
    return result;
}
const token = (value) => /^[a-f0-9]{64}$/.test(value || "");
const challenge = (value) => createHash("sha256").update(value).digest("hex");
const cookie = (name, value) =>
    `${name}=${value}; Secure; HttpOnly; SameSite=Strict; Path=/`;
function json(res, status, body) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
}
async function body(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 4096) throw new Error("body too large");
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>ArtGod session experiment</title>
<h1>ArtGod session experiment</h1><p>Synthetic configuration and messages only.</p>
<p id="status">Open ArtGod to approve this browser session.</p><output id="pair-code"></output>
<p><button id="save">Save sample bidding configuration</button> <button id="chat">Send sample message</button></p>
<pre id="result"></pre><div id="peer-content"></div><script src="${ROUTES.script}"></script></html>`;
const script = `
const routes = ${JSON.stringify(ROUTES)};
const scopes = ${JSON.stringify(SCOPES)};
const status = document.querySelector('#status');
const result = document.querySelector('#result');
const hash = new URLSearchParams(location.hash.slice(1));
const ticket = hash.get('ticket');
history.replaceState(null, '', '/');
const pair = await fetch(routes.pair).then(r => r.json());
document.querySelector('#pair-code').textContent = pair.challenge;
if (ticket) {
 const response = await fetch(routes.redeem, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({ticket})});
 status.textContent = response.ok ? 'Browser session approved.' : 'Session unavailable. Open ArtGod to approve this browser session again.';
}
async function write(scope, value) {
 const response = await fetch(routes.write, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({scope,value})});
 const data = await response.json();
 result.textContent = JSON.stringify(data);
 if (response.ok) status.textContent = 'Browser session approved.';
 else if (data.result?.includes('DOMAIN_VALIDATION')) status.textContent = 'Enter a nonempty sample value.';
 else if (data.result?.includes('SCOPE_DENIED')) status.textContent = 'This session cannot perform that action. Open ArtGod to approve the required access.';
 else status.textContent = 'Session unavailable. Open ArtGod to approve this browser session again.';
 return {status:response.status,data};
}
document.querySelector('#save').onclick = () => write(scopes.bidding, 'sample configuration');
document.querySelector('#chat').onclick = () => write(scopes.chat, 'sample message');
// Hostile peer content is always text; there is no HTML rendering contract.
window.renderPeer = value => document.querySelector('#peer-content').textContent = value;
window.poc = { write, ready: true };
`;
const server = https.createServer(
    {
        cert: readFileSync(certFile),
        key: readFileSync(keyFile),
        minVersion: "TLSv1.2",
    },
    async (req, res) => {
        for (const [name, value] of Object.entries({
            "content-security-policy": CSP,
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
            "x-content-type-options": "nosniff",
            "cross-origin-opener-policy": "same-origin",
            "cross-origin-resource-policy": "same-origin",
        }))
            res.setHeader(name, value);
        try {
            if (req.socket.servername !== HOST)
                return json(res, 403, { error: "SNI" });
            if (req.headers.host !== new URL(origin).host)
                return json(res, 403, { error: "HOST" });
            if (req.headers["sec-fetch-site"] === "cross-site")
                return json(res, 403, { error: "SITE" });
            if (req.headers.origin && req.headers.origin !== origin)
                return json(res, 403, { error: "ORIGIN" });
            if (
                req.method === "POST" &&
                (req.headers.origin !== origin ||
                    req.headers["content-type"] !== "application/json")
            )
                return json(res, 403, { error: "ORIGIN_OR_TYPE" });
            const url = new URL(req.url, origin);
            const stored = cookies(req);
            if (
                req.method === "GET" &&
                [ROUTES.root, ROUTES.connect].includes(url.pathname)
            ) {
                res.writeHead(200, { "content-type": "text/html" });
                return res.end(
                    html.replace("<script src=", '<script type="module" src='),
                );
            }
            if (req.method === "GET" && url.pathname === ROUTES.script) {
                res.writeHead(200, { "content-type": "text/javascript" });
                return res.end(script);
            }
            if (req.method === "GET" && url.pathname === ROUTES.pair) {
                let proof = stored.get(PAIR_COOKIE);
                if (!token(proof)) {
                    proof = randomBytes(32).toString("hex");
                    res.setHeader("set-cookie", cookie(PAIR_COOKIE, proof));
                }
                return json(res, 200, { challenge: challenge(proof) });
            }
            if (req.method === "POST" && url.pathname === ROUTES.redeem) {
                const { ticket } = await body(req);
                const proof = stored.get(PAIR_COOKIE);
                if (!token(ticket) || !token(proof))
                    return json(res, 401, { error: "BOOTSTRAP" });
                const response = await rpc("REDEEM", ticket, challenge(proof));
                if (response[0] !== "OK")
                    return json(res, 401, { error: response[1] });
                res.setHeader(
                    "set-cookie",
                    cookie(SESSION_COOKIE, response[1]),
                );
                return json(res, 200, { generation: response[2] });
            }
            const session = stored.get(SESSION_COOKIE);
            if (!token(session))
                return json(res, 401, { error: "SESSION_REQUIRED" });
            if (req.method === "POST" && url.pathname === ROUTES.write) {
                const { scope, value } = await body(req);
                if (
                    !Object.values(SCOPES).includes(scope) ||
                    typeof value !== "string" ||
                    Buffer.byteLength(value) > 512
                )
                    return json(res, 400, { error: "INPUT" });
                const response = await rpc(
                    "WRITE",
                    session,
                    scope,
                    Buffer.from(value).toString("hex"),
                );
                return json(res, response[0] === "OK" ? 200 : 403, {
                    result: response.slice(1),
                });
            }
            if (
                req.method === "GET" &&
                [ROUTES.read, ROUTES.stream].includes(url.pathname)
            ) {
                const scope = url.searchParams.get("scope");
                if (!Object.values(SCOPES).includes(scope))
                    return json(res, 400, { error: "INPUT" });
                if (url.pathname === ROUTES.read) {
                    const response = await rpc("READ", session, scope);
                    return json(res, response[0] === "OK" ? 200 : 403, {
                        result: response.slice(1),
                    });
                }
                const admission = await rpc("CHECK", session, scope);
                if (admission[0] !== "OK")
                    return json(res, 403, { error: admission[1] });
                res.writeHead(200, { "content-type": "text/event-stream" });
                let closed = false;
                res.on("close", () => {
                    closed = true;
                });
                // Recheck before each frame; auth at connect time alone is insufficient.
                while (!closed) {
                    const response = await rpc("CHECK", session, scope);
                    if (response[0] !== "OK") {
                        res.end();
                        break;
                    }
                    res.write("data: synthetic heartbeat\n\n");
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
                return;
            }
            return json(res, 404, { error: "ROUTE" });
        } catch {
            if (!res.headersSent) json(res, 400, { error: "REQUEST" });
            else res.destroy();
        }
    },
);
server.requestTimeout = 5000;
server.headersTimeout = 5000;
server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
});
server.listen(Number(configuredPort), "127.0.0.1", async () => {
    origin = `https://${HOST}:${server.address().port}`;
    const ready = await rpc("READY", origin);
    if (ready[0] !== "OK") failClosed();
});
