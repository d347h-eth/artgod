import { publicCollectionScopeForLoad } from '$lib/runtime/public-site-context';
import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';
import { loadCollectionExtensionPage } from '$lib/collection-extension-pages/page-load';
import { IS_PUBLIC_DEPLOYMENT } from '$lib/runtime/public-deployment';

export const load: PageLoad = async ({ parent, fetch, params, setHeaders, url }) => {
	if (!IS_PUBLIC_DEPLOYMENT) {
		throw error(404, 'Not found');
	}
	const publicScope = publicCollectionScopeForLoad(await parent());

	return loadCollectionExtensionPage({
		fetch,
		setHeaders,
		chainRef: publicScope.chainRef,
		collectionRef: publicScope.collectionRef,
		extensionKey: params.extension_key,
		pageRef: params.page_ref,
		url,
		basePath: '/'
	});
};
