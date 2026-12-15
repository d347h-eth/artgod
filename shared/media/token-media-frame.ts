import { BOOTSTRAP_IMAGE_CACHE_DEFAULT_MAX_SOURCE_BYTES } from "../config/bootstrap.js";

/** The static Userland media renderer is always an opaque, sandboxed document. */
export const TOKEN_MEDIA_FRAME = Object.freeze({
    path: "/_artgod/media-frame.html",
    messageType: "artgod:render-token-media",
    cachedImage: "cached-image",
    // Keep-original files outside the cache's known extension map use .bin.
    binaryImageType: "application/octet-stream",
    maxImageBytes: BOOTSTRAP_IMAGE_CACHE_DEFAULT_MAX_SOURCE_BYTES,
    maxSourceCharacters: 8 * 1024 * 1024,
});

export type TokenMediaFrameSource =
    | { kind: "src"; value: string }
    | { kind: "srcdoc"; value: string };

/** Reject executable/navigation schemes before they reach a browsing context. */
export function isAllowedTokenMediaUrl(value: string): boolean {
    try {
        const url = new URL(value);
        if (url.protocol === "https:") return !url.username && !url.password;
        return (
            url.protocol === "data:" &&
            /^data:(?:text\/html|image\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+)(?:[;,])/i.test(
                value,
            )
        );
    } catch {
        return false;
    }
}
