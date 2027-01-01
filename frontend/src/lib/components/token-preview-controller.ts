import { appendCatalogScope, type CatalogScope } from '$lib/collection-view';
import { browser } from '$app/env';
import { COLLECTION_MEDIA_MODES } from '@artgod/shared/extensions';
import { ACTIVITY_EVENT_PREVIEW_QUERY_PARAMS } from '@artgod/shared/types';
import { getContext, setContext } from 'svelte';
import { get, writable, type Readable } from 'svelte/store';
import type {
	ActivityEventPreviewApiResponse,
	ApiCollectionMediaMode,
	ApiCollectionMediaPreference,
	ApiTokenMediaVariantOption,
	ApiTokenMediaState,
	ApiTokenAttribute,
	TokenPreviewApiResponse
} from '$lib/api-types';
import { getActivityEventPreview, getTokenCard, getTokenPreview } from '$lib/backend-api';
import { buildAskMarketPrice, type AskMarketPrice } from '$lib/market-price';
import { isKeyboardTextEntryTarget } from './keyboard-targets';
import { buildTokenMediaQuery, nextMediaOption, nextMediaMode } from '$lib/media-mode';
import {
	observeTokenImageAspectRatio,
	resolveTokenMediaAspectRatio,
	resolveTokenMediaIframeSource,
	tokenMediaTitle,
	type TokenMediaIframeSource
} from '$lib/token-media';
import { LOCAL_STORAGE_KEYS } from '$lib/local-storage-keys';
import {
	clampTokenPreviewTraitDisplay,
	nextTokenPreviewTraitDisplay,
	type TokenPreviewTraitDisplay
} from '$lib/token-preview-traits';
import {
	persistTokenPreviewTraitDisplay,
	readTokenPreviewTraitDisplay
} from '$lib/token-preview-traits-browser';

const DEFAULT_TOKEN_PREVIEW_SCALE_PERCENT = 100;
const MIN_TOKEN_PREVIEW_SCALE_PERCENT = 5;
const MAX_TOKEN_PREVIEW_SCALE_PERCENT = 100;
const TOKEN_PREVIEW_SCALE_STEP_PERCENT = 5;
const TOKEN_PREVIEW_CONTEXT_KEY = Symbol('token-preview-controller');
export const TOKEN_PREVIEW_CACHE_LIMITS = { entries: 128, bytes: 16 * 1024 * 1024 } as const;
const TOKEN_PREVIEW_CACHE_CONTEXT_KIND = {
	Token: 'token'
} as const;
// Cache-key segments distinguish preference and default-version requests without leaking raw booleans.
const TOKEN_PREVIEW_CACHE_KEY_PART = {
	PreferenceDisabled: 'preference:disabled',
	PreferenceEnabled: 'preference:enabled',
	DefaultVariant: 'variant:default'
} as const;
export const TOKEN_PREVIEW_CONTEXT_KIND = {
	ActivityEvent: 'activity-event'
} as const;
// Preview lifecycle values shared by the controller, overlay, and focused tests.
export const TOKEN_PREVIEW_STATUS = {
	Closed: 'closed',
	Loading: 'loading',
	Ready: 'ready',
	Error: 'error'
} as const;
let fallbackTokenPreviewController: TokenPreviewController | null = null;

// Preview lifecycle status protects the overlay from ad hoc state strings.
export type TokenPreviewStatus = (typeof TOKEN_PREVIEW_STATUS)[keyof typeof TOKEN_PREVIEW_STATUS];

type TokenPreviewRequest = {
	catalogScope: CatalogScope | null;
	chainRef: string;
	collectionRef: string;
	tokenId: string;
	mediaMode: string;
	mediaPreference: ApiCollectionMediaPreference | null;
	mediaVariant: string | null;
	previewContext: TokenPreviewContext | null;
};

export type TokenPreviewContext = {
	kind: typeof TOKEN_PREVIEW_CONTEXT_KIND.ActivityEvent;
	activityId: number;
};

type CachedTokenPreview = {
	response: TokenPreviewApiResponse | ActivityEventPreviewApiResponse;
	iframeSource: TokenPreviewIframeSource;
};

export type TokenPreviewAdjacentResolver = (step: -1 | 1, currentTokenId: string) => string | null;

