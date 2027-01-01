import { randomUUID } from "node:crypto";
import type {
    FastifyInstance,
    FastifyReply,
    FastifyRequest,
    HookHandlerDoneFunction,
} from "fastify";
import type { BackendSecurityConfig } from "../../config.js";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    API_CSRF_COOKIE_NAME,
    API_CSRF_HEADER_NAME,
} from "@artgod/shared/http/api-security";
import {
    createApiOriginPolicy,
    isAllowedRequestHost,
    isAllowedRequestOrigin,
} from "./origin-policy.js";

const CSRF_TOKEN_PATTERN = /^[0-9a-f]{32}$/;

export function registerApiSecurityHooks(
    app: FastifyInstance,
    config: BackendSecurityConfig,
    supportsReceiptLookup: boolean,
): void {
    const policy = createApiOriginPolicy(config);

    app.addHook("onRequest", (request, reply, done) => {
        if (!isMutatingApiRequest(request)) {
            done();
            return;
        }
        if (
            !supportsReceiptLookup &&
            request.headers[RUNTIME_SECURITY.headers.operationRecovery] !==
                undefined
        ) {
            // A recovery request must never become a fresh write in a different composition.
            reply.code(400).send({ error: "unsupported_operation_recovery" });
            return;
        }

        const host = request.headers.host;
        if (!isAllowedRequestHost(host, policy)) {
            rejectForbidden(reply, done, "Invalid host");
            return;
        }

        const origin = request.headers.origin;
        if (!isAllowedRequestOrigin(origin, policy)) {
            rejectForbidden(reply, done, "Invalid origin");
            return;
        }

        const headerToken = request.headers[API_CSRF_HEADER_NAME];
        if (typeof headerToken !== "string" || !headerToken.trim()) {
            rejectForbidden(reply, done, "Missing CSRF header");
            return;
        }
        const cookieToken = parseCookieToken(
            request.headers.cookie,
            API_CSRF_COOKIE_NAME,
        );
        if (!cookieToken || cookieToken !== headerToken.trim()) {
            rejectForbidden(reply, done, "Invalid CSRF token");
            return;
        }

        done();
    });
}

export function createIssueCsrfTokenHandler(config: BackendSecurityConfig) {
    return async function issueCsrfToken(
        request: FastifyRequest,
        reply: FastifyReply,
    ): Promise<{ token: string }> {
        const existingToken = parseCookieToken(
            request.headers.cookie,
            API_CSRF_COOKIE_NAME,
        );
        const token = isValidCsrfToken(existingToken)
            ? existingToken
            : createCsrfToken();
        const secureCookieSuffix = config.csrfCookieSecure ? "; Secure" : "";
        reply.header(
            "Set-Cookie",
            `${API_CSRF_COOKIE_NAME}=${token}; Path=/; Max-Age=86400; SameSite=Strict; HttpOnly${secureCookieSuffix}`,
        );
        return { token };
    };
}

export function isMutatingApiRequest(request: FastifyRequest): boolean {
    // Fastify can dispatch a percent-encoded path to the same static route.
    // Gate every write verb, independent of how the client spelled its URL.
    const method = request.method.toUpperCase();
    return (
        method === "POST" ||
        method === "PUT" ||
        method === "PATCH" ||
        method === "DELETE"
    );
}

function createCsrfToken(): string {
    return randomUUID().replace(/-/g, "");
}

function isValidCsrfToken(token: string | null): token is string {
    return token !== null && CSRF_TOKEN_PATTERN.test(token);
}

function parseCookieToken(
    cookieHeader: string | undefined,
    key: string,
): string | null {
    if (!cookieHeader) return null;
    const entries = cookieHeader.split(";");
    for (const entry of entries) {
        const [name, ...rest] = entry.trim().split("=");
        if (name !== key) continue;
        const value = rest.join("=").trim();
        return value || null;
    }
    return null;
}

function rejectForbidden(
    reply: FastifyReply,
    done: HookHandlerDoneFunction,
    message: string,
): void {
    reply.code(403).send({
        error: "forbidden",
        message,
    });
    done();
}
