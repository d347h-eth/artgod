import { browser } from '$app/env';
import { page } from '$app/state';
import { isHttpError } from '@sveltejs/kit';
import { copyCatalogScope } from '$lib/collection-view';
import { isTokenGridRoute, isRetryableGridStatus } from '$lib/token-grid-navigation';

type GridRoute = { route: { id: string | null }; url: URL };

/** On a failed refresh, keep the mounted gallery shell and draft. A first visit uses the route error page. */
export function withTokenGridRecovery<
	Event extends GridRoute,
	Data extends Record<string, unknown>
>(load: (event: Event) => Promise<Data>) {
	return async (event: Event) => {
		try {
			return await load(event);
		} catch (cause) {
			if (
				!browser ||
				!isHttpError(cause) ||
				!isRetryableGridStatus(cause.status) ||
				page.route.id !== event.route.id ||
				page.url.pathname !== event.url.pathname ||
				!isTokenGridRoute(event) ||
				!(page.data.tokens || page.data.tokenOfferCards)
			)
				throw cause;
			const current = new URL(page.url.href);
			const catalog = (url: URL) =>
				copyCatalogScope(new URLSearchParams(), url.searchParams).toString();
			if (
				!isTokenGridRoute({ route: page.route, url: current }) ||
				catalog(current) !== catalog(event.url)
			)
				throw cause;

			// The same route, collection, owner and catalog produced these committed page props.
			// The parent layout owns the current site scope and view discovery.
			const { publicCollectionScope: _scope, collectionViewPage: _view, ...committed } = page.data;
			return {
				...(committed as Data),
				tokenGridLastSuccessfulQuery: page.data.tokenGridLastSuccessfulQuery ?? current.search
			};
		}
	};
}
