<script lang="ts">
	import type { Snippet } from 'svelte';
	import TokenGridRetry from './TokenGridRetry.svelte';

	type MaybePromise<T> = T | Promise<T>;

	let {
		resultsSummary,
		resultsPending = false,
		readFailed = false,
		totalItems,
		rangeStart,
		rangeEnd,
		totalPages,
		visibleStartPage,
		visibleEndPage,
		remainingItems,
		pagesLoaded,
		hasPreviousPage,
		previousHref = '#',
		previousBusy = false,
		onPrevious,
		hasNextPage,
		nextHref = '#',
		nextBusy = false,
		onNext,
		endLabel,
		footerClass = '',
		actions,
		leftActions,
		rightActions,
		children
	}: {
		resultsSummary: string;
		resultsPending?: boolean;
		readFailed?: boolean;
		totalItems: number;
		rangeStart: number;
		rangeEnd: number;
		totalPages: number;
		visibleStartPage: number;
		visibleEndPage: number;
		remainingItems: number;
		pagesLoaded: number;
		hasPreviousPage: boolean;
		previousHref?: string;
		previousBusy?: boolean;
		onPrevious: (event: MouseEvent) => MaybePromise<void>;
		hasNextPage: boolean;
		nextHref?: string;
		nextBusy?: boolean;
		onNext: (event: MouseEvent) => MaybePromise<void>;
		endLabel: string;
		footerClass?: string;
		actions?: Snippet;
		leftActions?: Snippet;
		rightActions?: Snippet;
		children: Snippet;
	} = $props();

	function footerClasses(): string {
		return ['panel-footer', footerClass].filter(Boolean).join(' ');
	}

	function handlePrevious(event: MouseEvent): void {
		void onPrevious(event);
	}

	function handleNext(event: MouseEvent): void {
		void onNext(event);
	}
</script>

<div class="results-toolbar">
	<div class="results-toolbar-left">
		{#if readFailed}
			<TokenGridRetry />
		{:else}
			<span class="mono token-results-summary" role="status" aria-busy={resultsPending}>
				<span class:token-grid-stale={resultsPending}>{resultsSummary}</span>
			</span>
		{/if}
		{#if hasPreviousPage}
			<a
				class="button-link"
				href={previousHref}
				aria-busy={previousBusy}
				class:token-grid-stale={resultsPending}
				inert={resultsPending}
				onclick={handlePrevious}>load previous</a
			>
		{/if}
		{#if leftActions}
			{@render leftActions()}
		{:else if actions}
			{@render actions()}
		{/if}
	</div>
	{#if rightActions}
		<div class="results-toolbar-actions">
			{@render rightActions()}
		</div>
	{/if}
</div>

<div aria-busy={resultsPending && !readFailed} inert={resultsPending} class:token-grid-stale={resultsPending}>
	{@render children()}
</div>

<footer class={footerClasses()} class:token-grid-stale={resultsPending} inert={resultsPending}>
	<div class="pagination-summary">
		{#if totalItems === 0}
			<span class="muted">showing 0 of 0</span>
		{:else}
			<span class="mono">showing {rangeStart}-{rangeEnd} of {totalItems}</span>
			{#if visibleStartPage > 0 && visibleEndPage > 0}
				{#if visibleStartPage === visibleEndPage}
					<span class="muted">page {visibleStartPage} / {totalPages}</span>
				{:else}
					<span class="muted">pages {visibleStartPage}-{visibleEndPage} / {totalPages}</span>
				{/if}
			{/if}
			<span class="muted">{remainingItems} left</span>
			{#if pagesLoaded > 1}
				<span class="muted">loaded {pagesLoaded} pages</span>
			{/if}
		{/if}
	</div>
	{#if hasNextPage}
		<a class="button-link" href={nextHref} aria-busy={nextBusy} onclick={handleNext}>load next</a>
	{:else}
		<span class="muted">{endLabel}</span>
	{/if}
</footer>
