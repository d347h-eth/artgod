import { logger } from "@artgod/shared/utils";
import type { Metrics } from "@artgod/shared/observability/metrics";
import {
    METADATA_PROBE_FAILURE as FAILURE,
    type MetadataFetcherPort,
    type MetadataProbePort,
    type MetadataProbeResult,
    type MetadataRequestOptions,
} from "../../ports/metadata.js";
import {
    overrideIpfsUri,
    overrideMetadataMedia,
} from "@artgod/shared/media/metadata-url-override";
import {
    TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD,
    TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD_FRAGMENT,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD,
    type MetadataAttribute,
    type TokenMetadata,
} from "../../domain/metadata.js";
import {
    DEFAULT_IPFS_GATEWAY_ORIGIN,
    parseJsonDataUriText,
    resolveTokenResourceUri,
} from "@artgod/shared/media/token-resource-uri";
import { selectTokenMetadataAnimationSource } from "@artgod/shared/media/token-metadata-animation-source";
import { selectTokenMetadataImageSource } from "@artgod/shared/media/token-metadata-image-source";
import { getDefaultHttpFetchResilienceConfig } from "@artgod/shared/config/http-fetch-resilience";
import {
    fetchTokenMetadataResponse,
    HTTP_REDIRECT_MODE,
    isHttpRedirect,
    readRetryAfterMs,
    requestTokenMetadata,
    type HttpFetchResilienceConfig,
} from "@artgod/shared/network/http-fetch-resilience";

// Node fetch wraps DNS, TLS and socket errors in TypeError.cause. Its message
// and JSON parser messages can contain arbitrary upstream content.
function transportDetail(error: unknown): string {
    const cause = error instanceof Error ? (error.cause ?? error) : error;
    const code =
        cause && typeof cause === "object" && "code" in cause
            ? cause.code
            : undefined;
    return typeof code === "string" &&
        /^(?:E[A-Z]|UND_ERR_|CERT_|UNABLE_|DEPTH_)[A-Z0-9_]{1,60}$/.test(code)
        ? code
        : "Metadata transfer failed";
}

export type HttpMetadataFetcherConfig = {
    timeoutMs?: number;
    ipfsGateway?: string;
    fetchResilience?: HttpFetchResilienceConfig;
    metrics?: Metrics;
};

