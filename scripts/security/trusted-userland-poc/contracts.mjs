// PoC-only wire vocabulary. No production route or permission contract is changed.
import { readFileSync } from "node:fs";
export const HOST = "artgod-poc.localhost";
export const PAIR_COOKIE = "__Host-artgod-pair";
export const SESSION_COOKIE = "__Host-artgod-session";
const scopeRows = readFileSync(new URL("./scopes.tsv", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((row) => row.split("\t"));
if (
    scopeRows.some(
        (row) =>
            row.length !== 2 ||
            !/^[a-z][a-z0-9_-]*$/.test(row[0]) ||
            !/^[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*$/.test(row[1]),
    ) ||
    new Set(scopeRows.map((row) => row[0])).size !== scopeRows.length ||
    new Set(scopeRows.map((row) => row[1])).size !== scopeRows.length
)
    throw new Error("Invalid shared scope contract");
export const SCOPES = Object.freeze(Object.fromEntries(scopeRows));
export const ROUTES = {
    root: "/",
    connect: "/connect",
    script: "/app.js",
    pair: "/pair",
    redeem: "/session",
    write: "/write",
    read: "/read",
    stream: "/events",
};
export const CSP =
    "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; require-trusted-types-for 'script'";
