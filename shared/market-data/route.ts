import { embeddedPassiveMarkets } from "../extensions/built-ins.js";
import { normalizeEvmTokenId } from "../evm/token-id.js";
import {
    openseaItemHref,
    openseaCollectionHref,
    ORDERBOOK_VENUE,
    type PassiveMarketRoute,
} from "./orders.js";

type MarketSource = {
    venue: string;
    confirmedAt: number;
    nativeId?: string;
};

type MarketRouteInput = MarketSource & {
    slug: string | null;
    chainId: number;
    contract: string;
    chainSlug: string | null;
    tokenId: string | null;
};

// Only locally verified marketplace bindings can supply navigation targets.
function marketHref(input: MarketRouteInput): string | null {
    const { venue, slug, chainId, contract, chainSlug, tokenId } = input;
    if (venue === ORDERBOOK_VENUE.OpenSea) {
        return tokenId === null
            ? openseaCollectionHref(slug)
            : openseaItemHref({
                  chainSlug,
                  collectionAddress: contract,
                  tokenId,
              });
    }
    const market = embeddedPassiveMarkets(chainId).find(
        (m) => m.venue === venue && m.slug === slug && m.contract === contract,
    );
    if (!market) return null;
    const item = normalizeEvmTokenId(tokenId);
    if (!market.tokenQueryParam || item === null) return market.publicUrl;
    const url = new URL(market.publicUrl);
    url.searchParams.set(market.tokenQueryParam, item);
    return url.href;
}

export function passiveMarketAttribution({
    venue,
    confirmedAt,
    nativeId,
}: MarketSource) {
    return {
        venue,
        confirmedAt: confirmedAt > 0 ? confirmedAt : null,
        ...(nativeId ? { nativeId } : {}),
    };
}

export function passiveMarketRoute(
    input: MarketRouteInput,
): PassiveMarketRoute {
    return { ...passiveMarketAttribution(input), href: marketHref(input) };
}
