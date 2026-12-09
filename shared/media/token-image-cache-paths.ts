export const TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX = "/media/token-images";

// Returns true for root-relative URLs served by the backend token-image static route.
export function isTokenImageCachePublicPath(value: string): boolean {
    return (
        value === TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX ||
        value.startsWith(`${TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX}/`)
    );
}

// Builds the root-relative URL stored in read-model rows for cached images.
export function buildTokenImageCachePublicPath(relativePath: string): string {
    const normalized = relativePath
        .split(/[\\/]+/)
        .filter(Boolean)
        .map((part) => encodeURIComponent(part))
        .join("/");
    return `${TOKEN_IMAGE_CACHE_PUBLIC_PATH_PREFIX}/${normalized}`;
}

/** Numeric storage identity from a decoded, traversal-free relative cache path. */
export function tokenImageCachePathScope(
    relativePath: string,
): { chainId: number; collectionId: number } | null {
    const parts = relativePath.split("/");
    if (
        parts.length < 4 ||
        parts.some(
            (part) =>
                !part || part === "." || part === ".." || part.includes("\\"),
        )
    )
        return null;
    const [chain, collection] = parts;
    if (!/^[1-9][0-9]*$/.test(chain!) || !/^[1-9][0-9]*$/.test(collection!))
        return null;
    const chainId = Number(chain),
        collectionId = Number(collection);
    return Number.isSafeInteger(chainId) && Number.isSafeInteger(collectionId)
        ? { chainId, collectionId }
        : null;
}
