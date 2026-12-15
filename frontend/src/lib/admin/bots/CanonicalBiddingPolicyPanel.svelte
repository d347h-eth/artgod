<script lang="ts">
	import type { CanonicalBiddingPolicy } from '@artgod/shared/security/bidding-policy';
	import { TRADING_JOB_STATUS, TRADING_JOB_TARGET_KIND, formatTradingTraitCriterionLabel } from '@artgod/shared/types';
	import { formatBiddingChainIdentity, formatBiddingMandateWeiAsEth } from './bidding-policy-display';
	let { policy }: { policy: CanonicalBiddingPolicy } = $props();
</script>

<div class="canonical-bidding-policy">
	<h3>Userland bidding policy · {formatBiddingChainIdentity(policy.chain)}</h3>
	<p>Requested revision {policy.requestedRevision} · effective revision {policy.effectiveRevision ?? 'awaiting signer'}</p>
	{#if policy.requestedRevision !== policy.effectiveRevision}
		<p class="muted">The signer has not finished applying this revision.</p>
	{/if}
	{#if policy.unresolvedLeases.length}
		<p role="status">{policy.unresolvedLeases.length} offer submission(s) await a confirmed result. Their earlier limits remain in effect until resolved.</p>
		<p class="muted">The bidding bot checks finalized chain status for its assigned wallet. Start it in Admin to resume these checks.</p>
		{#each policy.unresolvedLeases as lease (lease.leaseId)}
			<div class="job-policy pending-order">
				<span>Wallet <span class="mono">{lease.makerAddress}</span></span>
				<span>Order <span class="mono">{lease.orderHash}</span></span>
				<small>Order expires {new Date(lease.expiresAt * 1000).toLocaleString()}; confirmation may arrive later.</small>
			</div>
		{/each}
	{/if}
	{#if policy.legacyJobCount}
		<p role="status">Save {policy.legacyJobCount} existing job(s) again in connected Userland to authorize them.</p>
	{/if}
	{#if policy.invalidatedJobCount}
		<p role="status">{policy.invalidatedJobCount === 1 ? '1 job needs review. Save it again in Userland.' : `${policy.invalidatedJobCount} jobs need review. Save them again in Userland.`}</p>
	{/if}
	{#if policy.collections.length === 0}
		{#if policy.unresolvedLeases.length}
			<p class="muted">No new offers are authorized. Start the bot to check the pending results.</p>
		{:else}
			<p class="muted">Save and enable a bidding job in connected Userland, then refresh.</p>
		{/if}
	{:else}
		{#each policy.collections as collection (collection.collectionId)}
			<div class="collection-policy">
				<strong>{collection.name || collection.slug}</strong>
				<span>ArtGod collection #{collection.collectionId} · OpenSea {collection.openseaSlug}</span>
				<span class="mono">{collection.contractAddress}</span>
				<span>Up to {formatBiddingMandateWeiAsEth(collection.maxUnitBidWei)} per NFT · up to {collection.maxQuantity} NFTs per offer</span>
				{#each policy.jobs.filter((job) => job.collectionId === collection.collectionId && job.status === TRADING_JOB_STATUS.Enabled) as job (job.jobId)}
					<div class="job-policy">
						<span>{job.target.targetKind === TRADING_JOB_TARGET_KIND.Token ? `Token #${job.target.tokenId}` : job.target.targetTraits.length ? job.target.targetTraits.map(formatTradingTraitCriterionLabel).join(' + ') : 'Collection offer'} · {job.target.quantity} NFT(s) per offer</span>
						<span>{formatBiddingMandateWeiAsEth(job.config.floorWei)}–{formatBiddingMandateWeiAsEth(job.config.ceilingWei)} per NFT</span>
						<small class="muted">Job {job.jobId} · revision {job.revision}</small>
					</div>
				{/each}
			</div>
		{/each}
		<p class="muted">Edit targets and bid limits in Userland. Each job keeps its own limits.</p>
	{/if}
</div>

<style>
	.canonical-bidding-policy { display: grid; gap: 0.6rem; max-width: 46rem; }
	h3, p { margin: 0; }
	h3 { font-size: 1rem; font-weight: normal; }
	.collection-policy { display: grid; gap: 0.25rem; border-top: 1px solid var(--c-blue); padding-top: 0.6rem; overflow-wrap: anywhere; }
	.job-policy { display: grid; gap: 0.2rem; padding-top: 0.5rem; }
	.pending-order { overflow-wrap: anywhere; }
</style>
