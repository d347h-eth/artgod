<script lang="ts">
	import { untrack } from 'svelte';
	import { isConfirmationActionTarget } from '$lib/action-confirmation';
	import type { TradingCompetitionPresetVersion } from '@artgod/shared/types';
	import type { BiddingCompetitionPresetInventory } from '$lib/bidding-competition-presets';
	import {
		competitionPresetMatchesTarget,
		competitionTraitsLabel
	} from '@artgod/shared/trading/trait-competition';
	import { DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS } from '@artgod/shared/config/bidding';
	import {
		TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE,
		TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND,
		TRADING_BIDDING_TIER_SELECTION_MODE,
		TRADING_JOB_STATUS,
		TRADING_JOB_TARGET_KIND
	} from '@artgod/shared/types';
	import type {
		ApiBiddingBidBook,
		ApiBiddingCollectionSettings,
		ApiBiddingJob,
		ApiBiddingPriceTier,
		ApiChain,
		ApiCollection,
		ApiTokenDetail
	} from '$lib/api-types';
	import {
		archiveBiddingAutomationJob,
		applyBiddingSelectionJobAction,
		filterBiddingSelectionJobsForAction,
		hasSubmittableBiddingTarget,
		lookupBiddingAutomationDraftTargetJob,
		lookupBiddingSelectionJobs,
		resolveBiddingAutomationDraftTargetLookupKey,
		resolveBiddingSaveMessage,
		resolveBiddingSelectionJobsLookupKey,
		saveBiddingAutomationDraftJobs,
		type BiddingAutomationPricingRequest,
		type EditableBiddingJobStatus,
		type LookupBiddingSelectionJobsResult
	} from '$lib/bidding-automation-panel-actions';
	import {
		hasBiddingAutomationPanelDraftChanges,
		resolveBiddingAutomationPanelJob,
		resolveInitialBiddingAutomationCeilingEth,
		resolveInitialBiddingAutomationDeltaEth,
		resolveInitialBiddingAutomationFloorEth,
		resolveInitialBiddingAutomationPriceTierId,
		resolveInitialBiddingAutomationPricingMode,
		resolveInitialBiddingAutomationStatus,
		resolveBiddingAutomationPanelDraftIdentityKey,
		resolveBiddingAutomationPanelRuntimeKey,
		resolveBiddingAutomationPanelTargetLookupRequestKey,
		resolveLoadedBiddingAutomationPanelKey,
		shouldPreserveBiddingAutomationPanelDraftOnLoadChange,
		shouldSyncBiddingAutomationPanelRuntime
	} from '$lib/bidding-automation-panel-state';
	import { defaultBiddingCollectionSettings } from '$lib/bidding-collection-settings';
	import {
		reconcileBiddingDeltaEth,
		resolveDefaultBiddingDeltaEth,
		validateBiddingDeltaInput
	} from '$lib/bidding-delta-input';
	import { biddingAuthorizationRecoveryMessage } from '$lib/bidding-authorization';
	import { ownBiddingJobStateBadges } from '$lib/bidding-bid-book-own-status';
	import {
		buildBiddingPanelNotices,
		resolveOnchainCancelWindowNotice
	} from '$lib/bidding-panel-notices';
	import {
		BIDDING_AUTOMATION_DRAFT_TARGET_TYPE,
		BIDDING_AUTOMATION_PRICING_MODE,
		BIDDING_AUTOMATION_PRICING_MODE_LABEL,
		BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE,
		biddingAutomationDraftTokenId,
		isBiddingAutomationBatchTokenDraft,
		isBiddingAutomationDraftSubmittable,
		type BiddingAutomationDraft,
		type BiddingAutomationPricingMode
	} from '$lib/bidding-automation';
	import {
		BIDDING_TRAIT_OFFER_TRUST_REQUIRED_MESSAGE,
		isBiddingAutomationTraitTarget
	} from '$lib/bidding-trait-offer-policy';
	import {
		BIDDING_SELECTION_ACTION_LABEL,
		BIDDING_SELECTION_JOB_ACTION,
		type BiddingSelectionJobAction
	} from '$lib/bidding-selection-actions';
	import { isKeyboardTextEntryTarget } from '$lib/components/keyboard-targets';
	import PlaceBidIcon from '$lib/components/PlaceBidIcon.svelte';
	import BiddingPolicyStatus from '$lib/components/BiddingPolicyStatus.svelte';
	import { IS_INSTALLED_USERLAND_TARGET } from '$lib/runtime/frontend-target';
	import { TEST_IDS } from '$lib/test-ids';

	const BIDDING_PANEL_SELECTION_ACTION_PREFIX = 'selection-job';

	type PanelSelectionBiddingAction =
		`${typeof BIDDING_PANEL_SELECTION_ACTION_PREFIX}:${BiddingSelectionJobAction}`;
	type ConfirmableBiddingAction =
		| 'create'
		| 'modify'
		| 'activate'
		| 'pause'
		| 'archive'
		| PanelSelectionBiddingAction;

	let {
		open,
		chain,
		collection,
		token,
		job,
		draft = null,
		bidBook = null,
		jobsChangeSignal = 0,
		biddingSettings = defaultBiddingCollectionSettings(),
		priceTiers = [],
		competitionInventory = null,
		trustOpenSeaSignedZoneTraitOffers = DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
		expandSignal = 0,
		showCollapsedLauncher = true,
		onClose = null,
		onJobChange = null,
		onJobsChange = null
	}: {
		open: boolean;
		chain: ApiChain | null;
		collection: ApiCollection | null;
		token: ApiTokenDetail | null;
		job: ApiBiddingJob | null;
		draft?: BiddingAutomationDraft | null;
		bidBook?: ApiBiddingBidBook | null;
		jobsChangeSignal?: number;
		biddingSettings?: ApiBiddingCollectionSettings;
		priceTiers?: ApiBiddingPriceTier[];
		competitionInventory?: BiddingCompetitionPresetInventory | null;
		trustOpenSeaSignedZoneTraitOffers?: boolean;
		expandSignal?: number;
		showCollapsedLauncher?: boolean;
		onClose?: (() => void) | null;
		onJobChange?: ((job: ApiBiddingJob | null) => void) | null;
		onJobsChange?: ((jobs: ApiBiddingJob[]) => void) | null;
	} = $props();

	const initialPanelJob = resolveBiddingAutomationPanelJob({ job, draft, lookedUpJob: null });
	let currentJob = $state<ApiBiddingJob | null>(initialPanelJob);
	let selectedCompetitionVersionId = $state<string | null>(
		initialPanelJob?.config.competitionPreset?.versionId ?? null
	);
	let loadedJobKey = $state(
		resolveLoadedBiddingAutomationPanelKey({ job, draft, lookedUpJob: null })
	);
	let loadedJobRuntimeKey = $state(resolveBiddingAutomationPanelRuntimeKey(initialPanelJob));
	// A late receipt for a previous selection must never replace the active form.
	let mutationGeneration = 0;
	function panelTargetKey(): string {
		return JSON.stringify([
			chain?.publicChainId,
			collection?.collectionId,
			token?.tokenId,
			resolveBiddingAutomationPanelDraftIdentityKey(draft)
		]);
	}
	let loadedDraftKey = $state(untrack(panelTargetKey));
	let pricingMode = $state<BiddingAutomationPricingMode>(
		resolveInitialBiddingAutomationPricingMode({ job: initialPanelJob, draft })
	);
	let selectedPriceTierId = $state(
		resolveInitialBiddingAutomationPriceTierId({ job: initialPanelJob, draft })
	);
	let status = $state<EditableBiddingJobStatus>(
		resolveInitialBiddingAutomationStatus(initialPanelJob)
	);
	let floorEth = $state(resolveInitialBiddingAutomationFloorEth({ job: initialPanelJob, draft }));
	let ceilingEth = $state(resolveInitialBiddingAutomationCeilingEth({ job: initialPanelJob, draft }));
	let deltaEth = $state(
		resolveInitialBiddingAutomationDeltaEth({
			job: initialPanelJob,
			draft,
			defaultDeltaEth: biddingSettings.defaultDeltaEth
		})
	);
	let deltaInputTouched = $state(untrack(() => hasConfiguredDelta(initialPanelJob, draft)));
	let saving = $state(false);
	let archiving = $state(false);
	let saveMessage = $state<string | null>(null);
	let saveError = $state<string | null>(null);
	let panelCollapsed = $state(false);
	let lastExpandSignal = $state(expandSignal);
	let armedAction = $state<ConfirmableBiddingAction | null>(null);
	let targetLookupKey = $state('');
	let targetLookupRequestKey = $state('');
	let targetLookupJob = $state<ApiBiddingJob | null>(null);
	let selectionLookupKey = $state('');
	let selectionLookupRequestKey = $state('');
	let selectionLookupResult = $state<LookupBiddingSelectionJobsResult | null>(null);
	let selectionLookupBusy = $state(false);
	let selectionJobActionBusy = $state<BiddingSelectionJobAction | null>(null);
	let draftInputTouched = $state(false);
	let competitionInputTouched = $state(false);
	let noticeNowMs = $state(Date.now());

	const hasExistingJob = $derived(currentJob !== null);
	const targetTokenId = $derived(biddingAutomationDraftTokenId(draft) ?? token?.tokenId ?? null);
	const selectedTokenUnsupported = $derived(!draft && token?.marketplaceBiddingSupported === false);
	const selectedDraftUnsupported = $derived(
		selectedTokenUnsupported || !isBiddingAutomationDraftSubmittable(draft)
	);
	const selectedDraftUnsupportedMessage = $derived(resolveSelectedDraftUnsupportedMessage());
	const traitOfferTrustRequired = $derived(
		!trustOpenSeaSignedZoneTraitOffers && isBiddingAutomationTraitTarget({ draft, job: currentJob })
	);
	const bidStateBadges = $derived(ownBiddingJobStateBadges(currentJob, bidBook, noticeNowMs));
	const authorizationRecoveryMessage = $derived(
		currentJob?.status === TRADING_JOB_STATUS.Enabled && collection
			? biddingAuthorizationRecoveryMessage(bidBook?.biddingAuthorization ?? null, collection.slug)
			: null
	);
	const selectedPriceTier = $derived(resolveSelectedPriceTier());
	const displayedFloorEth = $derived(
		pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier
			? (selectedPriceTier?.resolvedFloorEth ?? currentJob?.config.floorEth ?? '')
			: floorEth
	);
	const displayedCeilingEth = $derived(
		pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier
			? (selectedPriceTier?.resolvedCeilingEth ?? currentJob?.config.ceilingEth ?? '')
			: ceilingEth
	);
	const displayedDeltaEth = $derived(
		pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier
			? (selectedPriceTier?.deltaEth ?? currentJob?.config.deltaEth ?? '')
			: deltaEth
	);
	const deltaValidation = $derived(
		validateBiddingDeltaInput({
			floorEth: displayedFloorEth,
			ceilingEth: displayedCeilingEth,
			deltaEth: displayedDeltaEth
		})
	);
	const pricingAvailable = $derived(
		pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Manual ||
			(!!selectedPriceTier && !!displayedFloorEth && !!displayedCeilingEth && !!displayedDeltaEth)
	);
	const priceInputsComplete = $derived(
		displayedFloorEth.trim().length > 0 &&
			displayedCeilingEth.trim().length > 0 &&
			displayedDeltaEth.trim().length > 0
	);
	const isOrdinaryTraitJob = $derived(
		draft?.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TraitJob ||
			(!draft &&
				currentJob?.target.type === TRADING_JOB_TARGET_KIND.Collection &&
				currentJob.target.targetTraits.length > 0)
	);
	const competitionPresets = $derived(competitionInventory?.presets ?? []);
	const competitionOptions = $derived.by(() => {
		const traits =
			draft?.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TraitJob
				? draft.target.traits.map((t) => ({ type: t.key, value: t.value }))
				: currentJob?.target.type === TRADING_JOB_TARGET_KIND.Collection
					? currentJob.target.targetTraits
					: [];
		const options: TradingCompetitionPresetVersion[] = competitionPresets.filter((p) =>
			competitionPresetMatchesTarget(p, traits)
		);
		const saved = currentJob?.config.competitionPreset;
		if (saved && !options.some((p) => p.versionId === saved.versionId)) options.unshift(saved);
		return options;
	});
	const competitionChanged = $derived(
		isOrdinaryTraitJob &&
			competitionInputTouched &&
			selectedCompetitionVersionId !== (currentJob?.config.competitionPreset?.versionId ?? null)
	);
	const hasDraftChanges = $derived(
		competitionChanged ||
			hasBiddingAutomationPanelDraftChanges({
				currentJob,
				status,
				pricingMode,
				selectedPriceTierId,
				displayedFloorEth,
				displayedCeilingEth,
				displayedDeltaEth,
				floorEth,
				ceilingEth,
				deltaEth
			})
	);
	const canSubmitDraft = $derived(
		!!chain &&
			!!collection &&
			!selectedDraftUnsupported &&
			!traitOfferTrustRequired &&
			hasSubmittableBiddingTarget({ draft, targetTokenId }) &&
			pricingAvailable &&
			priceInputsComplete &&
			deltaValidation.isValid
	);
	const isEnabledJob = $derived(currentJob?.status === TRADING_JOB_STATUS.Enabled);
	const isPausedJob = $derived(currentJob?.status === TRADING_JOB_STATUS.Paused);
	const isBatchTokenDraft = $derived(isBiddingAutomationBatchTokenDraft(draft));
	const panelMutationBusy = $derived(saving || archiving || selectionJobActionBusy !== null);
	const pricingInputsDisabled = $derived(
		panelMutationBusy || selectedDraftUnsupported || traitOfferTrustRequired
	);
	const canResetDraft = $derived(!traitOfferTrustRequired && !panelMutationBusy && hasDraftChanges);
	const canApplyBatchJobs = $derived(isBatchTokenDraft && !panelMutationBusy && canSubmitDraft);
	const canCreateJob = $derived(
		!hasExistingJob && !isBatchTokenDraft && !panelMutationBusy && canSubmitDraft
	);
	const canModifyJob = $derived(
		hasExistingJob && !panelMutationBusy && hasDraftChanges && canSubmitDraft
	);
	const canPauseJob = $derived(
		isEnabledJob &&
			!panelMutationBusy &&
			(traitOfferTrustRequired ? !!chain && !!collection && !!currentJob : canSubmitDraft)
	);
	const canActivateJob = $derived(isPausedJob && !panelMutationBusy && canSubmitDraft);
	const canArchiveJob = $derived(
		!!currentJob && (isEnabledJob || isPausedJob) && !panelMutationBusy && !!chain && !!collection
	);
	const showActivateSelectionJobs = $derived(
		hasSelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Activate)
	);
	const showPauseSelectionJobs = $derived(hasSelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Pause));
	const showArchiveSelectionJobs = $derived(
		hasSelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Archive)
	);
	const canActivateSelectionJobs = $derived(
		canApplySelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Activate)
	);
	const canPauseSelectionJobs = $derived(
		canApplySelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Pause)
	);
	const canArchiveSelectionJobs = $derived(
		canApplySelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Archive)
	);
	const showSelectionJobActions = $derived(
		showActivateSelectionJobs || showPauseSelectionJobs || showArchiveSelectionJobs
	);
	const currentJobCancelingOffers = $derived.by(() => {
		if (!currentJob || !bidBook) {
			return [];
		}
		const activeJobId = currentJob.jobId;
		return bidBook.bids.flatMap((bid) =>
			bid.materialization.kind ===
				TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.OwnJobIntent &&
			bid.materialization.jobId === activeJobId &&
			bid.materialization.phase === TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Canceling
				? [
						{
							orderId: bid.orderId,
							placedAt: bid.placedAt,
							nextRetryAt: bid.materialization.cancellation?.nextRetryAt ?? null
						}
					]
				: []
		);
	});
	const onchainCancelWindowNotice = $derived(
		resolveOnchainCancelWindowNotice({
			isBatchTokenDraft,
			currentJob,
			canCancelCurrentJob: canPauseJob || canArchiveJob,
			relatedCancelingOffers: currentJobCancelingOffers,
			selectionJobs: selectionLookupResult?.jobs ?? [],
			canCancelSelectionJobs: showPauseSelectionJobs || showArchiveSelectionJobs,
			nowMs: noticeNowMs
		})
	);
	const panelNotices = $derived(
		buildBiddingPanelNotices({
			authorizationRecoveryMessage,
			runtimeLastError: currentJob?.runtime?.lastError ?? null,
			policyDeferral: currentJob?.runtime?.policyDeferral ?? null,
			traitOfferTrustRequired,
			traitOfferTrustRequiredMessage: BIDDING_TRAIT_OFFER_TRUST_REQUIRED_MESSAGE,
			selectedDraftUnsupported,
			selectedDraftUnsupportedMessage,
			onchainCancelNoticeMessage: onchainCancelWindowNotice.message,
			nowMs: noticeNowMs
		})
	);

	const cancelingRetryAtMs = $derived.by(() => {
		let earliest: number | null = null;
		for (const offer of currentJobCancelingOffers) {
			if (!offer.nextRetryAt) {
				continue;
			}
			const retryMs = Date.parse(offer.nextRetryAt);
			if (Number.isFinite(retryMs) && (earliest === null || retryMs < earliest)) {
				earliest = retryMs;
			}
		}
		return earliest;
	});

	$effect(() => {
		const deferralUntilMs = currentJob?.runtime?.policyDeferral?.until
			? Date.parse(currentJob.runtime.policyDeferral.until)
			: Number.NaN;
		const candidates = [
			onchainCancelWindowNotice.expiresAtMs,
			deferralUntilMs,
			cancelingRetryAtMs
		].filter(
			(ts): ts is number => typeof ts === 'number' && Number.isFinite(ts) && ts > noticeNowMs
		);
		if (candidates.length === 0) {
			return;
		}
		const nextExpiryMs = Math.min(...candidates);
		const remainingMs = nextExpiryMs - Date.now();
		// Tick at 1s while the 5-minute onchain-cancel countdown or sub-minute cancel retry is active.
		const tickCapMs =
			onchainCancelWindowNotice.expiresAtMs !== null ||
			(cancelingRetryAtMs !== null && cancelingRetryAtMs - Date.now() <= 60_000)
				? 1_000
				: 30_000;
		const delayMs = Math.max(250, Math.min(remainingMs + 50, tickCapMs));
		const timer = setTimeout(() => {
			noticeNowMs = Date.now();
		}, delayMs);
		return () => clearTimeout(timer);
	});

	$effect(() => {
		const nextLoadedJobKey = resolveLoadedBiddingAutomationPanelKey({
			job,
			draft,
			lookedUpJob: targetLookupJob
		});
		const nextLoadedDraftKey = panelTargetKey();
		const sameDraftTarget = nextLoadedDraftKey === loadedDraftKey;
		if (!sameDraftTarget) {
			mutationGeneration++;
			selectionJobActionBusy = null;
		}
		const nextJob = resolveBiddingAutomationPanelJob({
			job,
			draft,
			lookedUpJob: targetLookupJob
		});
		const nextRuntimeKey = resolveBiddingAutomationPanelRuntimeKey(nextJob);
		if (sameDraftTarget && nextLoadedJobKey === loadedJobKey) {
			// Background live-refresh updates job.runtime without changing declaration revision;
			// sync currentJob so notices and runtime badges stay live while preserving form inputs.
			if (
				nextRuntimeKey !== loadedJobRuntimeKey &&
				shouldSyncBiddingAutomationPanelRuntime({ currentJob, nextJob })
			) {
				loadedJobRuntimeKey = nextRuntimeKey;
				currentJob = nextJob;
				noticeNowMs = Date.now();
			}
			return;
		}

		loadedJobKey = nextLoadedJobKey;
		loadedJobRuntimeKey = nextRuntimeKey;
		loadedDraftKey = nextLoadedDraftKey;
		if (
			sameDraftTarget &&
			shouldPreserveBiddingAutomationPanelDraftOnLoadChange({
				draftInputTouched,
				saving,
				archiving: archiving || selectionJobActionBusy !== null
			})
		) {
			currentJob = nextJob;
			noticeNowMs = Date.now();
			// A pricing edit does not prevent the lookup from hydrating untouched extras.
			if (!competitionInputTouched) {
				selectedCompetitionVersionId = nextJob?.config.competitionPreset?.versionId ?? null;
			}
			return;
		}

		// The parent echoes the revision we just saved. Preserve its confirmation
		// until a different job, revision or draft replaces it.
		const sameSavedRevision =
			sameDraftTarget &&
			nextJob !== null &&
			nextJob.jobId === currentJob?.jobId &&
			nextJob.revision === currentJob.revision;
		applyLoadedPanel(nextJob, draft);
		noticeNowMs = Date.now();
		saving = false;
		archiving = false;
		if (!sameSavedRevision) saveMessage = null;
		saveError = null;
		armedAction = null;
	});

	$effect(() => {
		void refreshTargetLookupJob();
	});

	$effect(() => {
		void refreshSelectionLookupJobs();
	});

	$effect(() => {
		if (expandSignal === lastExpandSignal) {
			return;
		}
		lastExpandSignal = expandSignal;
		if (open) {
			panelCollapsed = false;
		}
	});

	function resetDraft(): void {
		applyDraft(currentJob, draft);
		draftInputTouched = false;
		saveMessage = null;
		saveError = null;
		armedAction = null;
	}

	function hidePanel(): void {
		if (!showCollapsedLauncher) {
			onClose?.();
			return;
		}
		panelCollapsed = true;
	}

	function showPanel(): void {
		panelCollapsed = false;
	}

	function togglePanelCollapsed(): void {
		panelCollapsed = !panelCollapsed;
	}

	function onWindowPointerDown(event: PointerEvent): void {
		clearArmedActionUnlessTarget(event.target);
	}

	function onWindowFocusIn(event: FocusEvent): void {
		clearArmedActionUnlessTarget(event.target);
	}

	function clearArmedActionUnlessTarget(target: EventTarget | null): void {
		if (!armedAction || isConfirmationActionTarget(target, armedAction, 'data-bidding-action')) {
			return;
		}
		armedAction = null;
	}

	async function confirmBiddingAction(
		action: ConfirmableBiddingAction,
		run: () => Promise<void>
	): Promise<void> {
		if (armedAction !== action) {
			armedAction = action;
			return;
		}
		armedAction = null;
		await run();
	}

	function onWindowKeydown(event: KeyboardEvent): void {
		if (!open || event.defaultPrevented) return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (isKeyboardTextEntryTarget(event.target, { allowCheckboxAndRadio: true })) return;

		const key = event.key.toLowerCase();
		if (key === 'b') {
			event.preventDefault();
			togglePanelCollapsed();
			return;
		}
		if (key === 'c' && onClose) {
			event.preventDefault();
			onClose();
		}
	}

	function applyLoadedPanel(
		resolvedJob: ApiBiddingJob | null,
		currentDraft: BiddingAutomationDraft | null
	): void {
		currentJob = resolvedJob;
		applyDraft(currentJob, currentDraft);
		draftInputTouched = false;
	}

	async function refreshTargetLookupJob(): Promise<void> {
		const nextLookupKey = resolveBiddingAutomationDraftTargetLookupKey({
			chain,
			collection,
			draft
		});
		const nextLookupRequestKey = resolveBiddingAutomationPanelTargetLookupRequestKey({
			targetLookupKey: nextLookupKey,
			bidBook,
			jobsChangeSignal
		});
		if (nextLookupRequestKey === targetLookupRequestKey) {
			return;
		}
		if (nextLookupKey !== targetLookupKey) {
			targetLookupJob = null;
		}
		targetLookupKey = nextLookupKey;
		targetLookupRequestKey = nextLookupRequestKey;
		if (!nextLookupKey) {
			return;
		}

		try {
			// Ask the backend if this draft target already has a declared job.
			const lookedUpJob = await lookupBiddingAutomationDraftTargetJob({
				fetchFn: fetch,
				chain,
				collection,
				draft
			});
			if (targetLookupKey === nextLookupKey && targetLookupRequestKey === nextLookupRequestKey) {
				targetLookupJob = lookedUpJob;
			}
		} catch (error) {
			if (targetLookupKey === nextLookupKey && targetLookupRequestKey === nextLookupRequestKey) {
				saveError = error instanceof Error ? error.message : 'failed to look up bidding job';
			}
		}
	}

	async function refreshSelectionLookupJobs(): Promise<void> {
		const nextLookupKey = resolveBiddingSelectionJobsLookupKey({
			chain,
			collection,
			draft
		});
		const nextLookupRequestKey = resolveBiddingAutomationPanelTargetLookupRequestKey({
			targetLookupKey: nextLookupKey,
			bidBook,
			jobsChangeSignal
		});
		if (nextLookupRequestKey === selectionLookupRequestKey) {
			return;
		}
		if (nextLookupKey !== selectionLookupKey) {
			selectionLookupResult = null;
		}
		selectionLookupKey = nextLookupKey;
		selectionLookupRequestKey = nextLookupRequestKey;
		if (!nextLookupKey || !chain || !collection) {
			selectionLookupBusy = false;
			return;
		}

		selectionLookupBusy = true;
		try {
			// Resolve exact selected targets to declared jobs before rendering mass actions.
			const result = await lookupBiddingSelectionJobs({
				fetchFn: fetch,
				chainRef: chain.slug,
				collectionRef: collection.slug,
				draft
			});
			if (
				selectionLookupKey === nextLookupKey &&
				selectionLookupRequestKey === nextLookupRequestKey
			) {
				selectionLookupResult = result;
			}
		} catch {
			if (
				selectionLookupKey === nextLookupKey &&
				selectionLookupRequestKey === nextLookupRequestKey
			) {
				selectionLookupResult = null;
			}
		} finally {
			if (
				selectionLookupKey === nextLookupKey &&
				selectionLookupRequestKey === nextLookupRequestKey
			) {
				selectionLookupBusy = false;
			}
		}
	}

	function applyDraft(
		value: ApiBiddingJob | null,
		currentDraft: BiddingAutomationDraft | null
	): void {
		selectedCompetitionVersionId = value?.config.competitionPreset?.versionId ?? null;
		competitionInputTouched = false;
		pricingMode = resolveInitialBiddingAutomationPricingMode({
			job: value,
			draft: currentDraft
		});
		selectedPriceTierId = resolveInitialBiddingAutomationPriceTierId({
			job: value,
			draft: currentDraft
		});
		status = resolveInitialBiddingAutomationStatus(value);
		floorEth = resolveInitialBiddingAutomationFloorEth({
			job: value,
			draft: currentDraft
		});
		ceilingEth = resolveInitialBiddingAutomationCeilingEth({
			job: value,
			draft: currentDraft
		});
		deltaEth = resolveInitialBiddingAutomationDeltaEth({
			job: value,
			draft: currentDraft,
			defaultDeltaEth: biddingSettings.defaultDeltaEth
		});
		deltaInputTouched = hasConfiguredDelta(value, currentDraft);
	}

	function hasConfiguredDelta(
		value: ApiBiddingJob | null,
		currentDraft: BiddingAutomationDraft | null
	): boolean {
		return (
			!!value ||
			(!!currentDraft &&
				currentDraft.source.type !== BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE.SelectedBid &&
				!!currentDraft.pricing.deltaEth)
		);
	}

	function onPriceRangeInput(event: Event, endpoint: 'floor' | 'ceiling'): void {
		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}
		markDraftInputTouched();
		if (endpoint === 'floor') {
			floorEth = event.currentTarget.value;
		} else {
			ceilingEth = event.currentTarget.value;
		}
		deltaEth = deltaInputTouched
			? reconcileBiddingDeltaEth({ floorEth, ceilingEth, deltaEth })
			: resolveDefaultBiddingDeltaEth({
					floorEth,
					ceilingEth,
					defaultDeltaEth: biddingSettings.defaultDeltaEth
				});
	}

	function resolveSelectedPriceTier(): ApiBiddingPriceTier | null {
		if (!selectedPriceTierId) {
			return null;
		}
		return priceTiers.find((tier) => tier.tierId === selectedPriceTierId) ?? null;
	}

	function pricingSelectionValue(): string {
		return pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier && selectedPriceTierId
			? selectedPriceTierId
			: BIDDING_AUTOMATION_PRICING_MODE.Manual;
	}

	function onPricingSelectionChange(event: Event): void {
		const target = event.currentTarget;
		if (!(target instanceof HTMLSelectElement)) {
			return;
		}
		markDraftInputTouched();
		selectPricingOption(target.value);
	}

	function selectPricingOption(value: string): void {
		if (value === BIDDING_AUTOMATION_PRICING_MODE.Manual) {
			selectManualPricing();
			return;
		}
		selectTierPricing(value);
	}

	function selectManualPricing(): void {
		markDraftInputTouched();
		if (pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier) {
			floorEth = displayedFloorEth;
			ceilingEth = displayedCeilingEth;
			deltaEth = reconcileBiddingDeltaEth({
				floorEth,
				ceilingEth,
				deltaEth: displayedDeltaEth
			});
			deltaInputTouched = true;
		}
		pricingMode = BIDDING_AUTOMATION_PRICING_MODE.Manual;
		selectedPriceTierId = '';
	}

	function selectTierPricing(tierId: string): void {
		const tier = priceTiers.find((candidate) => candidate.tierId === tierId);
		if (!tier) {
			return;
		}
		markDraftInputTouched();
		pricingMode = BIDDING_AUTOMATION_PRICING_MODE.Tier;
		selectedPriceTierId = tier.tierId;
		floorEth = tier.resolvedFloorEth ?? floorEth;
		ceilingEth = tier.resolvedCeilingEth ?? ceilingEth;
		deltaEth = tier.deltaEth;
	}

	function markDraftInputTouched(): void {
		draftInputTouched = true;
	}

	function selectCompetitionPreset(versionId: string | null): void {
		selectedCompetitionVersionId = versionId;
		competitionInputTouched = true;
		markDraftInputTouched();
		armedAction = null;
	}

	function tierButtonTitle(tier: ApiBiddingPriceTier): string {
		const trimmed = tier.name.trim();
		return trimmed.length <= 100 ? trimmed : `${trimmed.slice(0, 97)}...`;
	}

	function targetLabel(): string {
		if (!draft) {
			return targetTokenId ? `#${targetTokenId}` : '-';
		}
		if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TokenBatch) {
			return draft.target.tokenIds.length === 1
				? `#${draft.target.tokenIds[0]}`
				: `${draft.target.tokenIds.length} tokens`;
		}
		if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TraitJob) {
			return draft.target.traits
				.map((trait) => `${trimTargetText(trait.key)}=${trimTargetText(trait.value)}`)
				.join(' + ');
		}
		if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.UnsupportedTraitJob) {
			return draft.target.traits
				.map((trait) => `${trimTargetText(trait.key)}=${trimTargetText(trait.value)}`)
				.join(' + ');
		}
		if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.FilteredTokenBatch) {
			return `${draft.target.tokenCount} filtered tokens`;
		}
		return 'collection';
	}

	function resolveSelectedDraftUnsupportedMessage(): string {
		if (selectedTokenUnsupported) {
			return 'selected token target is not available for marketplace bidding';
		}
		if (draft?.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.UnsupportedTraitJob) {
			return 'selected trait target is not available for marketplace bidding';
		}
		return 'selected bidding target is not available';
	}

	function trimTargetText(value: string): string {
		const maxLength = 96;
		const trimmed = value.trim();
		return trimmed.length <= maxLength ? trimmed : `${trimmed.slice(0, maxLength - 3)}...`;
	}

	async function handleSave(statusOverride: EditableBiddingJobStatus | null = null): Promise<void> {
		const allowedReadOnlyPause =
			traitOfferTrustRequired && statusOverride === TRADING_JOB_STATUS.Paused && canPauseJob;
		if (
			!chain ||
			!collection ||
			selectedDraftUnsupported ||
			panelMutationBusy ||
			(!canSubmitDraft && !allowedReadOnlyPause)
		) {
			return;
		}
		if (statusOverride === null && hasExistingJob && !canModifyJob) {
			return;
		}
		if (statusOverride === null && isBatchTokenDraft && !canApplyBatchJobs) {
			return;
		}
		if (statusOverride === null && !hasExistingJob && !isBatchTokenDraft && !canCreateJob) {
			return;
		}
		if (statusOverride === TRADING_JOB_STATUS.Paused && !canPauseJob) {
			return;
		}
		if (statusOverride === TRADING_JOB_STATUS.Enabled && hasExistingJob && !canActivateJob) {
			return;
		}

		const nextStatus = statusOverride ?? status;
		const wasExistingJob = currentJob !== null;
		armedAction = null;
		saving = true;
		saveMessage = null;
		saveError = null;

		const generation = mutationGeneration;
		try {
			// Persist the draft through the matching backend job mutation adapter.
			const changedJobs = await saveBiddingAutomationDraftJobs({
				fetchFn: fetch,
				chainRef: chain.slug,
				collectionRef: collection.slug,
				draft,
				targetTokenId,
				observedJob: currentJob,
				nextStatus,
				// Omission preserves the saved version for price and lifecycle-only updates.
				competitionPresetVersionId:
					competitionChanged && !allowedReadOnlyPause ? selectedCompetitionVersionId : undefined,
				pricing: pricingRequestBody()
			});
			if (generation !== mutationGeneration) return;
			if (changedJobs.length === 1) {
				currentJob = changedJobs[0];
				if (targetLookupJob && targetLookupJob.jobId === changedJobs[0].jobId) {
					targetLookupJob = changedJobs[0];
				}
				loadedJobRuntimeKey = resolveBiddingAutomationPanelRuntimeKey(changedJobs[0]);
				noticeNowMs = Date.now();
			}
			notifyJobsChanged(changedJobs);
			resetDraft();
			saveMessage =
				statusOverride === TRADING_JOB_STATUS.Paused
					? 'paused'
					: statusOverride === TRADING_JOB_STATUS.Enabled && wasExistingJob
						? 'activated'
						: resolveBiddingSaveMessage(changedJobs.length, wasExistingJob, isBatchTokenDraft);
		} catch (error) {
			if (generation !== mutationGeneration) return;
			saveError = error instanceof Error ? error.message : 'failed to save bidding job';
		} finally {
			if (generation === mutationGeneration) saving = false;
		}
	}

	function pricingRequestBody(): BiddingAutomationPricingRequest {
		return pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier
			? {
					priceTierId: selectedPriceTierId,
					deltaEth: deltaValidation.normalizedDeltaEth ?? displayedDeltaEth.trim()
				}
			: {
					floorEth: floorEth.trim(),
					ceilingEth: ceilingEth.trim(),
					deltaEth: deltaValidation.normalizedDeltaEth ?? deltaEth.trim(),
					priceTierId: null
				};
	}

	function notifyJobsChanged(jobs: ApiBiddingJob[]): void {
		if (jobs.length === 1 && jobs[0].target.type === TRADING_JOB_TARGET_KIND.Token) {
			onJobChange?.(jobs[0]);
		}
		onJobsChange?.(jobs);
	}

	async function handleArchive(): Promise<void> {
		if (!canArchiveJob || !chain || !collection || !currentJob || panelMutationBusy) {
			return;
		}

		archiving = true;
		armedAction = null;
		saveMessage = null;
		saveError = null;

		const generation = mutationGeneration;
		try {
			// Archive the declared bidding job through the target-agnostic backend adapter.
			const archivedJob = await archiveBiddingAutomationJob({
				fetchFn: fetch,
				chainRef: chain.slug,
				collectionRef: collection.slug,
				jobId: currentJob.jobId,
				target: currentJob.target,
				revision: currentJob.revision
			});
			if (generation !== mutationGeneration) return;
			currentJob = null;
			if (archivedJob.target.type === TRADING_JOB_TARGET_KIND.Token) {
				onJobChange?.(null);
			}
			onJobsChange?.([archivedJob]);
			resetDraft();
			saveMessage = 'archived';
		} catch (error) {
			if (generation !== mutationGeneration) return;
			saveError = error instanceof Error ? error.message : 'failed to archive bidding job';
		} finally {
			if (generation === mutationGeneration) archiving = false;
		}
	}

	function canApplySelectionJobAction(action: BiddingSelectionJobAction): boolean {
		if (panelMutationBusy || selectionLookupBusy || !chain || !collection) {
			return false;
		}
		return hasSelectionJobAction(action);
	}

	function hasSelectionJobAction(action: BiddingSelectionJobAction): boolean {
		if (!selectionLookupResult || selectionLookupResult.targetCount <= 1) {
			return false;
		}
		return filterBiddingSelectionJobsForAction(selectionLookupResult.jobs, action).length > 0;
	}

	function selectionConfirmableAction(
		action: BiddingSelectionJobAction
	): PanelSelectionBiddingAction {
		return `${BIDDING_PANEL_SELECTION_ACTION_PREFIX}:${action}`;
	}

	async function handleSelectionJobAction(action: BiddingSelectionJobAction): Promise<void> {
		if (!canApplySelectionJobAction(action) || !chain || !collection) {
			return;
		}

		selectionJobActionBusy = action;
		armedAction = null;
		saveMessage = null;
		saveError = null;

		const generation = mutationGeneration;
		try {
			// Apply the mass action through the same pricing-preserving job mutation path.
			const result = await applyBiddingSelectionJobAction({
				fetchFn: fetch,
				chainRef: chain.slug,
				collectionRef: collection.slug,
				draft,
				action
			});
			if (generation !== mutationGeneration) return;
			const jobs = mergeSelectionLookupJobs(selectionLookupResult?.jobs ?? [], result.jobs);
			selectionLookupResult = {
				jobs,
				targetCount: result.targetCount,
				existingTargetCount: jobs.length,
				missingTargetCount: Math.max(0, result.targetCount - jobs.length)
			};
			if (result.jobs.length) {
				notifyJobsChanged(result.jobs);
				saveMessage = selectionJobActionResultMessage(action, result.jobs.length);
			}
			if (result.incomplete) {
				const { attemptedWithoutConfirmation, skipped, message } = result.incomplete;
				saveError = [
					`${attemptedWithoutConfirmation} not confirmed.`,
					skipped ? `${skipped} not attempted.` : '',
					message
				].filter(Boolean).join(' ');
			}
		} catch (error) {
			if (generation !== mutationGeneration) return;
			saveError = error instanceof Error ? error.message : 'failed to update selected bidding jobs';
		} finally {
			if (generation === mutationGeneration) selectionJobActionBusy = null;
		}
	}

	function selectionJobActionResultMessage(
		action: BiddingSelectionJobAction,
		changedCount: number
	): string {
		const subject = changedCount === 1 ? '1 job' : `${changedCount} jobs`;
		if (action === BIDDING_SELECTION_JOB_ACTION.Activate) {
			return `activated ${subject}`;
		}
		if (action === BIDDING_SELECTION_JOB_ACTION.Pause) {
			return `paused ${subject}`;
		}
		return `archived ${subject}`;
	}

	function mergeSelectionLookupJobs(
		previousJobs: ApiBiddingJob[],
		changedJobs: ApiBiddingJob[]
	): ApiBiddingJob[] {
		const jobsById = new Map(previousJobs.map((job) => [job.jobId, job]));
		for (const job of changedJobs) {
			jobsById.set(job.jobId, job);
		}
		return Array.from(jobsById.values());
	}
