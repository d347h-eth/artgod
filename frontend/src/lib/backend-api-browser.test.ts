import { ARTGOD_SSR_BACKEND_REQUEST_ID_HEADER_NAME } from '@artgod/shared/observability/http';
import { COLLECTION_MEDIA_MODES, COLLECTION_MEDIA_QUERY_PARAMS } from '@artgod/shared/extensions';
import { logger } from '@artgod/shared/utils/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_CSRF_ROUTE_PATH } from '@artgod/shared/http/api-security';
import { TRAIT_CATALOG, TRAIT_CATALOG_QUERY } from '@artgod/shared/types/trait-catalog';
import { RUNTIME_SECURITY, type OperationOutcome } from '@artgod/shared/security/runtime-contract';
import {
	BOOTSTRAP_ENUMERATION_MODE,
	BOOTSTRAP_METADATA_MODE
} from '@artgod/shared/bootstrap/pipeline';
import { IMAGE_CACHE_MODE } from '@artgod/shared/media/token-image-cache';
import { LOCAL_STORAGE_KEYS } from '$lib/local-storage-keys';
import {
	BOOTSTRAP_STREAM_CONTENT_TYPE,
	BOOTSTRAP_STREAM_RECORD
} from '@artgod/shared/bootstrap/operation-output';
import {
	COLLECTION_CUSTOMIZATION_SOURCE_KIND,
	defaultImageCachePolicyFeatureConfig,
	defaultMediaPurposePolicyConfig,
	defaultTraitFilterPresentationConfig,
	defaultTraitSummaryTemplateConfig,
	TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND
} from '@artgod/shared/types';

const { headers, operationOutcomes, operationRecovery } = RUNTIME_SECURITY;

function installedTab() {
	vi.doMock('$app/env', () => ({ browser: true, building: false, dev: false, version: 'test' }));
	vi.stubEnv('VITE_FRONTEND_BUILD_TARGET', 'userland');
	const stored = new Map<string, string>();
	vi.stubGlobal('window', {
		sessionStorage: {
			getItem: (key: string) => stored.get(key) ?? null,
			setItem: (key: string, value: string) => stored.set(key, value)
		}
	});
	return () => JSON.parse(stored.get(LOCAL_STORAGE_KEYS.pendingBrowserOperations) ?? '[]');
}

function csrfResponse(lookup = true) {
	return Response.json(
		{ token: 'fixture-csrf' },
		{
			headers: lookup ? { [headers.operationRecovery]: operationRecovery.lookup } : {}
		}
	);
}

function result(body: unknown, outcome: OperationOutcome, status = 200) {
	return Response.json(body, { status, headers: { [headers.operationOutcome]: outcome } });
}

function customizationBody() {
	const setting = <T>(userConfig: T) => ({
		selectedSource: COLLECTION_CUSTOMIZATION_SOURCE_KIND.User,
		userConfig
	});
	return {
		traitFilterPresentation: setting(defaultTraitFilterPresentationConfig()),
		tokenCardTraitSummaryTemplate: setting(defaultTraitSummaryTemplateConfig()),
		activityRowTraitSummaryTemplate: setting(defaultTraitSummaryTemplateConfig()),
		imageCachePolicy: setting(defaultImageCachePolicyFeatureConfig()),
		mediaPurposePolicy: setting(defaultMediaPurposePolicyConfig())
	};
}

const TEST_EXTENSION_MEDIA_SOURCE = {
	RequestTime: 'test-request-time'
} as const;