export type TokenPreviewLinks = {
	detailHref: string;
	/** A card supplies its current ask or null. Other openers omit it. */
	listing?: AskMarketPrice | null;
};
export type TokenPreviewLinksResolver = (tokenId: string) => TokenPreviewLinks | null;

export type TokenPreviewIframeSource = TokenMediaIframeSource;
export type TokenPreviewFrame = { id: number; tokenId: string; source: TokenPreviewIframeSource };

export type TokenPreviewState = {
	catalogScope?: CatalogScope | null;
	open: boolean;
	status: TokenPreviewStatus;
	frame: TokenPreviewFrame | null;
	pendingFrame: TokenPreviewFrame | null;
	tokenId: string | null;
	links: TokenPreviewLinks | null;
	chainRef: string | null;
	collectionRef: string | null;
	selectedMediaMode: string;
	availableMediaModes: ApiCollectionMediaMode[];
	mediaPreference: ApiCollectionMediaPreference | null;
	selectedMediaVariant: string | null;
	defaultMediaVariant: string | null;
	availableMediaVariants: ApiTokenMediaVariantOption[];
	requestedMediaVariant: string | null;
	previewContext: TokenPreviewContext | null;
	scalePercent: number;
	attributes: ApiTokenAttribute[];
	traitSummary: string | null;
	traitDisplay: TokenPreviewTraitDisplay;
	aspectRatio: number | null;
	errorMessage: string | null;
	canNavigatePrevious: boolean;
	canNavigateNext: boolean;
};

type OpenTokenPreviewInput = {
	chainRef: string;
	collectionRef: string;
	tokenId: string;
	selectedMediaMode: string;
	availableMediaModes: ApiCollectionMediaMode[];
	mediaPreference?: ApiCollectionMediaPreference | null;
	previewContext?: TokenPreviewContext | null;
	previewAspectRatio?: number | null;
	adjacentTokenResolver?: TokenPreviewAdjacentResolver | null;
	resolveLinks?: TokenPreviewLinksResolver;
};

export type TokenPreviewController = {
	state: Readable<TokenPreviewState>;
	openTokenPreview(params: OpenTokenPreviewInput): Promise<void>;
	frameLoaded(id: number, succeeded?: boolean, ratio?: number): void;
	setTokenPreviewMediaMode(nextMode: string): Promise<void>;
	setTokenPreviewMediaVariant(nextVariant: string): Promise<void>;
	cycleTokenPreviewMediaMode(): Promise<void>;
	cycleTokenPreviewMediaVariant(): Promise<void>;
	cycleTokenPreviewTraits(): void;
	invalidateTokenPreviewCache(): void;
	retryTokenPreview(): Promise<void>;
	navigatePreviousTokenPreview(): Promise<void>;
	navigateNextTokenPreview(): Promise<void>;
	closeTokenPreview(): void;
	onWindowKeydown(event: KeyboardEvent): void;
	tokenPreviewAriaLabel(tokenId: string): string;
};

