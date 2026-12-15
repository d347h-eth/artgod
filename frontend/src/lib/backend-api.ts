import { appendCatalogScope, type CatalogScope } from '$lib/collection-view';
import type {
	CollectionViewsResponse,
	TraitCatalogRebuild
} from '@artgod/shared/types/trait-catalog';
import { TRAIT_CATALOG_QUERY } from '@artgod/shared/types/trait-catalog';
import {
	buildCollectionViewsPath,
	buildTraitCatalogRebuildsPath
} from '@artgod/shared/http/collection-routes';
import { withQuery } from '$lib/route-paths';
import type { CollectionBiddingBidBookPriceTierFilter } from '@artgod/shared/types';
import {
	buildBiddingPriceTiersPath,
	buildBiddingPriceTierReapplyPreviewPath,
	buildBiddingPriceTierReapplyPath,
	buildTokenBiddingJobPath,
	buildTokenBiddingBidBookPath,
	buildCompetitionPresetsPath,
	buildCompetitionPresetReapplyPreviewPath,
	buildCompetitionPresetReapplyPath
} from '@artgod/shared/http/trading-routes';
import type {
	TradingCompetitionPreset,
	TradingCompetitionPresetReapplySelection,
	TradingTraitCompetitionSelector
} from '@artgod/shared/types';
import type { BootstrapScope } from '@artgod/shared/bootstrap/scope';
import { RUNTIME_API_ROUTES } from '@artgod/shared/http/runtime-routes';
import {
	BOOTSTRAP_STREAM_CONTENT_TYPE,
	BOOTSTRAP_OPERATION as Operation,
	BOOTSTRAP_OUTPUT_STATUS as OutputStatus,
	BOOTSTRAP_OUTPUT_STEP as OutputStep,
	BOOTSTRAP_STREAM_RECORD,
	BOOTSTRAP_QUEUE_RESPONSE_UNAVAILABLE_MESSAGE,
	type BootstrapOperation
} from '@artgod/shared/bootstrap/operation-output';
import {
	readBootstrapStream,
	BootstrapStreamError,
	type BootstrapRequestOutput
} from '$lib/bootstrap-output';
import type {
	BootstrapSampleInspectionRequest,
	BootstrapSampleInspectionResponse
} from '@artgod/shared/bootstrap/probe';
import {
	buildInspectBootstrapSamplePath,
	buildBootstrapRunDetailPath,
	buildRetryBootstrapFailedTasksPath,
	buildBootstrapStepActionPath
} from '@artgod/shared/http/bootstrap-routes';
import type {
	ApiBiddingJobTarget,
	ApiBiddingJob,
	BootstrapRunDetailApiResponse,
	BootstrapRetryFailedResponse,
	BootstrapContractProbeApiResponse,
	BootstrapImageCacheEstimateApiResponse,
	BootstrapOpenSeaSlugProbeApiResponse,
	BootstrapRunCreateResponse,
	BootstrapRunsApiResponse,
	BootstrapStepActionApiResponse,
	BatchTokenBiddingJobLookupApiResponse,
	BatchTokenBiddingJobMutationApiResponse,
	BiddingPriceTierReapplyApplyApiResponse,
	BiddingPriceTierReapplyPreviewApiResponse,
	CompetitionPresetReapplyPreviewApiResponse,
	CompetitionPresetReapplyApplyApiResponse,
	BiddingJobMutationApiResponse,
	BiddingJobTargetLookupApiResponse,
	CollectionBiddingBidBookApiResponse,
	CollectionBiddingSettingsMutationApiResponse,
	CollectionBiddingJobMutationApiResponse,
	CollectionBiddingPriceTierMutationApiResponse,
	CollectionBiddingPriceTiersApiResponse,
	BootstrapStatusApiResponse,
	CollectionActivitiesApiResponse,
	CollectionCustomizationApiResponse,
	CollectionDetailApiResponse,
	CollectionHoldersApiResponse,
	CollectionPurgeApiResponse,
	CollectionTraitCatalogApiResponse,
	CollectionsApiResponse,
	DefaultChainResponse,
	ApiCollectionCustomizationSource,
	ApiImageCacheMode,
	ActivityEventPreviewApiResponse,
	OwnerRefResolutionApiResponse,
	OpenSeaCollectionSyncApiResponse,
	OpenSeaStreamIngestionApiResponse,
	RuntimeConfigApiResponse,
	ScheduleBlockspaceBackfillApiResponse,
	BlockspaceRangeSummaryApiResponse,
	BlockspaceStateApiResponse,
	TokenBiddingBidBookApiResponse,
	TokenBiddingJobApiResponse,
	TokenBiddingJobMutationApiResponse,
	TokenDetailApiResponse,
	TokenPreviewApiResponse,
	TokenCardApiResponse,
	TraitBiddingJobMutationApiResponse
} from '$lib/api-types';
import { resolveBackendOrigin } from '$lib/runtime/backend-origin';
import { extractQueryCacheResponseHeaders } from '$lib/query-cache-response-headers';
import { browser } from '$app/env';
import type {
	PriceHistoryRequest,
	PriceHistory,
	CollectionPriceChartContext
} from '@artgod/shared/types/price-history';
import { notifyBrowserSessionRejected } from '$lib/session/browser-session-rejection';
import { RUNTIME_SECURITY, type OperationOutcome } from '@artgod/shared/security/runtime-contract';
import type { BiddingPolicySummary } from '@artgod/shared/security/bidding-policy';
import {
	BrowserOperationRecovery,
	sameCommandInput,
	type BrowserCommandTarget
} from '$lib/session/browser-operation-recovery';
import { IS_INSTALLED_USERLAND_TARGET } from '$lib/runtime/frontend-target';
import { normalizeEvmTokenId } from '@artgod/shared/evm/token-id';
import { normalizeSlugRef } from '@artgod/shared/utils/ref-resolver';
import { BIDDING_AUTOMATION_JOB_QUANTITY } from '$lib/bidding-automation';
import {
	TRADING_JOB_TARGET_KIND,
	tradingBiddingJobTargetKey,
	TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND,
	type CollectionBiddingBidBookOwnershipFilter,
	type CollectionBiddingBidBookOwnStateFilter,
	type CollectionBiddingTraitFilterJoinMode,
	type OpenSeaStreamIngestionStatus,
	type TokenBrowserStatus,
	type TradingBiddingTierSelectionMode
} from '@artgod/shared/types';
import type { BootstrapStepAction, BootstrapStepKey } from '@artgod/shared/bootstrap/pipeline';
import { API_CSRF_HEADER_NAME, API_CSRF_ROUTE_PATH } from '@artgod/shared/http/api-security';
import {
	buildCreateBootstrapRunPath,
	buildEstimateBootstrapImageCachePath,
	buildProbeBootstrapCollectionPath,
	buildProbeBootstrapOpenSeaSlugPath
} from '@artgod/shared/http/bootstrap-routes';
import {
	buildProbeCollectionOpenSeaSlugPath,
	buildStartCollectionBootstrapPath,
	buildTokenCardPath,
	buildTokenDetailPath,
	buildPriceHistoryPath,
	buildPriceChartContextPath,
	buildStartCollectionOpenSeaSyncPath,
	buildUpdateCollectionOpenSeaStreamIngestionPath
} from '@artgod/shared/http/collection-routes';
import { buildLookupBatchTokenBiddingJobsPath } from '@artgod/shared/http/trading-routes';
import {
	ARTGOD_SSR_BACKEND_REQUEST_ID_HEADER_NAME,
	QUERY_CACHE_DEBUG_AGE_HEADER_NAME,
	QUERY_CACHE_DEBUG_HEADER_NAME,
	QUERY_CACHE_DEBUG_TTL_HEADER_NAME,
	sanitizeHttpRequestTarget
} from '@artgod/shared/observability/http';
import { logger } from '@artgod/shared/utils/logger';
import { COLLECTION_MEDIA_MODES, COLLECTION_MEDIA_QUERY_PARAMS } from '@artgod/shared/extensions';

