import { publicCollectionScopeForLoad } from '$lib/runtime/public-site-context';
import { error } from '@sveltejs/kit';
import { loadCollectionChartPage } from '$lib/price-chart/page-load';
import { IS_PUBLIC_DEPLOYMENT } from '$lib/runtime/public-deployment';
import type { PageLoad } from './$types';
export const load: PageLoad = async ({ parent, fetch, url }) => {
	if (!IS_PUBLIC_DEPLOYMENT) throw error(404, 'Not found');
	const publicScope = publicCollectionScopeForLoad(await parent());

	return loadCollectionChartPage(
		fetch,
		publicScope.chainRef,
		publicScope.collectionRef,
		url.searchParams,
		true
	);
};
