import { catalogRequest } from "../../common/trait-catalog-query.js";
import type { FastifyRequest } from "fastify";
import { COLLECTION_MEDIA_QUERY_PARAMS } from "@artgod/shared/extensions";
import type { GetPriceChartContextPort } from "../../../application/use-cases/collections/get-price-chart-context.js";
import {
    getSearchParams,
    parseMediaMode,
    parseMediaPreference,
    parseTraits,
    parseTraitRanges,
} from "../../common/request-query.js";

export type GetPriceChartContextRoute = {
    Params: { chain_ref: string; collection_ref: string };
};
export class GetPriceChartContextHttpAdapter {
    constructor(
        private readonly context: {
            getPriceChartContext(
                ...args: Parameters<
                    GetPriceChartContextPort["getPriceChartContext"]
                >
            ):
                | ReturnType<GetPriceChartContextPort["getPriceChartContext"]>
                | Promise<
                      ReturnType<
                          GetPriceChartContextPort["getPriceChartContext"]
                      >
                  >;
        },
    ) {}
    readonly handle = async (
        request: FastifyRequest<GetPriceChartContextRoute>,
    ) => {
        const query = getSearchParams(request);
        return this.context.getPriceChartContext({
            ...catalogRequest(request),
            chainRef: request.params.chain_ref,
            collectionRef: request.params.collection_ref,
            traits: parseTraits(query),
            traitRanges: parseTraitRanges(query),
            mediaMode: parseMediaMode(
                query.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaMode),
            ),
            mediaPreference: parseMediaPreference(
                query.get(COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference),
            ),
        });
    };
}