// Max duration for transient backend retry loop during early runtime startup.
const STARTUP_RETRY_WINDOW_MS = 12_000;
// Delay between startup retry attempts for transient backend failures.
const STARTUP_RETRY_DELAY_MS = 250;
const FRONTEND_SSR_LOG_COMPONENT = 'FrontendSSR';
const FRONTEND_SSR_BACKEND_API_RESPONSE_ACTION = 'backend_api_response';
const FRONTEND_SSR_BACKEND_API_FAILURE_ACTION = 'backend_api_failure';
const CSRF_REJECTION_MESSAGES = new Set(['Invalid CSRF token', 'Missing CSRF header']);
// Request-time token media bypasses the browser HTTP cache for every extension-owned source.
const NON_SNAPSHOT_TOKEN_MEDIA_GET_INIT: RequestInit = { cache: 'no-store' };
type CsrfToken = { token: string; supportsRecovery: boolean };
const INSTALLED_BROWSER = browser && IS_INSTALLED_USERLAND_TARGET;
const RECOVERY_TIMEOUT_MS = 2000;
const COMMAND_TIMEOUT_MS = RUNTIME_SECURITY.limits.headerTimeoutSeconds * 1000;
const UNCONFIRMED_CHANGE = 'Couldn’t confirm the change. Check its status before retrying.';
let csrfTokenCache: CsrfToken | null = null;
let csrfTokenInflight: Promise<CsrfToken> | null = null;
let browserOperationRecovery: BrowserOperationRecovery | null = null;

export type BackendJsonResponse<T> = {
	payload: T;
	headers: Headers;
};

export class BackendApiError extends Error {
	constructor(
		message: string,
		public status: number,
		readonly operationOutcome?: OperationOutcome
	) {
		super(message);
		this.name = 'BackendApiError';
		if (browser && status === 401) notifyBrowserSessionRejected();
	}
}

export function getCollectionViewsWithHeaders(
	fetchFn: typeof fetch,
	chain: string,
	collection: string,
	query = new URLSearchParams()
) {
	return requestJsonResponse<
		CollectionViewsResponse & { collection: import('$lib/api-types').ApiCollection }
	>(fetchFn, withQuery(buildCollectionViewsPath(chain, collection), query));
}

export async function getCollectionViews(
	...args: Parameters<typeof getCollectionViewsWithHeaders>
) {
	return (await getCollectionViewsWithHeaders(...args)).payload;
}

export function getTraitCatalogRebuild(
	fetchFn: typeof fetch,
	chain: string,
	collection: string,
	runId: number
) {
	return requestJson<{ rebuild: TraitCatalogRebuild }>(
		fetchFn,
		buildTraitCatalogRebuildsPath(chain, collection) + '/' + encodeURIComponent(runId)
	);
}

export async function startTraitCatalogRebuild(
	fetchFn: typeof fetch,
	chain: string,
	collection: string,
	view: string,
	mapperVersion: string,
	retryRunId?: number
) {
	const scope = buildTraitCatalogRebuildsPath(chain, collection);
	return requestJsonWithBody<{ rebuild: TraitCatalogRebuild }>(
		fetchFn,
		withQuery(scope, new URLSearchParams([[TRAIT_CATALOG_QUERY.View, view]])),
		'POST',
		{ mapperVersion, retryRunId },
		{ target: { scope, keys: [view] } }
	);
}

export async function getDefaultChain(fetchFn: typeof fetch): Promise<DefaultChainResponse> {
	return requestJson<DefaultChainResponse>(fetchFn, RUNTIME_API_ROUTES.DefaultChain);
}

export async function getPriceHistory(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	input: PriceHistoryRequest,
	signal?: AbortSignal,
	catalogScope?: CatalogScope | null
): Promise<PriceHistory> {
	const path = buildPriceHistoryPath(chainRef, collectionRef, input);
	const [pathname, rawQuery] = path.split('?');
	return requestJson<PriceHistory>(
		fetchFn,
		withQuery(pathname, appendCatalogScope(new URLSearchParams(rawQuery), catalogScope)),
		{
			signal
		}
	);
}

export async function getPriceChartContext(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	query: URLSearchParams
): Promise<CollectionPriceChartContext> {
	const suffix = query.toString();
	return requestJson<CollectionPriceChartContext>(
		fetchFn,
		buildPriceChartContextPath(chainRef, collectionRef) + (suffix ? '?' + suffix : '')
	);
}

export async function getRuntimeConfig(fetchFn: typeof fetch): Promise<RuntimeConfigApiResponse> {
	return requestJson<RuntimeConfigApiResponse>(fetchFn, '/api/runtime/config');
}

export async function getBiddingPolicy(
	fetchFn: typeof fetch,
	jobId?: string
): Promise<BiddingPolicySummary> {
	const query = jobId
		? `?${new URLSearchParams({ [RUNTIME_SECURITY.biddingPolicyQuery.jobId]: jobId })}`
		: '';
	return requestJson<BiddingPolicySummary>(
		fetchFn,
		RUNTIME_SECURITY.routes.biddingPolicyStatus + query
	);
}

export async function getCollectionsPage(
	fetchFn: typeof fetch,
	chainRef: string,
	params: URLSearchParams
): Promise<CollectionsApiResponse> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJson<CollectionsApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/collections${suffix}`
	);
}

export async function getBlockspaceState(
	fetchFn: typeof fetch,
	chainRef: string,
	params: URLSearchParams
): Promise<BlockspaceStateApiResponse> {
	return (await getBlockspaceStateWithHeaders(fetchFn, chainRef, params)).payload;
}

export async function getBlockspaceStateWithHeaders(
	fetchFn: typeof fetch,
	chainRef: string,
	params: URLSearchParams
): Promise<BackendJsonResponse<BlockspaceStateApiResponse>> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJsonResponse<BlockspaceStateApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/blockspace${suffix}`
	);
}

export async function getBlockspaceRangeSummary(
	fetchFn: typeof fetch,
	chainRef: string,
	params: URLSearchParams
): Promise<BlockspaceRangeSummaryApiResponse> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJson<BlockspaceRangeSummaryApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/blockspace/range${suffix}`
	);
}

export async function scheduleBlockspaceBackfill(
	fetchFn: typeof fetch,
	chainRef: string,
	body: {
		collectionRef?: string | null;
		fromBlock: number;
		toBlock: number;
	}
): Promise<ScheduleBlockspaceBackfillApiResponse> {
	return requestJsonWithBody<ScheduleBlockspaceBackfillApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/blockspace/backfill`,
		'POST',
		body,
		{
			target: {
				scope: JSON.stringify([chainRef, body.collectionRef, body.fromBlock, body.toBlock])
			}
		}
	);
}

export async function probeBootstrapCollectionContract(
	fetchFn: typeof fetch,
	chainRef: string,
	address: string,
	output?: BootstrapRequestOutput
): Promise<BootstrapContractProbeApiResponse> {
	return withBootstrapOutput(Operation.Probe, output, (output) =>
		requestJson(
			fetchFn,
			buildProbeBootstrapCollectionPath({ chainRef, address, standard: 'erc721' }),
			undefined,
			output
		)
	);
}

export async function inspectBootstrapSample(
	fetchFn: typeof fetch,
	chainRef: string,
	input: BootstrapSampleInspectionRequest,
	output?: BootstrapRequestOutput
): Promise<BootstrapSampleInspectionResponse> {
	return withBootstrapOutput(Operation.Inspect, output, (output) =>
		requestJsonWithBody(fetchFn, buildInspectBootstrapSamplePath(chainRef), 'POST', input, {
			readOnly: true,
			output
		})
	);
}

export async function getCollectionDetail(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	params: URLSearchParams
): Promise<CollectionDetailApiResponse> {
	return (await getCollectionDetailWithHeaders(fetchFn, chainRef, collectionRef, params)).payload;
}

