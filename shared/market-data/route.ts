import { embeddedPassiveMarkets } from "../extensions/built-ins.js";
import { normalizeEvmTokenId } from "../evm/token-id.js";
import {
    openseaItemHref,
    openseaCollectionHref,
    ORDERBOOK_VENUE,
    type PassiveMarketRoute,
} from "./orders.js";

type MarketRouteInput = {
    venue: string;
    slug: string | null;
    chainId: number;
    contract: string;
    confirmedAt: number;
    chainSlug: string | null;
    tokenId: string | null;
    nativeId?: string;
    /** The NFT whose offers are being viewed, including broader qualifying offers. */
    viewedTokenId?: string | null;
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
    const item = normalizeEvmTokenId(tokenId ?? input.viewedTokenId);
    if (!market.tokenQueryParam || item === null) return market.publicUrl;
    const url = new URL(market.publicUrl);
    url.searchParams.set(market.tokenQueryParam, item);
    return url.href;
}

export function passiveMarketRoute(
    input: MarketRouteInput,
): PassiveMarketRoute {
    const { venue, confirmedAt, nativeId } = input;
    return {
        venue,
        confirmedAt: confirmedAt > 0 ? confirmedAt : null,
        href: marketHref(input),
        ...(nativeId ? { nativeId } : {}),
    };
}
