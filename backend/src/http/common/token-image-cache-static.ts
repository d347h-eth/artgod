import type { PublicMediaAdmissionPort } from "../../application/use-cases/collections/public-media-admission.js";
import path from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { resolveStaticFile, staticSecurityHeaders } from "./static-file.js";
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
        const target = resolveCachePath(
            cacheDir,
            relativePath,
            publicAdmission !== null,
        );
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
    scoped: boolean,
): string | null {
    // The cache may first appear after Backend startup.
    let root: string;
    try {
        root = realpathSync(cacheDir);
    } catch {
        return null;
    }
    const target = resolveStaticFile(root, relativePath);
    // A public URL's admission applies only to the requested storage identity.
    if (scoped && target !== path.resolve(root, relativePath)) return null;
    return target;
}

function sendFile(filePath: string, reply: FastifyReply) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType =
        CONTENT_TYPE_BY_EXT.get(ext) || "application/octet-stream";
    const payload = readFileSync(filePath);
    // An original SVG is active content when navigated to directly. Its URL is
    // on the application origin, so image-embedding rules alone are insufficient.
    staticSecurityHeaders(reply);
    return reply
        .header(
            "Content-Security-Policy",
            TOKEN_IMAGE_CACHE_CONTENT_SECURITY_POLICY,
        )
        .type(contentType)
        .send(payload);
}
