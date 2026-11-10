import type { PublicMediaAdmissionPort } from "../../application/use-cases/collections/public-media-admission.js";
import path from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
    TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX,
    tokenImageCachePathScope,
} from "@artgod/shared/media/token-image-cache-paths";
import { TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY } from "./userland-content-security.js";

const CONTENT_TYPE_BY_EXT = new Map<string, string>([
    [".gif", "image/gif"],
    [".jpg", "image/jpeg"],
    [".jpeg", "image/jpeg"],
    [".png", "image/png"],
    [".svg", "image/svg+xml"],
    [".webp", "image/webp"],
]);

// Serves locally cached token images without exposing arbitrary filesystem paths.
export function registerTokenImageCacheStaticRoutes(
    app: FastifyInstance,
    tokenImageCacheDir: string,
    publicAdmission: PublicMediaAdmissionPort | null = null,
): void {
    const cacheDir = path.resolve(tokenImageCacheDir);
    const routePrefix = `${TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX}/*`;

    app.get(routePrefix, async (request, reply) => {
        const relativePath = normalizeCachePath(request);
        if (!relativePath) {
            return reply.code(404).send({ error: "media not found" });
        }

        if (publicAdmission) {
            const scope = tokenImageCachePathScope(
                relativePath.split(path.sep).join("/"),
            );
            if (
                !scope ||
                !publicAdmission.isPublished(scope.chainId, scope.collectionId)
            ) {
                return reply.code(404).send({ error: "media not found" });
            }
        }
        const target = resolveCachePath(cacheDir, relativePath);
        if (!target) {
            return reply.code(404).send({ error: "media not found" });
        }

        return sendFile(target, reply);
    });
}

function normalizeCachePath(request: FastifyRequest): string | null {
    const rawUrl = request.raw.url ?? "";
    const pathname = rawUrl.split("?")[0] ?? "";
    const prefix = `${TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX}/`;
    if (!pathname.startsWith(prefix)) {
        return null;
    }

    const relativePath = pathname.slice(prefix.length);
    if (!relativePath || relativePath.includes("\0")) {
        return null;
    }
    try {
        const parts = relativePath
            .split("/")
            .map((segment) => decodeURIComponent(segment));
        if (
            parts.some(
                (part) =>
                    !part ||
                    part === "." ||
                    part === ".." ||
                    /[/\\\0]/.test(part),
            )
        )
            return null;
        return parts.join(path.sep);
    } catch {
        return null;
    }
}

function resolveCachePath(
    cacheDir: string,
    relativePath: string,
): string | null {
    const resolved = path.resolve(cacheDir, relativePath);
    if (!resolved.startsWith(`${cacheDir}${path.sep}`)) {
        return null;
    }
    if (!existsSync(resolved)) {
        return null;
    }
    let stats;
    try {
        stats = statSync(resolved);
    } catch {
        return null;
    }
    if (!stats.isFile()) {
        return null;
    }
    return resolved;
}

function sendFile(filePath: string, reply: FastifyReply) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType =
        CONTENT_TYPE_BY_EXT.get(ext) || "application/octet-stream";
    const payload = readFileSync(filePath);
    // An original SVG is active content when navigated to directly. Its URL is
    // on the application origin, so image-embedding rules alone are insufficient.
    return reply
        .header(
            "Content-Security-Policy",
            TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY,
        )
        .header("X-Content-Type-Options", "nosniff")
        .type(contentType)
        .send(payload);
}
