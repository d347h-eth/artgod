<script lang="ts">
	import type { BiddingPolicySummary } from '@artgod/shared/security/bidding-policy';
	import { getBiddingPolicy } from '$lib/backend-api';
	import BiddingPanelNotices from '$lib/components/BiddingPanelNotices.svelte';
	import type { BiddingPanelNotice } from '$lib/bidding-panel-notices';

	let { jobId }: { jobId?: string } = $props();
	let policy = $state<BiddingPolicySummary | null>(null);
	let failure = $state(false);
	let busy = $state(false);
	let manual = $state(false);
	let generation = 0;

	const notices = $derived.by(() => {
		const result: BiddingPanelNotice[] = [];
		if (!policy || failure) return result;
		// Only the count of unconfirmed offers is scoped to the selected job.
		const pending = policy.unresolvedLeaseCount;
		if (pending) {
			result.push({
				id: 'pending-offers',
				severity: 'warn',
				label: jobId ? 'this job' : 'all jobs',
				message: `${pending === 1 ? '1 offer awaits' : `${pending} offers await`} confirmation. Keep the bidding bot running to check results.`
			});
		}
		const excluded = policy.invalidatedJobCount + policy.legacyJobCount;
		if (excluded) {
			result.push({
				id: 'excluded-jobs',
				severity: 'warn',
				label: 'all jobs',
				message: excluded === 1
					? '1 job is excluded from bidding. Review and save it again.'
					: `${excluded} jobs are excluded from bidding. Review and save them again.`
			});
		}
		return result;
	});

	async function refresh(target: string | undefined, current: number, requested = false) {
		manual = requested;
		busy = true;
		try {
			const next = await getBiddingPolicy(fetch, target);
			if (current === generation) {
				policy = next;
				failure = false;
			}
		} catch {
			if (current === generation) failure = true;
		} finally {
			if (current === generation) {
				busy = false;
				manual = false;
			}
		}
	}
	$effect(() => {
		// The same panel can switch jobs while the previous status request is in flight.
		const target = jobId;
		const current = ++generation;
		policy = null;
		failure = false;
		void refresh(target, current);
		const timer = setInterval(() => {
			if (!busy && document.visibilityState === 'visible') void refresh(target, current);
		}, 5_000);
		return () => {
			generation++;
			clearInterval(timer);
		};
	});
</script>

<div>
	<span class="runtime-k">policy</span>
	{#if failure}
		<span class="runtime-error" role="status">Status unavailable</span>
	{:else if !policy}
		<span class="muted">loading…</span>
	{:else if policy.requestedRevision === 0}
		<span class="runtime-v">no saved revisions</span>
	{:else}
		<span class="runtime-v">
			revision {policy.requestedRevision} · {policy.effectiveRevision === policy.requestedRevision
				? 'applied'
				: policy.effectiveRevision === null ? 'awaiting bot' : 'pending'}
		</span>
	{/if}
	<button type="button" class="action-button-neutral" aria-label="refresh policy status"
		aria-busy={manual} disabled={busy} onclick={() => void refresh(jobId, generation, true)}>
		{manual ? 'refreshing…' : 'refresh'}
	</button>
</div>
<BiddingPanelNotices {notices} />
