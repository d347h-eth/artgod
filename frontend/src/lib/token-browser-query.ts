import { appendCatalogScope, copyCatalogScope, type CatalogScope } from '$lib/collection-view';
import { DEFAULT_PAGE_LIMIT, PAGINATION_QUERY_PARAMS } from '@artgod/shared/config/pagination';
import { COLLECTION_MEDIA_QUERY_PARAMS } from '@artgod/shared/extensions';
import {
	COLLECTION_DETAIL_QUERY_PARAMS,
	TOKEN_BROWSER_STATUS,
	type TokenBrowserStatus
} from '@artgod/shared/types/browse';
import type { ApiTokenAttribute, ApiTraitRangeFilter } from '$lib/api-types';
import {
	appendCollectionMediaParams,
	appendMediaModeParam,
	appendNormalizedMediaPreferenceParam,
	normalizeMediaMode,
	type CollectionMediaPreferenceInput
} from '$lib/media-mode';
import { normalizeBasePath, sameOriginPath, withQuery } from '$lib/route-paths';
import {
	appendNormalizedTraitParams,
	appendNormalizedTraitRangeParams,
	appendTraitParams,
	appendTraitRangeParams
} from '$lib/trait-filters';

export const TOKEN_STATUS_QUERY_PARAM = COLLECTION_DETAIL_QUERY_PARAMS.TokenStatus;
export const TOKEN_BROWSER_DISPLAY_MODES = {
	Grid: 'grid',
	Table: 'table'
} as const;
export type TokenBrowserDisplayMode =
	(typeof TOKEN_BROWSER_DISPLAY_MODES)[keyof typeof TOKEN_BROWSER_DISPLAY_MODES];
export const COLLECTION_TOKEN_STATUS_FILTERS = [
	TOKEN_BROWSER_STATUS.Listed,
	TOKEN_BROWSER_STATUS.All
] as const;
export type CollectionTokenStatus = (typeof COLLECTION_TOKEN_STATUS_FILTERS)[number];

export function normalizeTokenBrowserParams(
	raw: URLSearchParams,
	tokenStatus: TokenBrowserStatus
): URLSearchParams {
	const params = copyCatalogScope(new URLSearchParams(), raw);

	const limit = raw.get(PAGINATION_QUERY_PARAMS.Limit);
	params.set(
		PAGINATION_QUERY_PARAMS.Limit,
		limit && /^\d+$/.test(limit) ? limit : String(DEFAULT_PAGE_LIMIT)
	);

	const cursor = raw.get(PAGINATION_QUERY_PARAMS.Cursor);
	if (cursor && cursor.trim()) {
		params.set(PAGINATION_QUERY_PARAMS.Cursor, cursor.trim());
	}

	params.set(TOKEN_STATUS_QUERY_PARAM, tokenStatus);
	appendMediaModeParam(
		params,
		normalizeMediaMode(raw.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaMode))
	);
	appendNormalizedMediaPreferenceParam(
		params,
		raw.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference)
	);
	appendNormalizedTraitParams(params, raw);
	appendNormalizedTraitRangeParams(params, raw);

	return params;
}

export function buildTokenBrowserQuery(params: {
	limit: number;
	displayMode: TokenBrowserDisplayMode;
	tokenStatus: TokenBrowserStatus;
	selectedTraits: ApiTokenAttribute[];
	selectedTraitRanges: ApiTraitRangeFilter[];
	catalogScope?: CatalogScope | null;
	mediaMode?: string | null;
	mediaPreference?: CollectionMediaPreferenceInput;
	cursor?: string | null;
}): URLSearchParams {
	const query = appendCatalogScope(new URLSearchParams(), params.catalogScope);
	query.set(PAGINATION_QUERY_PARAMS.Limit, String(params.limit));
	query.set('mode', params.displayMode);
	query.set(TOKEN_STATUS_QUERY_PARAM, params.tokenStatus);
	appendCollectionMediaParams(query, {
		mediaMode: params.mediaMode ?? null,
		mediaPreference: params.mediaPreference ?? null
	});
	if (params.cursor?.trim()) {
		query.set(PAGINATION_QUERY_PARAMS.Cursor, params.cursor.trim());
	}
	appendTraitParams(query, params.selectedTraits);
	appendTraitRangeParams(query, params.selectedTraitRanges);
	return query;
}

