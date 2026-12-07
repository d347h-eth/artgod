import {
	openseaItemHref,
	ORDERBOOK_VENUE,
	type PassiveMarketRoute
} from '@artgod/shared/market-data/orders';
import type { ApiTokenCard } from '$lib/api-types';
export function marketRouteTitle(route?: PassiveMarketRoute | null): string {
	if (!route) return 'ask';
	const venue =
		route.venue === ORDERBOOK_VENUE.OpenSea
			? 'OpenSea'
			: route.venue === ORDERBOOK_VENUE.Vvv
				? 'VVV'
				: route.venue;
	return route.confirmedAt === null
		? venue
		: `${venue} · confirmed ${new Date(route.confirmedAt).toISOString()}`;
}
export type MarketPriceItem = {
	label: string;
	title?: string | null;
} & ({ kind: 'ask'; href?: string | null } | { kind: 'bid' });

export type MarketPriceKind = MarketPriceItem['kind'];
export type AskMarketPrice = Extract<MarketPriceItem, { kind: 'ask' }>;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const WEI_BASE = 10n ** 18n;

// Formats a wei-denominated market price with an explicit currency label.
export function formatMarketPriceLabel(params: {
	rawPrice: string | null;
	currencyAddress?: string | null;
	currencySymbol?: string | null;
}): string | null {
	const amount = formatWeiAmount(params.rawPrice);
	if (!amount) return null;
	const currency =
		params.currencySymbol ?? currencyLabelFromAddress(params.currencyAddress ?? null);
	return currency ? `${amount} ${currency}` : amount;
}

// Builds the shared token-card ask-price presentation item.
export function buildAskMarketPrice(
	token: Pick<ApiTokenCard, 'tokenId' | 'listingPrice' | 'listingCurrency' | 'listingRoute'>,
	chainSlug: string | null = null,
	collectionAddress: string | null = null
): AskMarketPrice | null {
	const label = formatMarketPriceLabel({
		rawPrice: token.listingPrice,
		currencyAddress: token.listingCurrency
	});
	if (!label) return null;
	return {
		kind: 'ask',
		label,
		href: token.listingRoute
			? token.listingRoute.href
			: openseaItemHref({ chainSlug, collectionAddress, tokenId: token.tokenId }),
		title: marketRouteTitle(token.listingRoute)
	};
}

// Builds the shared token-card bid-price presentation item.
export function buildBidMarketPrice(params: {
	rawPrice: string | null;
	currencyAddress?: string | null;
	currencySymbol?: string | null;
	title?: string | null;
}): MarketPriceItem | null {
	const label = formatMarketPriceLabel({
		rawPrice: params.rawPrice,
		currencyAddress: params.currencyAddress ?? null,
		currencySymbol: params.currencySymbol ?? null
	});
	if (!label) return null;
	return {
		kind: 'bid',
		label,
		title: params.title ?? 'offer'
	};
}

function formatWeiAmount(rawPrice: string | null): string | null {
	if (!rawPrice || !/^\d+$/.test(rawPrice)) return null;
	const value = BigInt(rawPrice);
	const whole = value / WEI_BASE;
	const fraction = value % WEI_BASE;
	const fractionText = fraction.toString().padStart(18, '0').slice(0, 4).replace(/0+$/, '');
	return fractionText ? `${whole}.${fractionText}` : `${whole}`;
}

function currencyLabelFromAddress(currency: string | null): string | null {
	if (!currency) return null;
	return currency.toLowerCase() === ZERO_ADDRESS ? 'ETH' : 'WETH';
}
