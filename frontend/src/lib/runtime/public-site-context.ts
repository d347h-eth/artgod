import { IS_ADMIN_FRONTEND_TARGET } from './frontend-target';
import { error } from '@sveltejs/kit';
import {
	APP_DEPLOYMENT_MODE,
	parsePublicSiteBindings,
	resolvePublicSiteScope,
	type PublicCollectionScope
} from '@artgod/shared/config/deployment';
import { getRuntimeConfig } from '$lib/backend-api';
import {
	getFrontendDeploymentMode,
	LEGACY_PUBLIC_COLLECTION_SCOPE,
	IS_PUBLIC_DEPLOYMENT
} from './public-deployment';

/** Universal layout load runs during SSR and hydration. SvelteKit reuses the
 * captured config fetch on hydration; no mutable process-wide current site exists.
 * Only the selected collection is returned as layout data, keeping static desktop
 * targets on their existing universal-loader path.
 */
export async function loadPublicSiteContext(
	fetchFn: typeof fetch,
	url: URL
): Promise<{ publicCollectionScope: PublicCollectionScope | null }> {
	// Admin must render its local startup controls before backend readiness.
	if (IS_ADMIN_FRONTEND_TARGET) return { publicCollectionScope: null };
	if (getFrontendDeploymentMode() !== APP_DEPLOYMENT_MODE.PublicReadOnly) {
		return { publicCollectionScope: LEGACY_PUBLIC_COLLECTION_SCOPE };
	}
	const runtime = await getRuntimeConfig(fetchFn).catch(() => {
		throw error(503, 'Site temporarily unavailable. Try again shortly.');
	});
	if (
		runtime.deployment?.mode !== APP_DEPLOYMENT_MODE.PublicReadOnly ||
		runtime.deployment.publicCollectionScope !== null
	) {
		throw error(503, 'Site temporarily unavailable. Try again shortly.');
	}
	let sites;
	try {
		sites = parsePublicSiteBindings(runtime.deployment.publicSites);
	} catch {
		throw error(503, 'Site temporarily unavailable. Try again shortly.');
	}
	let scope: PublicCollectionScope | null;
	try {
		scope = resolvePublicSiteScope({ ...runtime.deployment, publicSites: sites }, url.hostname);
	} catch {
		scope = null;
	}
	if (!scope) throw error(404, 'Not found');
	return { publicCollectionScope: scope };
}

/** Flat loaders and qualified aliases consume their request's parent context. */
export function publicCollectionScopeForLoad(layout: {
	publicCollectionScope: PublicCollectionScope | null;
}): PublicCollectionScope {
	if (!IS_PUBLIC_DEPLOYMENT || !layout.publicCollectionScope) throw error(404, 'Not found');
	return layout.publicCollectionScope;
}
