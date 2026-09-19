import path from "node:path";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { TOKEN_MEDIA_FRAME } from "@artgod/shared/media/token-media-frame";
import { tokenMediaFrameDocument, TOKEN_MEDIA_CONTENT_SECURITY_POLICY, userlandContentSecurityPolicy } from "./userland-content-security.js";

const CONTENT_TYPE_BY_EXT = new Map<string, string>([
    [".html", "text/html; charset=utf-8"],
    [".js", "text/javascript; charset=utf-8"],
    [".mjs", "text/javascript; charset=utf-8"],
    [".css", "text/css; charset=utf-8"],
    [".json", "application/json; charset=utf-8"],
    [".svg", "image/svg+xml"],
    [".png", "image/png"],
    [".jpg", "image/jpeg"],
    [".jpeg", "image/jpeg"],
    [".webp", "image/webp"],
    [".ico", "image/x-icon"],
    [".woff", "font/woff"],
    [".woff2", "font/woff2"],
    [".txt", "text/plain; charset=utf-8"],
]);

export function registerUserlandStaticRoutes(
    app: FastifyInstance,
    userlandDistDir: string,
): void {
    const configuredDir = path.resolve(userlandDistDir);
    if (!existsSync(configuredDir)) {
        throw new Error(`USERLAND_UI_DIST_DIR is missing static assets at ${configuredDir}`);
    }
    const distDir = realpathSync(configuredDir);
    const indexPath = resolveStaticPath(distDir, "/index.html");
    if (!indexPath) {
        throw new Error(
            `USERLAND_UI_DIST_DIR is missing static assets at ${distDir}`,
        );
    }

    app.get(TOKEN_MEDIA_FRAME.path, async (_request, reply) => {
        securityHeaders(reply);
        return reply.header("Content-Security-Policy", TOKEN_MEDIA_CONTENT_SECURITY_POLICY)
            .header("Cache-Control", "no-store")
            .type("text/html; charset=utf-8").send(tokenMediaFrameDocument());
    });

    app.get("/", async (_request, reply) => {
        return sendFile(indexPath, reply);
    });

    app.get("/*", async (request, reply) => {
        const pathname = normalizePathname(request);
        if (isApiOrHealthPath(pathname)) {
            return reply.callNotFound();
        }

        const target = resolveStaticPath(distDir, pathname);
        if (target) {
            return sendFile(target, reply);
        }
        return sendFile(indexPath, reply);
    });
}

function normalizePathname(request: FastifyRequest): string {
    const rawUrl = request.raw.url ?? "/";
    const withoutQuery = rawUrl.split("?")[0] ?? "/";
    try {
        return decodeURIComponent(withoutQuery) || "/";
    } catch {
        return "/";
    }
}

function isApiOrHealthPath(pathname: string): boolean {
    return (
        pathname === "/api" ||
        pathname.startsWith("/api/") ||
        pathname === "/health" ||
        pathname.startsWith("/health/")
    );
}

function resolveStaticPath(distDir: string, pathname: string): string | null {
    if (!pathname.startsWith("/")) {
        return null;
    }
    const relativePath = pathname.slice(1);
    if (!relativePath || relativePath.includes("\0")) {
        return null;
    }
    const resolved = path.resolve(distDir, relativePath);
    if (!resolved.startsWith(`${distDir}${path.sep}`)) {
        return null;
    }
    if (!existsSync(resolved)) {
        return null;
    }
    let stats;
    let realPath;
    try {
        realPath = realpathSync(resolved);
        if (!realPath.startsWith(`${distDir}${path.sep}`)) return null;
        stats = statSync(realPath);
    } catch {
        return null;
    }
    if (!stats.isFile()) {
        return null;
    }
    return realPath;
}

function sendFile(filePath: string, reply: FastifyReply) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType =
        CONTENT_TYPE_BY_EXT.get(ext) || "application/octet-stream";
    const payload = readFileSync(filePath);
    securityHeaders(reply);
    if (ext === ".html") {
        reply.header("Content-Security-Policy", userlandContentSecurityPolicy(payload.toString("utf8")))
            .header("Cache-Control", "no-store");
    }
    return reply.type(contentType).send(payload);
}

function securityHeaders(reply: FastifyReply): void {
    reply.header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
}
