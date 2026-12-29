import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { FastifyReply } from "fastify";

/** The caller supplies a canonical root. Return the checked path for the read. */
export function resolveStaticFile(
    root: string,
    relative: string,
): string | null {
    const candidate = path.resolve(root, relative);
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (!candidate.startsWith(prefix)) return null;
    try {
        const target = realpathSync(candidate);
        return target.startsWith(prefix) && statSync(target).isFile()
            ? target
            : null;
    } catch {
        return null;
    }
}

export function staticSecurityHeaders(reply: FastifyReply): void {
    reply
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        );
}
