<script lang="ts">
	import { untrack } from 'svelte';
	import { useWorkspaceActive } from '$lib/session/browser-session-context';
	import {
		applyBootstrapStepAction,
		getBootstrapRunDetail,
		retryBootstrapFailedTasks
	} from '$lib/backend-api';
	import ListPagesTabs from '$lib/components/ListPagesTabs.svelte';
	import type { ApiBootstrapFlowStep, BootstrapRunDetailApiResponse } from '$lib/api-types';
	import { APP_VERSION } from '$lib/runtime/app-version';
	import { BOOTSTRAP_FLOW_ROWS, bootstrapFlowRow } from '$lib/bootstrap-flow';
	import { blockExplorerBlockHref } from '$lib/marketplace-links';
	import {
		getDefaultBlockExplorerConfig,
		type BlockExplorerConfig
	} from '@artgod/shared/config/block-explorer';
	import {
		BOOTSTRAP_FLOW_STEP_STATE,
		BOOTSTRAP_RUN_STATUS,
		BOOTSTRAP_STEP_ACTION,
		BOOTSTRAP_STEP_KEY,
		retryableMetadataCount,
		isBootstrapStepKey,
		isBootstrapSingleTaskStep,
		type BootstrapStepAction
	} from '@artgod/shared/bootstrap/pipeline';
	import {
		LIVE_REFRESH_RELATIVE_TIME_TICK_MS,
		formatLiveRefreshNextUpdate,
		liveRefreshNextUpdateTitle,
		startScheduledLiveRefresh,
		type ScheduledLiveRefreshHandle
	} from '$lib/live-refresh';

	// Bootstrap run details refresh at the same steady live cadence as compact status surfaces.
	const BOOTSTRAP_RUN_DETAIL_LIVE_REFRESH_INTERVAL_MS = 5_000;

	let {
		chainRef,
		runId,
		initialDetail,
		blockExplorer = getDefaultBlockExplorerConfig()
	}: {
		chainRef: string;
		runId: number | null;
		initialDetail: BootstrapRunDetailApiResponse | null;
		blockExplorer?: BlockExplorerConfig;
	} = $props();

	let detail = $state<BootstrapRunDetailApiResponse | null>(initialDetail);
	let loadError = $state<string | null>(null);
	let stepActionPending = $state<string | null>(null);
	let stepActionError = $state<string | null>(null);
	let metadataRetryLabel = $derived(
		detail?.metadataTasks.skipped
			? detail.metadataTasks.failedTerminal
				? 'retry failed and skipped metadata'
				: 'retry skipped metadata'
			: 'retry failed metadata'
	);
	let failedMetadataRetryPending = $state(false);
	let failedMetadataRetryError = $state<string | null>(null);
	let nextRefreshAtMs = $state<number | null>(null);
	let refreshClockNowMs = $state(Date.now());
	let refreshInFlight = false;
	let liveRefreshHandle: ScheduledLiveRefreshHandle | null = null;
	let flowRows = $derived(
		BOOTSTRAP_FLOW_ROWS.map((label) => ({
			label,
			steps: detail?.flow.steps.filter((step) => bootstrapFlowRow(step) === label) ?? []
		})).filter((row) => row.steps.length > 0)
	);

	$effect(() => {
		detail = initialDetail;
	});

	const workspaceActive = useWorkspaceActive();
	$effect(() => {
		if (!workspaceActive()) return;
		untrack(startDetailLiveRefresh);
		const clockTimer = window.setInterval(() => {
			refreshClockNowMs = Date.now();
		}, LIVE_REFRESH_RELATIVE_TIME_TICK_MS);
		return () => {
			stopDetailLiveRefresh();
			window.clearInterval(clockTimer);
		};
	});

	function collectionHref(): string {
		if (!chainRef || !detail) return '#';
		return `/${chainRef}/${detail.collection.slug}`;
	}

	async function refreshRunDetail(): Promise<void> {
		if (!chainRef || !runId || refreshInFlight) return;
		refreshInFlight = true;
		loadError = null;
		try {
			detail = await getBootstrapRunDetail(fetch, chainRef, runId);
			if (detail?.flow.shouldPoll === false) {
				stopDetailLiveRefresh();
			} else {
				startDetailLiveRefresh();
			}
		} catch (error) {
			loadError = error instanceof Error ? error.message : 'bootstrap run request failed';
		} finally {
			refreshInFlight = false;
		}
	}

	function startDetailLiveRefresh(): void {
		if (!workspaceActive() || liveRefreshHandle || !chainRef || !runId || detail?.flow.shouldPoll === false) return;
		liveRefreshHandle = startScheduledLiveRefresh({
			refresh: () => refreshRunDetail(),
			intervalMs: () => BOOTSTRAP_RUN_DETAIL_LIVE_REFRESH_INTERVAL_MS,
			onNextUpdate: (nextUpdateAtMs) => {
				nextRefreshAtMs = nextUpdateAtMs;
				refreshClockNowMs = Date.now();
			}
		});
	}

	function stopDetailLiveRefresh(): void {
		if (!liveRefreshHandle) return;
		liveRefreshHandle.stop();
		liveRefreshHandle = null;
	}

	async function onStepAction(
		step: ApiBootstrapFlowStep,
		action: BootstrapStepAction
	): Promise<void> {
		if (!chainRef || !runId) return;
		if (!isBootstrapStepKey(step.key)) return;
		const pendingKey = stepActionKey(step, action);
		if (stepActionPending) return;
		stepActionPending = pendingKey;
		stepActionError = null;
		try {
			await applyBootstrapStepAction(fetch, chainRef, runId, step.key, action);
			await refreshRunDetail();
		} catch (error) {
			stepActionError = error instanceof Error ? error.message : 'bootstrap step action failed';
		} finally {
			stepActionPending = null;
		}
	}

	async function onFailedMetadataRetry(): Promise<void> {
		if (!chainRef || !runId || !canRetryFailedMetadataTasks() || failedMetadataRetryPending) return;
		failedMetadataRetryPending = true;
		failedMetadataRetryError = null;
		try {
			await retryBootstrapFailedTasks(fetch, chainRef, runId);
			await refreshRunDetail();
		} catch (error) {
			failedMetadataRetryError =
				error instanceof Error ? error.message : 'Could not retry metadata. Refresh the run and try again.';
		} finally {
			failedMetadataRetryPending = false;
		}
	}

	function canRetryFailedMetadataTasks(): boolean {
		if (!detail?.isLatestForCollection) return false;
		if (detail.run.status === BOOTSTRAP_RUN_STATUS.Failed) return false;
		return (
			metadataFailedTasksSettled() &&
			imageCacheSettledForMetadataRetry()
		);
	}

	function failedMetadataRetryWaitMessage(): string | null {
		if (!metadataFailedTasksSettled() || imageCacheSettledForMetadataRetry()) return null;
		return 'retry will be available after the image-cache pass settles';
	}

	function metadataFailedTasksSettled(): boolean {
		if (!detail) return false;
		return (
			retryableMetadataCount(detail.metadataTasks) > 0 &&
			detail.flow.steps.some(
				(step) => step.key === BOOTSTRAP_STEP_KEY.Metadata && step.state === BOOTSTRAP_FLOW_STEP_STATE.Completed
			) &&
			detail.metadataTasks.pending === 0 &&
			detail.metadataTasks.retry === 0
		);
	}

	function imageCacheSettledForMetadataRetry(): boolean {
		const imageCacheStep = detail?.flow.steps.find((step) => step.key === BOOTSTRAP_STEP_KEY.ImageCache);
		if (!imageCacheStep) return true;
		return (
			imageCacheStep.state === BOOTSTRAP_FLOW_STEP_STATE.Completed ||
			imageCacheStep.state === BOOTSTRAP_FLOW_STEP_STATE.Failed
		);
	}

	function stepActionKey(step: ApiBootstrapFlowStep, action: BootstrapStepAction): string {
		return `${step.key}:${action}`;
	}

	function stepActionLabel(action: BootstrapStepAction): string {
		if (action === BOOTSTRAP_STEP_ACTION.Skip) return 'skip remaining metadata';
		if (action === BOOTSTRAP_STEP_ACTION.Pause) return 'pause';
		if (action === BOOTSTRAP_STEP_ACTION.Resume) return 'resume';
		return 'retry';
	}

	function flowProgressLabel(step: ApiBootstrapFlowStep): string | null {
		if (isBootstrapSingleTaskStep(step.key) || !step.progress) return null;
		return `${step.progress.completed} / ${step.progress.total}`;
	}

	function flowProgressPercentLabel(step: ApiBootstrapFlowStep): string | null {
		if (isBootstrapSingleTaskStep(step.key) || !step.progress || step.progress.total <= 0) return null;
		const percent = Math.round((step.progress.completed / step.progress.total) * 100);
		return `${Math.min(100, Math.max(0, percent))}%`;
	}

	function singleTaskState(step: ApiBootstrapFlowStep): string {
		if (step.paused) return 'paused';
		if (step.state === BOOTSTRAP_FLOW_STEP_STATE.Failed) return 'failed';
		return step.state === BOOTSTRAP_FLOW_STEP_STATE.Completed ? 'done' : 'pending';
	}

	function stepBlock(step: ApiBootstrapFlowStep): number | null {
		if (step.key === BOOTSTRAP_STEP_KEY.Anchor) return detail?.run.anchorBlock ?? null;
		if (step.key === BOOTSTRAP_STEP_KEY.DeploymentBlock) return detail?.run.deploymentBlock ?? null;
		return null;
	}