export class HttpMetadataFetcher
    implements MetadataFetcherPort, MetadataProbePort
{
    private fetchResilience: HttpFetchResilienceConfig;
    private ipfsGatewayOrigin: string;
    private metrics?: Metrics;

    constructor(config: HttpMetadataFetcherConfig = {}) {
        const defaultFetchResilience = getDefaultHttpFetchResilienceConfig();
        this.fetchResilience = config.fetchResilience ?? {
            ...defaultFetchResilience,
            requestTimeoutMs:
                config.timeoutMs ?? defaultFetchResilience.requestTimeoutMs,
        };
        this.ipfsGatewayOrigin =
            config.ipfsGateway ?? DEFAULT_IPFS_GATEWAY_ORIGIN;
        this.metrics = config.metrics;
    }

    /** One HTTP request. Keep the deadline and shutdown signal attached to the body too. */
    async probeMetadata(
        uri: string,
        options: MetadataRequestOptions,
        signal: AbortSignal,
    ): Promise<MetadataProbeResult> {
        const deadline = AbortSignal.any([
            signal,
            AbortSignal.timeout(this.fetchResilience.requestTimeoutMs),
        ]);
        let status: number | undefined;
        let raw: unknown;
        try {
            const response = await requestTokenMetadata(uri, {
                redirect: HTTP_REDIRECT_MODE.Manual,
                signal: deadline,
            });
            status = response.status;
            if (!response.ok) {
                await response.body?.cancel().catch(() => undefined);
                const redirect = isHttpRedirect(status);
                return {
                    metadata: null,
                    failure: redirect ? FAILURE.Redirect : FAILURE.HttpError,
                    detail: redirect
                        ? "Redirect not followed"
                        : `HTTP ${status}`,
                    status,
                    retryAfterMs: readRetryAfterMs(response.headers),
                };
            }
            raw = await response.json();
            deadline.throwIfAborted();
        } catch (error) {
            signal.throwIfAborted();
            if (deadline.aborted)
                return {
                    metadata: null,
                    status,
                    failure: FAILURE.Timeout,
                    detail:
                        status === undefined
                            ? "Timed out awaiting headers"
                            : "Timed out reading response body",
                };
            if (status !== undefined && error instanceof SyntaxError)
                return {
                    metadata: null,
                    status,
                    failure: FAILURE.InvalidJson,
                    detail: "Response body is not valid JSON",
                };
            return {
                metadata: null,
                status,
                failure: FAILURE.Transport,
                detail: transportDetail(error),
            };
        }
        try {
            const metadata = Array.isArray(raw)
                ? null
                : this.normalize(uri, raw, options);
            if (metadata) return { metadata, status };
        } catch {
            // Preserve the status without exposing the rejected document.
        }
        return {
            metadata: null,
            status,
            failure: FAILURE.InvalidMetadata,
            detail: "Invalid metadata document",
        };
    }

    private normalize(
        uri: string,
        raw: unknown,
        options?: MetadataRequestOptions,
    ) {
        return normalizeMetadata(uri, raw, {
            ...options,
            imageSourceField: options?.imageSourceField ?? null,
            ipfsGatewayOrigin: this.ipfsGatewayOrigin,
        });
    }

    async fetchMetadata(
        uri: string,
        options?: MetadataRequestOptions,
    ): Promise<TokenMetadata | null> {
        const resolved = resolveTokenResourceUri(uri, {
            ipfsGatewayOrigin: this.ipfsGatewayOrigin,
        });
        if (!resolved) {
            this.metrics?.increment("metadata.fetch.failure", 1, {
                reason: "unsupported_uri",
            });
            logger.debug("Metadata fetch skipped (unsupported URI)", {
                component: "MetadataFetcher",
                action: "fetchMetadata",
                uri,
            });
            return null;
        }

        const start = Date.now();
        try {
            const raw = resolved.startsWith("data:")
                ? parseDataUri(resolved)
                : await fetchJson(resolved, this.fetchResilience);
            const metadata = this.normalize(uri, raw, options);
            if (!metadata) {
                this.metrics?.increment("metadata.fetch.failure", 1, {
                    reason: "invalid_json",
                });
                return null;
            }
            this.metrics?.increment("metadata.fetch.success", 1);
            this.metrics?.histogram(
                "metadata.fetch.latency",
                Date.now() - start,
                { result: "ok" },
            );
            return metadata;
        } catch (error) {
            this.metrics?.increment("metadata.fetch.failure", 1, {
                reason: "error",
            });
            this.metrics?.histogram(
                "metadata.fetch.latency",
                Date.now() - start,
                { result: "error" },
            );
            logger.debug("Metadata fetch failed", {
                component: "MetadataFetcher",
                action: "fetchMetadata",
                uri,
                error: String(error),
            });
            return null;
        }
    }
}

async function fetchJson(
    uri: string,
    fetchResilience: HttpFetchResilienceConfig,
): Promise<unknown> {
    const response = await fetchTokenMetadataResponse({
        input: uri,
        config: fetchResilience,
    });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    return response.json();
}

function parseDataUri(uri: string): unknown {
    return JSON.parse(parseJsonDataUriText(uri));
}

