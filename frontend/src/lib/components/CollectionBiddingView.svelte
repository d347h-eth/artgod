<script lang="ts">
	import { useCollectionView } from '$lib/collection-view-context';
	import { appendCatalogScope, selectedCollectionScope } from '$lib/collection-view';
	import { page } from '$app/state';
	import { readTokenGridRefresh } from '$lib/token-grid-navigation';
	import { useTokenGridMedia } from './token-grid-feedback';
	import { bidBookCriteriaToBrowseFilters } from '$lib/bidding-bid-book-display';
	import type { BiddingCompetitionPresetInventory } from '$lib/bidding-competition-presets';
	import BiddingCompetitionPresetPanel from './BiddingCompetitionPresetPanel.svelte';
	import { browser } from '$app/env';
	import { goto } from '$app/navigation';
	import { bidScopeSupportsOwnStateFilter } from '@artgod/shared/trading/bid-book-own-state';
	import { onMount, tick, untrack } from 'svelte';
	import type {
		CollectionBiddingBidBookOwnStateFilter,
		CollectionBiddingBidBookPriceTierFilter,
		TradingBiddingBidBookPriceTierCounts,
		TradingBiddingBidBookOwnStateCounts
	} from '@artgod/shared/types';
	import { BID_BOOK_FILTER_LABEL } from '$lib/bid-book-view-models';
	import BidBookFilterTabs from '$lib/components/BidBookFilterTabs.svelte';
	import { DEFAULT_PAGE_LIMIT } from '@artgod/shared/config/pagination';
	import {
		DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
		DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
		type BiddingBidBookLiveRefreshConfig
	} from '@artgod/shared/config/bidding';
	import {
		getDefaultBlockExplorerConfig,
		type BlockExplorerConfig
	} from '@artgod/shared/config/block-explorer';
	import type {
		ApiBiddingBidBook,
		ApiBiddingBidBookRow,
		ApiBiddingCollectionSettings,
		ApiBiddingJob,
		ApiBiddingPriceTier,
		ApiBiddingTokenOfferCard,
		ApiBiddingTokenOfferCardsPage,
		ApiChain,
		ApiCollection,
		ApiCollectionBiddingBidBookOwnershipFilter,
		ApiCollectionBiddingBidScopeFilter,
		ApiCollectionBiddingTraitFilterJoinMode,
		ApiCollectionMediaState,
		ApiTokenAttribute,
		ApiTraitFacet,
		ApiTraitRangeFilter,
		CollectionBiddingBidBookApiResponse
	} from '$lib/api-types';
	import {
		COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER,
		COLLECTION_BIDDING_BID_SCOPE_FILTER,
		COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE,
		buildCollectionBiddingHref,
		buildCollectionBiddingQuery,
		buildCollectionBiddingViewQuery,
		type CollectionBiddingQueryParams,
		nextCollectionBiddingBidScopeFilter
	} from '$lib/bidding-query';
	import {
		BID_BOOK_RELATIVE_TIME_TICK_MS,
		bidBookNextUpdateTitle,
		bidBookFeedLabel,
		bidBookFeedTitle,
		formatBidBookNextUpdate
	} from '$lib/bidding-bid-book-source';
	import {
		BIDDING_AUTHORIZATION_META_LABEL,
		biddingAuthorizationLabel
	} from '$lib/bidding-authorization';
	import {
		biddingBidBookLivePollIntervalMs,
		captureBiddingLiveRefreshAnchor,
		restoreBiddingLiveRefreshAnchor,
		startBiddingBidBookLiveRefresh
	} from '$lib/bidding-live-refresh';
	import { resolveBiddingTokenActionLabel } from '$lib/bidding-selection-actions';
	import { bidBookPriceEffectiveWei } from '$lib/bidding-bid-book-price';
	import {
		ownBidStatusBadges,
		ownBidStateFilterTabs,
		ownBidPriceTierFilterTabs,
		type BidBookOwnStatusBadge
	} from '$lib/bidding-bid-book-own-status';
	import { BID_BOOK_UPDATE_FLASH_MODE, bidBookUpdateFlash } from '$lib/bid-book-update-flash';
	import {
		buildCollectionBiddingScopeHref,
		readCollectionBiddingNavigationPreference,
		rememberCollectionBiddingPriceTierFilter,
		writeCollectionBiddingNavigationPreference
	} from '$lib/bidding-navigation-preferences';
	import { emptyBiddingTokenOfferCardsPage } from '$lib/bidding-empty-state';
	import { getCollectionBiddingBidBook } from '$lib/backend-api';
	import {
		buildFilteredTokenBatchBiddingSelectionInput,
		buildFilteredTraitBiddingSelectionInput,
		biddingAutomationSelectionStateKey,
		biddingAutomationTokenSelectionState,
		createBiddingAutomationController,
		describeBiddingAutomationSelection,
		isCleanFilteredTokenBatchSelection,
		type ToggleBiddingTokenInput
	} from '$lib/bidding-automation-controller';
	import { resolveCollectionBiddingSelectionControlPolicy } from '$lib/bidding-selection-control-policy';
	import { resolveBidBookTraitDemandGroupPreview } from '$lib/bid-book-trait-previews';
	import {
		BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE,
		buildBiddingAutomationResolvedTokenFilterSnapshot,
		buildBiddingAutomationDraftFromSelection,
		buildBiddingAutomationDraftFromBid,
		canDraftCollectionBid,
		canDraftTraitJobFromSnapshot,
		type BiddingAutomationTokenFilterSnapshot
	} from '$lib/bidding-automation';
	import {
		buildCollectionNavigation,
		handleCollectionSectionShortcut
	} from '$lib/collection-navigation';
	import BidBookPanel from '$lib/components/BidBookPanel.svelte';
	import BiddingAutomationPanel from '$lib/components/BiddingAutomationPanel.svelte';
	import BiddingPriceTierPanel from '$lib/components/BiddingPriceTierPanel.svelte';
	import BiddingSelectionControls from '$lib/components/BiddingSelectionControls.svelte';
	import BidBookMakerFilterControl from '$lib/components/BidBookMakerFilterControl.svelte';
	import CollectionJumpForm from '$lib/components/CollectionJumpForm.svelte';
	import CollectionPageLayout from '$lib/components/CollectionPageLayout.svelte';
	import CursorPaginationControls from '$lib/components/CursorPaginationControls.svelte';
	import KeyboardShortcutsHelp from '$lib/components/KeyboardShortcutsHelp.svelte';
	import { createKeyboardShortcutsHelpController } from '$lib/components/keyboard-shortcuts-help-controller';
	import { isKeyboardTextEntryTarget } from '$lib/components/keyboard-targets';
	import {
		buildPaginationWindowSignature,
		describePaginationWindow,
		pageToPaginationWindow,
		readPaginationWindow,
		refreshPaginationWindowFromHead,
		resolvePaginationWindow,
		traitFilterPaginationSignatureParts,
		writePaginationWindow,
		type PaginationWindowState
	} from '$lib/components/pagination-window';
	import TokenCardTile from '$lib/components/TokenCardTile.svelte';
	import {
		buildAskMarketPrice,
		buildBidMarketPrice,
		type MarketPriceItem
	} from '$lib/market-price';
	import { getTokenPreviewController } from '$lib/components/token-preview-controller';
	import TraitFacetPanel from '$lib/components/TraitFacetPanel.svelte';
	import TraitFacetPanelControls from '$lib/components/TraitFacetPanelControls.svelte';
	import {
		runTraitFacetPanelControlAction,
		type TraitFacetFilterModeOption
	} from '$lib/components/trait-facet-panel-control-action';
	import { createTraitFacetPanelController } from '$lib/components/trait-facet-panel-controller';
	import { joinPath } from '$lib/route-paths';
	import { buildTokenDetailHref } from '$lib/token-browser-query';
	import {
		collectionBiddingNavigationVisibilityForDeployment,
		IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT,
		publicCollectionTokensPath
	} from '$lib/runtime/public-deployment';
	import {
		nextSelectedTraits,
		setTraitRangeFilter
	} from '$lib/trait-filters';

	const collectionViewPage = useCollectionView();

	let {
		chain,
		collection,
		biddingSettings,
		priceTiers = [],
		trustOpenSeaSignedZoneTraitOffers =
			DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
		bidBookLiveRefreshConfig = DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
		bidBook,
		tokenOfferCards = emptyBiddingTokenOfferCardsPage(),
		facets,
		media,
		basePath,
		selectedTraits,
		selectedTraitRanges,
		bidScope,
		traitJoinMode,
		showMuted = false,
		makerFilter = null,
		ownershipFilter = null,
		ownStateFilter = null,
		priceTierFilter = null,
		ownPriceTierCounts = null,
		ownBidStateCounts = null,
		mediaMode,
		requestCursor = null,
		blockExplorer = getDefaultBlockExplorerConfig()
	}: {
		chain: ApiChain | null;
		collection: ApiCollection | null;
		biddingSettings: ApiBiddingCollectionSettings;
		priceTiers?: ApiBiddingPriceTier[];
		trustOpenSeaSignedZoneTraitOffers?: boolean;
		bidBookLiveRefreshConfig?: BiddingBidBookLiveRefreshConfig;
		bidBook: ApiBiddingBidBook;
		tokenOfferCards?: ApiBiddingTokenOfferCardsPage;
		facets: ApiTraitFacet[];
		media: ApiCollectionMediaState;
		basePath: string;
		selectedTraits: ApiTokenAttribute[];
		selectedTraitRanges: ApiTraitRangeFilter[];
		bidScope: ApiCollectionBiddingBidScopeFilter;
		traitJoinMode: ApiCollectionBiddingTraitFilterJoinMode;
		showMuted?: boolean;
		makerFilter?: string | null;
		ownershipFilter?: ApiCollectionBiddingBidBookOwnershipFilter | null;
		ownStateFilter?: CollectionBiddingBidBookOwnStateFilter | null;
		priceTierFilter?: CollectionBiddingBidBookPriceTierFilter | null;
		ownPriceTierCounts?: TradingBiddingBidBookPriceTierCounts | null;
		ownBidStateCounts?: TradingBiddingBidBookOwnStateCounts | null;
		mediaMode: string | null;
		requestCursor?: string | null;
		blockExplorer?: BlockExplorerConfig;
	} = $props();

	const tokenPreview = getTokenPreviewController();
	const tokenPreviewState = tokenPreview.state;
	const biddingAutomation = createBiddingAutomationController(() =>
		selectedCollectionScope(collectionViewPage())
	);
	const biddingAutomationState = biddingAutomation.state;
	let biddingJobsChangeSignal = $state(0);
	const keyboardShortcutsHelp = createKeyboardShortcutsHelpController();
	const keyboardShortcutsHelpState = keyboardShortcutsHelp.state;
	const traitFacetPanel = createTraitFacetPanelController();
	const traitFacetPanelState = traitFacetPanel.state;
	const biddingTraitFilterModes: TraitFacetFilterModeOption[] = [
		{
			value: COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.Or,
			label: COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.Or
		},
		{
			value: COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And,
			label: COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And
		}
	];
	let activeBiddingSettings = $state<ApiBiddingCollectionSettings>(biddingSettings);
	let activePriceTiers = $state<ApiBiddingPriceTier[]>(priceTiers);
	let activeBidBook = $state<ApiBiddingBidBook>(bidBook);
	const topCollectionBid = $derived(activeBidBook.bids.find(canDraftCollectionBid));
	const showBidBookScope = $derived(
		bidScope !== COLLECTION_BIDDING_BID_SCOPE_FILTER.Collection ||
		activeBidBook.bids.some((bid) => !canDraftCollectionBid(bid))
	);
	let activeOwnPriceTierCounts = $state<TradingBiddingBidBookPriceTierCounts | null>(ownPriceTierCounts);
	let activeOwnBidStateCounts = $state<TradingBiddingBidBookOwnStateCounts | null>(ownBidStateCounts);
	let activeTokenOfferCardsPage = $state<ApiBiddingTokenOfferCardsPage>(tokenOfferCards);
	const gridMedia = useTokenGridMedia();
	const gridRefresh = $derived(readTokenGridRefresh(media));
	const activeTraits = $derived(gridRefresh?.traits ?? selectedTraits);
	const activeTraitRanges = $derived(gridRefresh?.ranges ?? selectedTraitRanges);
	let visibleTokenOfferCards = $state<ApiBiddingTokenOfferCard[]>(tokenOfferCards.items);
	let tokenOffersRangeStart = $state(tokenOfferCards.rangeStart);
	let tokenOffersRangeEnd = $state(tokenOfferCards.rangeEnd);
	let tokenOffersPagesLoaded = $state(tokenOfferCards.items.length === 0 ? 0 : 1);
	let tokenOffersHeadRequestCursor = $state<string | null>(requestCursor);
	let tokenOffersHeadPrevCursor = $state<string | null>(tokenOfferCards.prevCursor);
	let tokenOffersTailNextCursor = $state<string | null>(tokenOfferCards.nextCursor);
	let tokenOffersPagingPending = $state(false);
	let lastBiddingFilterKey = $state('');
	let biddingPanelExpandSignal = $state(0);
	let priceTierPanelOpen = $state(false);
	let competitionPresetsOpen = $state(false);
	let competitionInventory = $state<BiddingCompetitionPresetInventory | null>(null);
	let biddingContentElement = $state<HTMLDivElement | null>(null);
	let liveRefreshRequestId = 0;
	let bidBookMetadataNowMs = $state(Date.now());
	let bidBookNextUpdateAtMs = $state<number | null>(null);
	let refreshedTokenOfferWindow: PaginationWindowState<ApiBiddingTokenOfferCard> | null = null;
	let biddingNavigationPreference = $state(readCollectionBiddingNavigationPreference());
	// Navigation starts on the first page. Paged reads supply their cursor and
	// limit explicitly while retaining every current filter.
	const biddingQueryParams = $derived({
		catalogScope: selectedCollectionScope(collectionViewPage()),
		selectedTraits: activeTraits,
		selectedTraitRanges: activeTraitRanges,
		bidScope,
		traitJoinMode,
		mediaMode,
		mediaPreference: media.preference,
		maker: makerFilter,
		ownershipFilter,
		ownStateFilter,
		priceTierFilter,
		showMuted
	} satisfies CollectionBiddingQueryParams);
	const hasActiveTraitFilters = $derived(activeTraits.length > 0 || activeTraitRanges.length > 0);
	const showBidBookFilters = $derived(
		bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token ||
			bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits
	);
	const showBidBookTraitJoinControls = $derived(
		bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits
	);
	const preferredBidBookDemandTraitKey = $derived(
		bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits &&
			traitJoinMode === COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.Or &&
			hasActiveTraitFilters
			? (activeTraits[0]?.key ?? activeTraitRanges[0]?.key ?? null)
			: null
	);
	const tokenOfferMetrics = $derived(
		describePaginationWindow({
			totalItems: activeTokenOfferCardsPage.totalItems,
			rangeStart: tokenOffersRangeStart,
			rangeEnd: tokenOffersRangeEnd,
			limit: activeTokenOfferCardsPage.limit,
			tailNextCursor: tokenOffersTailNextCursor
		})
	);
	const visibleBiddableTokenOfferCardIds = $derived(
		visibleTokenOfferCards
			.filter((token) => token.marketplaceBiddingSupported)
			.map((token) => token.tokenId)
	);
	const currentBiddingSelection = $derived($biddingAutomationState.selection);
	const selectionBiddingDraft = $derived(
		currentBiddingSelection ? buildBiddingAutomationDraftFromSelection(currentBiddingSelection) : null
	);
	const selectedBiddingDraft = $derived(selectionBiddingDraft);
	const biddingAutomationPanelOpen = $derived(selectedBiddingDraft !== null);
	const biddingSelectionStateKey = $derived(
		biddingAutomationSelectionStateKey(currentBiddingSelection)
	);
	const biddingSelectionSummary = $derived(
		describeBiddingAutomationSelection(currentBiddingSelection)
	);
	const biddingFilterKey = $derived(activeBiddingFilterKey());
	const canBidOnTraits = $derived(canDraftTraitJobFromSnapshot(currentBiddingFilterSnapshot()));
	const canRefineTokenSelectionToVisiblePage = $derived(
		activeTokenOfferCardsPage.totalPages > 1
	);
	const tokenActionLabel = $derived(
		resolveBiddingTokenActionLabel({
			allFilteredSelectionActive: isAllFilteredTokenSelectionActive(),
			canRefineTokenSelectionToVisiblePage
		})
	);
	const biddingSelectionControlPolicy = $derived(
		resolveCollectionBiddingSelectionControlPolicy({
			publicSingleCollection: IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT,
			bidScope,
			canBidOnTraits,
			hasSelectionSummary: biddingSelectionSummary !== null
		})
	);
	const TraitDemandGroupPreview = $derived(
		resolveBidBookTraitDemandGroupPreview(collection?.extensions ?? [])
	);

	onMount(() => {
		const refresh = startBiddingBidBookLiveRefresh({
			refresh: () => refreshCollectionBiddingData(),
			intervalMs: () =>
				biddingBidBookLivePollIntervalMs(activeBidBook.state.source, bidBookLiveRefreshConfig),
			onNextUpdate: (nextUpdateAtMs) => {
				bidBookNextUpdateAtMs = nextUpdateAtMs;
				bidBookMetadataNowMs = Date.now();
			}
		});
		const metadataTimer = window.setInterval(() => {
			bidBookMetadataNowMs = Date.now();
		}, BID_BOOK_RELATIVE_TIME_TICK_MS);
		return () => {
			refresh.stop();
			window.clearInterval(metadataTimer);
		};
	});

	$effect(() => {
		activeBiddingSettings = biddingSettings;
	});

	$effect(() => {
		activePriceTiers = priceTiers;
	});

	$effect(() => {
		activeBidBook = bidBook;
		activeOwnBidStateCounts = ownBidStateCounts;
		activeOwnPriceTierCounts = ownPriceTierCounts;
	});

	$effect(() => {
		activeTokenOfferCardsPage = tokenOfferCards;
	});

	$effect(() => {
		if (bidScope !== COLLECTION_BIDDING_BID_SCOPE_FILTER.Token) {
			tokenOffersPagingPending = false;
			refreshedTokenOfferWindow = null;
			return;
		}

		const signature = tokenOfferWindowSignature();
		const incoming = pageToPaginationWindow(activeTokenOfferCardsPage, requestCursor);
		const cached = browser ? readPaginationWindow<ApiBiddingTokenOfferCard>(signature) : null;
		const resolved =
			refreshedTokenOfferWindow ??
			resolvePaginationWindow({
				cached,
				incoming,
				requestCursor,
				itemKey: (token) => token.tokenId
			});

		visibleTokenOfferCards = resolved.items;
		tokenOffersRangeStart = resolved.rangeStart;
		tokenOffersRangeEnd = resolved.rangeEnd;
		tokenOffersPagesLoaded = resolved.pagesLoaded;
		tokenOffersHeadRequestCursor = resolved.headRequestCursor;
		tokenOffersHeadPrevCursor = resolved.headPrevCursor;
		tokenOffersTailNextCursor = resolved.tailNextCursor;

		if (browser) {
			writePaginationWindow(signature, resolved);
		}

		tokenOffersPagingPending = false;
		refreshedTokenOfferWindow = null;
	});

	$effect(() => {
		if (bidScope !== COLLECTION_BIDDING_BID_SCOPE_FILTER.Token) {
			return;
		}
		biddingAutomation.pruneInvisibleTokenSelection(visibleBiddableTokenOfferCardIds);
	});

	$effect(() => {
		const current = { bidScope, ownershipFilter, ownStateFilter };
		rememberCollectionBiddingPriceTierFilter({ basePath, bidScope, priceTierFilter });
		// Only URL-owned controls trigger this effect. Its previous remembered
		// model is input to the transition, not another reason to run it.
		untrack(() => {
			biddingNavigationPreference = writeCollectionBiddingNavigationPreference(
				current,
				biddingNavigationPreference
			);
		});
	});

	$effect(() => {
		const nextKey = biddingFilterKey;
		if (!lastBiddingFilterKey) {
			lastBiddingFilterKey = nextKey;
			return;
		}
		if (nextKey === lastBiddingFilterKey) {
			return;
		}
		lastBiddingFilterKey = nextKey;
		clearBiddingSelection();
	});

	function collectionsHref(): string {
		if (IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT) return publicCollectionTokensPath();
		if (!chain) return '/';
		return `/${chain.slug}`;
	}

	function collectionNavigation() {
		const { selectedTraits, selectedTraitRanges, mediaMode, mediaPreference, ...bidding } =
			biddingQueryParams;
		return buildCollectionNavigation({
			catalogScope: selectedCollectionScope(collectionViewPage()),
			basePath,
			mediaMode,
			mediaPreference,
			selectedTraits,
			selectedTraitRanges,
			token: {
				limit: DEFAULT_PAGE_LIMIT,
				displayMode: 'grid'
			},
			activity: {
				limit: DEFAULT_PAGE_LIMIT,
				kind: 'sales'
			},
			activityEventFeeds: collection?.activityEventFeeds ?? [],
			collectionExtensions: collection?.extensions ?? [],
			bidding: {
				...collectionBiddingNavigationVisibilityForDeployment(),
				...bidding
			}
		});
	}

	function currentBiddingHref(overrides: Partial<CollectionBiddingQueryParams> = {}): string {
		return buildCollectionBiddingHref({ ...biddingQueryParams, basePath }, overrides);
	}

	function filtersHref(
		traits: ApiTokenAttribute[],
		ranges: ApiTraitRangeFilter[],
		nextTraitJoinMode: ApiCollectionBiddingTraitFilterJoinMode = traitJoinMode
	): string {
		return currentBiddingHref({
			selectedTraits: traits,
			selectedTraitRanges: ranges,
			traitJoinMode: nextTraitJoinMode
		});
	}

	function bidScopeHref(nextBidScope: ApiCollectionBiddingBidScopeFilter): string {
		return buildCollectionBiddingScopeHref(
			{ ...biddingQueryParams, basePath },
			nextBidScope,
			biddingNavigationPreference
		);
	}

	function biddingPath(): string {
		return joinPath(basePath, 'bidding');
	}

	function biddingReturnQuery(): string {
		return buildCollectionBiddingViewQuery(biddingQueryParams).toString();
	}

	function tokenOfferCardHref(tokenId: string): string {
		return buildTokenDetailHref({
			catalogScope: selectedCollectionScope(collectionViewPage()),
			basePath,
			tokenId,
			mediaMode,
			mediaPreference: media.preference,
			returnPath: biddingPath(),
			returnQuery: biddingReturnQuery()
		});
	}

	function tokenOfferCardsHref(cursor: string | null): string {
		return currentBiddingHref({
			bidScope: COLLECTION_BIDDING_BID_SCOPE_FILTER.Token,
			limit: activeTokenOfferCardsPage.limit,
			cursor
		});
	}

	function currentBidBookQuery(): URLSearchParams {
		return buildCollectionBiddingQuery(biddingQueryParams, {
			limit: activeTokenOfferCardsPage.limit,
			cursor: requestCursor
		});
	}

	async function refreshCollectionBiddingData(): Promise<void> {
		if (!chain || !collection || gridRefresh) return;
		const committedBook = bidBook;
		const requestId = liveRefreshRequestId + 1;
		liveRefreshRequestId = requestId;
		const refreshKey = activeBiddingFilterKey();
		const anchor = captureBiddingLiveRefreshAnchor(biddingContentElement);

		try {
			// Fetch the current source-selected bid book directly so live refresh avoids route reloads.
			const refreshed =
				bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token
					? await refreshTokenOfferWindow({ chainSlug: chain.slug, collectionSlug: collection.slug })
					: null;
			const response = refreshed?.headResponse ??
				(await getCollectionBiddingBidBook(fetch, chain.slug, collection.slug, currentBidBookQuery()));
			if (
				gridRefresh || committedBook !== bidBook ||
				liveRefreshRequestId !== requestId || refreshKey !== activeBiddingFilterKey()
			) return;
			// Publish the window and its counts only after this read still owns the committed query.
			refreshedTokenOfferWindow = refreshed?.window ?? null;
			activeBidBook = refreshed
				? bidBookForTokenOfferWindow(response.bidBook, refreshed.window)
				: response.bidBook;
			activeOwnBidStateCounts = response.ownBidStateCounts;
			activeOwnPriceTierCounts = response.ownPriceTierCounts ?? null;
			activeTokenOfferCardsPage = response.tokenOfferCards;
			await tick();
			if (liveRefreshRequestId === requestId) {
				restoreBiddingLiveRefreshAnchor(biddingContentElement, anchor);
			}
		} catch {
			// Keep the existing bid-book visible after transient live-refresh failures.
		}
	}

	function refreshTokenOfferWindow(params: {
		chainSlug: string;
		collectionSlug: string;
	}) {
		const query = biddingQueryParams;
		const limit = activeTokenOfferCardsPage.limit;
		return refreshPaginationWindowFromHead<
			ApiBiddingTokenOfferCard,
			CollectionBiddingBidBookApiResponse
		>({
			pagesLoaded: tokenOffersPagesLoaded,
			headRequestCursor: tokenOffersHeadRequestCursor,
			loadPage: (cursor) =>
				getCollectionBiddingBidBook(
					fetch,
					params.chainSlug,
					params.collectionSlug,
					buildCollectionBiddingQuery(query, { limit, cursor })
				),
			pageFromResponse: (response) => response.tokenOfferCards,
			itemKey: (token) => token.tokenId
		});
	}

	function bidBookForTokenOfferWindow(
		bidBook: ApiBiddingBidBook,
		window: PaginationWindowState<ApiBiddingTokenOfferCard>
	): ApiBiddingBidBook {
		return {
			...bidBook,
			bids: window.items.flatMap((token) => token.offers)
		};
	}

	function loadPreviousTokenOffersHref(): string {
		if (!tokenOfferMetrics.hasPreviousPage) return '#';
		return tokenOfferCardsHref(tokenOffersHeadPrevCursor);
	}

	function loadNextTokenOffersHref(): string {
		if (!tokenOffersTailNextCursor) return '#';
		return tokenOfferCardsHref(tokenOffersTailNextCursor);
	}

	function tokenOfferWindowSignature(): string {
		return buildPaginationWindowSignature([
			appendCatalogScope(
				new URLSearchParams(),
				selectedCollectionScope(collectionViewPage())
			).toString(),
			basePath,
			'token-offers',
			activeTokenOfferCardsPage.limit,
			activeBidBook.state.source,
			media.selectedMode,
			media.preference?.enabled ?? null,
			makerFilter ?? 'all-makers',
			ownershipFilter,
			ownStateFilter,
			priceTierFilter,
			showMuted ? 'show-muted' : 'hide-muted',
			...traitFilterPaginationSignatureParts({ traits: selectedTraits, ranges: selectedTraitRanges })
		]);
	}

	function handlePriceTiersChanged(nextTiers: ApiBiddingPriceTier[]): void {
		activePriceTiers = nextTiers;
		void refreshCollectionBiddingData();
	}

	function handleBiddingSettingsChanged(nextSettings: ApiBiddingCollectionSettings): void {
		activeBiddingSettings = nextSettings;
	}

	function handleBiddingJobsChanged(jobs: ApiBiddingJob[]): void {
		biddingAutomation.reconcileJobs(jobs);
		biddingJobsChangeSignal++;
		void refreshCollectionBiddingData();
	}

	function togglePriceTierPanel(): void {
		priceTierPanelOpen = !priceTierPanelOpen;
	}

	function traitJoinModeHref(nextMode: ApiCollectionBiddingTraitFilterJoinMode): string {
		return currentBiddingHref({ traitJoinMode: nextMode });
	}

	function makerFilterHref(makerAddress: string | null): string {
		return currentBiddingHref({
			maker: makerAddress,
			ownershipFilter: null
		});
	}

	function ownershipFilterHref(
		nextOwnershipFilter: ApiCollectionBiddingBidBookOwnershipFilter | null
	): string {
		return currentBiddingHref({
			maker: null,
			ownershipFilter: nextOwnershipFilter
		});
	}

	function ownStateFilterHref(nextState: CollectionBiddingBidBookOwnStateFilter | null): string {
		return currentBiddingHref({ ownStateFilter: nextState });
	}

	function priceTierFilterHref(next: CollectionBiddingBidBookPriceTierFilter | null): string {
		return currentBiddingHref({ priceTierFilter: next });
	}

	async function onResetPriceTier(): Promise<void> {
		await goto(priceTierFilterHref(null), { invalidateAll: true, reset: false });
	}

	function isShowingOwnBids(): boolean {
		return ownershipFilter === COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER.Own;
	}

	async function onResetOwnState(): Promise<void> {
		await goto(ownStateFilterHref(null), {
			invalidateAll: true,
			reset: false
		});
	}

	async function onMakerFilterApply(makerAddress: string): Promise<void> {
		await goto(makerFilterHref(makerAddress), {
			invalidateAll: true,
			reset: false
		});
	}

	async function onMakerFilterClear(): Promise<void> {
		await goto(makerFilterHref(null), {
			invalidateAll: true,
			reset: false
		});
	}

	async function onTraitJoinModeChange(nextMode: string): Promise<void> {
		await goto(traitJoinModeHref(nextMode as ApiCollectionBiddingTraitFilterJoinMode), {
			invalidateAll: true,
			reset: false
		});
	}

	async function onTraitPanelControlAction(): Promise<void> {
		if (!showBidBookTraitJoinControls) {
			await traitFacetPanel.toggle();
			return;
		}
		await runTraitFacetPanelControlAction({
			hasActiveFilters: hasActiveTraitFilters,
			collapsed: $traitFacetPanelState.collapsed,
			onToggleCollapsed: traitFacetPanel.toggle,
			onSetCollapsed: traitFacetPanel.setCollapsed,
			filterModes: biddingTraitFilterModes,
			selectedFilterMode: traitJoinMode,
			onFilterModeChange: onTraitJoinModeChange
		});
	}

	async function cycleBidScope(): Promise<void> {
		await goto(bidScopeHref(nextCollectionBiddingBidScopeFilter(bidScope)), {
			invalidateAll: true,
			reset: false
		});
	}

	async function applyTraitFilters(
		nextTraits: ApiTokenAttribute[],
		nextRanges: ApiTraitRangeFilter[],
		nextTraitJoinMode: ApiCollectionBiddingTraitFilterJoinMode = traitJoinMode
	): Promise<void> {
		await goto(filtersHref(nextTraits, nextRanges, nextTraitJoinMode), {
			invalidateAll: true,
			reset: false
		});
	}

	async function onResetTraits(): Promise<void> {
		await applyTraitFilters([], []);
	}

	async function onTraitToggleWithMode(
		key: string,
		value: string,
		checked: boolean,
		exclusiveMode: boolean
	): Promise<void> {
		const nextTraits = nextSelectedTraits(activeTraits, key, value, checked, exclusiveMode);
		await applyTraitFilters(nextTraits, activeTraitRanges);
	}

	function bidBookTraitValueHref(trait: { key: string; value: string }): string {
		const nextTraits = nextSelectedTraits(activeTraits, trait.key, trait.value, true, false);
		return filtersHref(nextTraits, activeTraitRanges);
	}

	function resolveAdjacentOfferTokenId(step: -1 | 1, currentTokenId: string): string | null {
		const currentIndex = visibleTokenOfferCards.findIndex((token) => token.tokenId === currentTokenId);
		if (currentIndex === -1) {
			return null;
		}
		return visibleTokenOfferCards[currentIndex + step]?.tokenId ?? null;
	}

	function tokenOfferCardAsk(card: ApiBiddingTokenOfferCard) {
		return buildAskMarketPrice(card, chain?.slug, collection?.address);
	}

	function previewLinks(tokenId: string) {
		const card = visibleTokenOfferCards.find((item) => item.tokenId === tokenId);
		return { detailHref: tokenOfferCardHref(tokenId), listing: card ? tokenOfferCardAsk(card) : undefined };
	}

	function tokenOfferMarketPrices(card: ApiBiddingTokenOfferCard): MarketPriceItem[] {
		const prices: MarketPriceItem[] = [];
		const ask = tokenOfferCardAsk(card);
		if (ask) {
			prices.push(ask);
		}

		const topOffer = card.offers[0];
		if (topOffer) {
			const bid = buildBidMarketPrice({
				rawPrice: bidBookPriceEffectiveWei(topOffer.price),
				currencyAddress: topOffer.currencyAddress,
				currencySymbol: topOffer.currencySymbol
			});
			if (bid) prices.push(bid);
		}
		return prices;
	}

	function tokenOfferMetaLabel(card: ApiBiddingTokenOfferCard): string {
		const count = card.offers.length;
		return count === 1 ? '1 offer' : `${count} offers`;
	}

	function tokenOfferOwnStatusBadges(card: ApiBiddingTokenOfferCard): BidBookOwnStatusBadge[] {
		const badges = new Map<string, BidBookOwnStatusBadge>();
		for (const offer of card.offers) {
			for (const badge of ownBidStatusBadges(offer)) {
				badges.set(`${badge.kind}:${badge.label}`, badge);
			}
		}
		return [...badges.values()];
	}

	function tokenOffersResultsSummary(): string {
		const count = activeTokenOfferCardsPage.totalItems;
		return count === 1 ? '1 token' : `${count} tokens`;
	}

	function bidOnFilteredTraits(): void {
		if (!canBidOnTraits) return;
		biddingAutomation.selectFilteredTokens(
			buildFilteredTraitBiddingSelectionInput({
				tokenCount: activeTokenOfferCardsPage.totalItems,
				filter: currentBiddingFilterSnapshot()
			})
		);
		expandBiddingAutomationPanel();
	}

	function bidOnFilteredTokenOffers(): void {
		if (isAllFilteredTokenSelectionActive()) {
			if (canRefineTokenSelectionToVisiblePage) {
				biddingAutomation.selectExplicitTokens(visibleBiddableTokenOfferCardIds);
			}
			expandBiddingAutomationPanel();
			return;
		}
		biddingAutomation.selectFilteredTokens(
			buildFilteredTokenBatchBiddingSelectionInput({
				tokenCount: activeTokenOfferCardsPage.marketplaceBiddingSupportedTotalItems,
				filter: currentBiddingFilterSnapshot()
			})
		);
		expandBiddingAutomationPanel();
	}

	function toggleVisibleTokenSelection(request: Omit<ToggleBiddingTokenInput, 'visibleTokenIds'>): void {
		biddingAutomation.toggleToken({
			...request,
			visibleTokenIds: visibleBiddableTokenOfferCardIds
		});
	}

	function biddingTokenSelectionState(token: ApiBiddingTokenOfferCard, stateKey: string) {
		return biddingAutomationTokenSelectionState(currentBiddingSelection, token.tokenId, stateKey, {
			marketplaceBiddingSupported: token.marketplaceBiddingSupported
		});
	}

	function isAllFilteredTokenSelectionActive(): boolean {
		return isCleanFilteredTokenBatchSelection(currentBiddingSelection);
	}

	function currentBiddingFilterSnapshot(params: {
		traits?: ApiTokenAttribute[];
		ranges?: ApiTraitRangeFilter[];
		nextTraitJoinMode?: ApiCollectionBiddingTraitFilterJoinMode;
	} = {}): BiddingAutomationTokenFilterSnapshot {
		return buildBiddingAutomationResolvedTokenFilterSnapshot({
			collectionView: collectionViewPage(),
			source: BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE.TokenOffers,
			selectedTraits: params.traits ?? activeTraits,
			facets,
			selectedTraitRanges: params.ranges ?? activeTraitRanges,
			// Token offers use token-browser matching; the OR/AND control belongs to trait bid discovery.
			traitJoinMode:
				bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token
					? COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And
					: (params.nextTraitJoinMode ?? traitJoinMode),
			tokenStatus: null,
			makerAddress: makerFilter,
			ownershipFilter,
			ownStateFilter,
			priceTierFilter
		});
	}

	function activeBiddingFilterKey(): string {
		return JSON.stringify({
			bidScope,
			traitJoinMode,
			makerFilter,
			ownershipFilter,
			ownStateFilter,
			priceTierFilter,
			selectedTraits,
			selectedTraitRanges
		});
	}

	function onBidBookSelectBid(bid: ApiBiddingBidBookRow): void {
		const existingJob = null;
		if (!buildBiddingAutomationDraftFromBid(bid, existingJob)) return;
		biddingAutomation.selectBid({ bid, existingJob });
		expandBiddingAutomationPanel();
	}

	async function onBidBookTraitDemandBid(selection: {
		bid: ApiBiddingBidBookRow;
		traits: ApiBiddingBidBookRow['scope']['traits'];
	}): Promise<void> {
		if (!buildBiddingAutomationDraftFromBid(selection.bid)) return;
		biddingAutomation.selectBid({ bid: selection.bid });
		expandBiddingAutomationPanel();
	}

	async function onBidBookTraitDemandFilter(selection: {
		traits: ApiBiddingBidBookRow['scope']['traits'];
	}): Promise<void> {
		const filters = bidBookCriteriaToBrowseFilters(selection.traits);
		if (!filters) return;
		await applyTraitFilters(
			filters.traits,
			filters.traitRanges,
			filters.traitJoinMode
		);
	}

	function placeCollectionBid(): void {
		if (topCollectionBid) onBidBookSelectBid(topCollectionBid);
	}

	function closeBiddingAutomationPanel(): void {
		biddingAutomation.clearSelection();
	}

	function clearBiddingSelection(): void {
		biddingAutomation.clearSelection();
	}

	function expandBiddingAutomationPanel(): void {
		biddingPanelExpandSignal += 1;
	}

	async function onLoadPreviousTokenOffers(event: MouseEvent): Promise<void> {
		event.preventDefault();
		if (!tokenOfferMetrics.hasPreviousPage || tokenOffersPagingPending) return;
		tokenOffersPagingPending = true;
		await goto(loadPreviousTokenOffersHref(), {
			invalidateAll: true,
			reset: false
		});
	}

	async function onLoadNextTokenOffers(event: MouseEvent): Promise<void> {
		event.preventDefault();
		if (!tokenOffersTailNextCursor || tokenOffersPagingPending) return;
		tokenOffersPagingPending = true;
		await goto(loadNextTokenOffersHref(), {
			invalidateAll: true,
			reset: false
		});
	}

	async function onApplyTraitRange(
		key: string,
		fromValue: string | null,
		toValue: string | null
	): Promise<void> {
		const nextRanges = setTraitRangeFilter(activeTraitRanges, key, fromValue, toValue);
		await applyTraitFilters(activeTraits, nextRanges);
	}

	function onWindowKeydown(event: KeyboardEvent): void {
		keyboardShortcutsHelp.onWindowKeydown(event);
		if (event.defaultPrevented || $keyboardShortcutsHelpState.open) return;

		const previewWasOpen = $tokenPreviewState.open;
		tokenPreview.onWindowKeydown(event);
		if (previewWasOpen) return;

		if (handleCollectionSectionShortcut(event, collectionNavigation())) {
			return;
		}

		if (
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey &&
			!isKeyboardTextEntryTarget(event.target, { allowCheckboxAndRadio: true })
		) {
			const key = event.key.toLowerCase();
			if (!IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT && key === 't') {
				event.preventDefault();
				togglePriceTierPanel();
				return;
			}
			if (key === 's') {
				event.preventDefault();
				void cycleBidScope();
				return;
			}
		}

		if (!showBidBookFilters) return;
		traitFacetPanel.onWindowKeydown(event, {
			onToggle: onTraitPanelControlAction,
			onReset: onResetTraits
		});
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet ownStateReset()}
	<button
		type="button"
		class="facet-panel-action-button facet-reset-button"
		onclick={() => void onResetOwnState()}
	>
		{BID_BOOK_FILTER_LABEL.ResetOwnState}
	</button>
{/snippet}

