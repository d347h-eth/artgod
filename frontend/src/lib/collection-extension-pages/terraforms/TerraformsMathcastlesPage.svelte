<script lang="ts">
	import { TERRAFORMS_HYPERCASTLE_LEVELS } from '@artgod/shared/extensions/terraforms';
	import { page } from '$app/state';
	import type { CollectionExtensionPageProps } from '$lib/collection-extension-pages/types';
	import {
		blockExplorerAddressHref,
		blockExplorerBlockHref,
		blockExplorerTransactionHref
	} from '$lib/marketplace-links';
	import { burstHref, MATHCASTLES_BURSTS, selectedBurst } from './mathcastles';
	import {
		DEPLOYER_TRANSACTIONS,
		MATHCASTLES_THROUGH_BLOCK,
		MATHCASTLES_THROUGH_DATE,
		TERRAFORMS_DEPLOYER,
		type DeployerTransaction
	} from './mathcastles-transactions';

	let { blockExplorer, chain }: CollectionExtensionPageProps = $props();
	const url = $derived(new URL(page.url.href));
	const active = $derived(selectedBurst(url));
	const totalCreated = DEPLOYER_TRANSACTIONS.filter((tx) => tx.contract).length;
	const day = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
	const month = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
	const yearStart = Number(MATHCASTLES_BURSTS[0].date.slice(0, 4));
	const years = Array.from(
		{ length: Number(MATHCASTLES_THROUGH_DATE.slice(0, 4)) - yearStart + 1 },
		(_, index) => yearStart + index
	);

	function dateLabel(date: string) {
		return day.format(new Date(date));
	}
</script>