export async function getCollectionDetailWithHeaders(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	params: URLSearchParams
): Promise<BackendJsonResponse<CollectionDetailApiResponse>> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJsonResponse<CollectionDetailApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}${suffix}`
	);
}

export async function getCollectionTraitCatalog(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	params: URLSearchParams
): Promise<CollectionTraitCatalogApiResponse> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJson<CollectionTraitCatalogApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/traits/catalog${suffix}`
	);
}

export async function getCollectionHolders(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	params: URLSearchParams
): Promise<CollectionHoldersApiResponse> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJson<CollectionHoldersApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/holders${suffix}`
	);
}

export async function getCollectionActivities(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	params: URLSearchParams
): Promise<CollectionActivitiesApiResponse> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJson<CollectionActivitiesApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/activity${suffix}`
	);
}

export async function resolveOwnerRef(
	fetchFn: typeof fetch,
	chainRef: string,
	value: string
): Promise<OwnerRefResolutionApiResponse> {
	const query = new URLSearchParams();
	query.set('value', value);
	return requestJson<OwnerRefResolutionApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/resolve-owner-ref?${query.toString()}`
	);
}

function collectionCustomizationPath(chainRef: string, collectionRef: string): string {
	return `/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/customization`;
}

export async function getCollectionCustomization(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	query = new URLSearchParams()
): Promise<CollectionCustomizationApiResponse> {
	return requestJson<CollectionCustomizationApiResponse>(
		fetchFn,
		withQuery(collectionCustomizationPath(chainRef, collectionRef), query)
	);
}

export async function purgeCollection(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	confirmation: string
): Promise<CollectionPurgeApiResponse> {
	return requestJsonWithBody<CollectionPurgeApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}`,
		'DELETE',
		{ confirmation },
		{
			target: {
				scope: buildCreateBootstrapRunPath(chainRef),
				keys: [normalizeSlugRef(collectionRef)]
			}
		}
	);
}

export async function startCollectionBootstrap(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string
): Promise<BootstrapRunCreateResponse> {
	return requestJsonWithBody<BootstrapRunCreateResponse>(
		fetchFn,
		buildStartCollectionBootstrapPath({ chainRef, collectionRef }),
		'POST',
		{},
		{
			externalProbe: true,
			target: {
				scope: buildCreateBootstrapRunPath(chainRef),
				keys: [normalizeSlugRef(collectionRef)]
			}
		}
	);
}

export async function startCollectionOpenSeaSync(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		openseaSlug: string;
	}
): Promise<OpenSeaCollectionSyncApiResponse> {
	return requestJsonWithBody<OpenSeaCollectionSyncApiResponse>(
		fetchFn,
		buildStartCollectionOpenSeaSyncPath({ chainRef, collectionRef }),
		'POST',
		body,
		{
			externalProbe: true,
			target: { scope: buildStartCollectionOpenSeaSyncPath({ chainRef, collectionRef }) }
		}
	);
}

export async function probeCollectionOpenSeaSlug(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	slug?: string
): Promise<BootstrapOpenSeaSlugProbeApiResponse> {
	return requestJson<BootstrapOpenSeaSlugProbeApiResponse>(
		fetchFn,
		buildProbeCollectionOpenSeaSlugPath({ chainRef, collectionRef, slug })
	);
}

export async function updateCollectionOpenSeaStreamIngestion(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	status: OpenSeaStreamIngestionStatus
): Promise<OpenSeaStreamIngestionApiResponse> {
	return requestJsonWithBody<OpenSeaStreamIngestionApiResponse>(
		fetchFn,
		buildUpdateCollectionOpenSeaStreamIngestionPath({ chainRef, collectionRef }),
		'PUT',
		{ status },
		{
			replacesState: true,
			target: { scope: buildStartCollectionOpenSeaSyncPath({ chainRef, collectionRef }) }
		}
	);
}

export async function getCollectionBiddingBidBook(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	params: URLSearchParams
): Promise<CollectionBiddingBidBookApiResponse> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJson<CollectionBiddingBidBookApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/bidding/bids${suffix}`
	);
}

export async function getCollectionBiddingPriceTiers(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string
): Promise<CollectionBiddingPriceTiersApiResponse> {
	return requestJson<CollectionBiddingPriceTiersApiResponse>(
		fetchFn,
		buildBiddingPriceTiersPath(chainRef, collectionRef)
	);
}

export async function getTokenBiddingJob(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tokenRef: string
): Promise<TokenBiddingJobApiResponse> {
	return requestJson<TokenBiddingJobApiResponse>(
		fetchFn,
		buildTokenBiddingJobPath(chainRef, collectionRef, tokenRef)
	);
}

export async function getTokenBiddingBidBook(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tokenRef: string,
	query = new URLSearchParams()
): Promise<TokenBiddingBidBookApiResponse> {
	return requestJson<TokenBiddingBidBookApiResponse>(
		fetchFn,
		withQuery(buildTokenBiddingBidBookPath(chainRef, collectionRef, tokenRef), query)
	);
}

type ObservedJob = Pick<ApiBiddingJob, 'jobId' | 'revision'>;

/** Saves address a bidding target, while archives address its job ID. The
 * panel knows both and can exclude conflicting requests before either is sent. */
function biddingJobTarget(
	chainRef: string,
	collectionRef: string,
	target?: ApiBiddingJobTarget | string[]
): BrowserCommandTarget {
	const scope = JSON.stringify([normalizeSlugRef(chainRef), normalizeSlugRef(collectionRef)]);
	const tokenKey = (tokenId: string) =>
		tradingBiddingJobTargetKey({
			targetKind: TRADING_JOB_TARGET_KIND.Token,
			tokenId: normalizeEvmTokenId(tokenId) ?? tokenId
		});
	if (!target) return { scope };
	if (Array.isArray(target)) return { scope, keys: target.map(tokenKey) };
	if (target.type === TRADING_JOB_TARGET_KIND.Token)
		return { scope, keys: [tokenKey(target.tokenId)] };
	const key =
		target.type === TRADING_JOB_TARGET_KIND.Collection
			? tradingBiddingJobTargetKey({ ...target, targetKind: TRADING_JOB_TARGET_KIND.Collection })
			: tradingBiddingJobTargetKey({
					...target,
					targetKind: TRADING_JOB_TARGET_KIND.CompetitiveTrait
				});
	return { scope, keys: [key] };
}

function priceTierTarget(
	chainRef: string,
	collectionRef: string,
	tierId?: string
): BrowserCommandTarget {
	return {
		scope: buildBiddingPriceTiersPath(chainRef, collectionRef),
		keys: tierId === undefined ? undefined : [tierId]
	};
}

export async function upsertTokenBiddingJob(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tokenRef: string,
	body: {
		status: 'enabled' | 'paused';
		floorEth?: string;
		ceilingEth?: string;
		deltaEth: string;
		priceTierId?: string | null;
	},
	observedJob?: ObservedJob | null
): Promise<TokenBiddingJobMutationApiResponse> {
	return requestJsonWithBody<TokenBiddingJobMutationApiResponse>(
		fetchFn,
		buildTokenBiddingJobPath(chainRef, collectionRef, tokenRef),
		'PUT',
		body,
		{
			observedJob,
			replacesState: true,
			target: biddingJobTarget(chainRef, collectionRef, [tokenRef])
		}
	);
}

export async function archiveTokenBiddingJob(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tokenRef: string
): Promise<TokenBiddingJobMutationApiResponse> {
	return requestJsonWithBody<TokenBiddingJobMutationApiResponse>(
		fetchFn,
		buildTokenBiddingJobPath(chainRef, collectionRef, tokenRef),
		'DELETE',
		{},
		{ replacesState: true, target: biddingJobTarget(chainRef, collectionRef, [tokenRef]) }
	);
}

export async function lookupBiddingJobTarget(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		target:
			| {
					type: 'token';
					tokenId: string;
			  }
			| {
					type: 'collection';
					quantity?: number;
			  }
			| {
					type: 'trait';
					quantity?: number;
					targetTraits: { type: string; value: string }[];
			  };
	}
): Promise<BiddingJobTargetLookupApiResponse> {
	return requestJsonWithBody<BiddingJobTargetLookupApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/bidding/jobs/target-lookup`,
		'POST',
		body,
		{ readOnly: true }
	);
}

