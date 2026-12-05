import { embeddedPassiveMarkets } from "../extensions/built-ins.js";
import {
    openseaItemHref,
    openseaCollectionHref,
    ORDERBOOK_VENUE,
    type PassiveMarketRoute,
} from "./orders.js";

// Venue URLs are derived from the verified local binding. Source payloads cannot
// supply an arbitrary navigation target to the public frontend.
export function passiveMarketRoute(
    venue: string,
    slug: string | null,
    chainId: number,
    contract: string,
    confirmedAt: number,
    chainSlug: string | null,
    tokenId: string | null,
    nativeId?: string,
): PassiveMarketRoute {
    const href =
        venue === ORDERBOOK_VENUE.OpenSea
            ? tokenId === null
                ? openseaCollectionHref(slug)
                : openseaItemHref({
                      chainSlug,
                      collectionAddress: contract,
                      tokenId,
                  })
            : (embeddedPassiveMarkets(chainId).find(
                  (m) =>
                      m.venue === venue &&
                      m.slug === slug &&
                      m.contract === contract,
              )?.publicUrl ?? null);
    return {
        venue,
        confirmedAt: confirmedAt > 0 ? confirmedAt : null,
        href,
        ...(nativeId ? { nativeId } : {}),
    };
}
