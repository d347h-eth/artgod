<script lang="ts">
	import { useCollectionView } from '$lib/collection-view-context';
	import { selectedCollectionScope } from '$lib/collection-view';
	import { readTokenGridRefresh } from '$lib/token-grid-navigation';
	import type { BiddingCompetitionPresetInventory } from '$lib/bidding-competition-presets';
	import BiddingCompetitionPresetPanel from './BiddingCompetitionPresetPanel.svelte';
	import { goto } from '$app/navigation';
	import { untrack } from 'svelte';
	import { useCatalogBidding } from '$lib/catalog-bidding';
	import { useWorkspaceActive } from '$lib/session/browser-session-context';
	import {
		DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
		DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
		type BiddingBidBookLiveRefreshConfig
	} from '@artgod/shared/config/bidding';
	import {
		getDefaultBlockExplorerConfig,
		type BlockExplorerConfig
	} from '@artgod/shared/config/block-explorer';
	import { TOKEN_BROWSER_STATUS, TRADING_JOB_STATUS } from '@artgod/shared/types';
	import type {
		ApiChain,
		ApiBiddingCollectionSettings,
		ApiBiddingJob,
		ApiBiddingPriceTier,
		ApiCollection,
		ApiCollectionMediaState,
		ApiTokenCard,
		ApiTokenAttribute,
		ApiTraitRangeFilter,
		ApiTokensPage,
		ApiTraitFacet
	} from '$lib/api-types';
	import {
		BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE,
		buildBiddingAutomationDraftFromSelection,
		canDraftTraitJobFromSnapshot,
		type BiddingAutomationTokenFilterSnapshot
	} from '$lib/bidding-automation';
	import {
		buildFilteredTraitBiddingSelectionInput,
		buildFilteredTokenBatchBiddingSelectionInput,
		biddingAutomationSelectionStateKey,
		biddingAutomationTokenSelectionState,
		createBiddingAutomationController,
		describeBiddingAutomationSelection,
		isCleanFilteredTokenBatchSelection,
		type ToggleBiddingTokenInput
	} from '$lib/bidding-automation-controller';
	import { resolveBiddingTokenActionLabel } from '$lib/bidding-selection-actions';
	import { resolveTokenBrowserBiddingSelectionControlPolicy } from '$lib/bidding-selection-control-policy';
	import { buildCollectionNavigation } from '$lib/collection-navigation';
	import BiddingAutomationPanel from '$lib/components/BiddingAutomationPanel.svelte';
	import BiddingPriceTierPanel from '$lib/components/BiddingPriceTierPanel.svelte';
	import BiddingSelectionControls from '$lib/components/BiddingSelectionControls.svelte';
	import CollectionJumpForm from '$lib/components/CollectionJumpForm.svelte';
	import CollectionPageLayout from '$lib/components/CollectionPageLayout.svelte';
	import KeyboardShortcutsHelp from '$lib/components/KeyboardShortcutsHelp.svelte';
	import { createKeyboardShortcutsHelpController } from '$lib/components/keyboard-shortcuts-help-controller';
	import {
		collectionBiddingNavigationVisibilityForDeployment,
		IS_PUBLIC_DEPLOYMENT,
		publicCollectionTokensPath
	} from '$lib/runtime/public-deployment';
	import {
		buildTokenBrowserBiddingFilterSnapshot,
		tokenBrowserBiddingFilterKey,
		visibleBiddableTokenIds
	} from '$lib/token-browser-bidding';
	import { createTokenBiddingPanelBidBookController } from '$lib/token-bidding-panel-bid-book-controller';
	import TraitFacetPanelControls from '$lib/components/TraitFacetPanelControls.svelte';
	import TokenBrowserView from '$lib/components/TokenBrowserView.svelte';
	import { createTraitFacetPanelController } from '$lib/components/trait-facet-panel-controller';
	import { buildOwnerTokensHref } from '$lib/token-browser-query';

	const collectionViewPage = useCollectionView();

	let {
		chain,
		collection,
		tokens,
		facets,
		selectedTraits,
		selectedTraitRanges,
		media,
		collectionBasePath,
		browserBasePath,
		owner,
		requestCursor,
		displayMode,
		biddingAvailable = true,
		biddingSettings,
		priceTiers = [],
		trustOpenSeaSignedZoneTraitOffers =
			DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
		bidBookLiveRefreshConfig = DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
		blockExplorer = getDefaultBlockExplorerConfig()
	}: {
		chain: ApiChain | null;
		collection: ApiCollection | null;
		tokens: ApiTokensPage;
		facets: ApiTraitFacet[];
		selectedTraits: ApiTokenAttribute[];
		selectedTraitRanges: ApiTraitRangeFilter[];
		media: ApiCollectionMediaState;
		collectionBasePath: string;
		holdersBasePath: string;
		browserBasePath: string;
		owner: string;
		requestCursor: string | null;
		displayMode: 'grid' | 'table';
		biddingAvailable?: boolean;
		biddingSettings: ApiBiddingCollectionSettings;
		priceTiers?: ApiBiddingPriceTier[];
		trustOpenSeaSignedZoneTraitOffers?: boolean;
		bidBookLiveRefreshConfig?: BiddingBidBookLiveRefreshConfig;
		blockExplorer?: BlockExplorerConfig;
	} = $props();

	const workspaceActive = useWorkspaceActive();
	const bidding = useCatalogBidding(() => biddingAvailable);
	const canManageBidding = $derived(bidding.canManage());
	const gridRefresh = $derived(readTokenGridRefresh(media));
	const activeTraits = $derived(gridRefresh?.traits ?? selectedTraits);
	const activeRanges = $derived(gridRefresh?.ranges ?? selectedTraitRanges);
	const traitFacetPanel = createTraitFacetPanelController();
	const traitFacetPanelState = traitFacetPanel.state;
	const keyboardShortcutsHelp = createKeyboardShortcutsHelpController();
	const biddingAutomation = createBiddingAutomationController(() =>
		selectedCollectionScope(collectionViewPage())
	);
	const biddingAutomationState = biddingAutomation.state;
	const tokenPanelBidBook = createTokenBiddingPanelBidBookController();
	const tokenPanelBidBookState = tokenPanelBidBook.state;

	let changedBiddingJobs = $state<ApiBiddingJob[]>([]);
	let activeBiddingSettings = $state<ApiBiddingCollectionSettings>(biddingSettings);
	let activePriceTiers = $state<ApiBiddingPriceTier[]>(priceTiers);
	let priceTierPanelOpen = $state(false);
	let competitionInventory = $state<BiddingCompetitionPresetInventory | null>(null);
	let visibleBiddableBrowserTokenIds = $state<string[]>(visibleBiddableTokenIds(tokens));
	let lastBiddingFilterKey = $state('');
	let biddingPanelExpandSignal = $state(0);
	const currentBiddingSelection = $derived($biddingAutomationState.selection);
	const selectedBiddingDraft = $derived(
		currentBiddingSelection ? buildBiddingAutomationDraftFromSelection(currentBiddingSelection) : null
	);
	const biddingAutomationPanelOpen = $derived(selectedBiddingDraft !== null);
	const biddingSelectionStateKey = $derived(
		biddingAutomationSelectionStateKey(currentBiddingSelection)
	);
	const biddingSelectionSummary = $derived(
		describeBiddingAutomationSelection(currentBiddingSelection)
	);
	const biddingFilterKey = $derived(activeBiddingFilterKey());
	const canBidOnTraits = $derived(canDraftTraitJobFromSnapshot(currentBiddingFilterSnapshot()));
	const canRefineTokenSelectionToVisiblePage = $derived(tokens.totalPages > 1);
	const tokenActionLabel = $derived(
		resolveBiddingTokenActionLabel({
			allFilteredSelectionActive: isAllFilteredTokenSelectionActive(),
			canRefineTokenSelectionToVisiblePage
		})
	);
	const biddingSelectionControlPolicy = $derived(
		resolveTokenBrowserBiddingSelectionControlPolicy({
			publicDeployment: IS_PUBLIC_DEPLOYMENT,
			canBidOnTraits
		})
	);

	$effect(() => {
		activeBiddingSettings = biddingSettings;
	});

	$effect(() => {
		activePriceTiers = priceTiers;
	});

	$effect(() => {
		visibleBiddableBrowserTokenIds = visibleBiddableTokenIds(tokens);
	});

	$effect(() => {
		if (!workspaceActive() || !canManageBidding) return;
		const refresh = untrack(() => tokenPanelBidBook.start(panelBidBookContext, () => bidBookLiveRefreshConfig));
		return () => refresh.stop();
	});

	$effect(() => {
		tokenPanelBidBook.sync(panelBidBookContext());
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
		biddingAutomation.clearSelection();
	});

	function collectionsHref(): string {
		if (IS_PUBLIC_DEPLOYMENT) return publicCollectionTokensPath();
		if (!chain) return '/';
		return `/${chain.slug}`;
	}

	function collectionNavigation() {
		return buildCollectionNavigation({
			catalogScope: selectedCollectionScope(collectionViewPage()),
			basePath: collectionBasePath,
			mediaMode: media.selectedMode,
			mediaPreference: media.preference,
			selectedTraits: activeTraits,
			selectedTraitRanges: activeRanges,
			token: {
				limit: tokens.limit,
				displayMode
			},
			activity: {
				limit: tokens.limit,
				kind: 'sales'
			},
			activityEventFeeds: collection?.activityEventFeeds ?? [],
			collectionExtensions: collection?.extensions ?? [],
			bidding: {
				showOffers: bidding.canRead() && collectionBiddingNavigationVisibilityForDeployment().showOffers
			}
		});
	}

	async function onResetTraits(): Promise<void> {
		await applyTraitFilters([], []);
	}

	async function applyTraitFilters(
		nextTraits: ApiTokenAttribute[],
		nextRanges: ApiTraitRangeFilter[]
	): Promise<void> {
		await goto(
			buildOwnerTokensHref({
				catalogScope: selectedCollectionScope(collectionViewPage()),
				basePath: browserBasePath,
				limit: tokens.limit,
				displayMode,
				selectedTraits: nextTraits,
				selectedTraitRanges: nextRanges,
				mediaMode: media.selectedMode,
				mediaPreference: media.preference
			}),
			{
				invalidateAll: true,
				reset: false
			}
		);
	}

	function bidOnFilteredTraits(): void {
		if (!canBidOnTraits) return;
		biddingAutomation.selectFilteredTokens(
			buildFilteredTraitBiddingSelectionInput({
				tokenCount: tokens.totalItems,
				filter: currentBiddingFilterSnapshot()
			})
		);
		expandBiddingAutomationPanel();
	}

	function bidOnFilteredTokens(nextVisibleTokenIds: string[]): void {
		if (isAllFilteredTokenSelectionActive()) {
			if (canRefineTokenSelectionToVisiblePage) {
				biddingAutomation.selectExplicitTokens(nextVisibleTokenIds);
			}
			expandBiddingAutomationPanel();
			return;
		}
		biddingAutomation.selectFilteredTokens(
			buildFilteredTokenBatchBiddingSelectionInput({
				tokenCount: tokens.marketplaceBiddingSupportedTotalItems,
				filter: currentBiddingFilterSnapshot()
			})
		);
		expandBiddingAutomationPanel();
	}

	function toggleVisibleTokenSelection(request: ToggleBiddingTokenInput): void {
		biddingAutomation.toggleToken(request);
	}

	function biddingTokenSelectionState(token: ApiTokenCard, stateKey: string) {
		return biddingAutomationTokenSelectionState(currentBiddingSelection, token.tokenId, stateKey, {
			marketplaceBiddingSupported: token.marketplaceBiddingSupported
		});
	}

	function isAllFilteredTokenSelectionActive(): boolean {
		return isCleanFilteredTokenBatchSelection(currentBiddingSelection);
	}

	function currentBiddingFilterSnapshot(): BiddingAutomationTokenFilterSnapshot {
		return buildTokenBrowserBiddingFilterSnapshot({
			collectionView: collectionViewPage(),
			source: BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE.TokenBrowser,
			selectedTraits,
			facets,
			selectedTraitRanges,
			tokenStatus: TOKEN_BROWSER_STATUS.ListedThenUnlisted,
			ownerAddress: owner,
			makerAddress: null
		});
	}

	function activeBiddingFilterKey(): string {
		return tokenBrowserBiddingFilterKey({
			tokenStatus: TOKEN_BROWSER_STATUS.ListedThenUnlisted,
			ownerAddress: owner,
			selectedTraits,
			selectedTraitRanges
		});
	}

	function clearBiddingSelection(): void {
		biddingAutomation.clearSelection();
	}

	function handleVisibleBiddableTokenIdsChange(tokenIds: string[]): void {
		visibleBiddableBrowserTokenIds = tokenIds;
	}

	function togglePriceTierPanel(): void {
		priceTierPanelOpen = !priceTierPanelOpen;
	}

	function handleBiddingSettingsChanged(nextSettings: ApiBiddingCollectionSettings): void {
		activeBiddingSettings = nextSettings;
	}

	function handlePriceTiersChanged(nextTiers: ApiBiddingPriceTier[]): void {
		activePriceTiers = nextTiers;
	}

	function expandBiddingAutomationPanel(): void {
		biddingPanelExpandSignal += 1;
	}

	function closeBiddingAutomationPanel(): void {
		biddingAutomation.clearSelection();
	}

	function handleBiddingJobsChanged(jobs: ApiBiddingJob[]): void {
		changedBiddingJobs = jobs.filter((job) => job.status !== TRADING_JOB_STATUS.Archived);
		void tokenPanelBidBook.refreshNow(panelBidBookContext());
	}

	function panelBidBookContext() {
		return {
			catalogScope: selectedCollectionScope(collectionViewPage()),
			fetchFn: fetch,
			chain,
			collection,
			draft: selectedBiddingDraft,
			open: workspaceActive() && canManageBidding && biddingAutomationPanelOpen
		};
	}