export async function archiveBiddingJob(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	jobId: string,
	target?: ApiBiddingJobTarget,
	observedJob?: ObservedJob
): Promise<BiddingJobMutationApiResponse> {
	return requestJsonWithBody<BiddingJobMutationApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/bidding/jobs/${encodeURIComponent(jobId)}`,
		'DELETE',
		{},
		{
			observedJob,
			replacesState: !!target,
			target: biddingJobTarget(chainRef, collectionRef, target)
		}
	);
}

export async function upsertTraitBiddingJob(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		status: 'enabled' | 'paused';
		floorEth?: string;
		ceilingEth?: string;
		deltaEth: string;
		priceTierId?: string | null;
		quantity?: number;
		targetTraits: { type: string; value: string }[];
		competitionPresetVersionId?: string | null;
	},
	observedJob?: ObservedJob | null
): Promise<TraitBiddingJobMutationApiResponse> {
	return requestJsonWithBody<TraitBiddingJobMutationApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/bidding/jobs/traits`,
		'PUT',
		body,
		{
			observedJob,
			replacesState: true,
			target: biddingJobTarget(chainRef, collectionRef, {
				type: TRADING_JOB_TARGET_KIND.Collection,
				quantity: body.quantity ?? BIDDING_AUTOMATION_JOB_QUANTITY,
				targetTraits: body.targetTraits
			})
		}
	);
}

export type BatchTokenBiddingJobSelectionRequest =
	| {
			type: typeof TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds;
			catalogScope?: CatalogScope;
			tokenIds: string[];
	  }
	| {
			type: typeof TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenBrowserFilter;
			catalogScope?: CatalogScope;
			tokenStatus: TokenBrowserStatus;
			traits: { key: string; value: string }[];
			traitRanges: { key: string; fromValue: string | null; toValue: string | null }[];
			ownerAddress?: string | null;
	  }
	| {
			type: typeof TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenOfferFilter;
			catalogScope?: CatalogScope;
			traits: { key: string; value: string }[];
			traitRanges: { key: string; fromValue: string | null; toValue: string | null }[];
			traitJoinMode: CollectionBiddingTraitFilterJoinMode;
			makerAddress?: string | null;
			ownershipFilter?: CollectionBiddingBidBookOwnershipFilter | null;
			ownStateFilter?: CollectionBiddingBidBookOwnStateFilter | null;
			priceTierFilter?: CollectionBiddingBidBookPriceTierFilter | null;
	  };

// Batch lookups and writes carry the originating catalog scope in the query.
function batchSelectionRequest(selection: BatchTokenBiddingJobSelectionRequest) {
	if ('catalogScope' in selection) {
		const { catalogScope, ...filter } = selection;
		return { query: appendCatalogScope(new URLSearchParams(), catalogScope), selection: filter };
	}
	return { query: new URLSearchParams(), selection };
}

export async function lookupBatchTokenBiddingJobs(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		selection: BatchTokenBiddingJobSelectionRequest;
	}
): Promise<BatchTokenBiddingJobLookupApiResponse> {
	const { query, selection } = batchSelectionRequest(body.selection);
	return requestJsonWithBody<BatchTokenBiddingJobLookupApiResponse>(
		fetchFn,
		withQuery(buildLookupBatchTokenBiddingJobsPath({ chainRef, collectionRef }), query),
		'POST',
		{ ...body, selection },
		{ readOnly: true }
	);
}

export async function upsertBatchTokenBiddingJobs(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		status: 'enabled' | 'paused';
		floorEth?: string;
		ceilingEth?: string;
		deltaEth: string;
		priceTierId?: string | null;
		selection: BatchTokenBiddingJobSelectionRequest;
	},
	observedJob?: ObservedJob | null
): Promise<BatchTokenBiddingJobMutationApiResponse> {
	const { query, selection } = batchSelectionRequest(body.selection);
	// A single token selected in a view still uses the batch route to enforce membership.
	const ids =
		selection.type === TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds
			? selection.tokenIds
			: undefined;
	const single = ids?.length === 1;
	return requestJsonWithBody<BatchTokenBiddingJobMutationApiResponse>(
		fetchFn,
		withQuery(
			`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/bidding/jobs/tokens/batch`,
			query
		),
		'PUT',
		{ ...body, selection },
		{
			target: biddingJobTarget(chainRef, collectionRef, ids),
			replacesState: single,
			observedJob: single ? observedJob : undefined
		}
	);
}

export async function upsertCollectionBiddingJob(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		status: 'enabled' | 'paused';
		floorEth?: string;
		ceilingEth?: string;
		deltaEth: string;
		priceTierId?: string | null;
		quantity?: number;
	},
	observedJob?: ObservedJob | null
): Promise<CollectionBiddingJobMutationApiResponse> {
	return requestJsonWithBody<CollectionBiddingJobMutationApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/bidding/jobs/collection`,
		'PUT',
		body,
		{
			observedJob,
			replacesState: true,
			target: biddingJobTarget(chainRef, collectionRef, {
				type: TRADING_JOB_TARGET_KIND.Collection,
				quantity: body.quantity ?? BIDDING_AUTOMATION_JOB_QUANTITY,
				targetTraits: []
			})
		}
	);
}

export async function upsertCollectionBiddingPriceTier(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		tierId?: string;
		name: string;
		status: 'enabled' | 'paused';
		sortOrder: number;
		parentTierId: string | null;
		floorConfig:
			| { kind: 'fixed'; valueEth: string }
			| {
					kind: 'parent_delta';
					deltaKind: 'absolute' | 'percent';
					deltaEth?: string;
					percent?: string;
			  };
		ceilingConfig:
			| { kind: 'fixed'; valueEth: string }
			| {
					kind: 'floor_delta' | 'parent_delta';
					deltaKind: 'absolute' | 'percent';
					deltaEth?: string;
					percent?: string;
			  };
		deltaEth: string;
	}
): Promise<CollectionBiddingPriceTierMutationApiResponse> {
	return requestJsonWithBody<CollectionBiddingPriceTierMutationApiResponse>(
		fetchFn,
		buildBiddingPriceTiersPath(chainRef, collectionRef),
		'PUT',
		body,
		{ replacesState: !!body.tierId, target: priceTierTarget(chainRef, collectionRef, body.tierId) }
	);
}

export async function updateCollectionBiddingSettings(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		tierSelectionMode: TradingBiddingTierSelectionMode;
		defaultDeltaEth: string;
	}
): Promise<CollectionBiddingSettingsMutationApiResponse> {
	return requestJsonWithBody<CollectionBiddingSettingsMutationApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/bidding/settings`,
		'PUT',
		body,
		{ replacesState: true }
	);
}

export async function archiveCollectionBiddingPriceTier(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tierId: string
): Promise<CollectionBiddingPriceTierMutationApiResponse> {
	return requestJsonWithBody<CollectionBiddingPriceTierMutationApiResponse>(
		fetchFn,
		buildBiddingPriceTiersPath(chainRef, collectionRef, tierId),
		'DELETE',
		{},
		{ replacesState: true, target: priceTierTarget(chainRef, collectionRef, tierId) }
	);
}

export async function previewBiddingPriceTierReapply(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tierId: string,
	catalogScope?: CatalogScope | null
): Promise<BiddingPriceTierReapplyPreviewApiResponse> {
	return requestJson<BiddingPriceTierReapplyPreviewApiResponse>(
		fetchFn,
		withQuery(
			buildBiddingPriceTierReapplyPreviewPath(chainRef, collectionRef, tierId),
			appendCatalogScope(new URLSearchParams(), catalogScope)
		)
	);
}

