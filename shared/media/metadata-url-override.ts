import { TOKEN_METADATA_PREFERRED_IMAGE_SOURCE_FIELDS } from "./token-metadata-image-source.js";
import { TOKEN_METADATA_PREFERRED_ANIMATION_SOURCE_FIELDS } from "./token-metadata-animation-source.js";
import { ipfsResourcePath } from "./token-resource-uri.js";
import { normalizeEvmTokenId } from "../evm/token-id.js";

export const METADATA_TOKEN_ID_PLACEHOLDER = "{tokenId}";
const METADATA_URL_OVERRIDE_MAX_LENGTH = 2048;
const INVALID_OVERRIDE = {
    value: null,
    error: `Enter an HTTP(S) base URL or a template with ${METADATA_TOKEN_ID_PLACEHOLDER} in the path or query. Omit credentials and fragments.`,
};

/** Only the operator chooses the destination. Token IDs may never change its origin. */
export function parseMetadataUrlOverride(input: unknown): {
    value: string | null;
    error: string | null;
} {
    if (input == null || (typeof input === "string" && !input.trim()))
        return { value: null, error: null };
    if (typeof input !== "string") return INVALID_OVERRIDE;
    const value = input.trim();
    if (value.length > METADATA_URL_OVERRIDE_MAX_LENGTH)
        return {
            value: null,
            error: `Use at most ${METADATA_URL_OVERRIDE_MAX_LENGTH} characters.`,
        };
    const match = /^(https?:\/\/[^/?#@{}]+)(.*)$/i.exec(value);
    if (!match || /[\s\\#\x00-\x1f]/.test(value)) return INVALID_OVERRIDE;
    const [, origin, suffix] = match;
    let parsed: URL;
    try {
        parsed = new URL(origin);
    } catch {
        return INVALID_OVERRIDE;
    }
    if (/[{}]/.test(suffix.replaceAll(METADATA_TOKEN_ID_PLACEHOLDER, "")))
        return INVALID_OVERRIDE;
    if (!suffix.includes(METADATA_TOKEN_ID_PLACEHOLDER)) {
        if (suffix.includes("?")) return INVALID_OVERRIDE;
        // Both metadata and same-origin media append an absolute path and
        // their own query. Keep the operator's directory prefix exactly once.
        return {
            value: parsed.origin + suffix.replace(/\/+$/, ""),
            error: null,
        };
    }
    // URL parsing normalizes dot segments, which can silently erase the ID.
    const template = new URL(
        value.replaceAll(METADATA_TOKEN_ID_PLACEHOLDER, "0"),
    );
    if (
        template.href ===
        new URL(value.replaceAll(METADATA_TOKEN_ID_PLACEHOLDER, "1")).href
    )
        return INVALID_OVERRIDE;
    return { value: parsed.origin + suffix, error: null };
}

/** Only an HTTP token URI supplies a matching origin. IPFS media use the base
 * directly, even when the image and metadata are in different CID trees. */
export type MetadataMediaOverride = {
    source: string | null;
    destination: string;
};
export type MetadataSource = {
    uri: string;
    mediaOverride?: MetadataMediaOverride;
};

/** Shared by inspection and every canonical fetch. Templates need no tokenURI call. */
export async function resolveMetadataSource(
    override: string | null | undefined,
    tokenId: string,
    readUri: () => Promise<string | null>,
): Promise<MetadataSource | null> {
    if (override?.includes(METADATA_TOKEN_ID_PLACEHOLDER)) {
        const id = normalizeEvmTokenId(tokenId);
        return id === null
            ? null
            : { uri: override.replaceAll(METADATA_TOKEN_ID_PLACEHOLDER, id) };
    }
    const uri = await readUri();
    if (!uri) return null;
    if (!override) return { uri };
    if (!/^https?:\/\//i.test(uri.trim())) {
        return {
            uri: overrideIpfsUri(uri, override),
            mediaOverride: { source: null, destination: override },
        };
    }
    let parsed: URL;
    try {
        parsed = new URL(uri);
    } catch {
        return null;
    }
    // Concatenate the parsed path so even a leading // cannot change the destination.
    return {
        uri: override + parsed.pathname + parsed.search,
        mediaOverride: { source: parsed.origin, destination: override },
    };
}

/** Also used when an operator selects a custom media field after inspection. */
export function overrideIpfsUri(uri: string, base?: string | null): string {
    if (!base || base.includes(METADATA_TOKEN_ID_PLACEHOLDER)) return uri;
    const path = ipfsResourcePath(uri);
    return path === null ? uri : base + "/" + path;
}

/** Apply the same rule to preview fields and to the media selected for storage. */
function resolveMetadataMediaUri(
    value: string,
    override: MetadataMediaOverride,
): string {
    if (!/^https?:\/\//i.test(value.trim())) {
        return overrideIpfsUri(value, override.destination);
    }
    if (!override.source || override.source === override.destination)
        return value;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return value;
    }
    if (url.origin !== override.source || url.username || url.password)
        return value;
    return override.destination + url.pathname + url.search + url.hash;
}

/** Rewrite top-level IPFS and matching HTTP media through the collection base.
 * Preserve independent CDNs, inline content, links, traits and debug payloads. */
export function overrideMetadataMedia(
    metadata: Record<string, unknown>,
    override?: MetadataMediaOverride,
): Record<string, unknown> {
    if (!override) return metadata;
    let result = metadata;
    for (const field of [
        ...TOKEN_METADATA_PREFERRED_IMAGE_SOURCE_FIELDS,
        ...TOKEN_METADATA_PREFERRED_ANIMATION_SOURCE_FIELDS,
    ]) {
        const value = metadata[field];
        if (typeof value !== "string") continue;
        const effective = resolveMetadataMediaUri(value, override);
        if (effective === value) continue;
        if (result === metadata) result = { ...metadata };
        result[field] = effective;
    }
    return result;
}