function normalizeMetadata(
    uri: string,
    raw: unknown,
    options: MetadataRequestOptions & {
        ipfsGatewayOrigin: string;
    },
): TokenMetadata | null {
    if (!raw || typeof raw !== "object") return null;
    const data = overrideMetadataMedia(
        raw as Record<string, unknown>,
        options.mediaOverride,
    );
    const attributes = normalizeMetadataAttributes(data);
    const imageSource = selectTokenMetadataImageSource({
        metadata: data,
        requestedField: options.imageSourceField,
        ipfsGatewayOrigin: options.ipfsGatewayOrigin,
    });
    const animationSource =
        options.animationSourceField === null
            ? null
            : selectTokenMetadataAnimationSource({
                  metadata: data,
                  requestedField: options.animationSourceField,
                  ipfsGatewayOrigin: options.ipfsGatewayOrigin,
              });

    // Custom fields can still contain IPFS references after the standard fields are rewritten.
    const mediaUrl = (value?: string) =>
        value && overrideIpfsUri(value, options.mediaOverride?.destination);
    return {
        uri,
        name: asString(data.name),
        description: asString(data.description),
        image: mediaUrl(imageSource?.value),
        animationUrl: mediaUrl(animationSource?.value),
        externalUrl: asString(data.external_url ?? data.externalUrl),
        attributes,
        rawJson: JSON.stringify(raw),
    };
}

function normalizeMetadataAttributes(
    data: Record<string, unknown>,
): MetadataAttribute[] {
    const attributes = normalizeAttributes(
        data[TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Attributes],
        { allowGenericTraitKeys: false },
    );
    // Standard metadata can legitimately repeat a key for different values.
    // Keep the complete explicit list; persistence owns exact-pair deduplication.
    if (attributes) return attributes;

    const traits = normalizeAttributes(
        data[TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Traits],
        { allowGenericTraitKeys: false },
    );
    if (traits && !hasDuplicateTraitType(traits)) return traits;

    // Some generators flatten named features into repeated generic trait labels.
    // Preserve the richer features fallback, but retain a multivalued traits
    // list when it is the only declared source of attributes.
    return (
        normalizeAttributeObjectMap(
            data[TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Features],
        ) ??
        traits ??
        normalizeHeuristicAttributes(data)
    );
}

function normalizeHeuristicAttributes(
    data: Record<string, unknown>,
): MetadataAttribute[] {
    for (const [fieldName, value] of Object.entries(data)) {
        if (isKnownAttributeContainerField(fieldName)) continue;
        const allowGenericTraitKeys =
            isLikelyAttributeContainerFieldName(fieldName);
        if (allowGenericTraitKeys) {
            const objectMapAttributes = normalizeAttributeObjectMap(value);
            if (objectMapAttributes) {
                return objectMapAttributes;
            }
        }
        if (
            !allowGenericTraitKeys &&
            !hasExplicitTraitKeyAttributeCandidate(value)
        ) {
            continue;
        }
        const attributes = normalizeAttributes(value, {
            allowGenericTraitKeys,
        });
        // Unrecognized containers still need unambiguous keys before they can
        // be inferred as traits; multivalued support belongs to declared lists.
        if (attributes && !hasDuplicateTraitType(attributes)) {
            return attributes;
        }
    }
    return [];
}

function normalizeAttributes(
    value: unknown,
    options: { allowGenericTraitKeys: boolean },
): MetadataAttribute[] | null {
    if (!Array.isArray(value)) return null;
    const out: MetadataAttribute[] = [];
    for (const item of value) {
        if (!item || typeof item !== "object") continue;
        const record = item as Record<string, unknown>;
        const traitType = asString(
            firstDefined(record, ATTRIBUTE_TRAIT_TYPE_FIELD_PRIORITY) ??
                (options.allowGenericTraitKeys
                    ? firstDefined(
                          record,
                          GENERIC_ATTRIBUTE_TRAIT_TYPE_FIELD_PRIORITY,
                      )
                    : undefined),
        );
        const displayType = asString(
            firstDefined(record, ATTRIBUTE_DISPLAY_TYPE_FIELD_PRIORITY),
        );
        const rawValue = firstDefined(record, ATTRIBUTE_VALUE_FIELD_PRIORITY);
        if (
            rawValue === null ||
            rawValue === undefined ||
            typeof rawValue === "object"
        ) {
            continue;
        }
        out.push({
            traitType,
            displayType,
            value: rawValue as string | number | boolean,
        });
    }
    return out.length > 0 ? out : null;
}