{#snippet priceTierReset()}
	<button
		type="button"
		class="facet-panel-action-button facet-reset-button"
		onclick={() => void onResetPriceTier()}
	>
		{BID_BOOK_FILTER_LABEL.ResetPriceTier}
	</button>
{/snippet}

{#snippet ownStateFilterRow()}
	{#if !IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT && bidScopeSupportsOwnStateFilter(bidScope) && activeOwnBidStateCounts}
		<BidBookFilterTabs
			tabs={ownBidStateFilterTabs(activeOwnBidStateCounts, ownStateFilter)}
			maxInlineSize="67rem"
			label={BID_BOOK_FILTER_LABEL.OwnState}
			hrefForKey={ownStateFilterHref}
			trailingActions={ownStateFilter ? ownStateReset : undefined}
		/>
	{/if}
	{#if !IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT && bidScopeSupportsOwnStateFilter(bidScope) && activeOwnPriceTierCounts && (activeOwnPriceTierCounts.tiers.length > 0 || priceTierFilter)}
		<BidBookFilterTabs
			tabs={ownBidPriceTierFilterTabs(activeOwnPriceTierCounts, priceTierFilter)}
			maxInlineSize="67rem"
			labelMaxInlineSize="24ch"
			label={BID_BOOK_FILTER_LABEL.PriceTier}
			hrefForKey={priceTierFilterHref}
			trailingActions={priceTierFilter ? priceTierReset : undefined}
		/>
	{/if}
{/snippet}

{#snippet bidBookPanel()}
	<BidBookPanel
		traitBindings={facets}
		bidBook={activeBidBook}
		nextUpdateAtMs={bidBookNextUpdateAtMs}
		showScope={showBidBookScope}
		view={bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits ? 'trait-demand' : 'rows'}
		ownStateFilterControls={ownStateFilterRow}
		{showMuted}
			{basePath}
			{mediaMode}
			mediaPreference={media.preference}
		preferredDemandTraitKey={preferredBidBookDemandTraitKey}
		traitValueHref={bidBookTraitValueHref}
		makerFilterHref={makerFilterHref}
		onSelectTraitDemandBid={onBidBookTraitDemandBid}
		onFilterTraitDemandGroup={onBidBookTraitDemandFilter}
		onSelectBid={IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT ||
			bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Collection
			? null
			: onBidBookSelectBid}
		{TraitDemandGroupPreview}
	/>
{/snippet}

<CollectionPageLayout
	navigation={collectionNavigation()}
	activeSection="bidding"
	collectionAvailable={collection !== null}
	showCustomization={!IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT}
>
	{#snippet breadcrumbs()}
		{#if collection}
			{#if IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT}
				<a href={collectionNavigation().hrefs.asks}>{collection.slug}</a>
				<span class="breadcrumbs-separator">/</span>
				<span class="breadcrumbs-current">bidding</span>
			{:else}
				<a href={collectionsHref()}>collections</a>
				<span class="breadcrumbs-separator">/</span>
				<a href={collectionNavigation().hrefs.asks}>{collection.slug}</a>
				<span class="breadcrumbs-separator">/</span>
				<span class="breadcrumbs-current">bidding</span>
			{/if}
		{/if}
	{/snippet}
	{#snippet headerActions()}
		{#if collection}
				<CollectionJumpForm
					chainRef={chain?.slug ?? ''}
					basePath={basePath}
					{mediaMode}
					mediaPreference={media.preference}
				/>
		{/if}
		<KeyboardShortcutsHelp {keyboardShortcutsHelp} {blockExplorer} />
	{/snippet}
	{#snippet topActions()}
		{#if collection}
			<div class="panel-top-actions-row">
				<BidBookMakerFilterControl
					chainRef={chain?.slug ?? ''}
					value={makerFilter}
					onApply={onMakerFilterApply}
					onClear={onMakerFilterClear}
				/>
				{#if !IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT}
					<div class="secondary-tabs" aria-label="Own bid filter">
						{#if isShowingOwnBids()}
							<button type="button" class="secondary-tab-active" disabled>{BID_BOOK_FILTER_LABEL.OwnBids}</button>
						{:else}
							<a
								href={ownershipFilterHref(COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER.Own)}
								>{BID_BOOK_FILTER_LABEL.OwnBids}</a
							>
						{/if}
						{#if !isShowingOwnBids() && !makerFilter}
							<button type="button" class="secondary-tab-active" disabled>{BID_BOOK_FILTER_LABEL.AllBids}</button>
						{:else}
							<a href={ownershipFilterHref(null)}>{BID_BOOK_FILTER_LABEL.AllBids}</a>
						{/if}
					</div>
				{/if}
			</div>
			<div class="panel-top-actions-row">
				<span class="panel-top-actions-label">scope:</span>
				<div class="secondary-tabs" aria-label="Bid scope filter">
					{#if bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token}
						<button type="button" class="secondary-tab-active" disabled>token</button>
					{:else}
						<a href={bidScopeHref(COLLECTION_BIDDING_BID_SCOPE_FILTER.Token)}>token</a>
					{/if}
					{#if bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits}
						<button type="button" class="secondary-tab-active" disabled>traits</button>
					{:else}
						<a href={bidScopeHref(COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits)}>traits</a>
					{/if}
					{#if bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Collection}
						<button type="button" class="secondary-tab-active" disabled>collection</button>
					{:else}
						<a href={bidScopeHref(COLLECTION_BIDDING_BID_SCOPE_FILTER.Collection)}>collection</a>
					{/if}
				</div>
			</div>
			{#if showBidBookFilters}
				<div class="panel-top-actions-row">
					<TraitFacetPanelControls
						hasActiveFilters={hasActiveTraitFilters}
						collapsed={$traitFacetPanelState.collapsed}
						onToggleCollapsed={traitFacetPanel.toggle}
						filterModes={showBidBookTraitJoinControls ? biddingTraitFilterModes : []}
						selectedFilterMode={showBidBookTraitJoinControls ? traitJoinMode : null}
						onFilterModeChange={showBidBookTraitJoinControls ? onTraitJoinModeChange : null}
						onReset={onResetTraits}
						selectedTraits={activeTraits}
						selectedRanges={activeTraitRanges}
						onSelectedFiltersChange={applyTraitFilters}
					/>
				</div>
			{/if}
			{#if !IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT && biddingSelectionControlPolicy.renderRow && !biddingSelectionControlPolicy.showCollectionAction}
				<div class="panel-top-actions-row">
					<BiddingSelectionControls
						summary={biddingSelectionSummary}
						showTraitAction={biddingSelectionControlPolicy.showTraitAction}
						showTokenAction={biddingSelectionControlPolicy.showTokenAction}
						showTierAction={biddingSelectionControlPolicy.showTierAction}
						tierActionActive={priceTierPanelOpen}
						tokenActionLabel={tokenActionLabel}
						traitActionDisabled={gridRefresh?.results}
						tokenActionDisabled={
							gridRefresh?.results || activeTokenOfferCardsPage.marketplaceBiddingSupportedTotalItems === 0
						}
						onToggleTiers={togglePriceTierPanel}
						showCompetitionPresetAction={bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits}
						competitionPresetsActive={competitionPresetsOpen}
						onToggleCompetitionPresets={() => {
							competitionPresetsOpen = !competitionPresetsOpen;
						}}
						onBidOnTraits={bidOnFilteredTraits}
						onBidOnTokens={bidOnFilteredTokenOffers}
						onClear={clearBiddingSelection}
					/>
				</div>
			{:else if !IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT && biddingSelectionControlPolicy.renderRow && biddingSelectionControlPolicy.showCollectionAction}
				<div class="panel-top-actions-row">
					<BiddingSelectionControls
						summary={biddingSelectionSummary}
						showTraitAction={biddingSelectionControlPolicy.showTraitAction}
						showTokenAction={biddingSelectionControlPolicy.showTokenAction}
						showCollectionAction={biddingSelectionControlPolicy.showCollectionAction}
						showTierAction={biddingSelectionControlPolicy.showTierAction}
						tierActionActive={priceTierPanelOpen}
						collectionActionDisabled={!topCollectionBid}
						onToggleTiers={togglePriceTierPanel}
						onBidOnTokens={bidOnFilteredTokenOffers}
						onBidOnCollection={placeCollectionBid}
						onClear={clearBiddingSelection}
					/>
				</div>
			{/if}
		{/if}
	{/snippet}

	{#if !IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT && collection}
		<BiddingCompetitionPresetPanel
			{chain}
			{collection}
			{facets}
			open={competitionPresetsOpen && bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits}
			reapplyEnabled={trustOpenSeaSignedZoneTraitOffers}
			onJobsChange={handleBiddingJobsChanged}
			onClose={() => {
				competitionPresetsOpen = false;
			}}
			onInventoryChange={(value) => {
				competitionInventory = value;
			}}
		/>
	{/if}
	{#if priceTierPanelOpen && collection && !IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT}
		<BiddingPriceTierPanel
			{chain}
			{collection}
			settings={activeBiddingSettings}
			tiers={activePriceTiers}
			onSettingsChange={handleBiddingSettingsChanged}
			onTiersChange={handlePriceTiersChanged}
			onJobsChange={handleBiddingJobsChanged}
			onClose={togglePriceTierPanel}
		/>
	{/if}

	{#if bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token || bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits}
		<div class="detail-layout" class:sidebar-collapsed={$traitFacetPanelState.collapsed}>
			<TraitFacetPanel
				{facets}
				selectedTraits={activeTraits}
				selectedRanges={activeTraitRanges}
				collapsed={$traitFacetPanelState.collapsed}
				onToggleTrait={onTraitToggleWithMode}
				onApplyTraitRange={onApplyTraitRange}
			/>

			<div class="token-panel bidding-panel-main" bind:this={biddingContentElement}>
				{#if bidScope === COLLECTION_BIDDING_BID_SCOPE_FILTER.Token}
					<section class="runtime-section bid-book-summary-panel">
							<div class="runtime-kv-grid bid-book-meta">
								<div>
									<span class="runtime-k">bid-book feed</span>
									<span class="runtime-v" title={bidBookFeedTitle(activeBidBook.state.source)}>
										{bidBookFeedLabel(activeBidBook.state.source,activeBidBook.state.snapshotStale)}
									</span>
								</div>
								<div>
									<span class="runtime-k">bidding bot</span>
									<span class="runtime-v">{activeBidBook.biddingBotStatus}</span>
								</div>
								{#if activeBidBook.biddingAuthorization}
									<div>
										<span class="runtime-k">{BIDDING_AUTHORIZATION_META_LABEL}</span>
										<span class="runtime-v"
											>{biddingAuthorizationLabel(activeBidBook.biddingAuthorization)}</span
										>
									</div>
								{/if}
								<div>
									<span class="runtime-k">tokens</span>
									<span class="runtime-v">{activeTokenOfferCardsPage.totalItems}</span>
								</div>
								<div>
									<span class="runtime-k">offers</span>
									<span class="runtime-v">{activeTokenOfferCardsPage.totalOffers}</span>
								</div>
								<div>
									<span class="runtime-k">next refresh</span>
									<span
										class="runtime-v mono bid-book-update-chip"
										title={bidBookNextUpdateTitle(bidBookNextUpdateAtMs)}
										use:bidBookUpdateFlash={{
											key: bidBookNextUpdateAtMs,
											mode: BID_BOOK_UPDATE_FLASH_MODE.Transient
										}}
									>
										{formatBidBookNextUpdate(bidBookNextUpdateAtMs, bidBookMetadataNowMs)}
									</span>
								</div>
							</div>
							{#if activeBidBook.state.lastError}
								<p class="runtime-error bid-book-error" role="alert">{activeBidBook.state.lastError}</p>
							{/if}
					</section>

					<section class="token-offers-panel">
						{@render ownStateFilterRow()}
							<CursorPaginationControls
								resultsSummary={tokenOffersResultsSummary()}
								resultsPending={gridRefresh?.results}
								readFailed={gridRefresh?.failed}
								totalItems={activeTokenOfferCardsPage.totalItems}
								rangeStart={tokenOffersRangeStart}
								rangeEnd={tokenOffersRangeEnd}
								totalPages={activeTokenOfferCardsPage.totalPages}
								visibleStartPage={tokenOfferMetrics.visibleStartPage}
								visibleEndPage={tokenOfferMetrics.visibleEndPage}
								remainingItems={tokenOfferMetrics.remainingItems}
								pagesLoaded={tokenOffersPagesLoaded}
								hasPreviousPage={tokenOfferMetrics.hasPreviousPage}
								previousHref={loadPreviousTokenOffersHref()}
								previousBusy={tokenOffersPagingPending}
								onPrevious={onLoadPreviousTokenOffers}
								hasNextPage={tokenOfferMetrics.hasNextPage}
								nextHref={loadNextTokenOffersHref()}
								nextBusy={tokenOffersPagingPending}
								onNext={onLoadNextTokenOffers}
								endLabel="end of token offers"
								footerClass="token-offers-footer"
							>
								{#if visibleTokenOfferCards.length === 0}
									<p class="muted bid-book-empty">no token offers</p>
								{:else}
									<div class="token-grid-wrap">
										<div class="token-grid">
											{#each visibleTokenOfferCards as token (`${basePath}/${token.tokenId}`)}
												<TokenCardTile
													observeImage={gridMedia?.observe}
													mediaPending={gridRefresh?.media}
													{chain}
													{collection}
													token={token}
													href={tokenOfferCardHref(token.tokenId)}
													selectedMediaMode={media.selectedMode}
													availableMediaModes={media.availableModes}
													mediaPreference={media.preference}
													{tokenPreview}
													adjacentTokenResolver={resolveAdjacentOfferTokenId}
													resolveLinks={previewLinks}
													marketPrices={tokenOfferMarketPrices(token)}
													metaLabel={tokenOfferMetaLabel(token)}
													ownStatusBadges={tokenOfferOwnStatusBadges(token)}
													selection={{
														state: biddingTokenSelectionState(token, biddingSelectionStateKey),
														onToggle: toggleVisibleTokenSelection
													}}
												/>
											{/each}
										</div>
									</div>
								{/if}
							</CursorPaginationControls>
					</section>
				{:else}
					{@render bidBookPanel()}
				{/if}
			</div>
		</div>
	{:else}
		<div class="token-panel bidding-panel-main" bind:this={biddingContentElement}>
			{@render bidBookPanel()}
		</div>
	{/if}
	{#if !IS_PUBLIC_SINGLE_COLLECTION_DEPLOYMENT && collection}
		<BiddingAutomationPanel
			open={biddingAutomationPanelOpen}
			{chain}
			{collection}
			token={null}
			job={null}
			draft={selectedBiddingDraft}
			bidBook={activeBidBook}
			jobsChangeSignal={biddingJobsChangeSignal}
			biddingSettings={activeBiddingSettings}
			priceTiers={activePriceTiers}
			{competitionInventory}
			{trustOpenSeaSignedZoneTraitOffers}
			expandSignal={biddingPanelExpandSignal}
			onClose={closeBiddingAutomationPanel}
			onJobsChange={handleBiddingJobsChanged}
		/>
	{/if}
</CollectionPageLayout>
