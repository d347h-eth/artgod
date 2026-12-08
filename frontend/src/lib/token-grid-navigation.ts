import { browser } from '$app/env';
import { navigating, page } from '$app/state';
import type { ApiCollectionMediaState } from '$lib/api-types';
import {
	COLLECTION_BIDDING_BID_SCOPE_FILTER,
	parseBidBookMakerFilter,
	parseBidBookOwnershipFilter,
	parseBidBookOwnStateFilter,
	parseBidBookPriceTierFilter,
	parseCollectionBiddingBidScopeFilter,
	parseShowMutedBidBook
} from '$lib/bidding-query';
import { copyCatalogScope } from '$lib/collection-view';
import { traitFilterPaginationSignatureParts } from '$lib/components/pagination-window';
import {
	MEDIA_MODE_QUERY_PARAM,
	MEDIA_PREFERENCE_QUERY_PARAM,
	normalizeMediaPreference,
	resolveInitialMediaMode
} from '$lib/media-mode';
import { IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT } from '$lib/runtime/public-deployment';
import { parseCollectionTokenStatus, TOKEN_STATUS_QUERY_PARAM } from '$lib/token-browser-query';
import { parseSelectedTraitRanges, parseSelectedTraits } from '$lib/trait-filters';

type RouteTarget = { route: { id: string | null }; url: URL };

export function isRetryableGridStatus(status: number): boolean {
	return status >= 500 || status === 429;
}

export function isTokenGridRoute({ route, url }: RouteTarget): boolean {
	const id = route.id;
	if (!id) return false;
	if (id.endsWith('/bidding'))
		return (
			parseCollectionBiddingBidScopeFilter(url.searchParams) ===
			COLLECTION_BIDDING_BID_SCOPE_FILTER.Token
		);
	return (
		id === '/[chain_ref]/[collection_ref]' ||
		id.endsWith('/holders/[owner_ref]') ||
		(id === '/' && IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT)
	);
}

function gridQuery(url: URL, media: ApiCollectionMediaState) {
	const params = url.searchParams;
	const traits = parseSelectedTraits(params);
	const ranges = parseSelectedTraitRanges(params);
	// Cursors grow the existing window. Media choices can change a thumbnail without
	// changing which NFT, link or price belongs at that position.
	const resultKey = JSON.stringify([
		url.pathname,
		copyCatalogScope(new URLSearchParams(), params).toString(),
		parseCollectionTokenStatus(params.get(TOKEN_STATUS_QUERY_PARAM)),
		parseCollectionBiddingBidScopeFilter(params),
		parseBidBookMakerFilter(params),
		parseBidBookOwnershipFilter(params),
		parseBidBookOwnStateFilter(params),
		parseBidBookPriceTierFilter(params),
		parseShowMutedBidBook(params),
		...traitFilterPaginationSignatureParts({ traits, ranges })
	]);
	return {
		resultKey,
		traits,
		ranges,
		mode: resolveInitialMediaMode({
			requestedMode: params.get(MEDIA_MODE_QUERY_PARAM),
			availableModes: media.availableModes,
			defaultMode: media.defaultMode
		}),
		preference:
			normalizeMediaPreference(params.get(MEDIA_PREFERENCE_QUERY_PARAM)) ??
			media.preference?.defaultEnabled
	};
}

/** Project the router's latest intent onto the mounted grid. Only page data owns settled results. */
export function readTokenGridRefresh(media: ApiCollectionMediaState) {
	if (!browser) return null;
	const lastSuccessfulQuery = page.data.tokenGridLastSuccessfulQuery;
	const { from, to } = navigating;
	const destination =
		from && to && (from.route.id === to.route.id || isTokenGridRoute(to)) ? to.url : null;
	if (!destination && lastSuccessfulQuery === undefined) return null;
	const accepted = new URL(from?.url.href ?? page.url.href);
	if (lastSuccessfulQuery !== undefined) accepted.search = lastSuccessfulQuery;
	const current = gridQuery(accepted, media);
	const next = gridQuery(destination ?? new URL(page.url.href), media);
	return {
		failed: !destination,
		results: next.resultKey !== current.resultKey,
		media: next.mode !== current.mode || next.preference !== current.preference,
		traits: next.traits,
		ranges: next.ranges
	};
}