describe('backend api browser mode', () => {
	it('retires an expired receipt only after alerting the user, without issuing a replacement write', async () => {
		const pending = installedTab();
		const { scheduleBlockspaceBackfill } = await import('./backend-api');
		const ids: string[] = [];
		const request: typeof fetch = async (url, init) => {
			if (String(url) === API_CSRF_ROUTE_PATH) return csrfResponse();
			const h = new Headers(init?.headers);
			ids.push(h.get(headers.operationId)!);
			if (ids.length === 1) throw new TypeError('Lost reply');
			if (h.has(headers.operationRecovery)) return result({}, operationOutcomes.unknown, 404);
			if (ids.length === 3)
				return result(
					{ message: 'Check the current state before submitting again.' },
					operationOutcomes.expired,
					404
				);
			return result({ queuedJobs: 1 }, operationOutcomes.committed);
		};
		const submit = () =>
			scheduleBlockspaceBackfill(request, 'ethereum', { fromBlock: 1, toBlock: 2 });
		await expect(submit()).rejects.toThrow('Couldn’t confirm');
		await expect(submit()).rejects.toThrow('Check the current state');
		expect(ids).toEqual([ids[0], ids[0], ids[0]]);
		expect(pending()).toEqual([]);
		await submit();
		expect(ids[3]).not.toBe(ids[0]);
	});
	afterEach(() => {
		vi.doUnmock('$app/env');
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		vi.useRealTimers();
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
		const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({})));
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

	it('releases definitively rejected writes before a later valid command', async () => {
		const pending = installedTab();
		const { scheduleBlockspaceBackfill } = await import('./backend-api');
		let attempts = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
			expect(new Headers(init?.headers).has(headers.operationRecovery)).toBe(false);
			if (++attempts <= 130)
				return result({ message: 'Choose another range' }, operationOutcomes.rejected, 422);
			return result({ queuedJobs: 1 }, operationOutcomes.committed);
		};
		for (let fromBlock = 1; fromBlock <= 130; fromBlock++) {
			await expect(
				scheduleBlockspaceBackfill(fetchMock, 'ethereum', { fromBlock, toBlock: 140 })
			).rejects.toThrow('Choose another range');
		}
		await expect(
			scheduleBlockspaceBackfill(fetchMock, 'ethereum', { fromBlock: 131, toBlock: 140 })
		).resolves.toEqual({ queuedJobs: 1 });
		expect(attempts).toBe(131);
		expect(pending()).toEqual([]);
	});

	it('never stores a failed read-only POST or automatically replays it', async () => {
		const pending = installedTab();
		const api = await import('./backend-api');
		const ids: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
			ids.push(new Headers(init?.headers).get(headers.operationId)!);
			throw new TypeError('Connection lost');
		};
		await expect(
			api.lookupBiddingJobTarget(fetchMock, 'ethereum', 'art', {
				target: { type: 'token', tokenId: '1' }
			})
		).rejects.toThrow('Connection lost');
		await expect(
			api.lookupBatchTokenBiddingJobs(fetchMock, 'ethereum', 'art', {
				selection: {
					type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds,
					tokenIds: ['1', '2']
				}
			})
		).rejects.toThrow('Connection lost');
		await expect(
			api.estimateBootstrapImageCache(fetchMock, 'ethereum', {
				sampleTokenId: '1',
				sourceImageUrl: 'https://fixture.invalid',
				sourceImageBytes: 100,
				imageCacheMode: IMAGE_CACHE_MODE.Off,
				maxDimension: null
			})
		).rejects.toThrow('Connection lost');
		await expect(
			api.inspectBootstrapSample(fetchMock, 'ethereum', {
				address: '0x1111111111111111111111111111111111111111'
			})
		).rejects.toThrow('Connection lost');
		expect(ids).toHaveLength(4);
		expect(ids.every(Boolean)).toBe(true);
		expect(pending()).toEqual([]);
	});

	it.each([401, 403, 404, 409])(
		'keeps the original ID when the original response is lost, a retry is rejected (%s) and the tab reloads',
		async (status) => {
			const pending = installedTab();
			const ids: string[] = [];
			const fetchMock: typeof fetch = async (input, init) => {
				if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
				const h = new Headers(init?.headers);
				ids.push(h.get(headers.operationId)!);
				if (ids.length === 1) throw new TypeError('Response lost after commit');
				if (h.has(headers.operationRecovery)) {
					return result({ message: 'No receipt' }, operationOutcomes.unknown, 404);
				}
				if (ids.length === 3)
					return result({ message: 'Retry rejected' }, operationOutcomes.rejected, status);
				return result({ queuedJobs: 1 }, operationOutcomes.committed);
			};
			let api = await import('./backend-api');
			const input = { fromBlock: 1, toBlock: 1 };
			await expect(api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', input)).rejects.toThrow(
				'Couldn’t confirm'
			);
			await expect(
				api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', input)
			).rejects.toMatchObject({ status });
			expect(pending()).toHaveLength(1);
			vi.resetModules();
			api = await import('./backend-api');
			await expect(api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', input)).resolves.toEqual({
				queuedJobs: 1
			});
			expect(ids).toEqual(Array(5).fill(ids[0]));
			expect(pending()).toEqual([]);
			await api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', input);
			expect(ids[5]).not.toBe(ids[0]);
		}
	);

	it('recovers a truncated success once through the same route, method, ID and captured input', async () => {
		const pending = installedTab();
		const attempts: Array<{
			url: string;
			method?: string;
			id: string | null;
			body: unknown;
			lookup: string | null;
		}> = [];
		let probes = 0;
		const body = { fromBlock: 1, toBlock: 1 };
		const fetchMock: typeof fetch = async (input, init) => {
			const h = new Headers(init?.headers);
			if (String(input) === API_CSRF_ROUTE_PATH) {
				probes++;
				expect(h.get(headers.operationRecovery)).toBe(operationRecovery.lookup);
				return csrfResponse();
			}
			attempts.push({
				url: String(input),
				method: init?.method,
				id: h.get(headers.operationId),
				body: init?.body,
				lookup: h.get(headers.operationRecovery)
			});
			body.toBlock = 2;
			return attempts.length === 1
				? new Response('{"queuedJobs":')
				: result({ queuedJobs: 1 }, operationOutcomes.committed);
		};
		const { scheduleBlockspaceBackfill } = await import('./backend-api');
		await expect(scheduleBlockspaceBackfill(fetchMock, 'ethereum', body)).resolves.toEqual({
			queuedJobs: 1
		});
		expect(probes).toBe(2);
		expect(attempts).toHaveLength(2);
		expect(attempts[0].lookup).toBeNull();
		expect(attempts[1]).toEqual({ ...attempts[0], lookup: operationRecovery.lookup });
		expect(pending()).toEqual([]);
	});

	it('will not replay a write after the current gateway stops advertising lookup support', async () => {
		const pending = installedTab();
		let csrf = 0;
		let commands = 0;
		const fetchMock: typeof fetch = async (input) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse(++csrf === 1);
			commands++;
			throw new TypeError('Response lost');
		};
		const { scheduleBlockspaceBackfill } = await import('./backend-api');
		await expect(
			scheduleBlockspaceBackfill(fetchMock, 'ethereum', { fromBlock: 1, toBlock: 1 })
		).rejects.toThrow('Couldn’t confirm');
		expect(commands).toBe(1);
		expect(csrf).toBe(2);
		expect(pending()).toHaveLength(1);
	});

	it('checks for receipt support after an unauthenticated CSRF response', async () => {
		const pending = installedTab();
		const api = await import('./backend-api');
		let probes = 0;
		let attempts = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse(++probes > 1);
			if (++attempts === 1)
				return result({ message: 'Reconnect' }, operationOutcomes.rejected, 401);
			if (!new Headers(init?.headers).has(headers.operationRecovery))
				throw new TypeError('Reply lost');
			return result({ queuedJobs: 1 }, operationOutcomes.committed);
		};
		const save = () =>
			api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', { fromBlock: 1, toBlock: 1 });
		await expect(save()).rejects.toMatchObject({ status: 401 });
		await expect(save()).resolves.toEqual({ queuedJobs: 1 });
		expect(probes).toBe(3);
		expect(pending()).toEqual([]);
	});

	it('does not send recovery headers or replay writes against source web', async () => {
		installedTab();
		vi.stubEnv('VITE_FRONTEND_BUILD_TARGET', 'web');
		let commands = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			expect(new Headers(init?.headers).has(headers.operationRecovery)).toBe(false);
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
			commands++;
			throw new TypeError('Connection lost');
		};
		const { scheduleBlockspaceBackfill } = await import('./backend-api');
		await expect(
			scheduleBlockspaceBackfill(fetchMock, 'ethereum', { fromBlock: 1, toBlock: 1 })
		).rejects.toThrow('Connection lost');
		expect(commands).toBe(1);
	});

	it('holds token save and both archive routes during CSRF, while another token runs independently', async () => {
		installedTab();
		const api = await import('./backend-api');
		let releaseCsrf!: (token: Response) => void;
		const token = new Promise<Response>((resolve) => (releaseCsrf = resolve));
		const calls: string[] = [];
		const fetchMock: typeof fetch = async (input) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return token;
			calls.push(String(input));
			return result({ job: {} }, operationOutcomes.committed);
		};
		const body = { status: 'paused' as const, deltaEth: '0.001' };
		const saving = api.upsertTokenBiddingJob(fetchMock, 'ethereum', 'art', '123', body);
		const next = api.upsertTokenBiddingJob(fetchMock, 'ethereum', 'art', '456', body);
		await expect(
			api.upsertTokenBiddingJob(fetchMock, 'ethereum', 'art', '123', body)
		).rejects.toThrow('already in progress');
		await expect(api.archiveTokenBiddingJob(fetchMock, 'ethereum', 'art', '0123')).rejects.toThrow(
			'already in progress'
		);
		await expect(
			api.archiveBiddingJob(fetchMock, 'ethereum', 'art', 'existing', {
				type: 'token',
				tokenId: '123'
			})
		).rejects.toThrow('already in progress');
		await expect(
			api.upsertBatchTokenBiddingJobs(fetchMock, 'ethereum', 'art', {
				...body,
				selection: {
					type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds,
					tokenIds: ['123', '789']
				}
			})
		).rejects.toThrow('already in progress');
		releaseCsrf(csrfResponse());
		await Promise.all([saving, next]);
		expect(calls).toHaveLength(2);
		await api.archiveTokenBiddingJob(fetchMock, 'ethereum', 'art', '123');
		expect(calls).toHaveLength(3);
	});

	it('locks rebuilds per view and customization across views while preserving each query', async () => {
		const pending = installedTab();
		const api = await import('./backend-api');
		const csrf = Promise.withResolvers<Response>();
		const calls: string[] = [];
		const fetchMock: typeof fetch = async (input) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrf.promise;
			calls.push(String(input));
			return result({}, operationOutcomes.committed);
		};
		const start = (view: string) =>
			api.startTraitCatalogRebuild(fetchMock, 'ethereum', 'art', view, 'v1');
		const save = (view: string) =>
			api.updateCollectionCustomization(
				fetchMock,
				'ethereum',
				'art',
				customizationBody(),
				new URLSearchParams({ [TRAIT_CATALOG_QUERY.View]: view })
			);
		const first = start('a');
		const other = start('b');
		const settings = save('a');
		await expect(start('a')).rejects.toThrow('already in progress');
		await expect(save('b')).rejects.toThrow('already in progress');
		expect(calls).toHaveLength(0);
		csrf.resolve(csrfResponse());
		await Promise.all([first, other, settings]);
		expect(calls.sort()).toEqual([
			'/api/ethereum/art/customization?view=a',
			'/api/ethereum/art/trait-catalog/rebuilds?view=a',
			'/api/ethereum/art/trait-catalog/rebuilds?view=b'
		]);
		expect(pending()).toEqual([]);
	});

	it('does not restore an earlier view’s shared media settings from a recovered receipt', async () => {
		const pending = installedTab();
		const api = await import('./backend-api');
		const original = customizationBody();
		const changed = customizationBody();
		changed.imageCachePolicy.userConfig.maxDimension = 900;
		const ids: string[] = [];
		const reads: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
			if (init?.method !== 'PUT') {
				reads.push(String(input));
				return Response.json({ customization: changed });
			}
			const h = new Headers(init.headers);
			if (h.has(headers.operationRecovery)) return result({}, operationOutcomes.pending, 409);
			ids.push(h.get(headers.operationId)!);
			if (ids.length === 1) throw new TypeError('Lost reply');
			return result(
				{ customization: ids.length === 2 ? changed : original },
				operationOutcomes.committed
			);
		};
		const save = (view: string, body: ReturnType<typeof customizationBody>) =>
			api.updateCollectionCustomization(
				fetchMock,
				'ethereum',
				'art',
				body,
				new URLSearchParams({ [TRAIT_CATALOG_QUERY.View]: view })
			);
		await expect(save('a', original)).rejects.toMatchObject({
			operationOutcome: operationOutcomes.unknown
		});
		await save('b', changed);
		expect(pending()).toHaveLength(1);
		await expect(save('a', original)).rejects.toMatchObject({ status: 409 });
		expect(ids[2]).toBe(ids[0]);
		expect(reads).toEqual(['/api/ethereum/art/customization?view=a']);
		expect(pending()).toEqual([]);
	});

	it('preserves scoped single-token selection and revision when recovering a batch receipt', async () => {
		const pending = installedTab();
		const api = await import('./backend-api');
		const ids: string[] = [];
		const urls: string[] = [];
		const selections: unknown[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
			const h = new Headers(init?.headers);
			urls.push(String(input));
			selections.push(JSON.parse(String(init?.body)).selection);
			ids.push(h.get(headers.operationId)!);
			if (ids.length === 1) throw new TypeError('Reply lost');
			if (h.has(headers.operationRecovery)) return result({}, operationOutcomes.pending, 409);
			return result({ jobs: [{ jobId: 'job', revision: 2 }] }, operationOutcomes.committed);
		};
		const selection = {
			type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds,
			tokenIds: ['123']
		};
		const save = (revision: number) =>
			api.upsertBatchTokenBiddingJobs(
				fetchMock,
				'ethereum',
				'art',
				{
					status: 'paused',
					deltaEth: '0.001',
					selection: { ...selection, catalogScope: { id: 'block-a', generation: 4 } }
				},
				{ jobId: 'job', revision }
			);
		await expect(save(1)).rejects.toMatchObject({ operationOutcome: operationOutcomes.unknown });
		await expect(save(1)).resolves.toMatchObject({ jobs: [{ revision: 2 }] });
		await save(3);
		expect(ids.slice(0, 3)).toEqual([ids[0], ids[0], ids[0]]);
		expect(ids[3]).not.toBe(ids[0]);
		const query = new URLSearchParams({
			[TRAIT_CATALOG_QUERY.View]: 'block-a',
			[TRAIT_CATALOG_QUERY.Catalog]: TRAIT_CATALOG.Derived,
			[TRAIT_CATALOG_QUERY.Generation]: '4'
		});
		expect(new Set(urls)).toEqual(
			new Set(['/api/ethereum/art/bidding/jobs/tokens/batch?' + query])
		);
		expect(selections).toEqual(Array(4).fill(selection));
		expect(pending()).toEqual([]);
	});

	it('does not replay an old pause after a newer activation or job replacement', async () => {
		const pending = installedTab();
		let api = await import('./backend-api');
		const ids: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
			const h = new Headers(init?.headers);
			if (h.has(headers.operationRecovery)) return result({}, operationOutcomes.pending, 409);
			ids.push(h.get(headers.operationId)!);
			if (ids.length === 1 || ids.length === 4) throw new TypeError('Reply lost');
			return result(
				{ job: { jobId: ids.length === 5 ? 'replacement' : 'job', revision: ids.length + 1 } },
				operationOutcomes.committed
			);
		};
		const save = (revision: number, status: 'paused' | 'enabled', jobId = 'job') =>
			api.upsertTokenBiddingJob(
				fetchMock,
				'ethereum',
				'art',
				'123',
				{ status, deltaEth: '0.001' },
				{ jobId, revision }
			);
		await expect(save(1, 'paused')).rejects.toMatchObject({
			operationOutcome: operationOutcomes.unknown
		});
		expect(pending()).toHaveLength(1);
		vi.resetModules();
		api = await import('./backend-api');
		await save(2, 'enabled');
		expect(pending()).toEqual([]);
		await save(3, 'paused');
		expect(ids[2]).not.toBe(ids[0]);
		await expect(save(4, 'enabled')).rejects.toThrow('Couldn’t confirm');
		await save(4, 'enabled', 'replacement');
		expect(ids[4]).not.toBe(ids[3]);
	});

	it('bounds a stalled lookup and releases controls while retaining the original command ID', async () => {
		const pending = installedTab();
		const api = await import('./backend-api');
		vi.useFakeTimers();
		let signal: AbortSignal | null | undefined;
		let entered!: () => void;
		const lookup = new Promise<void>((resolve) => (entered = resolve));
		const ids: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
			const h = new Headers(init?.headers);
			ids.push(h.get(headers.operationId)!);
			if (ids.length === 1) throw new TypeError('Lost reply');
			if (h.has(headers.operationRecovery)) {
				signal = init?.signal;
				entered();
				return new Promise<Response>(() => {});
			}
			return result({ queuedJobs: 1 }, operationOutcomes.committed);
		};
		const save = () =>
			api.scheduleBlockspaceBackfill(fetchMock, 'ethereum', { fromBlock: 1, toBlock: 1 });
		const failed = expect(save()).rejects.toThrow('Couldn’t confirm');
		await lookup;
		await expect(save()).rejects.toThrow('already in progress');
		await vi.advanceTimersByTimeAsync(2000);
		await failed;
		expect(signal?.aborted).toBe(true);
		expect(pending()).toHaveLength(1);
		await expect(save()).resolves.toEqual({ queuedJobs: 1 });
		expect(ids).toEqual(Array(3).fill(ids[0]));
		expect(pending()).toEqual([]);
	});

	it('releases a cancelled bootstrap before dispatch while retaining any prior uncertainty', async () => {
		const pending = installedTab();
		const { createBootstrapRun } = await import('./backend-api');
		const controller = new AbortController();
		let commands = 0;
		const fetchMock: typeof fetch = async (input) => {
			if (String(input) === API_CSRF_ROUTE_PATH) {
				controller.abort();
				return csrfResponse();
			}
			commands++;
			throw new TypeError('Connection lost');
		};
		const submit = (signal?: AbortSignal) =>
			createBootstrapRun(
				fetchMock,
				'ethereum',
				{
					slug: 'art',
					address: '0x1111111111111111111111111111111111111111',
					imageSourceField: 'image',
					standard: 'erc721',
					metadataMode: BOOTSTRAP_METADATA_MODE.Strict,
					scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable }
				},
				{ onOutput: vi.fn(), signal }
			);
		await expect(submit(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
		expect(pending()).toHaveLength(0);
		expect(commands).toBe(0);
		await expect(submit()).rejects.toThrow('Couldn’t confirm');
		const [uncertain] = pending();
		await expect(submit(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
		expect(pending()).toEqual([uncertain]);
	});

	it('uses a streamed terminal rejection and recovers interrupted bootstrap with JSON only', async () => {
		const pending = installedTab();
		const { createBootstrapRun } = await import('./backend-api');
		const attempts: Headers[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (String(input) === API_CSRF_ROUTE_PATH) return csrfResponse();
			const h = new Headers(init?.headers);
			attempts.push(h);
			if (h.has(headers.operationRecovery))
				return result({ runId: 1 }, operationOutcomes.committed);
			return new Response(
				attempts.length === 1
					? JSON.stringify({
							type: BOOTSTRAP_STREAM_RECORD.Error,
							error: 'validation',
							message: 'Invalid collection',
							statusCode: 422,
							operationOutcome: operationOutcomes.rejected
						}) + '\n'
					: '{"incomplete":',
				{ headers: { 'content-type': BOOTSTRAP_STREAM_CONTENT_TYPE } }
			);
		};
		const submit = () =>
			createBootstrapRun(
				fetchMock,
				'ethereum',
				{
					slug: 'art',
					address: '0x1111111111111111111111111111111111111111',
					imageSourceField: 'image',
					standard: 'erc721',
					metadataMode: BOOTSTRAP_METADATA_MODE.Strict,
					scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable }
				},
				{ onOutput: vi.fn() }
			);
		await expect(submit()).rejects.toThrow('Invalid collection');
		expect(pending()).toEqual([]);
		await expect(submit()).resolves.toEqual({ runId: 1 });
		expect(attempts).toHaveLength(3);
		expect(attempts[0].get(headers.operationId)).not.toBe(attempts[1].get(headers.operationId));
		expect(attempts[2].get(headers.operationId)).toBe(attempts[1].get(headers.operationId));
		expect(attempts[2].has('accept')).toBe(false);
		expect(pending()).toEqual([]);
	});

	it('keeps the same input snapshot when a draft changes during a CSRF retry', async () => {
		vi.doMock('$app/env', () => ({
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
