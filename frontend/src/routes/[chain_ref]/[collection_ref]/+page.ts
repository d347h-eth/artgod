import { optionalBiddingRead } from '$lib/catalog-bidding';
import { withTokenGridRecovery } from '$lib/token-grid-load';
import { publicCollectionScopeForLoad } from '$lib/runtime/public-site-context';
import { error, redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';
import { DEFAULT_PAGE_LIMIT } from '@artgod/shared/config/pagination';
import { COLLECTION_MEDIA_MODE_OPTIONS, COLLECTION_MEDIA_MODES } from '@artgod/shared/extensions';
import {
	BackendApiError,
	getCollectionBiddingPriceTiers,
	getCollectionDetailWithHeaders,
	getRuntimeConfig
} from '$lib/backend-api';
import { forwardQueryCacheResponseHeaders } from '$lib/query-cache-response-headers';
import { defaultBiddingCollectionSettings } from '$lib/bidding-collection-settings';
import { withQuery } from '$lib/route-paths';
import {
	IS_PUBLIC_DEPLOYMENT,
	matchesPublicCollectionRoute,
	publicCollectionTokensPath
} from '$lib/runtime/public-deployment';
import { IS_ADMIN_FRONTEND_TARGET } from '$lib/runtime/frontend-target';
import {
	normalizeTokenBrowserParams,
	parseCollectionTokenStatus,
	parseDisplayMode
} from '$lib/token-browser-query';

const loadPage = async ({ parent, fetch, params, setHeaders, url }: Parameters<PageLoad>[0]) => {
	const layout = await parent();
	if (IS_PUBLIC_DEPLOYMENT) {
		const publicScope = publicCollectionScopeForLoad(layout);
		if (!matchesPublicCollectionRoute(publicScope, params.chain_ref, params.collection_ref)) {
			throw error(404, 'Not found');
		}
		throw redirect(307, withQuery(publicCollectionTokensPath(), url.searchParams));
	}

	if (IS_ADMIN_FRONTEND_TARGET) {
		return {
			chain: null,
			collection: null,
			tokens: {
				items: [],
				prevCursor: null,
				nextCursor: null,
				limit: DEFAULT_PAGE_LIMIT,
				totalItems: 0,
				rangeStart: 0,
				rangeEnd: 0,
				currentPage: 0,
				totalPages: 0
			},
			media: {
				selectedMode: COLLECTION_MEDIA_MODES.Snapshot,
				defaultMode: COLLECTION_MEDIA_MODES.Snapshot,
				availableModes: [COLLECTION_MEDIA_MODE_OPTIONS.Snapshot],
				preference: null
			},
			facets: [],
			selectedTraits: [],
			selectedTraitRanges: [],
			basePath: '/',
			requestCursor: null,
			tokenStatus: 'listed' as const,
			displayMode: 'grid' as const,
			biddingSettings: defaultBiddingCollectionSettings(),
			priceTiers: []
		};
	}

	const tokenStatus = parseCollectionTokenStatus(url.searchParams.get('token_status'));
	const query = normalizeTokenBrowserParams(url.searchParams, tokenStatus);
	const displayMode = parseDisplayMode(url.searchParams.get('mode'));

	try {
		const [responseWithHeaders, priceTiersResponse, runtimeConfigResponse] = await Promise.all([
			getCollectionDetailWithHeaders(fetch, params.chain_ref, params.collection_ref, query),
			optionalBiddingRead(
				getCollectionBiddingPriceTiers(fetch, params.chain_ref, params.collection_ref)
			),
			getRuntimeConfig(fetch)
		]);
		forwardQueryCacheResponseHeaders(setHeaders, responseWithHeaders.headers);
		const response = responseWithHeaders.payload;
		return {
			chain: response.chain,
			collection: response.collection,
			media: response.media,
			tokens: response.tokens,
			facets: response.traits.facets,
			selectedTraits: response.traits.selected,
			selectedTraitRanges: response.traits.selectedRanges,
			basePath: `/${response.chain.slug}/${response.collection.slug}`,
			requestCursor: query.get('cursor') ?? null,
			tokenStatus,
			displayMode,
			biddingAvailable: priceTiersResponse !== null,
			biddingSettings: priceTiersResponse?.settings ?? defaultBiddingCollectionSettings(),
			priceTiers: priceTiersResponse?.tiers ?? [],
			trustOpenSeaSignedZoneTraitOffers:
				runtimeConfigResponse.bidding.trustOpenSeaSignedZoneTraitOffers,
			bidBookLiveRefreshConfig: runtimeConfigResponse.bidding.bidBookLiveRefresh,
			blockExplorer: runtimeConfigResponse.blockExplorer
		};
	} catch (cause) {
		toKitError(cause);
	}
};

export const load = withTokenGridRecovery(loadPage);

function toKitError(cause: unknown): never {
	if (cause instanceof BackendApiError) {
		throw error(cause.status, cause.message);
	}
	throw error(500, 'Backend request failed');
}
