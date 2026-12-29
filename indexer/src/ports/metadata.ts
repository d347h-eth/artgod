import type { MetadataMediaOverride } from "@artgod/shared/media/metadata-url-override";
import type { TokenMetadata, TokenStandard } from "../domain/metadata.js";
import type { MetadataFetchOptions } from "../domain/metadata-pending.js";

export interface TokenUriResolverPort {
    resolveTokenUri(
        contract: string,
        tokenId: string,
        standard: TokenStandard,
        blockNumber?: number,
    ): Promise<string | null>;
}

/** The origin mapping belongs to this fetch, never to the pending retry record. */
export type MetadataRequestOptions = MetadataFetchOptions & {
    mediaOverride?: MetadataMediaOverride;
};

export interface MetadataFetcherPort {
    fetchMetadata(
        uri: string,
        options?: MetadataRequestOptions,
    ): Promise<TokenMetadata | null>;
}

export const METADATA_PROBE_FAILURE = {
    Redirect: "redirect",
    HttpError: "http_error",
    Timeout: "timeout",
    Transport: "transport",
    InvalidJson: "invalid_json",
    InvalidMetadata: "invalid_metadata",
} as const;
export type MetadataProbeFailure =
    (typeof METADATA_PROBE_FAILURE)[keyof typeof METADATA_PROBE_FAILURE];

export type MetadataProbeResult =
    | { metadata: TokenMetadata; status: number }
    | {
          metadata: null;
          failure: MetadataProbeFailure;
          /** Safe to log. Never include a URL, response text or raw exception. */
          detail: string;
          status?: number;
          retryAfterMs?: number;
      };

/** A background check owns its pacing and backoff across tokens. */
export interface MetadataProbePort {
    probeMetadata(
        uri: string,
        options: MetadataRequestOptions,
        signal: AbortSignal,
    ): Promise<MetadataProbeResult>;
}