export function createTokenPreviewController(
	scope: () => CatalogScope | null = () => null
): TokenPreviewController {
	const state = writable<TokenPreviewState>({
		open: false,
		status: TOKEN_PREVIEW_STATUS.Closed,
		frame: null,
		pendingFrame: null,
		tokenId: null,
		links: null,
		chainRef: null,
		collectionRef: null,
		selectedMediaMode: COLLECTION_MEDIA_MODES.Snapshot,
		availableMediaModes: [],
		mediaPreference: null,
		selectedMediaVariant: null,
		defaultMediaVariant: null,
		availableMediaVariants: [],
		requestedMediaVariant: null,
		previewContext: null,
		scalePercent: readInitialTokenPreviewScalePercent(),
		attributes: [],
		traitSummary: null,
		traitDisplay: readTokenPreviewTraitDisplay(),
		aspectRatio: null,
		errorMessage: null,
		canNavigatePrevious: false,
		canNavigateNext: false
	});
	let requestId = 0;
	let requestedTokenId: string | null = null;
	let finishFrameLoad: ((loaded: boolean, ratio?: number) => void) | undefined;
	let stopImageMeasurement: (() => void) | undefined;
	let adjacentTokenResolver: TokenPreviewAdjacentResolver | null = null;
	let resolveLinks: TokenPreviewLinksResolver | undefined;
	let listingRequest: AbortController | undefined;
	let lastFailedRequest: TokenPreviewRequest | null = null;
	const previewCache = new Map<string, { preview: CachedTokenPreview; bytes: number }>();
	let previewBytes = 0;
	const previewRequestsInFlight = new Map<string, Promise<CachedTokenPreview | null>>();
	let previewCacheGeneration = 0;

	function invalidateTokenPreviewCache(): void {
		previewCacheGeneration += 1;
		previewCache.clear();
		previewBytes = 0;
		previewRequestsInFlight.clear();
	}

	async function openTokenPreview(
		params: OpenTokenPreviewInput & {
			mediaVariant?: string | null;
			bypassCache?: boolean;
		}
	): Promise<void> {
		const chainRef = params.chainRef.trim();
		const collectionRef = params.collectionRef.trim();
		const tokenId = params.tokenId.trim();
		if (!chainRef || !collectionRef || !tokenId) return;

		adjacentTokenResolver = params.adjacentTokenResolver ?? null;
		resolveLinks = params.resolveLinks;
		const previewContext = params.previewContext ?? null;
		const mediaPreference = previewContext ? null : (params.mediaPreference ?? null);
		const mediaVariant = previewContext ? null : (params.mediaVariant ?? null);
		const request: TokenPreviewRequest = {
			catalogScope: scope(),
			chainRef,
			collectionRef,
			tokenId,
			mediaMode: params.selectedMediaMode,
			mediaPreference,
			mediaVariant,
			previewContext
		};
		const activeRequestId = ++requestId;
		requestedTokenId = tokenId;
		finishFrameLoad?.(false);
		finishFrameLoad = undefined;
		listingRequest?.abort();
		const ratioHint = resolveTokenMediaAspectRatio(params.previewAspectRatio, null);
		stopImageMeasurement?.();
		stopImageMeasurement = undefined;
		lastFailedRequest = null;
		const openingLinks = previewContext ? null : (resolveLinks?.(tokenId) ?? null);
		state.update((current) => {
			const keepDisplayedMedia = current.frame !== null;
			const retainsKnownSourceOptions =
				!previewContext && current.selectedMediaMode === params.selectedMediaMode;
			const adjacentAvailability = resolveAdjacentAvailability(tokenId);
			return {
				...current,
				open: true,
				status: TOKEN_PREVIEW_STATUS.Loading,
				traitDisplay: current.open
					? current.traitDisplay
					: readTokenPreviewTraitDisplay(current.traitDisplay),
				attributes: keepDisplayedMedia ? current.attributes : [],
				traitSummary: keepDisplayedMedia ? current.traitSummary : null,
				pendingFrame: null,
				links: keepDisplayedMedia ? current.links : openingLinks,
				tokenId: keepDisplayedMedia ? current.tokenId : tokenId,
				chainRef,
				collectionRef,
				selectedMediaMode: params.selectedMediaMode,
				availableMediaModes: params.availableMediaModes,
				mediaPreference,
				selectedMediaVariant: previewContext
					? null
					: (mediaVariant ?? (retainsKnownSourceOptions ? current.selectedMediaVariant : null)),
				defaultMediaVariant: retainsKnownSourceOptions ? current.defaultMediaVariant : null,
				availableMediaVariants: retainsKnownSourceOptions ? current.availableMediaVariants : [],
				requestedMediaVariant: mediaVariant,
				previewContext,
				aspectRatio: keepDisplayedMedia ? current.aspectRatio : ratioHint,
				canNavigatePrevious: adjacentAvailability.canNavigatePrevious,
				canNavigateNext: adjacentAvailability.canNavigateNext,
				errorMessage: null
			};
		});

		try {
			const preview = await loadTokenPreview(request, params.bypassCache ?? false);
			if (activeRequestId !== requestId) return;
			if (!preview) {
				lastFailedRequest = request;
				setPreviewError('No preview media available', ratioHint, tokenId, openingLinks);
				return;
			}
			const tokenMedia = previewContext ? null : (preview.response.media as ApiTokenMediaState);

			const token = preview.response.token;
			const links =
				token.tokenId === tokenId || previewContext
					? openingLinks
					: (resolveLinks?.(token.tokenId) ?? null);
			const catalogScope = 'catalogScope' in token ? token.catalogScope : request.catalogScope;
			const attributes = 'attributes' in token ? token.attributes : [];
			const traitSummary = 'traitSummary' in token ? token.traitSummary : null;
			const displayed = get(state).frame;
			const frame =
				displayed?.source === preview.iframeSource && displayed.tokenId === token.tokenId
					? displayed
					: { id: activeRequestId, tokenId: token.tokenId, source: preview.iframeSource };
			let measuredRatio = ratioHint;
			stopImageMeasurement = observeTokenImageAspectRatio(
				token.image,
				(ratio) => {
					if (activeRequestId !== requestId) return;
					measuredRatio = ratio;
					const current = get(state);
					if (current.frame === frame && current.status === TOKEN_PREVIEW_STATUS.Ready) {
						state.update((current) => ({ ...current, aspectRatio: ratio }));
					}
				},
				frame.source
			);
			prefetchAdjacentNeighbors({
				...request,
				tokenId: token.tokenId,
				mediaMode: preview.response.media.selectedMode,
				mediaPreference: tokenMedia?.preference ?? mediaPreference
			});
			if (frame !== displayed) {
				// Keep the previous frame mounted until the actual sandboxed document and its resources load.
				const loaded = await new Promise<boolean>((resolve) => {
					finishFrameLoad = (ok, ratio) => {
						if (ratio !== undefined) measuredRatio = ratio;
						resolve(ok);
					};
					state.update((current) => ({ ...current, pendingFrame: frame }));
				});
				if (activeRequestId !== requestId) return;
				finishFrameLoad = undefined;
				if (!loaded) throw new Error('Preview frame unavailable');
			}
			requestedTokenId = token.tokenId;
			state.update((current) => {
				const traitDisplay = previewContext
					? current.traitDisplay
					: clampTokenPreviewTraitDisplay(current.traitDisplay, attributes.length);
				if (traitDisplay !== current.traitDisplay) persistTokenPreviewTraitDisplay(traitDisplay);
				return {
					...current,
					open: true,
					status: TOKEN_PREVIEW_STATUS.Ready,
					frame,
					pendingFrame: null,
					aspectRatio: measuredRatio ?? (token.image ? current.aspectRatio : null),
					tokenId: preview.response.token.tokenId,
					selectedMediaMode: preview.response.media.selectedMode,
					availableMediaModes: preview.response.media.availableModes,
					mediaPreference: tokenMedia?.preference ?? null,
					selectedMediaVariant: tokenMedia?.selectedVariant ?? null,
					defaultMediaVariant: tokenMedia?.defaultVariant ?? null,
					availableMediaVariants: tokenMedia?.availableVariants ?? [],
					requestedMediaVariant: mediaVariant,
					previewContext,
					catalogScope,
					links,
					attributes,
					traitSummary,
					traitDisplay,
					...resolveAdjacentAvailability(preview.response.token.tokenId),
					errorMessage: null
				};
			});
			if (links && links.listing === undefined) {
				void loadMissingListing(
					{ ...request, tokenId: token.tokenId, catalogScope: catalogScope ?? null },
					links
				);
			}
		} catch {
			if (activeRequestId !== requestId) return;
			lastFailedRequest = request;
			setPreviewError('Unable to load preview', ratioHint, tokenId, openingLinks);
		}
	}

	// Only the displayed token needs a current ask. Media prefetch never starts a card read.
	async function loadMissingListing(
		request: TokenPreviewRequest,
		links: TokenPreviewLinks
	): Promise<void> {
		const abort = new AbortController();
		listingRequest = abort;
		try {
			const { token } = await getTokenCard(
				globalThis.fetch,
				request.chainRef,
				request.collectionRef,
				request.tokenId,
				appendCatalogScope(new URLSearchParams(), request.catalogScope),
				abort.signal
			);
			if (abort.signal.aborted || token.tokenId !== request.tokenId) return;
			state.update((current) => ({
				...current,
				links: { ...links, listing: buildAskMarketPrice(token) }
			}));
		} catch {
			// A missing ask does not prevent navigation to the token.
		}
	}

	async function cycleTokenPreviewMediaMode(): Promise<void> {
		const current = get(state);
		if (!current.open || !current.chainRef || !current.collectionRef || !current.tokenId) {
			return;
		}
		if (current.availableMediaModes.length <= 1) {
			return;
		}
		const nextMode = nextMediaMode(current.availableMediaModes, current.selectedMediaMode);
		await setTokenPreviewMediaMode(nextMode);
	}

	async function cycleTokenPreviewMediaVariant(): Promise<void> {
		const current = get(state);
		if (
			!current.open ||
			current.previewContext ||
			current.availableMediaVariants.length <= 1 ||
			!current.selectedMediaVariant
		) {
			return;
		}
		const nextVariant = nextMediaOption(
			current.availableMediaVariants,
			current.selectedMediaVariant
		);
		await setTokenPreviewMediaVariant(nextVariant);
	}

	async function setTokenPreviewMediaMode(nextMode: string): Promise<void> {
		const current = get(state);
		if (!current.open || !current.chainRef || !current.collectionRef || !current.tokenId) {
			return;
		}
		if (current.availableMediaModes.length <= 1) {
			return;
		}
		if (nextMode === current.selectedMediaMode) {
			return;
		}
		await openTokenPreview({
			chainRef: current.chainRef,
			collectionRef: current.collectionRef,
			tokenId: current.tokenId,
			selectedMediaMode: nextMode,
			availableMediaModes: current.availableMediaModes,
			mediaPreference: current.mediaPreference,
			mediaVariant: null,
			previewContext: current.previewContext,
			previewAspectRatio: current.aspectRatio,
			resolveLinks,
			adjacentTokenResolver
		});
	}

	async function setTokenPreviewMediaVariant(nextVariant: string): Promise<void> {
		const current = get(state);
		if (
			!current.open ||
			current.previewContext ||
			!current.chainRef ||
			!current.collectionRef ||
			!current.tokenId ||
			current.availableMediaVariants.length <= 1 ||
			nextVariant === current.selectedMediaVariant ||
			!current.availableMediaVariants.some((variant) => variant.key === nextVariant)
		) {
			return;
		}
		await openTokenPreview({
			chainRef: current.chainRef,
			collectionRef: current.collectionRef,
			tokenId: current.tokenId,
			selectedMediaMode: current.selectedMediaMode,
			availableMediaModes: current.availableMediaModes,
			mediaPreference: current.mediaPreference,
			mediaVariant: nextVariant,
			previewContext: null,
			previewAspectRatio: current.aspectRatio,
			resolveLinks,
			adjacentTokenResolver
		});
	}

	async function retryTokenPreview(): Promise<void> {
		const current = get(state);
		const request = lastFailedRequest;
		if (!current.open || !request) return;
		await openTokenPreview({
			chainRef: request.chainRef,
			collectionRef: request.collectionRef,
			tokenId: request.tokenId,
			selectedMediaMode: request.mediaMode,
			availableMediaModes: current.availableMediaModes,
			mediaPreference: request.mediaPreference,
			mediaVariant: request.mediaVariant,
			previewContext: request.previewContext,
			previewAspectRatio: current.aspectRatio,
			resolveLinks,
			adjacentTokenResolver,
			bypassCache: true
		});
	}

	function closeTokenPreview(): void {
		requestId += 1;
		requestedTokenId = null;
		finishFrameLoad?.(false);
		finishFrameLoad = undefined;
		listingRequest?.abort();
		listingRequest = undefined;
		resolveLinks = undefined;
		stopImageMeasurement?.();
		stopImageMeasurement = undefined;
		adjacentTokenResolver = null;
		lastFailedRequest = null;
		state.update((current) => ({
			...current,
			open: false,
			status: TOKEN_PREVIEW_STATUS.Closed,
			frame: null,
			pendingFrame: null,
			tokenId: null,
			links: null,
			chainRef: null,
			collectionRef: null,
			selectedMediaMode: COLLECTION_MEDIA_MODES.Snapshot,
			availableMediaModes: [],
			mediaPreference: null,
			selectedMediaVariant: null,
			defaultMediaVariant: null,
			availableMediaVariants: [],
			requestedMediaVariant: null,
			previewContext: null,
			attributes: [],
			traitSummary: null,
			aspectRatio: null,
			errorMessage: null,
			canNavigatePrevious: false,
			canNavigateNext: false
		}));
	}

	function onWindowKeydown(event: KeyboardEvent): void {
		const current = get(state);
		if (!current.open) return;
		if (event.defaultPrevented) return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;

		if (event.key === 'Escape') {
			event.preventDefault();
			closeTokenPreview();
			return;
		}
		if (isKeyboardTextEntryTarget(event.target)) return;

		if (event.key === 'v' || event.key === 'V') {
			event.preventDefault();
			if (current.previewContext) {
				void cycleTokenPreviewMediaMode();
			} else {
				void cycleTokenPreviewMediaVariant();
			}
			return;
		}

		const navigationStep = previewNavigationStep(event);
		if (navigationStep !== 0) {
			event.preventDefault();
			void openAdjacentTokenPreview(navigationStep);
			return;
		}

		if (event.key === '+' || event.key === '=' || event.key === 'NumpadAdd') {
			event.preventDefault();
			updateScalePercent(TOKEN_PREVIEW_SCALE_STEP_PERCENT);
			return;
		}

		if (event.key === '-' || event.key === '_' || event.key === 'NumpadSubtract') {
			event.preventDefault();
			updateScalePercent(-TOKEN_PREVIEW_SCALE_STEP_PERCENT);
			return;
		}

		if (event.key === '0' || event.key === 'Numpad0') {
			event.preventDefault();
			setScalePercent(DEFAULT_TOKEN_PREVIEW_SCALE_PERCENT);
		}
	}

	function tokenPreviewAriaLabel(tokenId: string): string {
		return `preview token ${tokenId}`;
	}

	function setPreviewError(
		message: string,
		aspectRatio: number | null,
		tokenId: string,
		links: TokenPreviewLinks | null
	): void {
		state.update((current) => ({
			...current,
			open: true,
			status: TOKEN_PREVIEW_STATUS.Error,
			frame: null,
			pendingFrame: null,
			tokenId,
			links,
			attributes: [],
			traitSummary: null,
			aspectRatio,
			errorMessage: message
		}));
	}

	async function openAdjacentTokenPreview(step: -1 | 1): Promise<void> {
		const current = get(state);
		if (!current.open || !current.chainRef || !current.collectionRef || !current.tokenId) {
			return;
		}
		if (!adjacentTokenResolver) {
			return;
		}
		const nextTokenId = adjacentTokenResolver(step, requestedTokenId ?? current.tokenId);
		if (!nextTokenId) {
			return;
		}
		await openTokenPreview({
			chainRef: current.chainRef,
			collectionRef: current.collectionRef,
			tokenId: nextTokenId,
			selectedMediaMode: current.selectedMediaMode,
			availableMediaModes: current.availableMediaModes,
			mediaPreference: current.mediaPreference,
			mediaVariant: current.requestedMediaVariant,
			previewContext: current.previewContext,
			resolveLinks,
			adjacentTokenResolver
		});
	}

	async function navigatePreviousTokenPreview(): Promise<void> {
		await openAdjacentTokenPreview(-1);
	}

	async function navigateNextTokenPreview(): Promise<void> {
		await openAdjacentTokenPreview(1);
	}

	function updateScalePercent(delta: number): void {
		setScalePercent(get(state).scalePercent + delta);
	}

	function cycleTokenPreviewTraits(): void {
		const current = get(state);
		if (!current.open || current.previewContext || current.status !== TOKEN_PREVIEW_STATUS.Ready)
			return;
		const traitDisplay = nextTokenPreviewTraitDisplay(
			current.traitDisplay,
			current.attributes.length
		);
		persistTokenPreviewTraitDisplay(traitDisplay);
		state.update((value) => ({ ...value, traitDisplay }));
	}

	function setScalePercent(value: number): void {
		const next = clampTokenPreviewScalePercent(value);
		persistScalePercent(next);
		state.update((current) => ({
			...current,
			scalePercent: next
		}));
	}

	function resolveAdjacentAvailability(tokenId: string | null): {
		canNavigatePrevious: boolean;
		canNavigateNext: boolean;
	} {
		if (!adjacentTokenResolver || !tokenId) {
			return {
				canNavigatePrevious: false,
				canNavigateNext: false
			};
		}

		return {
			canNavigatePrevious: adjacentTokenResolver(-1, tokenId) !== null,
			canNavigateNext: adjacentTokenResolver(1, tokenId) !== null
		};
	}

	return {
		state: { subscribe: state.subscribe },
		openTokenPreview,
		frameLoaded(id, succeeded = true, ratio) {
			if (id === requestId) finishFrameLoad?.(succeeded, ratio);
		},
		setTokenPreviewMediaMode,
		setTokenPreviewMediaVariant,
		cycleTokenPreviewMediaMode,
		cycleTokenPreviewMediaVariant,
		cycleTokenPreviewTraits,
		invalidateTokenPreviewCache,
		retryTokenPreview,
		navigatePreviousTokenPreview,
		navigateNextTokenPreview,
		closeTokenPreview,
		onWindowKeydown,
		tokenPreviewAriaLabel
	};

	async function loadTokenPreview(
		request: TokenPreviewRequest,
		bypassCache = false
	): Promise<CachedTokenPreview | null> {
		if (bypassCache || !isPreviewCacheable(request)) {
			return fetchTokenPreview(request);
		}
		const cacheKey = buildTokenPreviewCacheKey(request);
		const cached = previewCache.get(cacheKey);
		if (cached) {
			previewCache.delete(cacheKey);
			previewCache.set(cacheKey, cached);
			return cached.preview;
		}

		const inFlight = previewRequestsInFlight.get(cacheKey);
		if (inFlight) {
			return inFlight;
		}

		const generation = previewCacheGeneration;
		const promise = fetchTokenPreview(request)
			.then((preview) => {
				// A customization save must also invalidate prefetches started before it.
				if (preview && generation === previewCacheGeneration) cachePreview(cacheKey, preview);
				return preview;
			})
			.finally(() => {
				if (previewRequestsInFlight.get(cacheKey) === promise)
					previewRequestsInFlight.delete(cacheKey);
			});

		previewRequestsInFlight.set(cacheKey, promise);
		return promise;
	}

	function cachePreview(key: string, preview: CachedTokenPreview): void {
		// Budget both the JSON response and the separate renderer document as
		// UTF-16 strings. A large response can still display without being retained.
		const limit = TOKEN_PREVIEW_CACHE_LIMITS;
		const sourceBytes = 2 * (key.length + preview.iframeSource.value.length);
		if (sourceBytes > limit.bytes) return;
		const bytes = sourceBytes + 2 * JSON.stringify(preview.response).length;
		if (bytes > limit.bytes) return;
		while (previewCache.size >= limit.entries || previewBytes + bytes > limit.bytes) {
			const oldest = previewCache.entries().next().value!;
			previewCache.delete(oldest[0]);
			previewBytes -= oldest[1].bytes;
		}
		previewCache.set(key, { preview, bytes });
		previewBytes += bytes;
	}

	function prefetchAdjacentNeighbors(request: TokenPreviewRequest): void {
		if (!adjacentTokenResolver || !isPreviewCacheable(request)) {
			return;
		}
		for (const step of [-1, 1] as const) {
			const adjacentTokenId = adjacentTokenResolver(step, request.tokenId);
			if (!adjacentTokenId) {
				continue;
			}
			void loadTokenPreview({
				...request,
				tokenId: adjacentTokenId
			}).catch(() => undefined);
		}
	}
}

