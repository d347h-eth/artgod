import { normalizeEvmTokenId } from "../evm/token-id.js";

export const METADATA_TOKEN_ID_PLACEHOLDER = "{tokenId}";
const METADATA_URL_OVERRIDE_MAX_LENGTH = 2048;
const INVALID_OVERRIDE = {
    value: null,
    error: `Enter an HTTP(S) origin or a URL with ${METADATA_TOKEN_ID_PLACEHOLDER} in the path or query. Omit credentials and fragments.`,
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
    if (!suffix || suffix === "/") return { value: parsed.origin, error: null };
    if (
        !suffix.includes(METADATA_TOKEN_ID_PLACEHOLDER) ||
        /[{}]/.test(suffix.replaceAll(METADATA_TOKEN_ID_PLACEHOLDER, ""))
    )
        return INVALID_OVERRIDE;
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

/** Shared by inspection and every canonical fetch. Templates need no tokenURI call. */
export async function resolveMetadataUri(
    override: string | null | undefined,
    tokenId: string,
    readUri: () => Promise<string | null>,
): Promise<string | null> {
    if (override?.includes(METADATA_TOKEN_ID_PLACEHOLDER)) {
        const id = normalizeEvmTokenId(tokenId);
        return id === null
            ? null
            : override.replaceAll(METADATA_TOKEN_ID_PLACEHOLDER, id);
    }
    const uri = await readUri();
    if (!uri || !override || !/^https?:\/\//i.test(uri.trim())) return uri;
    let parsed: URL;
    try {
        parsed = new URL(uri);
    } catch {
        return null;
    }
    // Concatenate the parsed path so even a leading // cannot change the destination.
    return override + parsed.pathname + parsed.search;
}