export async function applyBiddingPriceTierReapply(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tierId: string,
	body: {
		jobIds: string[];
	}
): Promise<BiddingPriceTierReapplyApplyApiResponse> {
	return requestJsonWithBody<BiddingPriceTierReapplyApplyApiResponse>(
		fetchFn,
		buildBiddingPriceTierReapplyPath(chainRef, collectionRef, tierId),
		'POST',
		body,
		{ target: biddingJobTarget(chainRef, collectionRef) }
	);
}

export async function updateCollectionCustomization(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		traitFilterPresentation: {
			selectedSource: 'user' | 'extension';
			userConfig: {
				rangeKeys: string[];
			};
		};
		tokenCardTraitSummaryTemplate: {
			selectedSource: 'user' | 'extension';
			userConfig: {
				template: string;
			};
		};
		activityRowTraitSummaryTemplate: {
			selectedSource: 'user' | 'extension';
			userConfig: {
				template: string;
			};
		};
		imageCachePolicy: {
			selectedSource: 'user' | 'extension';
			userConfig: {
				imageCacheMode: ApiImageCacheMode;
				maxDimension: number | null;
			};
		};
		mediaPurposePolicy: {
			selectedSource: 'user' | 'extension';
			userConfig: {
				tokenCard: CollectionCustomizationApiResponse['customization']['mediaPurposePolicy']['userConfig']['tokenCard'];
				fullscreenPreview: CollectionCustomizationApiResponse['customization']['mediaPurposePolicy']['userConfig']['fullscreenPreview'];
				tokenDetail: CollectionCustomizationApiResponse['customization']['mediaPurposePolicy']['userConfig']['tokenDetail'];
			};
		};
	},
	query = new URLSearchParams()
): Promise<CollectionCustomizationApiResponse> {
	const scope = collectionCustomizationPath(chainRef, collectionRef);
	return requestJsonWithBody<CollectionCustomizationApiResponse>(
		fetchFn,
		withQuery(scope, query),
		'PUT',
		body,
		// Media settings overlap across every view, while trait settings are view-specific.
		{ replacesState: true, pendingTarget: { scope }, verifyRetry: verifyCustomizationRetry }
	);
}

/** A confirmed write in a different view may have changed the shared media
 * settings since the original receipt. Only show a manual retry as saved if
 * the current settings for this exact view still match what was committed. */
async function verifyCustomizationRetry(
	result: CollectionCustomizationApiResponse,
	request: BodyRequest
): Promise<CollectionCustomizationApiResponse> {
	const current = await withCommandDeadline(RECOVERY_TIMEOUT_MS, undefined, (signal) =>
		requestJsonOnce<CollectionCustomizationApiResponse>(request.fetch, request.url, {
			signal,
			cache: 'no-store'
		})
	).catch(() => {
		throw new BackendApiError('Couldn’t verify current settings. Refresh before retrying.', 503);
	});
	const settings = ({ customization }: CollectionCustomizationApiResponse) =>
		Object.fromEntries(
			Object.entries(customization).map(([key, { selectedSource, userConfig }]) => [
				key,
				{ selectedSource, userConfig }
			])
		);
	if (
		!current.payload?.customization ||
		!result.customization ||
		!sameCommandInput(settings(result), settings(current.payload))
	) {
		throw new BackendApiError('Settings have changed. Refresh before retrying.', 409);
	}
	return current.payload;
}

export async function getTokenDetail(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tokenRef: string,
	params?: URLSearchParams
): Promise<TokenDetailApiResponse> {
	const query = params?.toString() ?? '';
	const suffix = query ? `?${query}` : '';
	return requestJson<TokenDetailApiResponse>(
		fetchFn,
		buildTokenDetailPath({ chainRef, collectionRef, tokenRef }) + suffix,
		tokenMediaRequestInit(params)
	);
}

export async function getTokenCard(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tokenRef: string,
	params?: URLSearchParams,
	signal?: AbortSignal
): Promise<TokenCardApiResponse> {
	const query = params?.toString();
	return requestJson<TokenCardApiResponse>(
		fetchFn,
		buildTokenCardPath({ chainRef, collectionRef, tokenRef }) + (query ? `?${query}` : ''),
		{ ...tokenMediaRequestInit(params), signal }
	);
}

export async function getTokenPreview(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	tokenRef: string,
	params?: URLSearchParams,
	signal?: AbortSignal
): Promise<TokenPreviewApiResponse> {
	const query = params?.toString() ?? '';
	const suffix = query ? `?${query}` : '';
	return requestJson<TokenPreviewApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/${encodeURIComponent(tokenRef)}/preview${suffix}`,
		{ ...tokenMediaRequestInit(params), signal }
	);
}

export async function getActivityEventPreview(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	activityId: number,
	params?: URLSearchParams
): Promise<ActivityEventPreviewApiResponse> {
	const query = params?.toString() ?? '';
	const suffix = query ? `?${query}` : '';
	return requestJson<ActivityEventPreviewApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/activity/${encodeURIComponent(
			String(activityId)
		)}/preview${suffix}`
	);
}