async function fetchTokenPreview(request: TokenPreviewRequest): Promise<CachedTokenPreview | null> {
	const response = await loadPreviewResponse(request);
	const iframeSource = resolveTokenMediaIframeSource(
		response.token.animationUrl,
		response.token.image,
		tokenMediaTitle(response.token.tokenId)
	);
	return iframeSource ? { response, iframeSource } : null;
}

function isPreviewCacheable(request: TokenPreviewRequest): boolean {
	return Boolean(request.previewContext) || request.mediaMode === COLLECTION_MEDIA_MODES.Snapshot;
}

function loadPreviewResponse(
	request: TokenPreviewRequest
): Promise<TokenPreviewApiResponse | ActivityEventPreviewApiResponse> {
	if (request.previewContext?.kind === TOKEN_PREVIEW_CONTEXT_KIND.ActivityEvent) {
		return getActivityEventPreview(
			globalThis.fetch,
			request.chainRef,
			request.collectionRef,
			request.previewContext.activityId,
			appendCatalogScope(buildRenderModeQuery(request.mediaMode), request.catalogScope)
		);
	}
	return getTokenPreview(
		globalThis.fetch,
		request.chainRef,
		request.collectionRef,
		request.tokenId,
		appendCatalogScope(
			buildTokenMediaQuery({
				mediaMode: request.mediaMode,
				mediaPreference: request.mediaPreference,
				mediaVariant: request.mediaVariant
			}),
			request.catalogScope
		)
	);
}