{#snippet transaction(tx: DeployerTransaction, label: string)}
	<div class="record">
		<a
			href={blockExplorerTransactionHref(tx.hash, blockExplorer) ?? undefined}
			target="_blank"
			rel="noopener noreferrer"
			title={tx.hash}
		><time datetime={tx.at}>{dateLabel(tx.at)} {tx.at.slice(11, 19)}</time></a>
		{#if tx.contract}
			<a
				href={blockExplorerAddressHref(tx.contract, blockExplorer) ?? undefined}
				target="_blank"
				rel="noopener noreferrer"
				title={tx.contract}
			>{label}</a>
		{:else}
			<span>{label}</span>
		{/if}
	</div>
{/snippet}

<section class="panel-content studio" aria-label="Mathcastles">
	<header>
		<p>
			<a href="https://x.com/mathcastles" target="_blank" rel="noopener noreferrer">Mathcastles</a>
			is the studio of
			<a href="https://x.com/0x113d" target="_blank" rel="noopener noreferrer">0x113d</a> and
			<a href="https://x.com/xaltgeist" target="_blank" rel="noopener noreferrer">xaltgeist</a>.
			Their first collection, Terraforms,
			maps the {TERRAFORMS_HYPERCASTLE_LEVELS.length} levels of the Hypercastle in code that
			runs on {chain.name}.
		</p>
		<div class="account">
			Terraforms Deployer
			<a href={blockExplorerAddressHref(TERRAFORMS_DEPLOYER, blockExplorer) ?? undefined}
				target="_blank" rel="noopener noreferrer">{TERRAFORMS_DEPLOYER}</a>
		</div>
	</header>
	<div class="history">
		<nav id="timeline" aria-label="Deployer timeline">
			<h2>{DEPLOYER_TRANSACTIONS.length} outgoing transactions</h2>
			<div class="legend">
				<span><i class="creation"></i> {totalCreated} contracts created</span>
				<span><i></i> {DEPLOYER_TRANSACTIONS.length - totalCreated} calls and transfers</span>
			</div>
			{#each years as year (year)}
				{@const bursts = MATHCASTLES_BURSTS.filter((burst) => burst.date.startsWith(String(year)))}
				<div class="year">{year}</div>
				{#each bursts as burst (burst.date)}
					{#snippet entry()}
						{#if burst.date.slice(0, 7) === burst.endDate.slice(0, 7)}
							<time datetime={burst.date}>{dateLabel(burst.date)}</time>
						{:else}
							<span>
								<time datetime={burst.date}>{month.format(new Date(burst.date))}</time>–<time
									datetime={burst.endDate}>{month.format(new Date(burst.endDate))}</time>
							</span>
						{/if}
						<span>{burst.name}</span>
						<span class="marks" aria-hidden="true">
							{#each burst.transactions as tx (tx.nonce)}
								<i class:creation={tx.contract}></i>
							{/each}
						</span>
						<span class="count">{burst.transactions.length}</span>
					{/snippet}
					{#if burst === active}
						<div class="entry" aria-current="date">{@render entry()}</div>
					{:else}
						<a class="entry" href="{burstHref(url, burst.date)}#story">{@render entry()}</a>
					{/if}
				{:else}
					<div class="quiet">No outgoing transactions</div>
				{/each}
			{/each}
			<p class="cutoff">Through {dateLabel(MATHCASTLES_THROUGH_DATE)} {MATHCASTLES_THROUGH_DATE.slice(0, 4)} ·
				<a href={blockExplorerBlockHref(MATHCASTLES_THROUGH_BLOCK, blockExplorer) ?? undefined}
					target="_blank" rel="noopener noreferrer">block {MATHCASTLES_THROUGH_BLOCK.toLocaleString('en-US')}</a>
			</p>
		</nav>
		<article id="story" aria-labelledby="burst-title">
			<a class="return" href="#timeline">↑ timeline</a>
			<div class="period">
				{active.name} · {dateLabel(active.date)}{active.endDate !== active.date ? ' – ' + dateLabel(active.endDate) : ''} {active.date.slice(0, 4)}
			</div>
			<h2 id="burst-title">{active.title}</h2>
			<p class="story">{active.story}</p>
			{#if active.posts}
				<div class="token-detail-sources posts" role="group" aria-labelledby="post-author">
					<span id="post-author">{active.posts.author} on X</span>
					{#each active.posts.links as post (post.href)}
						<a href={post.href} target="_blank" rel="noopener noreferrer">
							{post.label}<span aria-hidden="true">↗</span>
						</a>
					{/each}
				</div>
			{/if}
			<h3>
				{active.transactions.length} {active.transactions.length === 1 ? 'transaction' : 'transactions'} ·
				{active.deployments} {active.deployments === 1 ? 'contract' : 'contracts'} created · UTC
			</h3>
			{#each active.steps as step (step.transactions[0].nonce)}
				{#if step.transactions.length === 1}
					{@render transaction(step.transactions[0], step.label)}
				{:else}
					{@const start = step.transactions[0].at}
					<details>
						<summary>
							<time datetime={start}>{dateLabel(start)} {start.slice(11, 19)}</time>
							<span>{step.label} ({step.transactions.length})</span>
						</summary>
						{#each step.transactions as tx, index (tx.nonce)}
							{@render transaction(tx, step.actions[index])}
						{/each}
					</details>
				{/if}
			{/each}
		</article>
	</div>
</section>

<style>
	.studio {
		max-width: 72rem;
		margin: 1rem auto;
		font-size: 0.875rem;
		line-height: 1.5;
	}
	h2, h3 {
		font-weight: bold;
	}
	header p {
		color: var(--c-sand);
		max-width: 80ch;
		margin: 0.25rem 0 0.65rem;
	}
	.account {
		overflow-wrap: anywhere;
	}
	.history {
		display: grid;
		grid-template-columns: 34rem minmax(0, 1fr);
		align-items: start;
		gap: 2.5rem;
		margin-top: 1.75rem;
	}
	.legend, .cutoff, .quiet, .year, h3 {
		font-size: 0.78rem;
		color: var(--c-sand);
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 1rem;
		margin: 0.4rem 0 1rem;
	}
	i {
		display: inline-block;
		background: var(--c-cyan);
		width: 2px;
		height: 0.85rem;
		vertical-align: middle;
	}
	i.creation {
		background: var(--c-pink);
		height: 1.25rem;
	}
	.year {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin: 0.4rem 0 0.15rem;
		font-weight: bold;
	}
	.year::after {
		content: '';
		flex: 1;
		border-top: 1px solid color-mix(in srgb, var(--c-blue) 38%, transparent);
	}
	.entry {
		display: grid;
		align-items: center;
		grid-template-columns: 8ch 1fr 12.2rem 2ch;
		gap: 0.75rem;
		min-height: 2.1rem;
	}
	.entry[aria-current], .period {
		color: var(--c-orange);
		font-weight: bold;
	}
	.marks {
		display: flex;
		gap: 1px;
		align-items: center;
	}
	.entry:hover:not([aria-current]) i, .entry:focus-visible i {
		background: var(--c-yellow);
	}
	.count {
		text-align: right;
	}
	.quiet {
		padding: 0.3rem 0;
	}
	.cutoff {
		margin-top: 1rem;
	}
	article h2 {
		font-size: 1.15rem;
		margin: 0.55rem 0;
	}
	.story {
		line-height: 1.65;
		color: var(--c-sand);
	}
	.posts {
		justify-content: flex-start;
		margin-top: 0.6rem;
		color: var(--c-sand);
	}
	h3 {
		margin: 1.4rem 0 0.5rem;
	}
	.record, summary {
		padding: 0.32rem 0;
		font-size: 0.8rem;
		display: grid;
		grid-template-columns: 16ch 1fr;
		gap: 1rem;
	}
	summary {
		cursor: pointer;
		color: var(--c-cyan);
	}
	summary span::before {
		content: '▸ ';
	}
	details[open] summary span::before {
		content: '▾ ';
	}
	details .record {
		padding-left: 0.65rem;
		border-left: 1px solid var(--c-blue);
	}
	summary:hover, summary:focus-visible, a:focus-visible {
		color: var(--c-yellow);
	}
	.return {
		display: none;
	}
	nav, article {
		scroll-margin-top: 1rem;
	}
	@media (max-width: 67rem) {
		.studio {
			max-width: 36rem;
		}
		.history {
			grid-template-columns: minmax(0, 1fr);
			gap: 1.5rem;
		}
		.return {
			display: inline-block;
			margin-bottom: 0.6rem;
		}
	}
	@media (max-width: 38rem) {
		.studio {
			margin-block: 0;
			font-size: 0.8rem;
		}
		.entry {
			grid-template-columns: 8ch 1fr 2ch;
			gap: 0.1rem 0.65rem;
			min-height: 2.9rem;
			align-content: center;
		}
		.marks {
			grid-column: 2 / -1;
			grid-row: 2;
			flex-wrap: wrap;
		}
		i, i.creation {
			height: 0.55rem;
		}
		.record, summary {
			gap: 0.45rem;
		}
	}
</style>
