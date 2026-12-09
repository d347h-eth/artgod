import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	APP_DEPLOYMENT_MODE,
	matchesPublicCollectionScope
} from '@artgod/shared/config/deployment';
import { PRICE_HISTORY_QUERY } from '@artgod/shared/http/collection-routes';
import { TRAIT_CATALOG, TRAIT_CATALOG_QUERY } from '@artgod/shared/types/trait-catalog';
import { PUBLIC_WEB_FIXTURE as Fixture } from '@artgod/shared/testing/public-web';
const target = vi.hoisted(() => ({ admin: false }));
vi.mock('./frontend-target', () => ({
	get IS_ADMIN_FRONTEND_TARGET() {
		return target.admin;
	}
}));
const api = vi.hoisted(() => ({
	getRuntimeConfig: vi.fn(),
	getCollectionViews: vi.fn(),
	getCollectionDetailWithHeaders: vi.fn()
}));
vi.mock('$lib/backend-api', () => ({
	BackendApiError: class extends Error {},
	getRuntimeConfig: api.getRuntimeConfig,
	getCollectionViews: api.getCollectionViews,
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
import { load as layoutLoad } from '../../routes/+layout';
import { load as rootLoad } from '../../routes/+page';
import { load as aliasLoad } from '../../routes/[chain_ref]/[collection_ref]/+page';

beforeEach(() => {
	vi.resetAllMocks();
	target.admin = false;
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
	it('keeps Admin startup independent of backend public-site configuration', async () => {
		target.admin = true;
		api.getRuntimeConfig.mockRejectedValue(new Error('backend not started'));
		await expect(loadPublicSiteContext(vi.fn(), new URL('http://localhost/'))).resolves.toEqual({
			publicCollectionScope: null
		});
		expect(api.getRuntimeConfig).not.toHaveBeenCalled();
	});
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

	it('resolves a token catalog from its hostname before loading the flat token page', async () => {
		const [ordinary, mapped] = Fixture.sites;
		const leaf = { id: 'egg', generation: 3 };
		api.getCollectionViews.mockImplementation(
			async (_fetch, chain, collection, query: URLSearchParams) => {
				expect(chain).toBe(Fixture.chainRef);
				expect(query.get(PRICE_HISTORY_QUERY.TokenId)).toBe(Fixture.tokenRef);
				return collection === mapped.collectionRef
					? { required: true, selectedViewId: leaf.id, views: [leaf] }
					: { required: false, selectedViewId: null, views: [] };
			}
		);
		const loadTokenLayout = (site: typeof ordinary | typeof mapped, search = '') =>
			layoutLoad({
				fetch: vi.fn(),
				route: { id: '/[token_ref=numeric]' },
				params: { token_ref: Fixture.tokenRef },
				url: new URL(`https://${site.hostname}/${Fixture.tokenRef}${search}`)
			} as never);
		const query = new URLSearchParams({
			[TRAIT_CATALOG_QUERY.View]: leaf.id,
			[TRAIT_CATALOG_QUERY.Catalog]: TRAIT_CATALOG.Derived,
			[TRAIT_CATALOG_QUERY.Generation]: String(leaf.generation)
		});
		const search = '?' + query.toString();
		await Promise.all([
			expect(loadTokenLayout(ordinary)).resolves.toMatchObject({
				publicCollectionScope: { collectionRef: ordinary.collectionRef },
				collectionViewPage: null
			}),
			expect(loadTokenLayout(mapped)).rejects.toMatchObject({
				status: 307,
				location: `/${Fixture.tokenRef}${search}`
			})
		]);
		await expect(loadTokenLayout(mapped, search)).resolves.toMatchObject({
			publicCollectionScope: { collectionRef: mapped.collectionRef },
			collectionViewPage: {
				basePath: '/',
				collectionRef: mapped.collectionRef,
				discovery: { selectedViewId: leaf.id }
			}
		});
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
