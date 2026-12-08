import { COLLECTION_BIDDING_BID_SCOPE_FILTER, parseCollectionBiddingBidScopeFilter } from '$lib/bidding-query';
import { IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT } from '$lib/runtime/public-deployment';

type RouteTarget = { route: { id: string | null }; url: URL };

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
