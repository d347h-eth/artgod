import {
	ARTGOD_SSR_BACKEND_REQUEST_ID_HEADER_NAME,
	QUERY_CACHE_DEBUG_HEADER_NAME,
	QUERY_CACHE_DEBUG_STATUSES,
	QUERY_CACHE_DEBUG_TTL_HEADER_NAME
} from '@artgod/shared/observability/http';
import { TRAIT_CATALOG_QUERY_PARAMS } from '@artgod/shared/types';
import { COLLECTION_MEDIA_MODES, COLLECTION_MEDIA_QUERY_PARAMS } from '@artgod/shared/extensions';
import { logger } from '@artgod/shared/utils/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	getBlockspaceStateWithHeaders,
	getCollectionDetailWithHeaders,
	getCollectionTraitCatalog,
	getTokenDetail,
	getTokenPreview
} from './backend-api';

const TEST_EXTENSION_MEDIA_SOURCE = {
	RequestTime: 'test-request-time'
} as const;

describe('backend api observability', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('returns backend response headers and logs sanitized SSR backend fetches', async () => {
		const loggerInfo = vi.spyOn(logger, 'info').mockImplementation(() => {});
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(
				JSON.stringify({
					chain: {},
					collection: {},
					media: {},
					tokens: {},
					traits: {}
				}),
				{
					headers: {
						[QUERY_CACHE_DEBUG_HEADER_NAME]: QUERY_CACHE_DEBUG_STATUSES.Hit,
						[QUERY_CACHE_DEBUG_TTL_HEADER_NAME]: '60000'
					}
				}
			)
		);
		const params = new URLSearchParams();
		params.set('owner', '0xabc');

		const response = await getCollectionDetailWithHeaders(
			globalThis.fetch,
			'ethereum',
			'terraforms',
			params
		);

		expect(fetchMock).toHaveBeenCalledWith(
			'http://127.0.0.1:42710/api/ethereum/terraforms?owner=0xabc',
			{
				credentials: 'include',
				headers: expect.any(Headers)
			}
		);
		const requestInit = fetchMock.mock.calls[0][1] as RequestInit;
		expect(new Headers(requestInit.headers).get(ARTGOD_SSR_BACKEND_REQUEST_ID_HEADER_NAME)).toEqual(
			expect.any(String)
		);
		expect(response.headers.get(QUERY_CACHE_DEBUG_HEADER_NAME)).toBe(
			QUERY_CACHE_DEBUG_STATUSES.Hit
		);
		expect(response.headers.get(QUERY_CACHE_DEBUG_TTL_HEADER_NAME)).toBe('60000');
		expect(loggerInfo).toHaveBeenCalledWith(
			'Frontend SSR backend API response',
			expect.objectContaining({
				component: 'FrontendSSR',
				action: 'backend_api_response',
				method: 'GET',
				path: '/api/ethereum/terraforms',
				queryKeys: ['owner'],
				queryParamCount: 1,
				redactedQueryParamCount: 0,
				statusCode: 200,
				queryCacheStatus: QUERY_CACHE_DEBUG_STATUSES.Hit,
				queryCacheAgeMs: null,
				queryCacheTtlMs: 60000,
				responseHeaders: {
					[QUERY_CACHE_DEBUG_HEADER_NAME]: QUERY_CACHE_DEBUG_STATUSES.Hit,
					[QUERY_CACHE_DEBUG_TTL_HEADER_NAME]: '60000'
				}
			})
		);
		expect(loggerInfo.mock.calls[0][1]).not.toMatchObject({
			url: expect.any(String)
		});
	});

	it('keeps blockspace request headers available for SSR page aggregation', async () => {
		vi.spyOn(logger, 'info').mockImplementation(() => {});
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(JSON.stringify({}), {
				headers: {
					[QUERY_CACHE_DEBUG_HEADER_NAME]: QUERY_CACHE_DEBUG_STATUSES.Miss,
					[QUERY_CACHE_DEBUG_TTL_HEADER_NAME]: '60000'
				}
			})
		);
		const params = new URLSearchParams();
		params.set('collection', 'terraforms');

		const response = await getBlockspaceStateWithHeaders(globalThis.fetch, 'ethereum', params);

		expect(fetchMock).toHaveBeenCalledWith(
			'http://127.0.0.1:42710/api/ethereum/blockspace?collection=terraforms',
			{
				credentials: 'include',
				headers: expect.any(Headers)
			}
		);
		expect(response.headers.get(QUERY_CACHE_DEBUG_HEADER_NAME)).toBe(
			QUERY_CACHE_DEBUG_STATUSES.Miss
		);
		expect(response.headers.get(QUERY_CACHE_DEBUG_TTL_HEADER_NAME)).toBe('60000');
	});

	it('requests scoped collection trait catalog counts', async () => {
		vi.spyOn(logger, 'info').mockImplementation(() => {});
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(
				JSON.stringify({
					chain: {},
					collection: {},
					traitCatalog: {
						scope: [],
						facets: []
					}
				})
			)
		);
		const params = new URLSearchParams();
		params.set(TRAIT_CATALOG_QUERY_PARAMS.Keys, 'Zone,Biome');
		params.set(TRAIT_CATALOG_QUERY_PARAMS.ScopeTraits, 'Level:14');

		await getCollectionTraitCatalog(globalThis.fetch, 'ethereum', 'terraforms', params);

		expect(fetchMock).toHaveBeenCalledWith(
			'http://127.0.0.1:42710/api/ethereum/terraforms/traits/catalog?keys=Zone%2CBiome&scope_traits=Level%3A14',
			{
				credentials: 'include',
				headers: expect.any(Headers)
			}
		);
	});

	it('bypasses HTTP cache only for explicit non-snapshot token media requests during SSR', async () => {
		vi.spyOn(logger, 'info').mockImplementation(() => {});
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async () => new Response(JSON.stringify({})));
		const requestTimeParams = new URLSearchParams({
			[COLLECTION_MEDIA_QUERY_PARAMS.MediaMode]: TEST_EXTENSION_MEDIA_SOURCE.RequestTime
		});
		const snapshotParams = new URLSearchParams({
			[COLLECTION_MEDIA_QUERY_PARAMS.MediaMode]: COLLECTION_MEDIA_MODES.Snapshot
		});

		await getTokenDetail(globalThis.fetch, 'ethereum', 'terraforms', '1', requestTimeParams);
		await getTokenPreview(globalThis.fetch, 'ethereum', 'terraforms', '1', requestTimeParams);
		await getTokenDetail(globalThis.fetch, 'ethereum', 'terraforms', '1', snapshotParams);
		await getTokenPreview(globalThis.fetch, 'ethereum', 'terraforms', '1');

		const requestInits = fetchMock.mock.calls.map((call) => call[1] as RequestInit);
		expect(requestInits[0]?.cache).toBe('no-store');
		expect(requestInits[1]?.cache).toBe('no-store');
		expect(requestInits[2]?.cache).toBeUndefined();
		expect(requestInits[3]?.cache).toBeUndefined();
	});
});
