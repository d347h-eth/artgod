import { describe, expect, it } from "vitest";
import { BIDDER_TARGET_TYPE, type BidderJob } from "./market/strategy/job.js";
import { BiddingMandate } from "./bidding-mandate.js";
import { maxUint256 } from "viem";

const COLLECTION_ID = 7;
const COLLECTION_ADDRESS = "0x1111111111111111111111111111111111111111";
const OPENSEA_SLUG = "shared-contract-collection";

describe("BiddingMandate", () => {
    it("admits only the exact boot-authorized collection identity", () => {
        const mandate = createMandate();
        const job = createCollectionJob();

        expect(mandate.authorizesCollection(job)).toBe(true);
        expect(
            mandate.authorizesCollection({
                ...job,
                collectionAddress: ` ${COLLECTION_ADDRESS.toUpperCase()} `,
                collectionSlug: ` ${OPENSEA_SLUG.toUpperCase()} `,
            }),
        ).toBe(true);
        for (const identity of [
            { ...job, collectionId: COLLECTION_ID + 1 },
            {
                ...job,
                collectionAddress: "0x2222222222222222222222222222222222222222",
            },
            { ...job, collectionSlug: "other-opensea-collection" },
            { ...job, collectionSlug: null },
            { ...job, collectionSlug: "" },
        ]) {
            expect(mandate.authorizesCollection(identity)).toBe(false);
            if (identity.collectionSlug !== null) {
                expect(() =>
                    mandate.assertOfferAuthorized(
                        {
                            ...job,
                            ...identity,
                            collectionSlug: identity.collectionSlug,
                        },
                        20n,
                    ),
                ).toThrow();
            }
        }
    });

    it("keeps collection admission separate from final offer caps", () => {
        const job = createCollectionJob();
        job.target = { type: BIDDER_TARGET_TYPE.Collection, quantity: 3 };

        expect(createMandate().authorizesCollection(job)).toBe(true);
        expect(() => createMandate().assertOfferAuthorized(job, 30n)).toThrow(
            "quantity 3 exceeds cap 2",
        );
    });

    it("allows empty recovery authority while denying every offer", () => {
        const mandate = BiddingMandate.parse(
            { ...serializedMandate(), collections: [] },
            1,
        );
        expect(mandate.snapshot().collections).toEqual([]);
        expect(mandate.hasOfferAuthority()).toBe(false);
        expect(() =>
            mandate.assertOfferAuthorized(createCollectionJob(), 1n),
        ).toThrow("is not authorized");
    });
    it("authorizes only the exact collection identity within quantity and unit caps", () => {
        const mandate = createMandate();
        expect(mandate.hasOfferAuthority()).toBe(true);
        const job = createCollectionJob();

        expect(() => mandate.assertOfferAuthorized(job, 20n)).not.toThrow();
        expect(() =>
            mandate.assertOfferAuthorized(
                { ...job, collectionId: COLLECTION_ID + 1 },
                20n,
            ),
        ).toThrow("is not authorized");
        expect(() =>
            mandate.assertOfferAuthorized(
                { ...job, collectionSlug: "other-opensea-collection" },
                20n,
            ),
        ).toThrow("OpenSea slug does not match");
    });

    it("rejects quantity and per-unit price above the native collection caps", () => {
        const mandate = createMandate();
        const job = createCollectionJob();

        expect(() =>
            mandate.assertOfferAuthorized(
                {
                    ...job,
                    target: {
                        type: BIDDER_TARGET_TYPE.Collection,
                        quantity: 3,
                    },
                },
                30n,
            ),
        ).toThrow("quantity 3 exceeds cap 2");
        expect(() => mandate.assertOfferAuthorized(job, 21n)).toThrow(
            "exceeds unit cap 10 for quantity 2",
        );
    });

    it("rejects an envelope mandate for a different chain", () => {
        expect(() => BiddingMandate.parse(serializedMandate(), 10)).toThrow(
            "does not match envelope chain",
        );
    });

    it("exposes a non-secret copy of the exact enforced collection authority", () => {
        expect(createMandate().snapshot()).toEqual({
            chainId: 1,
            startPolicy: {
                wethAllowanceCapWei: "100",
                trustOpenSeaSignedZoneTraitOffers: true,
                wethApproval: {
                    minPriorityFeePerGasWei: "1",
                    maxFeePerGasWei: "10",
                    maxTotalGasFeeWei: "1000",
                    pendingNoncePolicy: "fail",
                },
                onchainCancelMaxGasFeeWei: "2000",
            },
            collections: [
                {
                    collectionId: COLLECTION_ID,
                    contractAddress: COLLECTION_ADDRESS,
                    openseaSlug: OPENSEA_SLUG,
                    maxUnitBidWei: "10",
                    maxQuantity: 2,
                },
            ],
        });
    });

    it("accepts zero allowance and zero onchain cancel cap and exposes typed policy authority", () => {
        const raw = serializedMandate();
        raw.startPolicy.wethAllowanceCapWei = "0";
        raw.startPolicy.onchainCancelMaxGasFeeWei = "0";
        const mandate = BiddingMandate.parse(raw, 1);

        expect(mandate.startPolicy.wethAllowanceCapWei).toBe(0n);
        expect(mandate.startPolicy.onchainCancelMaxGasFeeWei).toBe(0n);
        expect(mandate.startPolicy.wethApproval.maxFeePerGasWei).toBe(10n);
        expect(mandate.startPolicy.trustOpenSeaSignedZoneTraitOffers).toBe(
            true,
        );
    });

    it("freezes the parsed generation authority at runtime", () => {
        const mandate = createMandate();

        expect(Object.isFrozen(mandate)).toBe(true);
        expect(Object.isFrozen(mandate.startPolicy)).toBe(true);
        expect(Object.isFrozen(mandate.startPolicy.wethApproval)).toBe(true);

        const snapshot = mandate.snapshot();
        snapshot.startPolicy.wethAllowanceCapWei = "999";
        snapshot.collections[0]!.maxUnitBidWei = "999";

        expect(mandate.startPolicy.wethAllowanceCapWei).toBe(100n);
        expect(mandate.snapshot().collections[0]!.maxUnitBidWei).toBe("10");
    });

    it.each([
        ["missing policy", undefined],
        [
            "non-canonical allowance",
            {
                ...serializedStartPolicy(),
                wethAllowanceCapWei: "01",
            },
        ],
        [
            "overflow allowance",
            {
                ...serializedStartPolicy(),
                wethAllowanceCapWei: (maxUint256 + 1n).toString(),
            },
        ],
        [
            "zero priority fee",
            {
                ...serializedStartPolicy(),
                wethApproval: {
                    ...serializedStartPolicy().wethApproval,
                    minPriorityFeePerGasWei: "0",
                },
            },
        ],
        [
            "priority above max fee",
            {
                ...serializedStartPolicy(),
                wethApproval: {
                    ...serializedStartPolicy().wethApproval,
                    minPriorityFeePerGasWei: "11",
                },
            },
        ],
        [
            "unsupported pending nonce policy",
            {
                ...serializedStartPolicy(),
                wethApproval: {
                    ...serializedStartPolicy().wethApproval,
                    pendingNoncePolicy: "replace",
                },
            },
        ],
        [
            "non-canonical onchain cancel gas fee",
            {
                ...serializedStartPolicy(),
                onchainCancelMaxGasFeeWei: "01",
            },
        ],
    ])("rejects %s", (_label, startPolicy) => {
        expect(() =>
            BiddingMandate.parse({ ...serializedMandate(), startPolicy }, 1),
        ).toThrow();
    });
});

