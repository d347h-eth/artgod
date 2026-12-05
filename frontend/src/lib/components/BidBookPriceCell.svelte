<script lang="ts">
	import { marketRouteTitle } from '$lib/market-price';
	import { ORDERBOOK_VENUE } from '@artgod/shared/market-data/orders';
	import type { ApiBiddingBidBookRow } from '$lib/api-types';
	import { TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND } from '@artgod/shared/types';

	type MaybePromise<T> = T | Promise<T>;

	let {
		bid,
		quantityPrefix,
		price,
		actionLabel = null,
		onSelect = null
	}: {
		bid: ApiBiddingBidBookRow;
		quantityPrefix: string | null;
		price: string;
		actionLabel?: string | null;
		onSelect?: ((bid: ApiBiddingBidBookRow) => MaybePromise<void>) | null;
	} = $props();

	const canShowAction = $derived(actionLabel !== null && onSelect !== null);

	function hasOpenSeaOrderHash(): boolean {
		return bid.materialization.kind === TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.MarketBid &&
			(!bid.route || bid.route.venue === ORDERBOOK_VENUE.OpenSea);
	}

	function ownIntentJobId(): string | null {
		return bid.materialization.kind ===
			TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.OwnJobIntent
			? bid.materialization.jobId
			: null;
	}
</script>

<td class="mono bid-book-price bid-book-col-right">
	{#if hasOpenSeaOrderHash()}
		<span hidden data-open-sea-order-hash={bid.route?.nativeId ?? bid.orderId}></span>
	{:else if ownIntentJobId()}
		<span hidden data-bidding-job-id={ownIntentJobId()}></span>
	{/if}
	<span class="bid-book-price-value">
		<span
			class="bid-book-price-quantity"
			class:bid-book-price-quantity-empty={quantityPrefix === null}
		>
			{quantityPrefix ?? ''}
		</span>
		{#if bid.route?.href}
			<a
				class="bid-book-price-amount"
				href={bid.route.href}
				title={marketRouteTitle(bid.route, 'offer')}
				target="_blank"
				rel="noreferrer noopener"
			>{price}</a>
		{:else}
			<span class="bid-book-price-amount">{price}</span>
		{/if}
	</span>
	{#if canShowAction}
		<button
			type="button"
			class="button-link bid-book-row-action"
			onclick={() => void onSelect?.(bid)}
		>
			{actionLabel}
		</button>
	{/if}
</td>