export function setTokenPreviewControllerContext(
	controller: TokenPreviewController
): TokenPreviewController {
	setContext(TOKEN_PREVIEW_CONTEXT_KEY, controller);
	return controller;
}

export function getTokenPreviewController(): TokenPreviewController {
	const controller = getContext<TokenPreviewController | undefined>(TOKEN_PREVIEW_CONTEXT_KEY);
	if (controller) return controller;
	if (!fallbackTokenPreviewController) {
		fallbackTokenPreviewController = createTokenPreviewController();
	}
	return fallbackTokenPreviewController;
}

export function tokenPreviewStyle(state: TokenPreviewState): string {
	return `--token-preview-scale:${state.scalePercent / 100};--token-preview-ar:${resolveTokenMediaAspectRatio(
		state.aspectRatio,
		1
	)};`;
}

function previewNavigationStep(event: KeyboardEvent): -1 | 0 | 1 {
	if (event.key === 'a' || event.key === 'A' || event.key === 'ArrowLeft') {
		return -1;
	}
	if (event.key === 'd' || event.key === 'D' || event.key === 'ArrowRight') {
		return 1;
	}
	return 0;
}

function readInitialTokenPreviewScalePercent(): number {
	if (!browser) return DEFAULT_TOKEN_PREVIEW_SCALE_PERCENT;
	try {
		const raw = window.localStorage.getItem(LOCAL_STORAGE_KEYS.tokenPreviewScalePercent);
		if (!raw) return DEFAULT_TOKEN_PREVIEW_SCALE_PERCENT;
		const parsed = Number(raw);
		if (!Number.isInteger(parsed)) return DEFAULT_TOKEN_PREVIEW_SCALE_PERCENT;
		return clampTokenPreviewScalePercent(parsed);
	} catch {
		return DEFAULT_TOKEN_PREVIEW_SCALE_PERCENT;
	}
}

