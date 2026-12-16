<script lang="ts">
	import type { CanonicalBiddingPolicy } from '@artgod/shared/security/bidding-policy';
	import {
		TRADING_JOB_STATUS,
		TRADING_JOB_TARGET_KIND,
		formatTradingTraitCriterionLabel
	} from '@artgod/shared/types';
	import { formatBiddingChainIdentity, formatBiddingMandateWeiAsEth } from './bidding-policy-display';

	let { policy, botActive }: { policy: CanonicalBiddingPolicy; botActive: boolean } = $props();
	const pendingCount = $derived(policy.unresolvedLeases.length);
</script>

{#snippet field(label: string, value: string)}
	<div class="admin-setting-row">
		<dt class="admin-setting-label-cell">{label}</dt>
		<dd class="admin-setting-value">{value}</dd>
	</div>
{/snippet}

<h3>Userland bidding policy · {formatBiddingChainIdentity(policy.chain)}</h3>
<dl class="admin-setting-list">
	{#if policy.requestedRevision === 0}
		{@render field('policy', 'no saved revisions')}
	{:else}
		{@render field('requested revision', String(policy.requestedRevision))}
		{@render field('applied revision', policy.effectiveRevision === null ? 'awaiting bot' : String(policy.effectiveRevision))}
	{/if}
</dl>
{#if pendingCount}
	<p class="runtime-warn" role="status">
		{pendingCount === 1 ? '1 offer awaits' : `${pendingCount} offers await`} confirmation.
		Earlier limits still apply.
	</p>
	{#each policy.unresolvedLeases as lease (lease.leaseId)}
		<dl class="admin-setting-list">
			{@render field('wallet address', lease.makerAddress)}
			{@render field('order hash', lease.orderHash)}
			{@render field('order expires', new Date(lease.expiresAt * 1000).toLocaleString())}
		</dl>
	{/each}
	{#if policy.collections.length || botActive}
		<p class="muted">Keep the bidding bot running to check results, including after expiration.</p>
	{/if}
{/if}
{#if policy.legacyJobCount}
	<p class="runtime-warn" role="status">
		Save {policy.legacyJobCount} existing {policy.legacyJobCount === 1 ? 'job' : 'jobs'} again in connected Userland to authorize bidding.
	</p>
{/if}
{#if policy.invalidatedJobCount}
	<p class="runtime-warn" role="status">
		{policy.invalidatedJobCount === 1 ? '1 job needs review. Save it again in Userland.' : `${policy.invalidatedJobCount} jobs need review. Save them again in Userland.`}
	</p>
{/if}
{#if policy.collections.length === 0}
	{#if pendingCount}
		{#if !botActive}
			<p class="muted">No new offers are authorized. Start the bot to check the pending results.</p>
		{/if}
	{:else if !policy.legacyJobCount && !policy.invalidatedJobCount}
		<p class="muted">Save and enable a bidding job in connected Userland, then refresh.</p>
	{/if}
{:else}
	{#each policy.collections as collection (collection.collectionId)}
		<dl class="admin-setting-list">
			{@render field('collection', `${collection.name || collection.slug} · ArtGod collection ID #${collection.collectionId}`)}
			{@render field('OpenSea slug', collection.openseaSlug)}
			{@render field('contract address', collection.contractAddress)}
			{@render field('max per NFT', formatBiddingMandateWeiAsEth(collection.maxUnitBidWei))}
			{@render field('max NFTs per offer', String(collection.maxQuantity))}
		</dl>
		{#each policy.jobs.filter((job) => job.collectionId === collection.collectionId && job.status === TRADING_JOB_STATUS.Enabled) as job (job.jobId)}
			{@const target = job.target.targetKind === TRADING_JOB_TARGET_KIND.Token
				? `Token #${job.target.tokenId}`
				: job.target.targetTraits.length
					? job.target.targetTraits.map(formatTradingTraitCriterionLabel).join(' + ')
					: 'Collection offer'}
			<dl class="admin-setting-list">
				{@render field('target', target)}
				{@render field('NFTs per offer', String(job.target.quantity))}
				{@render field('bid range per NFT', `${formatBiddingMandateWeiAsEth(job.config.floorWei)}–${formatBiddingMandateWeiAsEth(job.config.ceilingWei)}`)}
				{@render field('job ID', `${job.jobId} · revision ${job.revision}`)}
			</dl>
		{/each}
	{/each}
{/if}
