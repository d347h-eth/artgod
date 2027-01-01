import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import {
    BIDDER_TARGET_TYPE,
    bidderTargetRequiresOpenSeaSignedZoneTrust,
} from "./job.js";

describe("bidder target policy", () => {
    it("requires SignedZone trust for collection offers on restricted scopes but keeps exact tokens independent", () => {
        for (const scope of [
            COLLECTION_TOKEN_SCOPE_KIND.TokenRange,
            COLLECTION_TOKEN_SCOPE_KIND.ExplicitTokenIds,
        ]) {
            assert.equal(
                bidderTargetRequiresOpenSeaSignedZoneTrust(
                    { type: BIDDER_TARGET_TYPE.Collection, quantity: 1 },
                    scope,
                ),
                true,
            );
            assert.equal(
                bidderTargetRequiresOpenSeaSignedZoneTrust(
                    { type: BIDDER_TARGET_TYPE.Token, tokenId: "1" },
                    scope,
                ),
                false,
            );
        }
    });
    it("requires SignedZone trust only for trait-scoped targets on full-contract collections", () => {
        assert.equal(
            bidderTargetRequiresOpenSeaSignedZoneTrust(
                {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: "1",
                },
                COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            ),
            false,
        );
        assert.equal(
            bidderTargetRequiresOpenSeaSignedZoneTrust(
                {
                    type: BIDDER_TARGET_TYPE.Collection,
                    quantity: 1,
                },
                COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            ),
            false,
        );
        assert.equal(
            bidderTargetRequiresOpenSeaSignedZoneTrust(
                {
                    type: BIDDER_TARGET_TYPE.Collection,
                    quantity: 1,
                    traits: [{ type: "Mode", value: "Terrain" }],
                },
                COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            ),
            true,
        );
        assert.equal(
            bidderTargetRequiresOpenSeaSignedZoneTrust(
                {
                    type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                    quantity: 1,
                    targetTrait: { type: "Mode", value: "Terrain" },
                    competitorTraits: [],
                },
                COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            ),
            true,
        );
    });
});
