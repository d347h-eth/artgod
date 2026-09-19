import { ARTGOD_SSR_BACKEND_REQUEST_ID_HEADER_NAME } from '@artgod/shared/observability/http';
import { COLLECTION_MEDIA_MODES, COLLECTION_MEDIA_QUERY_PARAMS } from '@artgod/shared/extensions';
import { logger } from '@artgod/shared/utils/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_CSRF_ROUTE_PATH } from '@artgod/shared/http/api-security';
import { RUNTIME_SECURITY } from '@artgod/shared/security/runtime-contract';

const TEST_EXTENSION_MEDIA_SOURCE = {
	RequestTime: 'test-request-time'
} as const;

describe('backend api browser mode', () => {
	afterEach(() => {
		vi.doUnmock('$app/env');
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		vi.resetModules();
	});

	it('does not attach SSR correlation headers or emit SSR logs from browser fetches', async () => {
		vi.doMock('$app/env', () => ({
			browser: true,
			building: false,
			dev: true,
			version: 'test'
		}));
		vi.stubGlobal('window', {});
		const loggerInfo = vi.spyOn(logger, 'info').mockImplementation(() => {});
		let requestInit: RequestInit | undefined;
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			requestInit = init;
			return new Response(JSON.stringify({ chain: { slug: 'ethereum' } }));
		});

		const { getDefaultChain } = await import('./backend-api');
		await getDefaultChain(fetchMock as typeof fetch);

		expect(fetchMock).toHaveBeenCalledWith('/api/chains/default', {
			credentials: 'include'
		});
		expect(
			new Headers(requestInit?.headers).get(ARTGOD_SSR_BACKEND_REQUEST_ID_HEADER_NAME)
		).toBeNull();
		expect(loggerInfo).not.toHaveBeenCalled();
	});

	it('refreshes the CSRF token and retries one stale browser mutation', async () => {
		vi.doMock('$app/env', () => ({
			browser: true,
			building: false,
			dev: true,
			version: 'test'
		}));
		vi.stubGlobal('window', {});
		const mutationHeaders: string[] = [];
		let csrfRequests = 0;
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === '/api/security/csrf') {
				csrfRequests += 1;
				return new Response(
					JSON.stringify({
						token:
							csrfRequests === 1
								? '11111111111111111111111111111111'
								: '22222222222222222222222222222222'
					})
				);
			}
			if (url === '/api/ethereum/terraforms/bidding/jobs/target-lookup') {
				mutationHeaders.push(new Headers(init?.headers).get('x-artgod-csrf') ?? '');
				if (mutationHeaders.length === 1) {
					return new Response(
						JSON.stringify({
							error: 'forbidden',
							message: 'Invalid CSRF token'
						}),
						{ status: 403 }
					);
				}
				return new Response(
					JSON.stringify({
						chain: { slug: 'ethereum' },
						collection: { slug: 'terraforms' },
						job: null
					})
				);
			}
			throw new Error(`unexpected request: ${url}`);
		});

		const { lookupBiddingJobTarget } = await import('./backend-api');
		const response = await lookupBiddingJobTarget(
			fetchMock as typeof fetch,
			'ethereum',
			'terraforms',
			{
				target: {
					type: 'token',
					tokenId: '8733'
				}
			}
		);

		expect(response.job).toBeNull();
		expect(csrfRequests).toBe(2);
		expect(mutationHeaders).toEqual([
			'11111111111111111111111111111111',
			'22222222222222222222222222222222'
		]);
	});

	it('bypasses HTTP cache only for explicit non-snapshot token media requests in the browser', async () => {
		vi.doMock('$app/env', () => ({
			browser: true,
			building: false,
			dev: true,
			version: 'test'
		}));
		vi.stubGlobal('window', {});
		const fetchMock = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({}))
		);
		const requestTimeParams = new URLSearchParams({
			[COLLECTION_MEDIA_QUERY_PARAMS.MediaMode]: TEST_EXTENSION_MEDIA_SOURCE.RequestTime
		});
		const snapshotParams = new URLSearchParams({
			[COLLECTION_MEDIA_QUERY_PARAMS.MediaMode]: COLLECTION_MEDIA_MODES.Snapshot
		});
		const { getTokenDetail, getTokenPreview } = await import('./backend-api');

		await getTokenDetail(
			fetchMock as typeof fetch,
			'ethereum',
			'terraforms',
			'1',
			requestTimeParams
		);
		await getTokenPreview(
			fetchMock as typeof fetch,
			'ethereum',
			'terraforms',
			'1',
			requestTimeParams
		);
		await getTokenDetail(fetchMock as typeof fetch, 'ethereum', 'terraforms', '1', snapshotParams);
		await getTokenPreview(fetchMock as typeof fetch, 'ethereum', 'terraforms', '1');

		const requestInits = fetchMock.mock.calls.map((call) => call[1] as RequestInit);
		expect(requestInits[0]?.cache).toBe('no-store');
		expect(requestInits[1]?.cache).toBe('no-store');
		expect(requestInits[2]?.cache).toBeUndefined();
		expect(requestInits[3]?.cache).toBeUndefined();
	});

	it.each([401, 403, 404, 409])(
		'retains an uncertain command across a %s retry and browser reload',
		async (status) => {
			vi.doMock('$app/environment', () => ({
				browser: true,
				building: false,
				dev: true,
				version: 'test'
			}));
			const stored = new Map<string, string>();
			vi.stubGlobal('window', {
				sessionStorage: {
					getItem: (key: string) => stored.get(key) ?? null,
					setItem: (key: string, value: string) => stored.set(key, value)
				}
			});
			const ids: string[] = [];
			const result = { queuedJobs: 1 };
			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				if (String(input) === API_CSRF_ROUTE_PATH) return Response.json({ token: 'fixture-csrf' });
				ids.push(new Headers(init?.headers).get(RUNTIME_SECURITY.headers.operationId)!);
				if (ids.length === 1) throw new TypeError('Response lost after commit');
				if (ids.length === 2) return Response.json({ message: 'Retry rejected' }, { status });
				return Response.json(result);
			});
			let api = await import('./backend-api');
			const input = { fromBlock: 1, toBlock: 1 };
			await expect(api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', input)).rejects.toThrow(
				'Response lost'
			);
			await expect(
				api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', input)
			).rejects.toMatchObject({ status });
			vi.resetModules();
			api = await import('./backend-api');
			await expect(api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', input)).resolves.toEqual(
				result
			);
			expect(ids).toEqual([ids[0], ids[0], ids[0]]);
			await api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', input);
			expect(ids[3]).not.toBe(ids[0]);
		}
	);

	it('recovers a successful command whose JSON response was truncated', async () => {
		vi.doMock('$app/environment', () => ({
			browser: true,
			building: false,
			dev: true,
			version: 'test'
		}));
		vi.stubGlobal('window', {});
		const ids: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return Response.json({ token: 'fixture-csrf' });
			ids.push(new Headers(init?.headers).get(RUNTIME_SECURITY.headers.operationId)!);
			return ids.length === 1 ? new Response('{"queuedJobs":') : Response.json({ queuedJobs: 1 });
		});
		const { scheduleBlockspaceBackfill } = await import('./backend-api');
		const input = { fromBlock: 1, toBlock: 1 };
		await expect(scheduleBlockspaceBackfill(fetchMock, 'ethereum', input)).rejects.toThrow(
			'Retry to recover it'
		);
		await expect(scheduleBlockspaceBackfill(fetchMock, 'ethereum', input)).resolves.toEqual({
			queuedJobs: 1
		});
		expect(ids).toEqual([ids[0], ids[0]]);
	});

	it('keeps the same input snapshot when a draft changes during a CSRF retry', async () => {
		vi.doMock('$app/environment', () => ({
			browser: true,
			building: false,
			dev: true,
			version: 'test'
		}));
		vi.stubGlobal('window', {});
		const body = { fromBlock: 1, toBlock: 1 };
		const attempts: { id: string | null; body: unknown }[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return Response.json({ token: 'fixture-csrf' });
			attempts.push({
				id: new Headers(init?.headers).get(RUNTIME_SECURITY.headers.operationId),
				body: init?.body
			});
			if (attempts.length === 1) {
				body.toBlock = 2;
				return Response.json({ message: 'Invalid CSRF token' }, { status: 403 });
			}
			return Response.json({ queuedJobs: 1 });
		});
		const { scheduleBlockspaceBackfill } = await import('./backend-api');
		await scheduleBlockspaceBackfill(fetchMock, 'ethereum', body);
		expect(attempts).toHaveLength(2);
		expect(attempts[0].body).toBe(JSON.stringify({ fromBlock: 1, toBlock: 1 }));
		expect(attempts[1]).toEqual(attempts[0]);
	});
});
