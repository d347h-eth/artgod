import { publicCollectionScopeForLoad } from '$lib/runtime/public-site-context';
import { error, redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';
import {
	emptyCollectionExtensionPageLoadResult,
	loadCollectionExtensionPage
} from '$lib/collection-extension-pages/page-load';
import { withQuery } from '$lib/route-paths';
import { IS_ADMIN_FRONTEND_TARGET } from '$lib/runtime/frontend-target';
import {
	IS_PUBLIC_DEPLOYMENT,
	matchesPublicCollectionRoute,
	publicCollectionExtensionPagePath
} from '$lib/runtime/public-deployment';

export const load: PageLoad = async ({ parent, fetch, params, setHeaders, url }) => {
	const layout = await parent();
	const page = {
		extensionKey: params.extension_key,
		pageRef: params.page_ref
	};

	if (IS_PUBLIC_DEPLOYMENT) {
		const publicScope = publicCollectionScopeForLoad(layout);
		if (!matchesPublicCollectionRoute(publicScope, params.chain_ref, params.collection_ref)) {
			throw error(404, 'Not found');
		}
		throw redirect(
			307,
			withQuery(
				publicCollectionExtensionPagePath(page.extensionKey, page.pageRef),
				url.searchParams
			)
		);
	}

	if (IS_ADMIN_FRONTEND_TARGET) {
		return emptyCollectionExtensionPageLoadResult('/', page);
	}

	return loadCollectionExtensionPage({
		fetch,
		setHeaders,
		chainRef: params.chain_ref,
		collectionRef: params.collection_ref,
		extensionKey: page.extensionKey,
		pageRef: page.pageRef,
		url
	});
};
