import assert from "node:assert/strict";
import { buildTokenDetailPath } from "../../../shared/http/collection-routes.ts";
import {
    COLLECTION_DETAIL_QUERY_PARAMS,
    TOKEN_BROWSER_STATUS,
} from "../../../shared/types/browse.ts";
import {
    ORDERBOOK_VENUE,
    ORDER_SOURCE_STATUS,
} from "../../../shared/market-data/orders.ts";
import { createOperatorHttp } from "./operator-http.mjs";
import { assertPassiveMarketBidBook } from "./passive-bid-book.mjs";

export const HTTP_PROJECTION_PROPERTY = Object.freeze({
    Input: "http-projection-validated-input",
    Collection: "http-projection-collection-token-membership",
    Owner: "http-projection-canonical-token-holder",
    Metadata: "http-token-metadata",
    Ask: "http-projection-current-ask",
    BidBook: "http-projection-passive-market-membership",
});

/** The collection API defaults to listed-only. A complete projection still
 * needs both canonical tokens when every ask has disappeared. */
export function buildFullCollectionProjectionUrl(collectionUrl) {
    const url = new URL(collectionUrl);
    assert.equal(
        url.search,
        "",
        "Full collection projection needs an unfiltered base URL",
    );
    assert.equal(url.hash, "");
    url.searchParams.set(
        COLLECTION_DETAIL_QUERY_PARAMS.TokenStatus,
        TOKEN_BROWSER_STATUS.All,
    );
    return url.href;
}

export class HttpProjectionFailure extends Error {
    constructor(property, evidence, cause) {
        super(
            `${property}: ${String(cause?.message ?? cause).slice(0, 2048)}`,
            { cause },
        );
        this.name = "HttpProjectionFailure";
        this.failureProperty = property;
        this.simulation = { ...cause?.simulation, httpProjection: evidence };
    }
}

const bounded = (value) =>
    value === null ? null : String(value).slice(0, 128);
const summary = (token) => ({
    tokenId: bounded(token.tokenId),
    currentHolder: bounded(token.currentHolder),
    listingPrice: bounded(token.listingPrice),
    listingCurrency: bounded(token.listingCurrency),
});

function assertIdentity(response, ledger) {
    assert.equal(response.chain.publicChainId, ledger.chainId);
    assert.equal(response.collection.slug, ledger.collectionSlug);
    assert.equal(
        response.collection.address.toLowerCase(),
        ledger.addresses.nft.toLowerCase(),
    );
}

export function openSeaAsk(ledger) {
    const order = ledger.orders.listing;
    const payment = order.components.consideration[0];
    return {
        price: String(payment.startAmount),
        currency: payment.token.toLowerCase(),
        venue: ORDERBOOK_VENUE.OpenSea,
        nativeId: order.orderHash,
        href: `https://opensea.io/item/ethereum/${ledger.addresses.nft}/${order.tokenId}`,
    };
}

export function assertAsk(token, expected) {
    assert.equal(token.listingPrice, expected?.price ?? null);
    assert.equal(
        token.listingCurrency?.toLowerCase() ?? token.listingCurrency,
        expected?.currency ?? null,
    );
    if (!expected) {
        assert.equal(token.listingRoute, null);
        return;
    }
    const route = token.listingRoute;
    assert.equal(route?.venue, expected.venue);
    assert.equal(route.nativeId, expected.nativeId);
    assert.equal(route.href, expected.href);
    assert.ok(Number.isSafeInteger(route.confirmedAt) && route.confirmedAt > 0);
}

/** Final passive HTTP projection of an independently checked fixed chain cut.
 * Terminal/source-inactive orders stay hidden without earning fresh proof credit.
 */
export async function assertHttpProjection({
    origin,
    chainRef,
    collectionRef,
    ledger,
    branch,
    head,
    expectedSourceStatuses = {},
    retainedCancellation = false,
    metadataDocuments,
    collectionHttp,
    fetchFn = fetch,
}) {
    let property = HTTP_PROJECTION_PROPERTY.Input;
    const evidence = { branch, head, tokens: [], passed: false };
    try {
        const state = ledger.stateAt(branch, head);
        const tokenIds = [...state.owners.keys()].sort();
        assert.equal(
            tokenIds.length,
            2,
            "This fixture must expose both canonical ERC721 tokens",
        );
        const { listing, bid } = ledger.orders;
        const active = (order) =>
            (expectedSourceStatuses[order.orderHash] ??
                ORDER_SOURCE_STATUS.Active) === ORDER_SOURCE_STATUS.Active;
        const askVisible =
            active(listing) &&
            state.owners.get(listing.tokenId) === listing.maker;
        const bidVisible =
            active(bid) &&
            !retainedCancellation &&
            (state.counters.get(bid.maker) ?? 0n) === bid.components.counter;
        evidence.expectedAskVisible = askVisible;
        evidence.expectedBidVisible = bidVisible;
        const expectedAsk = askVisible ? openSeaAsk(ledger) : null;
        const http = createOperatorHttp({ origin, fetchFn });
        property = HTTP_PROJECTION_PROPERTY.Collection;
        assertIdentity(collectionHttp, ledger);
        assert.deepEqual(
            collectionHttp.tokens.items.map((token) => token.tokenId).sort(),
            tokenIds,
            "The complete two-token collection view must contain both tokens exactly once",
        );
        for (const tokenId of tokenIds) {
            const card = collectionHttp.tokens.items.find(
                (token) => token.tokenId === tokenId,
            );
            property = HTTP_PROJECTION_PROPERTY.Owner;
            const detail = await http.get(
                buildTokenDetailPath({
                    chainRef,
                    collectionRef,
                    tokenRef: tokenId,
                }),
            );
            assertIdentity(detail, ledger);
            evidence.tokens.push({
                ...summary(detail.token),
                collectionAsk: {
                    listingPrice: bounded(card.listingPrice),
                    listingCurrency: bounded(card.listingCurrency),
                },
            });
            assert.equal(detail.token.tokenId, tokenId);
            assert.equal(
                detail.token.currentHolder?.toLowerCase(),
                state.owners.get(tokenId),
            );
            property = HTTP_PROJECTION_PROPERTY.Metadata;
            const expected = JSON.parse(metadataDocuments[tokenId]);
            for (const actual of [card, detail.token]) {
                assert.equal(actual.name, expected.name);
                assert.equal(actual.hasMetadata, true);
                assert.deepEqual(
                    actual.attributes.map(({ key, value }) => ({ key, value })),
                    expected.attributes.map(({ trait_type, value }) => ({
                        key: trait_type,
                        value,
                    })),
                );
            }
            evidence.tokens.at(-1).metadata = expected;
            property = HTTP_PROJECTION_PROPERTY.Ask;
            const ask =
                tokenId === ledger.orders.listing.tokenId ? expectedAsk : null;
            assertAsk(detail.token, ask);
            assertAsk(card, ask);
            property = HTTP_PROJECTION_PROPERTY.BidBook;
            evidence.tokens.at(-1).market = await assertPassiveMarketBidBook({
                origin,
                chainRef,
                collectionRef,
                ledger,
                tokenRef: tokenId,
                expectedBidVisible:
                    bidVisible && tokenId === ledger.orders.bid.tokenId,
                fetchFn,
            });
        }
        evidence.passed = true;
        return evidence;
    } catch (cause) {
        throw new HttpProjectionFailure(property, evidence, cause);
    }
}