function normalizeAttributeObjectMap(
    value: unknown,
): MetadataAttribute[] | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return null;
    }
    const out: MetadataAttribute[] = [];
    for (const [key, rawValue] of Object.entries(
        value as Record<string, unknown>,
    )) {
        const traitType = key.trim();
        if (!traitType) continue;
        if (
            rawValue === null ||
            rawValue === undefined ||
            typeof rawValue === "object"
        ) {
            continue;
        }
        out.push({
            traitType,
            value: rawValue as string | number | boolean,
        });
    }
    return out.length > 0 ? out : null;
}

function hasDuplicateTraitType(
    attributes: readonly MetadataAttribute[],
): boolean {
    const seen = new Set<string>();
    for (const attribute of attributes) {
        const traitType = attribute.traitType?.trim();
        if (!traitType) continue;
        if (seen.has(traitType)) return true;
        seen.add(traitType);
    }
    return false;
}

function asString(value: unknown): string | undefined {
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    return undefined;
}

function firstDefined(
    record: Record<string, unknown>,
    fields: readonly TokenMetadataAttributeItemField[],
): unknown {
    for (const field of fields) {
        if (record[field] !== undefined) {
            return record[field];
        }
    }
    return undefined;
}

function hasExplicitTraitKeyAttributeCandidate(value: unknown): boolean {
    if (!Array.isArray(value)) return false;
    return value.some((item) => {
        if (!item || typeof item !== "object") return false;
        const record = item as Record<string, unknown>;
        return (
            firstDefined(record, ATTRIBUTE_TRAIT_TYPE_FIELD_PRIORITY) !==
                undefined &&
            firstDefined(record, ATTRIBUTE_VALUE_FIELD_PRIORITY) !== undefined
        );
    });
}

function isKnownAttributeContainerField(fieldName: string): boolean {
    return (
        fieldName === TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Attributes ||
        fieldName === TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Features ||
        fieldName === TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD.Traits
    );
}

function isLikelyAttributeContainerFieldName(fieldName: string): boolean {
    const normalized = fieldName.toLowerCase();
    return ATTRIBUTE_CONTAINER_FIELD_FRAGMENTS.some((fragment) =>
        normalized.includes(fragment),
    );
}

type TokenMetadataAttributeItemField = ValueOf<
    typeof TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD
>;

type ValueOf<T> = T[keyof T];

const ATTRIBUTE_TRAIT_TYPE_FIELD_PRIORITY = [
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitType,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitTypeCamel,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Trait,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitName,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitNameCamel,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.AttributeType,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.AttributeTypeCamel,
] as const;

const GENERIC_ATTRIBUTE_TRAIT_TYPE_FIELD_PRIORITY = [
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Type,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Key,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Name,
] as const;

const ATTRIBUTE_DISPLAY_TYPE_FIELD_PRIORITY = [
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.DisplayType,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.DisplayTypeCamel,
] as const;

const ATTRIBUTE_VALUE_FIELD_PRIORITY = [
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.Value,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitValue,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.TraitValueCamel,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.AttributeValue,
    TOKEN_METADATA_ATTRIBUTE_ITEM_FIELD.AttributeValueCamel,
] as const;

const ATTRIBUTE_CONTAINER_FIELD_FRAGMENTS = [
    TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD_FRAGMENT.Attribute,
    TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD_FRAGMENT.Feature,
    TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD_FRAGMENT.Trait,
    TOKEN_METADATA_ATTRIBUTE_CONTAINER_FIELD_FRAGMENT.Property,
] as const;
