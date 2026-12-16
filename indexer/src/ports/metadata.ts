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