export function buildTokenBrowserHref(params: {
	basePath: string;
	limit: number;
	displayMode: TokenBrowserDisplayMode;
	tokenStatus: TokenBrowserStatus;
	selectedTraits: ApiTokenAttribute[];
	selectedTraitRanges: ApiTraitRangeFilter[];
	catalogScope?: CatalogScope | null;
	mediaMode?: string | null;
	mediaPreference?: CollectionMediaPreferenceInput;
	cursor?: string | null;
}): string {
	return withQuery(normalizeBasePath(params.basePath), buildTokenBrowserQuery(params));
}

export function buildOwnerTokensHref(params: {
	basePath: string;
	selectedTraits: ApiTokenAttribute[];
	selectedTraitRanges: ApiTraitRangeFilter[];
	catalogScope?: CatalogScope | null;
	mediaMode?: string | null;
	mediaPreference?: CollectionMediaPreferenceInput;
	limit?: number;
	displayMode?: TokenBrowserDisplayMode;
	cursor?: string | null;
}): string {
	const limit = params.limit ?? DEFAULT_PAGE_LIMIT;
	const displayMode = params.displayMode ?? TOKEN_BROWSER_DISPLAY_MODES.Grid;
	const cursor = params.cursor ?? null;

	if (
		!params.catalogScope &&
		limit === DEFAULT_PAGE_LIMIT &&
		displayMode === TOKEN_BROWSER_DISPLAY_MODES.Grid &&
		!cursor?.trim() &&
		params.selectedTraits.length === 0 &&
		params.selectedTraitRanges.length === 0 &&
		!(params.mediaMode ?? '').trim() &&
		mediaPreferenceUsesDefault(params.mediaPreference ?? null)
	) {
		return params.basePath;
	}

	return buildTokenBrowserHref({
		basePath: params.basePath,
		limit,
		displayMode,
		tokenStatus: TOKEN_BROWSER_STATUS.ListedThenUnlisted,
		selectedTraits: params.selectedTraits,
		selectedTraitRanges: params.selectedTraitRanges,
		catalogScope: params.catalogScope,
		mediaMode: params.mediaMode ?? null,
		mediaPreference: params.mediaPreference ?? null,
		cursor
	});
}

function mediaPreferenceUsesDefault(preference: CollectionMediaPreferenceInput): boolean {
	return (
		preference === null ||
		(typeof preference === 'object' && preference.enabled === preference.defaultEnabled)
	);
}

export function buildTokenDetailHref(params: {
	basePath: string;
	tokenId: string;
	catalogScope?: CatalogScope | null;
	mediaMode?: string | null;
	mediaPreference?: CollectionMediaPreferenceInput;
	returnPath?: string | null;
	returnQuery?: string | null;
}): string {
	const query = appendCatalogScope(new URLSearchParams(), params.catalogScope);
	appendCollectionMediaParams(query, {
		mediaMode: params.mediaMode ?? null,
		mediaPreference: params.mediaPreference ?? null
	});
	// Token pages resolve their own view. The collection return link uses the original browsing scope.
	const returnQuery = params.returnQuery ?? (params.returnPath ? query.toString() : null);
	if (params.returnPath?.trim()) {
		query.set('returnPath', params.returnPath.trim());
	}
	if (returnQuery?.trim()) {
		query.set('returnQuery', returnQuery.trim());
	}
	const suffix = query.toString();
	return withQuery(
		normalizeBasePath(params.basePath) === '/'
			? `/${encodeURIComponent(params.tokenId)}`
			: `${normalizeBasePath(params.basePath)}/${encodeURIComponent(params.tokenId)}`,
		suffix
	);
}

// Both token routes receive path and query separately from the token browser.
export function tokenReturnState({ searchParams, origin }: URL) {
	const backPath = sameOriginPath(searchParams.get('returnPath'), origin)?.pathname ?? null;
	const query = searchParams.get('returnQuery')?.trim();
	const cursor = searchParams.get('returnCursor')?.trim();
	return {
		backPath,
		backQuery: query || (cursor ? new URLSearchParams({ cursor }).toString() : null)
	};
}

export function parseDisplayMode(raw: string | null): TokenBrowserDisplayMode {
	if (raw?.trim().toLowerCase() === TOKEN_BROWSER_DISPLAY_MODES.Table) {
		return TOKEN_BROWSER_DISPLAY_MODES.Table;
	}
	return TOKEN_BROWSER_DISPLAY_MODES.Grid;
}

export function parseCollectionTokenStatus(raw: string | null): CollectionTokenStatus {
	if (raw?.trim().toLowerCase() === TOKEN_BROWSER_STATUS.All) {
		return TOKEN_BROWSER_STATUS.All;
	}
	return TOKEN_BROWSER_STATUS.Listed;
}
