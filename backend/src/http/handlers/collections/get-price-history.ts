import { catalogRequest } from "../../common/trait-catalog-query.js";
import type { FastifyRequest } from "fastify";
import { PRICE_HISTORY_QUERY } from "@artgod/shared/http/collection-routes";
import type { GetPriceHistoryPort } from "../../../application/use-cases/collections/get-price-history.js";
import {
    getSearchParams,
    parseTraits,
    parseTraitRanges,
} from "../../common/request-query.js";

export type GetPriceHistoryRoute = {
    Params: { chain_ref: string; collection_ref: string };
};
export class GetPriceHistoryHttpAdapter {
    constructor(
        private readonly prices: {
            getPriceHistory(
                ...args: Parameters<GetPriceHistoryPort["getPriceHistory"]>
            ):
                | ReturnType<GetPriceHistoryPort["getPriceHistory"]>
                | Promise<ReturnType<GetPriceHistoryPort["getPriceHistory"]>>;
        },
    ) {}
    readonly handle = async (request: FastifyRequest<GetPriceHistoryRoute>) => {
        const query = getSearchParams(request);
        return this.prices.getPriceHistory({
            ...catalogRequest(request),
            chainRef: request.params.chain_ref,
            collectionRef: request.params.collection_ref,
            bucket: query.get(PRICE_HISTORY_QUERY.Bucket) ?? undefined,
            range: query.get(PRICE_HISTORY_QUERY.Range) ?? undefined,
            tokenId: query.get(PRICE_HISTORY_QUERY.TokenId) ?? undefined,
            traits: parseTraits(query),
            traitRanges: parseTraitRanges(query),
        });
    };
}