</script>

<section class="panel">
	<header class="panel-header">
		<h1 class="app-title">ArtGod {APP_VERSION}</h1>
	</header>

	<ListPagesTabs chainSlug={chainRef || null} active={null} />

	<header class="panel-header">
		<div>
			<p class="panel-subtitle">
				{#if chainRef && runId}
					{chainRef} / bootstrap run #{runId}
				{:else}
					bootstrap run detail
				{/if}
			</p>
		</div>
	</header>

	{#if detail}
		<section class="panel-header bootstrap-panel bootstrap-detail-summary">
			<div class="bootstrap-summary-grid bootstrap-detail-summary-grid">
				<div>
					<div class="muted">collection</div>
					<div>
						<a href={collectionHref()}>{detail.collection.slug}</a>
					</div>
				</div>
				<div>
					<div class="muted">status</div>
					<div>{detail.run.status}</div>
				</div>
				<div class="bootstrap-detail-refresh-meta">
					<span class="runtime-k">next refresh</span>
					<span
						class="runtime-v mono bid-book-update-chip"
						title={liveRefreshNextUpdateTitle(nextRefreshAtMs)}
					>
						{formatLiveRefreshNextUpdate(nextRefreshAtMs, refreshClockNowMs)}
					</span>
				</div>
			</div>
			{#if detail.run.errorMessage}
				<div class="muted">{detail.run.errorMessage}</div>
			{/if}
			{#if loadError}
				<div class="muted">{loadError}</div>
			{/if}
			{#if stepActionError}
				<div class="muted">{stepActionError}</div>
			{/if}
			{#if failedMetadataRetryError}
				<div class="muted">{failedMetadataRetryError}</div>
			{/if}
		</section>

		<section class="bootstrap-flow-panel" role="group" aria-label="bootstrap flow">
			{#each flowRows as row}
				<div class="bootstrap-flow-strip" role="list" aria-label={row.label}>
					{#each row.steps as step}
						{@const block = stepBlock(step)}
						{@const blockHref = blockExplorerBlockHref(block, blockExplorer)}
						<div class={`bootstrap-flow-step bootstrap-flow-step-${step.state}`} role="listitem">
							<div class="bootstrap-flow-step-label">{step.label}</div>
							{#if block !== null}
								{#if blockHref}
									<a
										class="mono bootstrap-flow-step-block"
										href={blockHref}
										target="_blank"
										rel="noopener noreferrer"
									>{block}</a>
								{:else}
									<div class="mono bootstrap-flow-step-progress">{block}</div>
								{/if}
							{/if}
							{#if isBootstrapSingleTaskStep(step.key)}
								<div class="bootstrap-flow-step-progress">{singleTaskState(step)}</div>
							{:else if flowProgressLabel(step)}
								<div class="mono bootstrap-flow-step-progress">{flowProgressLabel(step)}</div>
								{#if flowProgressPercentLabel(step)}
									<div class="mono bootstrap-flow-step-progress-percent">
										{flowProgressPercentLabel(step)}
									</div>
								{/if}
							{/if}
							{#if step.detailText &&
								(!isBootstrapSingleTaskStep(step.key) || step.detailText !== singleTaskState(step)) &&
								!(block !== null && step.detailText === `block ${block}`)}
								<div class="mono bootstrap-flow-step-detail">{step.detailText}</div>
							{/if}
							{#if step.availableActions.length > 0}
								<div class="bootstrap-flow-step-actions">
									{#each step.availableActions as action}
										<button
											type="button"
											class="bootstrap-flow-step-action"
											onclick={() => void onStepAction(step, action)}
											disabled={stepActionPending !== null}
											aria-label={action === BOOTSTRAP_STEP_ACTION.Skip ? stepActionLabel(action) : `${stepActionLabel(action)} ${step.label}`}
										>
											{#if stepActionPending === stepActionKey(step, action)}
												{stepActionLabel(action)}...
											{:else}
												{stepActionLabel(action)}
											{/if}
										</button>
									{/each}
								</div>
							{/if}
						</div>
					{/each}
				</div>
			{/each}
		</section>

		{#if detail.failedMetadataTasksPreview.length > 0 || detail.metadataTasks.skipped}
			<section class="bootstrap-failed-tasks">
				<div class="panel-header bootstrap-failed-tasks-header">
					<div class="bootstrap-failed-tasks-heading">
						<h2 class="panel-title">{detail.metadataTasks.skipped ? 'Metadata tasks' : 'Failed Metadata Tasks'}</h2>
						{#if detail.failedMetadataTasksPreview.length > 0}
							<span class="muted">showing {detail.failedMetadataTasksPreview.length} of {detail.metadataTasks.failedTerminal} failed tasks</span>
						{/if}
						{#if metadataFailedTasksSettled()}
							<button
								type="button"
								class="facet-panel-action-button"
								onclick={() => void onFailedMetadataRetry()}
								disabled={failedMetadataRetryPending || !canRetryFailedMetadataTasks()}
								aria-label={metadataRetryLabel}
							>
								{metadataRetryLabel}{failedMetadataRetryPending ? '...' : ''}
							</button>
						{/if}
						{#if failedMetadataRetryWaitMessage()}
							<span class="muted">{failedMetadataRetryWaitMessage()}</span>
						{/if}
					</div>
				</div>
				{#if detail.failedMetadataTasksPreview.length > 0}
					<div class="table-wrap">
						<table>
							<thead>
								<tr>
									<th>token id</th>
									<th>status</th>
									<th>attempts</th>
									<th>next attempt</th>
									<th>last error</th>
								</tr>
							</thead>
							<tbody>
								{#each detail.failedMetadataTasksPreview as task}
									<tr>
										<td class="mono">{task.tokenId}</td>
										<td>{task.status}</td>
										<td class="mono">{task.attempts}</td>
										<td class="mono">{task.nextAttemptAt}</td>
										<td class="mono">{task.lastError ?? '-'}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</section>
		{/if}
	{:else}
		<section class="panel-header">
			<div class="muted">run not found</div>
			{#if loadError}
				<div class="muted">{loadError}</div>
			{/if}
		</section>
	{/if}
</section>