</script>

<svelte:window
	onkeydown={onWindowKeydown}
	onpointerdown={onWindowPointerDown}
	onfocusin={onWindowFocusIn}
/>

{#snippet panelNoticesBlock()}
	{#if panelNotices.length > 0}
		<div class="token-bidding-notices">
			{#each panelNotices as notice (notice.id)}
				<div
					class={`token-bidding-notice token-bidding-notice-${notice.severity}`}
					data-notice-id={notice.id}
					role={notice.severity === 'info' ? 'status' : 'alert'}
				>
					<span class="token-bidding-notice-label">{notice.label}</span>
					<p class="token-bidding-notice-message">{notice.message}</p>
					{#if notice.detail}
						<p class="token-bidding-notice-detail mono">{notice.detail}</p>
					{/if}
				</div>
			{/each}
		</div>
	{/if}
{/snippet}

{#if open && panelCollapsed && showCollapsedLauncher}
	<button
		type="button"
		class="bidding-automation-panel-collapsed"
		aria-label="show bidding panel"
		title="show bidding panel"
		onclick={showPanel}
	>
		<PlaceBidIcon className="bidding-automation-panel-collapsed-icon" />
	</button>
{:else if open && !panelCollapsed}
	<div
		class="runtime-section bidding-automation-panel"
		data-testid={TEST_IDS.BiddingPanel}
		role="dialog"
		aria-label="bidding automation"
	>
		<header class="panel-header bidding-automation-panel-header">
			<h2 class="panel-title">bidding</h2>
			<button type="button" class="button-link" onclick={hidePanel}>hide</button>
		</header>
		{#if IS_INSTALLED_USERLAND_TARGET}
			<BiddingPolicyStatus jobId={currentJob?.jobId} />
		{/if}

		<div class="runtime-kv-grid token-bidding-runtime-grid">
			<div>
				<span class="runtime-k">target</span>
				<span class="runtime-v bidding-target">{targetLabel()}</span>
			</div>
			{#if selectedDraftUnsupported}
				<div>
					<span class="runtime-k">submit</span>
					<span class="runtime-v">not available</span>
				</div>
			{/if}
			{#if currentJob}
				<div>
					<span class="runtime-k">job</span>
					<span class="runtime-v mono">{currentJob.jobId}</span>
				</div>
			{/if}
			{#if bidStateBadges.length > 0}
				<div>
					<span class="runtime-k">state</span>
					<span class="runtime-v token-bidding-state-badges">
						{#each bidStateBadges as badge (`${badge.kind}:${badge.label}`)}
							<span class={`bid-book-own-status bid-book-own-status-${badge.kind}`}>
								{badge.label}
							</span>
						{/each}
					</span>
				</div>
			{/if}
		</div>

		{#if !selectedDraftUnsupported && (!traitOfferTrustRequired || hasExistingJob)}
			<form
				class="bootstrap-form token-bidding-form"
				onsubmit={(event) => {
					event.preventDefault();
				}}
			>
			<div class="bootstrap-form-row token-bidding-pricing-row">
				<label for="bidding-automation-pricing-select"><span>pricing</span></label>
				{#if biddingSettings.tierSelectionMode === TRADING_BIDDING_TIER_SELECTION_MODE.Dropdown}
					<select
						id="bidding-automation-pricing-select"
						class="bootstrap-control bootstrap-input-select-medium"
						value={pricingSelectionValue()}
						onchange={onPricingSelectionChange}
						disabled={pricingInputsDisabled}
					>
						<option value={BIDDING_AUTOMATION_PRICING_MODE.Manual}>
							{BIDDING_AUTOMATION_PRICING_MODE_LABEL[BIDDING_AUTOMATION_PRICING_MODE.Manual]}
						</option>
						{#each priceTiers as tier}
							<option value={tier.tierId}>{tier.name}</option>
						{/each}
					</select>
				{:else}
					<div
						id="bidding-automation-pricing-select"
						class="secondary-tabs token-bidding-pricing-options"
						aria-label="Pricing"
					>
						<button
							type="button"
							class:secondary-tab-active={pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Manual}
							aria-pressed={pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Manual}
							disabled={pricingInputsDisabled}
							onclick={selectManualPricing}
							title={BIDDING_AUTOMATION_PRICING_MODE_LABEL[BIDDING_AUTOMATION_PRICING_MODE.Manual]}
						>
							{BIDDING_AUTOMATION_PRICING_MODE_LABEL[BIDDING_AUTOMATION_PRICING_MODE.Manual]}
						</button>
						{#each priceTiers as tier}
							<button
								type="button"
								class:secondary-tab-active={pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier &&
									selectedPriceTierId === tier.tierId}
								aria-pressed={pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier &&
									selectedPriceTierId === tier.tierId}
								disabled={pricingInputsDisabled}
								onclick={() => selectTierPricing(tier.tierId)}
								title={tierButtonTitle(tier)}
							>
								{tier.name}
							</button>
						{/each}
					</div>
				{/if}
			</div>
			<div class="bootstrap-form-row">
				<label for="bidding-automation-floor"><span>floor ETH</span></label>
				{#if pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier}
					<input
						id="bidding-automation-floor"
						class="bootstrap-control bidding-token-input"
						type="text"
						value={displayedFloorEth}
						disabled
					/>
				{:else}
					<input
						id="bidding-automation-floor"
						class="bootstrap-control bidding-token-input"
						type="text"
						inputmode="decimal"
						value={floorEth}
						oninput={(event) => onPriceRangeInput(event, 'floor')}
						disabled={pricingInputsDisabled}
					/>
				{/if}
			</div>
			<div class="bootstrap-form-row">
				<label for="bidding-automation-ceiling"><span>ceiling ETH</span></label>
				{#if pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier}
					<input
						id="bidding-automation-ceiling"
						class="bootstrap-control bidding-token-input"
						type="text"
						value={displayedCeilingEth}
						disabled
					/>
				{:else}
					<input
						id="bidding-automation-ceiling"
						class="bootstrap-control bidding-token-input"
						type="text"
						inputmode="decimal"
						value={ceilingEth}
						oninput={(event) => onPriceRangeInput(event, 'ceiling')}
						disabled={pricingInputsDisabled}
					/>
				{/if}
			</div>
			<div class="bootstrap-form-row">
				<label for="bidding-automation-delta"><span>delta ETH</span></label>
				<input
					id="bidding-automation-delta"
					class="bootstrap-control bidding-token-input"
					type="text"
					inputmode="decimal"
					value={displayedDeltaEth}
					aria-invalid={!deltaValidation.isValid}
					aria-describedby={deltaValidation.warning
						? TEST_IDS.BiddingPanelDeltaWarning
						: undefined}
					oninput={(event) => {
						if (
							pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Manual &&
							event.currentTarget instanceof HTMLInputElement
						) {
							markDraftInputTouched();
							deltaInputTouched = true;
							deltaEth = event.currentTarget.value;
						}
					}}
					disabled={pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier ||
						pricingInputsDisabled}
				/>
				{#if deltaValidation.warning}
					<span
						id={TEST_IDS.BiddingPanelDeltaWarning}
						data-testid={TEST_IDS.BiddingPanelDeltaWarning}
						class="runtime-warn bidding-delta-feedback"
						role="status"
					>
						{deltaValidation.warning}
						{#if pricingMode === BIDDING_AUTOMATION_PRICING_MODE.Tier}
							Edit the price tier's delta or select manual pricing.
						{/if}
					</span>
				{/if}
			</div>
			{#if isOrdinaryTraitJob}
				<div class="bootstrap-form-row token-bidding-competition-row">
					<label for="bidding-extra-targets-select"><span>extra targets</span></label>
					<div
						id="bidding-extra-targets-select"
						class="secondary-tabs token-bidding-competition-options"
						role="group"
						aria-label="Extra targets"
					>
						<button
							type="button"
							class:secondary-tab-active={selectedCompetitionVersionId === null}
							aria-pressed={selectedCompetitionVersionId === null}
							disabled={pricingInputsDisabled || selectedCompetitionVersionId === null}
							onclick={() => selectCompetitionPreset(null)}
						>
							none
						</button>
						{#each competitionOptions as preset (preset.versionId)}
							<button
								type="button"
								title={competitionTraitsLabel(preset.extraCompetitionTraits)}
								class:secondary-tab-active={selectedCompetitionVersionId === preset.versionId}
								aria-pressed={selectedCompetitionVersionId === preset.versionId}
								disabled={pricingInputsDisabled || selectedCompetitionVersionId === preset.versionId}
								onclick={() => selectCompetitionPreset(preset.versionId)}
							>
								{competitionTraitsLabel(preset.extraCompetitionTraits) + (!competitionPresets.some((p) => p.versionId === preset.versionId) ? ` (v${preset.revision})` : '')}
							</button>
						{/each}
						{#if competitionInventory?.error && !competitionInventory.loading}
							<button
								type="button"
								class="action-button-neutral"
								onclick={() => void competitionInventory?.refresh()}
								disabled={panelMutationBusy}
							>
								refresh
							</button>
						{/if}
					</div>
				</div>
				{#if competitionInventory?.loading || competitionInventory?.error}
					<div class="bootstrap-form-row">
						<span aria-hidden="true"></span>
						{#if competitionInventory.loading}
							<p class="muted token-bidding-feedback" role="status">loading...</p>
						{:else}
							<p class="runtime-error token-bidding-feedback" role="alert">
								{competitionInventory.error}
							</p>
						{/if}
					</div>
				{/if}
			{/if}
			{@render panelNoticesBlock()}
			<div class="panel-footer token-bidding-form-footer">
				<div class="token-bidding-form-actions-left">
					{#if !traitOfferTrustRequired}
						<button type="button" onclick={resetDraft} disabled={!canResetDraft}>reset</button>
					{/if}
					{#if !isBatchTokenDraft && (!hasExistingJob || isEnabledJob)}
						<button
							type="button"
							class="token-bidding-action-negative"
							class:token-bidding-action-armed={armedAction === 'pause'}
							data-bidding-action="pause"
							data-testid={TEST_IDS.BiddingPanelPause}
							onclick={() =>
								void confirmBiddingAction('pause', () =>
									handleSave(TRADING_JOB_STATUS.Paused)
								)}
							disabled={!canPauseJob}
						>
							pause
						</button>
					{/if}
					{#if !isBatchTokenDraft}
						<button
							type="button"
							class="token-bidding-action-negative"
							class:token-bidding-action-armed={armedAction === 'archive'}
							data-bidding-action="archive"
							data-testid={TEST_IDS.BiddingPanelArchive}
							onclick={() => void confirmBiddingAction('archive', handleArchive)}
							disabled={!canArchiveJob}
						>
							{archiving ? 'archiving...' : 'archive'}
						</button>
					{/if}
				</div>
				<div class="token-bidding-form-actions-right">
					{#if hasExistingJob && !traitOfferTrustRequired}
						<button
							type="button"
							class="token-bidding-action-positive"
							class:token-bidding-action-armed={armedAction === 'modify'}
							data-bidding-action="modify"
							data-testid={TEST_IDS.BiddingPanelModify}
							onclick={() => void confirmBiddingAction('modify', () => handleSave())}
							disabled={!canModifyJob}
						>
							{saving ? 'saving...' : 'modify'}
						</button>
						{#if isPausedJob}
							<button
								type="button"
								class="token-bidding-action-positive"
								class:token-bidding-action-armed={armedAction === 'activate'}
								data-bidding-action="activate"
								data-testid={TEST_IDS.BiddingPanelActivate}
								onclick={() =>
									void confirmBiddingAction('activate', () =>
										handleSave(TRADING_JOB_STATUS.Enabled)
									)}
								disabled={!canActivateJob}
							>
								activate
							</button>
							{/if}
					{:else if isBatchTokenDraft && !traitOfferTrustRequired}
						<button
							type="button"
							class="token-bidding-action-positive"
							class:token-bidding-action-armed={armedAction === 'create'}
							data-bidding-action="create"
							data-testid={TEST_IDS.BiddingPanelCreate}
							onclick={() => void confirmBiddingAction('create', () => handleSave())}
							disabled={!canApplyBatchJobs}
						>
							{saving ? 'saving...' : BIDDING_SELECTION_ACTION_LABEL.ApplyBiddingSpec}
						</button>
					{:else if !traitOfferTrustRequired}
						<button
							type="button"
							class="token-bidding-action-positive"
							class:token-bidding-action-armed={armedAction === 'create'}
							data-bidding-action="create"
							data-testid={TEST_IDS.BiddingPanelCreate}
							onclick={() => void confirmBiddingAction('create', () => handleSave())}
							disabled={!canCreateJob}
						>
							{saving ? 'creating...' : 'create'}
						</button>
					{/if}
				</div>
				{#if showSelectionJobActions && !traitOfferTrustRequired}
					<div class="token-bidding-selection-actions" aria-label="selected bidding target actions">
						{#if showActivateSelectionJobs}
							<button
								type="button"
								class="token-bidding-action-positive"
								class:token-bidding-action-armed={armedAction ===
									selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Activate)}
								data-bidding-action={selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Activate)}
								data-testid={TEST_IDS.BiddingPanelSelectionActivate}
								onclick={() =>
									void confirmBiddingAction(
										selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Activate),
										() => handleSelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Activate)
									)}
								disabled={!canActivateSelectionJobs}
							>
								{BIDDING_SELECTION_ACTION_LABEL.ActivateSelected}
							</button>
						{/if}
						{#if showPauseSelectionJobs}
							<button
								type="button"
								class="token-bidding-action-negative"
								class:token-bidding-action-armed={armedAction ===
									selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Pause)}
								data-bidding-action={selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Pause)}
								data-testid={TEST_IDS.BiddingPanelSelectionPause}
								onclick={() =>
									void confirmBiddingAction(
										selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Pause),
										() => handleSelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Pause)
									)}
								disabled={!canPauseSelectionJobs}
							>
								{BIDDING_SELECTION_ACTION_LABEL.PauseSelected}
							</button>
						{/if}
						{#if showArchiveSelectionJobs}
							<button
								type="button"
								class="token-bidding-action-negative"
								class:token-bidding-action-armed={armedAction ===
									selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Archive)}
								data-bidding-action={selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Archive)}
								data-testid={TEST_IDS.BiddingPanelSelectionArchive}
								onclick={() =>
									void confirmBiddingAction(
										selectionConfirmableAction(BIDDING_SELECTION_JOB_ACTION.Archive),
										() => handleSelectionJobAction(BIDDING_SELECTION_JOB_ACTION.Archive)
									)}
								disabled={!canArchiveSelectionJobs}
							>
								{BIDDING_SELECTION_ACTION_LABEL.ArchiveSelected}
							</button>
						{/if}
					</div>
				{/if}
				<div class="bootstrap-form-feedback">
					{#if saveMessage}
						<p class="runtime-pass token-bidding-feedback">{saveMessage}</p>
					{/if}
					{#if saveError}
						<p class="runtime-error token-bidding-feedback" role="alert">{saveError}</p>
					{/if}
				</div>
			</div>
			</form>
		{:else}
			{@render panelNoticesBlock()}
		{/if}
	</div>
{/if}

<style>
	.bidding-target {
		overflow-wrap: anywhere;
	}
</style>