function clampTokenPreviewScalePercent(value: number): number {
	return Math.min(
		MAX_TOKEN_PREVIEW_SCALE_PERCENT,
		Math.max(MIN_TOKEN_PREVIEW_SCALE_PERCENT, value)
	);
}

function persistScalePercent(value: number): void {
	if (!browser) return;
	try {
		window.localStorage.setItem(LOCAL_STORAGE_KEYS.tokenPreviewScalePercent, String(value));
	} catch {
		// Ignore storage failures and keep the in-memory state.
	}
}

function buildRenderModeQuery(renderMode: string): URLSearchParams {
	const params = new URLSearchParams();
	params.set(ACTIVITY_EVENT_PREVIEW_QUERY_PARAMS.RenderMode, renderMode);
	return params;
}

function buildTokenPreviewCacheKey(request: TokenPreviewRequest): string {
	return JSON.stringify([
		appendCatalogScope(new URLSearchParams(), request.catalogScope).toString(),
		request.chainRef.trim().toLowerCase(),
		request.collectionRef.trim().toLowerCase(),
		request.tokenId.trim(),
		request.mediaMode.trim().toLowerCase(),
		request.mediaPreference?.enabled === false
			? TOKEN_PREVIEW_CACHE_KEY_PART.PreferenceDisabled
			: TOKEN_PREVIEW_CACHE_KEY_PART.PreferenceEnabled,
		request.mediaVariant?.trim().toLowerCase() ?? TOKEN_PREVIEW_CACHE_KEY_PART.DefaultVariant,
		request.previewContext
			? `${request.previewContext.kind}:${request.previewContext.activityId}`
			: TOKEN_PREVIEW_CACHE_CONTEXT_KIND.Token
	]);
}
