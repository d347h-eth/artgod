import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	APP_DEPLOYMENT_MODE,
	matchesPublicCollectionScope
} from '@artgod/shared/config/deployment';
import { PUBLIC_WEB_FIXTURE as Fixture } from '@artgod/shared/testing/public-web';
const api = vi.hoisted(() => ({
	getRuntimeConfig: vi.fn(),
	getCollectionDetailWithHeaders: vi.fn()
}));
vi.mock('$lib/backend-api', () => ({
	BackendApiError: class extends Error {},
	getRuntimeConfig: api.getRuntimeConfig,
	getCollectionDetailWithHeaders: api.getCollectionDetailWithHeaders
}));
vi.mock('./public-deployment', () => ({
	getFrontendDeploymentMode: () => APP_DEPLOYMENT_MODE.PublicReadOnly,
	IS_PUBLIC_DEPLOYMENT: true,
	LEGACY_PUBLIC_COLLECTION_SCOPE: null,
	matchesPublicCollectionRoute: matchesPublicCollectionScope,
	publicCollectionTokensPath: () => '/'
}));
import { loadPublicSiteContext } from './public-site-context';
import { load as rootLoad } from '../../routes/+page';
import { load as aliasLoad } from '../../routes/[chain_ref]/[collection_ref]/+page';

beforeEach(() => {
	vi.resetAllMocks();
	api.getRuntimeConfig.mockResolvedValue({
		deployment: {
			mode: APP_DEPLOYMENT_MODE.PublicReadOnly,
			publicCollectionScope: null,
			publicSites: Fixture.sites
		}
	});
	api.getCollectionDetailWithHeaders.mockImplementation(async (_fetch, _chain, collectionRef) => ({
		headers: new Headers(),
		payload: { collection: { slug: collectionRef }, traits: {}, tokens: {} }
	}));
});

describe('request-local public site context', () => {
	it('interleaves both hosts without changing another request scope', async () => {
		const contexts = await Promise.all(
			[...Fixture.sites, ...Fixture.sites].map((site) =>
				loadPublicSiteContext(vi.fn(), new URL(`https://${site.hostname}/`))
			)
		);
		const roots = await Promise.all(
			contexts.map((context, index) =>
				rootLoad({
					fetch: vi.fn(),
					setHeaders: vi.fn(),
					url: new URL(`https://${Fixture.sites[index % 2]!.hostname}/?token_status=all`),
					parent: async () => context
				} as never)
			)
		);
		expect(roots.map((data) => data?.collection?.slug)).toEqual(
			Fixture.sites.concat(Fixture.sites).map((site) => site.collectionRef)
		);
		expect(api.getCollectionDetailWithHeaders.mock.calls.map((call) => call[2])).toEqual(
			contexts.map((context) => context.publicCollectionScope!.collectionRef)
		);
	});

	it('rejects unknown hosts, malformed bindings and incompatible backend mode', async () => {
		await expect(
			loadPublicSiteContext(vi.fn(), new URL('https://unknown.localhost/'))
		).rejects.toMatchObject({ status: 404 });
		for (const deployment of [
			{ mode: APP_DEPLOYMENT_MODE.Standard },
			{ mode: APP_DEPLOYMENT_MODE.PublicReadOnly, publicCollectionScope: null, publicSites: [] }
		]) {
			api.getRuntimeConfig.mockResolvedValue({ deployment });
			await expect(
				loadPublicSiteContext(vi.fn(), new URL('https://alpha.localhost/'))
			).rejects.toMatchObject({ status: 503 });
		}
	});

	it('redirects only the current site alias and preserves its query', async () => {
		for (const site of Fixture.sites) {
			const context = await loadPublicSiteContext(vi.fn(), new URL(`https://${site.hostname}/`));
			const event = {
				fetch: vi.fn(),
				setHeaders: vi.fn(),
				url: new URL(
					`https://${site.hostname}/ethereum/${site.collectionRef}?media_preference=disabled&mode=table`
				),
				params: { chain_ref: Fixture.chainRef, collection_ref: site.collectionRef },
				parent: async () => context
			};
			await expect(aliasLoad(event as never)).rejects.toMatchObject({
				status: 307,
				location: '/?media_preference=disabled&mode=table'
			});
			await expect(
				aliasLoad({
					...event,
					params: {
						...event.params,
						collection_ref: Fixture.sites.find((other) => other !== site)!.collectionRef
					}
				} as never)
			).rejects.toMatchObject({ status: 404 });
		}
		expect(api.getCollectionDetailWithHeaders).not.toHaveBeenCalled();
	});
});