function createMandate(): BiddingMandate {
    return BiddingMandate.parse(serializedMandate(), 1);
}

function serializedMandate() {
    return {
        chainId: 1,
        startPolicy: serializedStartPolicy(),
        collections: [
            {
                collectionId: COLLECTION_ID,
                artgodSlug: "shared-contract-art",
                contractAddress: COLLECTION_ADDRESS,
                openseaSlug: OPENSEA_SLUG,
                maxUnitBidWei: "10",
                maxQuantity: 2,
            },
        ],
    };
}

function serializedStartPolicy() {
    return {
        wethAllowanceCapWei: "100",
        trustOpenSeaSignedZoneTraitOffers: true,
        wethApproval: {
            minPriorityFeePerGasWei: "1",
            maxFeePerGasWei: "10",
            maxTotalGasFeeWei: "1000",
            pendingNoncePolicy: "fail",
        },
        onchainCancelMaxGasFeeWei: "2000",
    };
}

function createCollectionJob(): BidderJob {
    return {
        id: "mandate-test-job",
        revision: 1,
        network: "eth",
        collectionId: COLLECTION_ID,
        collectionAddress: COLLECTION_ADDRESS,
        collectionSlug: OPENSEA_SLUG,
        target: {
            type: BIDDER_TARGET_TYPE.Collection,
            quantity: 2,
        },
        config: {
            floor: 1n,
            ceiling: 10n,
            delta: 1n,
        },
        state: {},
    };
}
