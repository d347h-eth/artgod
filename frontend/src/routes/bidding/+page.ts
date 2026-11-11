import { withTokenGridRecovery } from '$lib/token-grid-load';
import { publicCollectionScopeForLoad } from '$lib/runtime/public-site-context';
import { error, redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';
import { BackendApiError, getCollectionBiddingBidBook, getRuntimeConfig } from '$lib/backend-api';
import { defaultBiddingCollectionSettings } from '$lib/bidding-collection-settings';
import { resolvePreferredCollectionBiddingNavigationHref } from '$lib/bidding-navigation-preferences';
import {
	parseBidBookMakerFilter,
	parseBidBookOwnershipFilter,
	parseCollectionBiddingTraitFilterJoinMode,
	parseShowMutedBidBook
} from '$lib/bidding-query';
import { MEDIA_MODE_QUERY_PARAM, normalizeMediaMode } from '$lib/media-mode';
import { IS_PUBLIC_DEPLOYMENT, publicCollectionTokensPath } from '$lib/runtime/public-deployment';

const loadPage = async ({ parent, fetch, url }: Parameters<PageLoad>[0]) => {
	if (!IS_PUBLIC_DEPLOYMENT) {
		throw error(404, 'Not found');
	}
	const publicScope = publicCollectionScopeForLoad(await parent());

	const preferredHref = resolvePreferredCollectionBiddingNavigationHref(url);
	if (preferredHref) {
		throw redirect(307, preferredHref);
	}

	const mediaMode = normalizeMediaMode(url.searchParams.get(MEDIA_MODE_QUERY_PARAM));

	try {
		// Load bid-book data without exposing bidding job management.
		const [bidBookResponse, runtimeConfigResponse] = await Promise.all([
			getCollectionBiddingBidBook(
				fetch,
				publicScope.chainRef,
				publicScope.collectionRef,
				url.searchParams
			),
			getRuntimeConfig(fetch)
		]);
		return {
			chain: bidBookResponse.chain,
			collection: bidBookResponse.collection,
			biddingSettings: defaultBiddingCollectionSettings(),
			priceTiers: [],
			bidBookLiveRefreshConfig: runtimeConfigResponse.bidding.bidBookLiveRefresh,
			blockExplorer: runtimeConfigResponse.blockExplorer,
			bidBook: bidBookResponse.bidBook,
			tokenOfferCards: bidBookResponse.tokenOfferCards,
			facets: bidBookResponse.traits.facets,
			media: bidBookResponse.media,
			basePath: publicCollectionTokensPath(),
			selectedTraits: bidBookResponse.traits.selected,
			selectedTraitRanges: bidBookResponse.traits.selectedRanges,
			bidScope: bidBookResponse.scopeFilter,
			traitJoinMode: parseCollectionBiddingTraitFilterJoinMode(url.searchParams),
			showMuted: parseShowMutedBidBook(url.searchParams),
			makerFilter: parseBidBookMakerFilter(url.searchParams),
			ownershipFilter: parseBidBookOwnershipFilter(url.searchParams),
			ownStateFilter: null,
			ownBidStateCounts: bidBookResponse.ownBidStateCounts,
			mediaMode,
			requestCursor: url.searchParams.get('cursor')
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