</script>

<CollectionPageLayout
	navigation={collectionNavigation()}
	activeSection={null}
	collectionAvailable={collection !== null}
	showCustomization={!IS_PUBLIC_DEPLOYMENT}
>
	{#snippet breadcrumbs()}
		{#if collection}
			{#if IS_PUBLIC_DEPLOYMENT}
				<a href={collectionNavigation().hrefs.asks}>{collection.slug}</a>
				<span class="breadcrumbs-separator">/</span>
				<a href={collectionNavigation().hrefs.holders}>holders</a>
				<span class="breadcrumbs-separator">/</span>
				<span class="breadcrumbs-current">{owner}</span>
			{:else}
				<a href={collectionsHref()}>collections</a>
				<span class="breadcrumbs-separator">/</span>
				<a href={collectionNavigation().hrefs.asks}>{collection.slug}</a>
				<span class="breadcrumbs-separator">/</span>
				<a href={collectionNavigation().hrefs.holders}>holders</a>
				<span class="breadcrumbs-separator">/</span>
				<span class="breadcrumbs-current">{owner}</span>
			{/if}
		{/if}
	{/snippet}
	{#snippet headerActions()}
		{#if collection}
			<CollectionJumpForm
				chainRef={chain?.slug ?? ''}
					basePath={collectionBasePath}
					mediaMode={media.selectedMode}
					mediaPreference={media.preference}
			/>
		{/if}
		<KeyboardShortcutsHelp {keyboardShortcutsHelp} {blockExplorer} />
	{/snippet}
	{#snippet topActions()}
	{#if collection}
		<div class="panel-top-actions-row">
			<p class="muted">tokens currently held by <span class="mono">{owner}</span></p>
		</div>
		<div class="panel-top-actions-row">
			<TraitFacetPanelControls
				hasActiveFilters={activeTraits.length > 0 || activeRanges.length > 0}
				collapsed={$traitFacetPanelState.collapsed}
				onToggleCollapsed={traitFacetPanel.toggle}
				onReset={onResetTraits}
				selectedTraits={activeTraits}
				selectedRanges={activeRanges}
				onSelectedFiltersChange={applyTraitFilters}
			/>
		</div>
		{#if canManageBidding && biddingSelectionControlPolicy.renderRow}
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
						gridRefresh?.results || tokens.marketplaceBiddingSupportedTotalItems === 0
					}
					onToggleTiers={togglePriceTierPanel}
					onBidOnTraits={bidOnFilteredTraits}
					onBidOnTokens={() => bidOnFilteredTokens(visibleBiddableBrowserTokenIds)}
					onClear={clearBiddingSelection}
				/>
			</div>
		{/if}
	{/if}
	{/snippet}

	{#if canManageBidding && collection}
		<BiddingCompetitionPresetPanel
			{chain}
			{collection}
			{facets}
			open={false}
			onInventoryChange={(value) => {
				competitionInventory = value;
			}}
		/>
	{/if}
	{#if canManageBidding && priceTierPanelOpen && collection}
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

	<TokenBrowserView
		chain={chain}
		collection={collection}
		tokens={tokens}
		facets={facets}
		selectedTraits={selectedTraits}
		selectedTraitRanges={selectedTraitRanges}
		{media}
		collectionBasePath={collectionBasePath}
		browserBasePath={browserBasePath}
		requestCursor={requestCursor}
		{gridRefresh}
		onSelectedFiltersChange={applyTraitFilters}
		{traitFacetPanel}
		{keyboardShortcutsHelp}
		collectionNavigation={collectionNavigation()}
		tokenStatus={TOKEN_BROWSER_STATUS.ListedThenUnlisted}
		displayMode={displayMode}
		selection={canManageBidding
			? {
					stateKey: biddingSelectionStateKey,
					state: biddingTokenSelectionState,
					onToggle: toggleVisibleTokenSelection
				}
			: null}
		onVisibleBiddableTokenIdsChange={handleVisibleBiddableTokenIdsChange}
		onToggleTiers={canManageBidding ? togglePriceTierPanel : null}
	/>
	{#if canManageBidding && collection}
		<BiddingAutomationPanel
			open={biddingAutomationPanelOpen}
			{chain}
			{collection}
			token={null}
			job={changedBiddingJobs.length === 1 ? changedBiddingJobs[0] : null}
			draft={selectedBiddingDraft}
			bidBook={$tokenPanelBidBookState.bidBook}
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
