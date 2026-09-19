<script lang="ts">
	import { onMount } from 'svelte';
	import type { CanonicalBiddingPolicy } from '@artgod/shared/security/bidding-policy';
	import { getBiddingPolicy } from '$lib/backend-api';
	let { jobId }: { jobId?: string } = $props();
	let policy = $state<CanonicalBiddingPolicy | null>(null);
	let failure = $state(false);
	let busy = $state(false);
	let disposed = false;
	const pending = $derived(policy?.unresolvedLeases.filter((lease) => !jobId || lease.jobId === jobId) ?? []);
	async function refresh() {
		if (busy || disposed) return;
		busy = true;
		try {
			const next = await getBiddingPolicy(fetch);
			if (!disposed) { policy = next; failure = false; }
		} catch { if (!disposed) failure = true; }
		finally { busy = false; }
	}
	onMount(() => {
		void refresh();
		const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 5_000);
		return () => { disposed = true; clearInterval(timer); };
	});
</script>

<div class="policy-status" aria-label="Bidding policy status">
	{#if failure}
		<span role="status">Policy status could not be refreshed.</span>
	{:else if policy}
		<span>Policy revision {policy.requestedRevision} · {policy.effectiveRevision === policy.requestedRevision ? 'effective' : 'applying changes'}</span>
		{#if pending.length}
			<span role="status">{pending.length} offer(s) await a confirmed result. Keep the bidding bot running to check finalized chain status.</span>
		{/if}
		{#if policy.invalidatedJobCount || policy.legacyJobCount}
			<span>Review and save existing jobs again if their collection identity or authorization changed.</span>
		{/if}
	{:else}
		<span class="muted">Loading policy status…</span>
	{/if}
	<button type="button" class="button-link" onclick={() => void refresh()} disabled={busy}>refresh policy</button>
</div>

<style>
	.policy-status { display: grid; gap: 0.3rem; font-size: 0.8rem; color: var(--c-sand); }
	button { justify-self: start; }
</style>