export async function getBootstrapStatus(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string
): Promise<BootstrapStatusApiResponse> {
	return requestJson<BootstrapStatusApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/${encodeURIComponent(collectionRef)}/bootstrap`
	);
}

export async function listBootstrapRuns(
	fetchFn: typeof fetch,
	chainRef: string,
	params: URLSearchParams
): Promise<BootstrapRunsApiResponse> {
	const query = params.toString();
	const suffix = query ? `?${query}` : '';
	return requestJson<BootstrapRunsApiResponse>(
		fetchFn,
		`/api/${encodeURIComponent(chainRef)}/bootstrap-runs${suffix}`
	);
}

export async function getBootstrapRunDetail(
	fetchFn: typeof fetch,
	chainRef: string,
	runId: number
): Promise<BootstrapRunDetailApiResponse> {
	return requestJson<BootstrapRunDetailApiResponse>(
		fetchFn,
		buildBootstrapRunDetailPath(chainRef, runId)
	);
}

export async function createBootstrapRun(
	fetchFn: typeof fetch,
	chainRef: string,
	body: {
		slug: string;
		address: string;
		openseaSlug?: string;
		metadataUrlOverride?: string;
		imageSourceField: string;
		animationSourceField?: string | null;
		standard: 'erc721';
		metadataMode: 'strict' | 'best_effort';
		scope: BootstrapScope;
		sharedContract?: boolean;
		imageCache?: {
			selectedSource: ApiCollectionCustomizationSource;
			imageCacheMode: ApiImageCacheMode;
			maxDimension: number | null;
		};
		deploymentBlock?: number;
	},
	output?: BootstrapRequestOutput
): Promise<BootstrapRunCreateResponse> {
	return withBootstrapOutput(Operation.Queue, output, (output) =>
		requestJsonWithBody<BootstrapRunCreateResponse>(
			fetchFn,
			buildCreateBootstrapRunPath(chainRef),
			'POST',
			body,
			{
				output,
				target: {
					scope: buildCreateBootstrapRunPath(chainRef),
					keys: [normalizeSlugRef(body.slug)]
				}
			}
		)
	);
}

export async function probeBootstrapOpenSeaSlug(
	fetchFn: typeof fetch,
	chainRef: string,
	input: { address: string; slug?: string; sampleTokenId: string },
	output?: BootstrapRequestOutput
): Promise<BootstrapOpenSeaSlugProbeApiResponse> {
	return withBootstrapOutput(Operation.Resolve, output, (output) =>
		requestJson<BootstrapOpenSeaSlugProbeApiResponse>(
			fetchFn,
			buildProbeBootstrapOpenSeaSlugPath({
				chainRef,
				...input
			}),
			undefined,
			output
		)
	);
}

export async function estimateBootstrapImageCache(
	fetchFn: typeof fetch,
	chainRef: string,
	body: {
		sampleTokenId: string;
		sourceImageUrl: string;
		sourceImageBytes: number | null;
		imageCacheMode: ApiImageCacheMode;
		maxDimension: number | null;
	},
	output?: BootstrapRequestOutput
): Promise<BootstrapImageCacheEstimateApiResponse> {
	return withBootstrapOutput(Operation.Estimate, output, (output) =>
		requestJsonWithBody<BootstrapImageCacheEstimateApiResponse>(
			fetchFn,
			buildEstimateBootstrapImageCachePath(chainRef),
			'POST',
			body,
			{ readOnly: true, output }
		)
	);
}

export async function retryBootstrapFailedTasks(
	fetchFn: typeof fetch,
	chainRef: string,
	runId: number
): Promise<BootstrapRetryFailedResponse> {
	return requestJsonWithBody<BootstrapRetryFailedResponse>(
		fetchFn,
		buildRetryBootstrapFailedTasksPath(chainRef, runId),
		'POST',
		{},
		{ target: { scope: buildBootstrapRunDetailPath(chainRef, runId) } }
	);
}

export async function applyBootstrapStepAction(
	fetchFn: typeof fetch,
	chainRef: string,
	runId: number,
	stepKey: BootstrapStepKey,
	action: BootstrapStepAction
): Promise<BootstrapStepActionApiResponse> {
	return requestJsonWithBody<BootstrapStepActionApiResponse>(
		fetchFn,
		buildBootstrapStepActionPath(chainRef, runId, stepKey, action),
		'POST',
		{},
		{ target: { scope: buildBootstrapRunDetailPath(chainRef, runId) } }
	);
}

async function requestJson<T>(
	fetchFn: typeof fetch,
	path: string,
	init?: RequestInit,
	output?: BootstrapRequestOutput
): Promise<T> {
	return (await requestJsonResponse<T>(fetchFn, path, init, output)).payload;
}

async function requestJsonResponse<T>(
	fetchFn: typeof fetch,
	path: string,
	init?: RequestInit,
	output?: BootstrapRequestOutput
): Promise<BackendJsonResponse<T>> {
	let backendOrigin: string;
	try {
		backendOrigin = await resolveBackendOrigin();
	} catch (cause) {
		throw new BackendApiError(toErrorMessage(cause), 503);
	}

	const deadline = Date.now() + STARTUP_RETRY_WINDOW_MS;
	const requestFetch = selectRequestFetch(fetchFn, backendOrigin);
	for (;;) {
		try {
			return await requestJsonOnce<T>(requestFetch, `${backendOrigin}${path}`, init, output);
		} catch (cause) {
			if (init?.signal?.aborted) throw cause;
			const mapped = toBackendApiError(cause);
			if (output || !isRetryableStartupError(mapped) || Date.now() >= deadline) {
				throw mapped;
			}
			await sleep(STARTUP_RETRY_DELAY_MS);
		}
	}
}

async function requestJsonOnce<T>(
	fetchFn: typeof fetch,
	url: string,
	init?: RequestInit,
	output?: BootstrapRequestOutput
): Promise<BackendJsonResponse<T>> {
	const requestLog = createSsrBackendRequestLogContext('GET', url);
	let response: Response;
	try {
		response = await fetchFn(
			url,
			buildBackendRequestInit(
				{
					...init,
					credentials: 'include',
					...(output
						? {
								headers: { ...init?.headers, accept: BOOTSTRAP_STREAM_CONTENT_TYPE },
								signal: output.signal
							}
						: {})
				},
				requestLog
			)
		);
	} catch (cause) {
		logSsrBackendApiFailure(requestLog, cause);
		throw cause;
	}
	const payload = (await readApiPayload<T>(response, output)) as { message?: string } | null;
	logSsrBackendApiResponse(requestLog, response);

	if (!response.ok) {
		throw new BackendApiError(
			payload?.message ?? `Backend request failed with ${response.status}`,
			response.status
		);
	}

	return {
		payload: payload as T,
		headers: response.headers
	};
}

function tokenMediaRequestInit(params?: URLSearchParams): RequestInit | undefined {
	const requestedSource =
		params?.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaMode)?.trim().toLowerCase() ?? '';
	if (!requestedSource || requestedSource === COLLECTION_MEDIA_MODES.Snapshot) {
		return undefined;
	}
	return NON_SNAPSHOT_TOKEN_MEDIA_GET_INIT;
}

type BodyRequestOptions<T> = {
	output?: BootstrapRequestOutput;
	readOnly?: boolean;
	target?: BrowserCommandTarget;
	/** Wider lock when requests overlap but cannot supersede one another's receipts. */
	pendingTarget?: BrowserCommandTarget;
	verifyRetry?: (result: T, request: BodyRequest) => Promise<T>;
	externalProbe?: boolean;
	replacesState?: boolean;
	observedJob?: ObservedJob | null;
};

function requestJsonWithBody<T>(
	fetchFn: typeof fetch,
	path: string,
	method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
	body: unknown,
	options: BodyRequestOptions<T> = {}
): Promise<T> {
	// Capture before even CSRF preparation. All attempts refer to this exact input.
	const serialized = JSON.stringify(body);
	const target = options.target ?? { scope: path };
	const observed = options.observedJob;
	const base: [string, number] | undefined = observed
		? [observed.jobId, observed.revision]
		: undefined;
	const submit = () =>
		submitBodyRequest<T>(fetchFn, method, path, serialized, options, target, base);
	if (!browser || options.readOnly) return submit();
	if (!browserOperationRecovery) {
		let storage: Storage | undefined;
		try {
			if (INSTALLED_BROWSER) storage = window.sessionStorage;
		} catch {
			/* Browser policy may block storage. */
		}
		browserOperationRecovery = new BrowserOperationRecovery(storage);
	}
	return browserOperationRecovery.whilePending(options.pendingTarget ?? target, submit);
}

type BodyRequest = {
	fetch: typeof fetch;
	method: string;
	url: string;
	body: string;
	operationId: string;
	output?: BootstrapRequestOutput;
};

async function sendBodyRequest<T>(
	request: BodyRequest,
	token: string,
	lookup: boolean,
	signal?: AbortSignal
): Promise<T> {
	const { method, url, body, operationId } = request;
	const { headers, operationOutcomes, operationRecovery } = RUNTIME_SECURITY;
	const requestLog = createSsrBackendRequestLogContext(method, url);
	const output = lookup ? undefined : request.output;
	const init: RequestInit = {
		method,
		signal,
		credentials: 'include',
		headers: {
			'content-type': 'application/json',
			...(output ? { accept: BOOTSTRAP_STREAM_CONTENT_TYPE } : {}),
			[headers.operationId]: operationId,
			...(lookup ? { [headers.operationRecovery]: operationRecovery.lookup } : {}),
			[API_CSRF_HEADER_NAME]: token
		},
		body
	};
	let response: Response;
	try {
		response = await request.fetch(url, buildBackendRequestInit(init, requestLog));
	} catch (cause) {
		logSsrBackendApiFailure(requestLog, cause);
		throw cause;
	}
	logSsrBackendApiResponse(requestLog, response);
	const rawOutcome = response.headers.get(headers.operationOutcome);
	const payload = await readApiPayload<T>(response, output);
	if (!response.ok) {
		const error = payload as { message?: string } | null;
		const fallback =
			response.status === 413
				? 'The request is too large. Reduce the selection and retry.'
				: 'Couldn’t complete the request. Check ArtGod and retry.';
		throw new BackendApiError(
			error?.message ?? fallback,
			response.status,
			Object.values(operationOutcomes).find((value) => value === rawOutcome)
		);
	}
	if (
		INSTALLED_BROWSER &&
		(payload === null ||
			((lookup || rawOutcome !== null) && rawOutcome !== operationOutcomes.committed))
	) {
		throw new BackendApiError(UNCONFIRMED_CHANGE, 502);
	}
	return payload as T;
}

async function recoverBodyRequest<T>(
	fetchFn: typeof fetch,
	request: BodyRequest,
	csrf: CsrfToken,
	error: unknown
): Promise<T> {
	try {
		if (!csrf.supportsRecovery) throw error;
		return await withCommandDeadline(
			RECOVERY_TIMEOUT_MS,
			request.output?.signal,
			async (signal) => {
				// A stale tab may now be talking to a different app version. Require a
				// fresh end-to-end capability before using this route for lookup.
				const current = await fetchCsrfToken(fetchFn, signal);
				signal.throwIfAborted();
				if (!current.supportsRecovery) throw error;
				return sendBodyRequest<T>(request, current.token, true, signal);
			}
		);
	} catch {
		// The receipt can still be pending. Keep the original ID for retry.
		throw new BackendApiError(
			UNCONFIRMED_CHANGE,
			error instanceof BackendApiError && error.status >= 400 ? error.status : 503,
			RUNTIME_SECURITY.operationOutcomes.unknown
		);
	}
}

async function submitBodyRequest<T>(
	fetchFn: typeof fetch,
	method: string,
	path: string,
	body: string,
	options: BodyRequestOptions<T>,
	target: BrowserCommandTarget,
	base?: [string, number]
): Promise<T> {
	const { output } = options;
	output?.signal?.throwIfAborted();
	let csrf = await ensureCsrfToken(fetchFn);
	const backendOrigin = await resolveBackendOrigin();
	const url = backendOrigin + path;
	output?.signal?.throwIfAborted();
	// Read-only POSTs and development servers still need the transport ID.
	// Only installed writes have a durable backend receipt to recover.
	const operation =
		INSTALLED_BROWSER && !options.readOnly
			? await browserOperationRecovery!.begin(
					method,
					url,
					JSON.parse(body),
					options.replacesState ? { target, base } : undefined
				)
			: null;
	const request: BodyRequest = {
		fetch: selectRequestFetch(fetchFn, backendOrigin),
		method,
		url,
		body,
		output,
		operationId: operation?.id ?? crypto.randomUUID()
	};
	const timeout = output
		? RUNTIME_SECURITY.limits.streamIdleSeconds * 1000
		: options.externalProbe
			? RUNTIME_SECURITY.limits.upstreamHeaderTimeoutSeconds * 1000
			: COMMAND_TIMEOUT_MS;
	for (let attempt = 0; ; attempt++) {
		// Cancellation during hashing or a refresh happened before this attempt.
		if (output?.signal?.aborted) {
			if (!operation?.retry) operation?.complete();
			output.signal.throwIfAborted();
		}
		let result: T;
		try {
			const send = (signal?: AbortSignal) => sendBodyRequest<T>(request, csrf.token, false, signal);
			result = operation
				? await withCommandDeadline(timeout, output?.signal, send)
				: await send(output?.signal);
		} catch (error) {
			const rejected =
				error instanceof BackendApiError &&
				error.operationOutcome === RUNTIME_SECURITY.operationOutcomes.rejected;
			if (
				attempt === 0 &&
				error instanceof BackendApiError &&
				isCsrfRejection(error.status, error.message)
			) {
				if (csrfTokenCache === csrf) csrfTokenCache = null;
				try {
					csrf = await ensureCsrfToken(fetchFn);
				} catch (refreshError) {
					if (rejected && !operation?.retry) operation?.complete();
					throw refreshError;
				}
				continue;
			}
			if (!operation || output?.signal?.aborted) throw error;
			// A rejection after an earlier uncertain attempt cannot exclude an
			// already committed change. Only the original receipt can settle it.
			if (rejected && !operation.retry) {
				operation.complete();
				throw error;
			}
			result = await recoverBodyRequest<T>(fetchFn, request, csrf, error);
		}
		operation?.complete(options.replacesState);
		if (operation?.retry && options.verifyRetry) return options.verifyRetry(result, request);
		// Legacy retries lacked the observed base revision. A prior receipt must
		// never replace a newer job already displayed in the panel.
		if (operation?.retry && base) {
			const receipt = result as { job?: ObservedJob; jobs?: ObservedJob[] };
			const job = receipt.job ?? (receipt.jobs?.length === 1 ? receipt.jobs[0] : undefined);
			if (!job || job.jobId !== base[0] || job.revision <= base[1]) {
				throw new BackendApiError('This job has changed. Refresh before retrying.', 409);
			}
		}
		return result;
	}
}

async function withCommandDeadline<T>(
	timeoutMs: number,
	caller: AbortSignal | undefined,
	run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
	const controller = new AbortController();
	const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
	const deadline = setTimeout(() => controller.abort(), timeoutMs);
	let cancelled!: () => void;
	try {
		signal.throwIfAborted();
		const cancellation = new Promise<never>((_, reject) => {
			cancelled = () => reject(signal.reason);
			signal.addEventListener('abort', cancelled, { once: true });
		});
		return await Promise.race([run(signal), cancellation]);
	} finally {
		clearTimeout(deadline);
		if (cancelled) signal.removeEventListener('abort', cancelled);
	}
}

/** Retain a failed action even when the connection/validation fails before stream headers. */
async function withBootstrapOutput<T>(
	operation: BootstrapOperation,
	output: BootstrapRequestOutput | undefined,
	run: (output?: BootstrapRequestOutput) => Promise<T>
): Promise<T> {
	if (!output) return run();
	let sequence = 0;
	let failureReported = false;
	try {
		return await run({
			...output,
			onOutput: (record) => {
				sequence = record.sequence;
				failureReported =
					record.step === OutputStep.Operation && record.status === OutputStatus.Failed;
				output.onOutput(record);
			}
		});
	} catch (error) {
		if (!output.signal?.aborted && !failureReported)
			output.onOutput({
				type: BOOTSTRAP_STREAM_RECORD.Progress,
				operation,
				sequence: sequence + 1,
				timestamp: new Date().toISOString(),
				step: OutputStep.Operation,
				status: OutputStatus.Failed,
				message:
					operation === Operation.Queue &&
					!(error instanceof BackendApiError && [400, 409, 422].includes(error.status))
						? BOOTSTRAP_QUEUE_RESPONSE_UNAVAILABLE_MESSAGE
						: error instanceof BackendApiError
							? error.message
							: `Could not reach the backend. Check infra and retry ${operation}.`
			});
		throw error;
	}
}

async function readApiPayload<T>(
	response: Response,
	output?: BootstrapRequestOutput
): Promise<T | null> {
	if (
		response.ok &&
		output &&
		response.headers.get('content-type')?.split(';')[0] === BOOTSTRAP_STREAM_CONTENT_TYPE
	) {
		try {
			return await readBootstrapStream<T>(response, output.onOutput);
		} catch (error) {
			if (error instanceof BootstrapStreamError)
				throw new BackendApiError(error.message, error.status, error.operationOutcome);
			throw error;
		}
	}
	try {
		return (await response.json()) as T;
	} catch {
		if (response.ok) {
			throw new BackendApiError(
				'The command result was not received. Retry to recover it.',
				response.status
			);
		}
		return null;
	}
}

async function ensureCsrfToken(fetchFn: typeof fetch): Promise<CsrfToken> {
	if (csrfTokenCache) return csrfTokenCache;
	if (!csrfTokenInflight) {
		const token = INSTALLED_BROWSER
			? withCommandDeadline(COMMAND_TIMEOUT_MS, undefined, (signal) =>
					fetchCsrfToken(fetchFn, signal)
				)
			: fetchCsrfToken(fetchFn);
		csrfTokenInflight = token
			.then((next) => {
				// Anonymous sessions may obtain CSRF before re-admission. A missing
				// capability must be checked again on the next authenticated action.
				if (!INSTALLED_BROWSER || next.supportsRecovery) csrfTokenCache = next;
				return next;
			})
			.finally(() => {
				csrfTokenInflight = null;
			});
	}
	return csrfTokenInflight;
}

async function fetchCsrfToken(fetchFn: typeof fetch, signal?: AbortSignal): Promise<CsrfToken> {
	const backendOrigin = await resolveBackendOrigin();
	const requestFetch = selectRequestFetch(fetchFn, backendOrigin);
	const url = backendOrigin + API_CSRF_ROUTE_PATH;
	const requestLog = createSsrBackendRequestLogContext('GET', url);
	const header = RUNTIME_SECURITY.headers.operationRecovery;
	const capability = RUNTIME_SECURITY.operationRecovery.lookup;
	let response: Response;
	try {
		response = await requestFetch(
			url,
			buildBackendRequestInit(
				{
					method: 'GET',
					credentials: 'include',
					...(INSTALLED_BROWSER
						? { signal, cache: 'no-store', headers: { [header]: capability } }
						: {})
				},
				requestLog
			)
		);
	} catch (cause) {
		logSsrBackendApiFailure(requestLog, cause);
		throw new BackendApiError('Couldn’t connect to ArtGod. Check the app and retry.', 503);
	}
	const payload = (await response.json().catch(() => null)) as { token?: string } | null;
	logSsrBackendApiResponse(requestLog, response);
	if (!response.ok || !payload?.token) {
		throw new BackendApiError(
			'Couldn’t prepare the request. Reconnect and retry.',
			response.status
		);
	}
	return {
		token: payload.token,
		supportsRecovery: INSTALLED_BROWSER && response.headers.get(header) === capability
	};
}

function isCsrfRejection(status: number, message: string | undefined): boolean {
	return status === 403 && typeof message === 'string' && CSRF_REJECTION_MESSAGES.has(message);
}

function isRetryableStartupError(error: BackendApiError): boolean {
	return (
		error.status === 500 || error.status === 502 || error.status === 503 || error.status === 504
	);
}

function toBackendApiError(cause: unknown): BackendApiError {
	if (cause instanceof BackendApiError) {
		return cause;
	}
	return new BackendApiError(toErrorMessage(cause), 503);
}

function toErrorMessage(value: unknown): string {
	if (value instanceof Error && value.message.trim()) {
		return value.message;
	}
	if (typeof value === 'string' && value.trim()) {
		return value;
	}
	return 'Backend origin resolution failed';
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function selectRequestFetch(fetchFn: typeof fetch, backendOrigin: string): typeof fetch {
	if (!browser && backendOrigin) {
		return globalThis.fetch;
	}
	return fetchFn;
}

type SsrBackendRequestLogContext = {
	requestId: string;
	method: string;
	url: string;
	startedAtMs: number;
};

function createSsrBackendRequestLogContext(
	method: string,
	url: string
): SsrBackendRequestLogContext | null {
	if (browser) return null;
	return {
		requestId: createBackendRequestId(),
		method,
		url,
		startedAtMs: Date.now()
	};
}

function buildBackendRequestInit(
	init: RequestInit,
	requestLog: SsrBackendRequestLogContext | null
): RequestInit {
	if (!requestLog) return init;

	const headers = new Headers(init.headers);
	headers.set(ARTGOD_SSR_BACKEND_REQUEST_ID_HEADER_NAME, requestLog.requestId);
	return {
		...init,
		headers
	};
}

function logSsrBackendApiResponse(
	requestLog: SsrBackendRequestLogContext | null,
	response: Response
): void {
	if (!requestLog) return;
	const cacheHeaders = extractQueryCacheResponseHeaders(response.headers);
	const target = sanitizeHttpRequestTarget(requestLog.url);
	logger.info('Frontend SSR backend API response', {
		component: FRONTEND_SSR_LOG_COMPONENT,
		action: FRONTEND_SSR_BACKEND_API_RESPONSE_ACTION,
		method: requestLog.method,
		path: target.path,
		queryKeys: target.queryKeys,
		queryParamCount: target.queryParamCount,
		redactedQueryParamCount: target.redactedQueryParamCount,
		statusCode: response.status,
		durationMs: Date.now() - requestLog.startedAtMs,
		ssrBackendRequestId: requestLog.requestId,
		queryCacheStatus: cacheHeaders[QUERY_CACHE_DEBUG_HEADER_NAME] ?? null,
		queryCacheAgeMs: parseOptionalInteger(cacheHeaders[QUERY_CACHE_DEBUG_AGE_HEADER_NAME]),
		queryCacheTtlMs: parseOptionalInteger(cacheHeaders[QUERY_CACHE_DEBUG_TTL_HEADER_NAME]),
		responseHeaders: cacheHeaders
	});
}

function logSsrBackendApiFailure(
	requestLog: SsrBackendRequestLogContext | null,
	cause: unknown
): void {
	if (!requestLog) return;
	const target = sanitizeHttpRequestTarget(requestLog.url);
	logger.warn('Frontend SSR backend API request failed', {
		component: FRONTEND_SSR_LOG_COMPONENT,
		action: FRONTEND_SSR_BACKEND_API_FAILURE_ACTION,
		method: requestLog.method,
		path: target.path,
		queryKeys: target.queryKeys,
		queryParamCount: target.queryParamCount,
		redactedQueryParamCount: target.redactedQueryParamCount,
		durationMs: Date.now() - requestLog.startedAtMs,
		ssrBackendRequestId: requestLog.requestId,
		error: toErrorMessage(cause)
	});
}

function createBackendRequestId(): string {
	return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function parseOptionalInteger(value: string | undefined): number | null {
	if (!value) return null;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) ? parsed : null;
}

export type CompetitionPresetsApiResponse = { presets: TradingCompetitionPreset[] };
export async function previewCompetitionPresetReapply(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	presetId: string,
	catalogScope?: CatalogScope | null
): Promise<CompetitionPresetReapplyPreviewApiResponse> {
	return requestJson<CompetitionPresetReapplyPreviewApiResponse>(
		fetchFn,
		withQuery(
			buildCompetitionPresetReapplyPreviewPath(chainRef, collectionRef, presetId),
			appendCatalogScope(new URLSearchParams(), catalogScope)
		)
	);
}
export async function applyCompetitionPresetReapply(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	presetId: string,
	body: { expectedRevision: number; jobs: TradingCompetitionPresetReapplySelection[] }
): Promise<CompetitionPresetReapplyApplyApiResponse> {
	return requestJsonWithBody<CompetitionPresetReapplyApplyApiResponse>(
		fetchFn,
		buildCompetitionPresetReapplyPath(chainRef, collectionRef, presetId),
		'POST',
		body,
		{ target: biddingJobTarget(chainRef, collectionRef) }
	);
}
export async function getCompetitionPresets(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string
): Promise<CompetitionPresetsApiResponse> {
	return requestJson<CompetitionPresetsApiResponse>(
		fetchFn,
		buildCompetitionPresetsPath(chainRef, collectionRef)
	);
}
export async function upsertCompetitionPreset(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	body: {
		presetId?: string;
		expectedRevision?: number;
		targetTraits: TradingTraitCompetitionSelector[];
		extraCompetitionTraits: TradingTraitCompetitionSelector[];
	}
): Promise<CompetitionPresetsApiResponse> {
	return requestJsonWithBody<CompetitionPresetsApiResponse>(
		fetchFn,
		buildCompetitionPresetsPath(chainRef, collectionRef),
		'PUT',
		body,
		{
			replacesState: !!body.presetId,
			target: { scope: buildCompetitionPresetsPath(chainRef, collectionRef, body.presetId) }
		}
	);
}
export async function archiveCompetitionPreset(
	fetchFn: typeof fetch,
	chainRef: string,
	collectionRef: string,
	presetId: string,
	expectedRevision: number
): Promise<CompetitionPresetsApiResponse> {
	return requestJsonWithBody<CompetitionPresetsApiResponse>(
		fetchFn,
		buildCompetitionPresetsPath(chainRef, collectionRef, presetId),
		'DELETE',
		{ expectedRevision },
		{
			replacesState: true,
			target: { scope: buildCompetitionPresetsPath(chainRef, collectionRef, presetId) }
		}
	);
}
