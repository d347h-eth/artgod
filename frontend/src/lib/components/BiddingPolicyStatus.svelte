<script lang="ts">
	import type { BiddingPolicySummary } from '@artgod/shared/security/bidding-policy';
	import { getBiddingPolicy } from '$lib/backend-api';
	let { jobId }: { jobId?: string } = $props();
	let policy = $state<BiddingPolicySummary | null>(null);
	let failure = $state(false);
	let busy = $state(false);
	let generation = 0;
	async function refresh(target: string | undefined, current: number) {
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
			if (current === generation) busy = false;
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

<div class="policy-status" aria-label="Bidding policy status">
	{#if failure}
		<span role="status">Policy status could not be refreshed.</span>
	{:else if policy}
		<span>Policy revision {policy.requestedRevision} · {policy.effectiveRevision === policy.requestedRevision ? 'effective' : 'applying changes'}</span>
		{#if policy.unresolvedLeaseCount}
			<span role="status">{policy.unresolvedLeaseCount} offer(s) await a confirmed result. Keep the bidding bot running to check finalized chain status.</span>
		{/if}
		{#if policy.invalidatedJobCount || policy.legacyJobCount}
			<span>Some jobs are excluded from bidding. Review and save the affected jobs again.</span>
		{/if}
	{:else}
		<span class="muted">Loading policy status…</span>
	{/if}
	<button type="button" class="button-link" onclick={() => void refresh(jobId, generation)} disabled={busy}>refresh policy</button>
</div>

<style>
	.policy-status { display: grid; gap: 0.3rem; font-size: 0.8rem; color: var(--c-sand); }
	button { justify-self: start; }
</style>
