import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import type { Hex } from "viem";
import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import {
    OPEN_SEA_OFFER_DURATION_BOUNDS,
    MAX_BIDDING_QUANTITY,
} from "@artgod/shared/config/bidding";
import { OPEN_SEA_ERROR_CODE } from "@artgod/shared/trading/open-sea-error-codes";
import {
    extractSeaportOrderComponentsFromRawOrder,
    hashSeaportOrderComponents,
} from "@artgod/shared/evm/seaport-order-components";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import { BIDDING_DEFAULT_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS } from "../../config/bidding-defaults.js";
import { BiddingStartPolicy } from "../../domain/bidding-start-policy.js";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
} from "../../domain/market/strategy/job.js";
import {
    OpenSeaPolicyViolationError,
    OpenSeaPolicyWallet,
    type OpenSeaOfferSigningAuthorization,
    type OpenSeaPolicyTypedDataSigner,
} from "./open-sea-policy-wallet.js";
import { OpenSeaBiddingService } from "./open-sea-bidding-service.js";
import { TokenBucketRateLimiter } from "../support/token-bucket-rate-limiter.js";
import type { OpenSeaBiddingSdkClient } from "./open-sea-client.js";

const MAKER = "0x00000000000000000000000000000000000000aa";
const COLLECTION = "0x00000000000000000000000000000000000000bb";
const OTHER_COLLECTION = "0x00000000000000000000000000000000000000cc";
const FEE_RECIPIENT = "0x00000000000000000000000000000000000000dd";
const SIGNATURE = `0x${"11".repeat(65)}` as Hex;
const ORDER_HASH = `0x${"22".repeat(32)}` as Hex;
const NOW = 2_000_000_000;
const EXPIRATION_TIME =
    NOW + OPEN_SEA_OFFER_DURATION_BOUNDS.ItemConfiguredMinSeconds;
const COLLECTION_ID = 1;
const COLLECTION_SLUG = "policy-test-collection";

describe("OpenSeaPolicyWallet", () => {
    beforeEach(() => {
        vi.spyOn(Date, "now").mockReturnValue(NOW * 1000);
    });
    afterEach(() => vi.restoreAllMocks());

    it.each([NOW, NOW + OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds + 1])(
        "rejects out-of-window expiration %s before starting the SDK",
        async (expirationTime) => {
            const wallet = createPolicyWallet({ allowanceCapWei: 100n });
            await assert.rejects(
                wallet.authorizeOffer(
                    { ...tokenAuthorization(100n), expirationTime },
                    async () => assert.fail("unexpected SDK call"),
                ),
                /offer expiration/,
            );
        },
    );

    it.each([
        [NOW - 1, NOW],
        [NOW + 1, NOW],
        [NOW, EXPIRATION_TIME],
    ])(
        "refuses invalid start %i or expired order at signing time %i",
        async (startTime, now) => {
            const signedInputs: unknown[] = [];
            const wallet = createPolicyWallet({
                allowanceCapWei: 100n,
                signedInputs,
            });
            const auth = tokenAuthorization(100n);
            const data = tokenOfferTypedData(auth);
            data.message.startTime = String(startTime);
            await assert.rejects(
                wallet.authorizeOffer(auth, async () => {
                    vi.mocked(Date.now).mockReturnValue(now * 1000);
                    await requestSignature(wallet, data);
                    return submittedOrder(data.message);
                }),
                /start time|expiration/,
            );
            assert.equal(signedInputs.length, 0);
        },
    );

    it("accepts a start during SDK preparation at the exact lifetime limit", async () => {
        const wallet = createPolicyWallet({ allowanceCapWei: 100n });
        const auth = tokenAuthorization(100n);
        auth.expirationTime = NOW + OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds;
        await wallet.authorizeOffer(auth, async () => {
            vi.mocked(Date.now).mockReturnValue((NOW + 2) * 1000);
            const data = tokenOfferTypedData(auth);
            data.message.startTime = String(NOW + 1);
            await requestSignature(wallet, data);
            return submittedOrder(data.message);
        });
    });

    it.each([
        OPENSEA_MAINNET_SECURITY_POLICY.zeroAddress,
        OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
        OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
        OPENSEA_MAINNET_SECURITY_POLICY.signedZoneAddress,
        OPENSEA_MAINNET_SECURITY_POLICY.conduitAddress,
    ])(
        "refuses reserved NFT target %s before SDK work",
        async (collectionAddress) => {
            const wallet = createPolicyWallet({ allowanceCapWei: 100n });
            const auth = tokenAuthorization(100n);
            auth.job.collectionAddress = collectionAddress;
            await assert.rejects(
                wallet.authorizeOffer(auth, async () =>
                    assert.fail("unexpected SDK call"),
                ),
                /reserved collection address/,
            );
        },
    );

    it("checks the whole offer spend and scope before requesting an allowance increase", () => {
        const wallet = createPolicyWallet({ allowanceCapWei: 100n });
        const { job } = tokenAuthorization(100n);
        job.target = { type: BIDDER_TARGET_TYPE.Collection, quantity: 2 };
        wallet.assertOfferEligible(job, 50n);
        assert.throws(
            () => wallet.assertOfferEligible(job, 51n),
            /allowance cap/,
        );
        job.tokenScopeKind = COLLECTION_TOKEN_SCOPE_KIND.TokenRange;
        assert.throws(
            () => wallet.assertOfferEligible(job, 50n),
            /SignedZone trust/,
        );
    });

    it("refuses excessive bid quantity even when the total is within the allowance", async () => {
        const wallet = createPolicyWallet({ allowanceCapWei: 100n });
        const auth = tokenAuthorization(100n);
        auth.job.target = {
            type: BIDDER_TARGET_TYPE.Collection,
            quantity: MAX_BIDDING_QUANTITY + 1,
        };
        await assert.rejects(
            wallet.authorizeOffer(auth, async () =>
                assert.fail("unexpected SDK call"),
            ),
            /quantity/,
        );
    });

    it.each([
        COLLECTION_TOKEN_SCOPE_KIND.TokenRange,
        COLLECTION_TOKEN_SCOPE_KIND.ExplicitTokenIds,
    ])(
        "requires explicit trust for broad %s targets and leaves exact tokens available",
        async (scope) => {
            const wallet = createPolicyWallet({ allowanceCapWei: 100n });
            const auth = tokenAuthorization(100n);
            auth.job.tokenScopeKind = scope;
            await wallet.authorizeOffer(auth, async () => {
                const data = tokenOfferTypedData(auth);
                await requestSignature(wallet, data);
                return submittedOrder(data.message);
            });
            auth.job.target = {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
            };
            await assert.rejects(
                wallet.authorizeOffer(auth, async () =>
                    assert.fail("unexpected SDK call"),
                ),
                /requires explicit OpenSea SignedZone trust/,
            );
            const trusted = createPolicyWallet({
                allowanceCapWei: 100n,
                trustOpenSeaSignedZoneTraitOffers: true,
            });
            for (const root of ["0", "42"]) {
                await trusted.authorizeOffer(auth, async () => {
                    const data = collectionOfferTypedData(auth);
                    data.message.consideration[0].identifierOrCriteria = root;
                    await requestSignature(trusted, data);
                    return submittedOrder(data.message);
                });
            }
        },
    );

    it("rejects a nonzero criteria root on a whole-contract offer even with trait trust", async () => {
        const wallet = createPolicyWallet({
            allowanceCapWei: 100n,
            trustOpenSeaSignedZoneTraitOffers: true,
        });
        const auth = tokenAuthorization(100n);
        auth.job.target = { type: BIDDER_TARGET_TYPE.Collection, quantity: 1 };
        const data = collectionOfferTypedData(auth);
        data.message.consideration[0].identifierOrCriteria = "42";
        await assert.rejects(
            wallet.authorizeOffer(auth, async () => {
                await requestSignature(wallet, data);
                return submittedOrder(data.message);
            }),
            /collection-wide criteria root/,
        );
    });

    it.each([BIDDER_TARGET_TYPE.Token, BIDDER_TARGET_TYPE.Collection])(
        "rechecks %s eligibility after SDK build and never re-signs a submitted order on a transient response",
        async (type) => {
            const signedInputs: unknown[] = [];
            const wallet = createPolicyWallet({
                signedInputs,
                allowanceCapWei: 100n,
            });
            const { job } = tokenAuthorization(100n);
            if (type === BIDDER_TARGET_TYPE.Collection) {
                job.target = { type, quantity: 1 };
            }
            const unavailable = Object.assign(new Error("unavailable"), {
                statusCode: 503,
                codes: [OPEN_SEA_ERROR_CODE.TemporarilyUnavailable],
            });
            let attempts = 0;
            let enabled = true;
            const submit = async (
                _input: unknown,
                auth: OpenSeaOfferSigningAuthorization,
            ) =>
                wallet.authorizeOffer(auth, async () => {
                    attempts++;
                    if (attempts === 1) throw unavailable;
                    const data =
                        type === BIDDER_TARGET_TYPE.Token
                            ? tokenOfferTypedData(auth)
                            : collectionOfferTypedData(auth);
                    data.message.salt = String(attempts);
                    await requestSignature(wallet, data);
                    throw unavailable;
                });
            const sdk = {
                createOffer: submit,
                createCollectionOffer: submit,
            } as unknown as OpenSeaBiddingSdkClient;
            const service = new OpenSeaBiddingService(sdk, MAKER, {
                trustOpenSeaSignedZoneTraitOffers: false,
                rateLimiter: new TokenBucketRateLimiter({
                    getMax: 100,
                    postMax: 100,
                    getRefillPerSecond: 0,
                    postRefillPerSecond: 0,
                }),
                retryPolicy: {
                    maxAttempts: 3,
                    baseDelayMs: 0,
                    maxDelayMs: 0,
                    jitterRatio: 0,
                },
            });
            const place = () =>
                service.placeOffer(job, 100n, {
                    verifyPlacement: () => {
                        if (!enabled) throw new Error("paused");
                    },
                });
            await assert.rejects(place(), unavailable);
            assert.equal(attempts, 2);
            assert.equal(signedInputs.length, 1);
            enabled = false;
            await assert.rejects(place(), /paused/);
            assert.equal(signedInputs.length, 1);
        },
    );
    it("skips signing if the job is purged while the SDK prepares its order", async () => {
        const signedInputs: unknown[] = [];
        const wallet = createPolicyWallet({
            signedInputs,
            allowanceCapWei: 100n,
        });
        const auth = tokenAuthorization(100n);
        let enabled = true;
        await assert.rejects(
            wallet.authorizeOffer(
                {
                    ...auth,
                    verifyPlacement: () => {
                        if (!enabled) throw new Error("purged");
                    },
                },
                async () => {
                    enabled = false;
                    const data = tokenOfferTypedData(auth);
                    await requestSignature(wallet, data);
                    return submittedOrder(data.message);
                },
            ),
            /purged/,
        );
        assert.equal(signedInputs.length, 0);
    });
    it.each([
        ["lost reply", /post result lost/],
        ["null order", /missing order hash/],
        ["incomplete order", /missing protocol address/],
        ["different order", /submitted order hash/],
        ["different protocol", /submitted protocol address/],
    ] as const)(
        "does not accept an unconfirmed SDK result on %s",
        async (scenario, expected) => {
            const wallet = createPolicyWallet({ allowanceCapWei: 100n });
            const authorization = tokenAuthorization(100n);
            const data = tokenOfferTypedData(authorization);
            await assert.rejects(
                wallet.authorizeOffer(authorization, async () => {
                    await requestSignature(wallet, data);
                    if (scenario === "lost reply")
                        throw new Error("post result lost");
                    if (scenario === "null order") return null;
                    const result = submittedOrder(data.message);
                    if (scenario === "incomplete order")
                        return { orderHash: result.orderHash };
                    if (scenario === "different order")
                        return { ...result, orderHash: ORDER_HASH };
                    return { ...result, protocolAddress: OTHER_COLLECTION };
                }),
                expected,
            );
        },
    );

    it("signs one fully validated token offer without exposing transaction authority", async () => {
        const signedInputs: unknown[] = [];
        const policyWallet = createPolicyWallet({
            signedInputs,
            allowanceCapWei: 100n,
        });
        const authorization = tokenAuthorization(100n);
        const typedData = tokenOfferTypedData(authorization);

        const result = await policyWallet.authorizeOffer(
            authorization,
            async () => {
                assert.equal(
                    await requestSignature(policyWallet, typedData),
                    SIGNATURE,
                );
                return submittedOrder(typedData.message);
            },
        );
        assert.deepEqual(result, submittedOrder(typedData.message));
        assert.equal(
            await policyWallet.walletClient.getChainId(),
            OPENSEA_MAINNET_SECURITY_POLICY.chainId,
        );
        assert.equal(signedInputs.length, 1);
        const signedInput = signedInputs[0] as {
            message: { offer: Array<{ startAmount: string }> };
        };
        assert.notEqual(signedInput.message, typedData.message);
        assert.equal(Object.isFrozen(signedInput.message), true);
        typedData.message.offer[0].startAmount = "999";
        assert.equal(signedInput.message.offer[0].startAmount, "100");
        const sdkAccount = policyWallet.walletClient
            .account as unknown as Record<string, unknown>;
        assert.equal(sdkAccount.signTypedData, undefined);
        assert.equal(sdkAccount.signMessage, undefined);
        assert.equal(sdkAccount.signTransaction, undefined);
        assert.equal(sdkAccount.sendTransaction, undefined);
        assert.equal(sdkAccount.writeContract, undefined);
        await assert.rejects(
            async () =>
                await requestWalletAction(
                    policyWallet.walletClient.sendTransaction,
                ),
            OpenSeaPolicyViolationError,
        );
        await assert.rejects(
            async () =>
                await requestWalletAction(
                    policyWallet.walletClient.writeContract,
                ),
            /writeContract is not permitted/,
        );
        await assert.rejects(
            async () =>
                await requestWalletAction(
                    policyWallet.walletClient.signMessage,
                ),
            /signMessage is not permitted/,
        );
        await assert.rejects(
            async () =>
                await requestWalletAction(
                    policyWallet.walletClient.signTransaction,
                ),
            /signTransaction is not permitted/,
        );
        await assert.rejects(
            async () => await requestSignature(policyWallet, typedData),
            /typed-data signature was requested without authorization/,
        );
    });

    it("accepts Seaport's padded hexadecimal uint salt", async () => {
        const signedInputs: unknown[] = [];
        const policyWallet = createPolicyWallet({
            signedInputs,
            allowanceCapWei: 100n,
        });
        const authorization = tokenAuthorization(100n);
        const typedData = tokenOfferTypedData(authorization);
        // Match the final salt representation produced by the pinned Seaport SDK.
        typedData.message.salt = OPENSEA_MAINNET_SECURITY_POLICY.zeroBytes32;

        await policyWallet.authorizeOffer(authorization, async () => {
            await requestSignature(policyWallet, typedData);
            return submittedOrder({ ...typedData.message, salt: "0" });
        });

        assert.equal(signedInputs.length, 1);
    });

    it("rejects malformed and out-of-range hexadecimal uint salts", async () => {
        const invalidSalts = ["0x", "0xnot-a-uint", `0x1${"00".repeat(32)}`];

        for (const salt of invalidSalts) {
            const policyWallet = createPolicyWallet({ allowanceCapWei: 100n });
            const authorization = tokenAuthorization(100n);
            const typedData = tokenOfferTypedData(authorization);
            typedData.message.salt = salt;

            await assert.rejects(
                () =>
                    policyWallet.authorizeOffer(
                        authorization,
                        async () =>
                            await requestSignature(policyWallet, typedData),
                    ),
                /order salt must be an unsigned integer/,
                salt,
            );
        }
    });

    it("rejects an offer amount above the authorized allowance cap before SDK work starts", async () => {
        let workCalls = 0;
        const policyWallet = createPolicyWallet({ allowanceCapWei: 99n });

        await assert.rejects(
            () =>
                policyWallet.authorizeOffer(
                    tokenAuthorization(100n),
                    async () => {
                        workCalls += 1;
                        return null;
                    },
                ),
            /exceeds authorized WETH allowance cap/,
        );
        assert.equal(workCalls, 0);
    });

    it("uses the strategy job ceiling and quantity independently of the wallet allowance", async () => {
        const wallet = createPolicyWallet({
            allowanceCapWei: 500n,
            trustOpenSeaSignedZoneTraitOffers: true,
        });
        const job = tokenAuthorization(101n);
        await assert.rejects(
            wallet.authorizeOffer(job, async () =>
                assert.fail("unexpected SDK call"),
            ),
            /job ceiling/,
        );
        const multi = traitAuthorization(200n);
        if (multi.job.target.type !== BIDDER_TARGET_TYPE.Collection)
            throw new Error("expected collection");
        multi.job.target.quantity = 2;
        await assert.rejects(
            wallet.authorizeOffer(
                { ...multi, totalAmountWei: 201n },
                async () => assert.fail("unexpected SDK call"),
            ),
            /job ceiling/,
        );
        // A collection or trait job can request more than one NFT. Its
        // ceiling is per unit, while the approval applies to the total.
        await wallet.authorizeOffer(multi, async () => {
            const data = collectionOfferTypedData(multi);
            data.message.consideration[0].startAmount = "2";
            data.message.consideration[0].endAmount = "2";
            await requestSignature(wallet, data);
            return submittedOrder(data.message);
        });
        await assert.rejects(
            wallet.authorizeOffer(multi, async () =>
                requestSignature(wallet, collectionOfferTypedData(multi)),
            ),
            /target NFT quantity/,
        );
        for (const quantity of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
            multi.job.target.quantity = quantity;
            await assert.rejects(
                wallet.authorizeOffer(multi, async () =>
                    assert.fail("unexpected SDK call"),
                ),
                /quantity/,
            );
        }
    });

    it("requires explicit SignedZone trust before trait offer SDK work starts", async () => {
        let workCalls = 0;
        const policyWallet = createPolicyWallet({ allowanceCapWei: 100n });

        await assert.rejects(
            () =>
                policyWallet.authorizeOffer(
                    traitAuthorization(100n),
                    async () => {
                        workCalls += 1;
                        return null;
                    },
                ),
            /requires explicit OpenSea SignedZone trust/,
        );
        assert.equal(workCalls, 0);
    });

    it("allows a pinned SignedZone trait offer after explicit trust is enabled", async () => {
        const signedInputs: unknown[] = [];
        const policyWallet = createPolicyWallet({
            signedInputs,
            allowanceCapWei: 100n,
            trustOpenSeaSignedZoneTraitOffers: true,
        });
        const authorization = traitAuthorization(100n);

        await policyWallet.authorizeOffer(authorization, async () => {
            const data = collectionOfferTypedData(authorization);
            await requestSignature(policyWallet, data);
            return submittedOrder(data.message);
        });

        assert.equal(signedInputs.length, 1);
    });

    it("rejects SDK drift in signed spend, zone, and target collection", async () => {
        const mutations: Array<{
            label: string;
            mutate(input: ReturnType<typeof tokenOfferTypedData>): void;
        }> = [
            {
                label: "spend",
                mutate: (input) => {
                    input.message.offer[0].startAmount = "101";
                },
            },
            {
                label: "zone",
                mutate: (input) => {
                    (input.message as { zone: string }).zone =
                        OPENSEA_MAINNET_SECURITY_POLICY.zeroAddress;
                },
            },
            {
                label: "collection",
                mutate: (input) => {
                    input.message.consideration[0].token = OTHER_COLLECTION;
                },
            },
            {
                label: "domain fields",
                mutate: (input) => {
                    Object.assign(input.domain, {
                        salt: OPENSEA_MAINNET_SECURITY_POLICY.zeroBytes32,
                    });
                },
            },
        ];

        for (const mutation of mutations) {
            const policyWallet = createPolicyWallet({ allowanceCapWei: 100n });
            const authorization = tokenAuthorization(100n);
            const typedData = tokenOfferTypedData(authorization);
            mutation.mutate(typedData);

            await assert.rejects(
                () =>
                    policyWallet.authorizeOffer(
                        authorization,
                        async () =>
                            await requestSignature(policyWallet, typedData),
                    ),
                OpenSeaPolicyViolationError,
                mutation.label,
            );
        }
    });

    it("allows only one typed-data signature per authorized SDK operation", async () => {
        const policyWallet = createPolicyWallet({ allowanceCapWei: 100n });
        const authorization = tokenAuthorization(100n);
        const typedData = tokenOfferTypedData(authorization);

        await assert.rejects(
            () =>
                policyWallet.authorizeOffer(authorization, async () => {
                    await requestSignature(policyWallet, typedData);
                    await requestSignature(policyWallet, typedData);
                }),
            /requested more than one signature/,
        );
    });

    it("does not count a failed signer call as an authorized signature", async () => {
        const policyWallet = createPolicyWallet({
            allowanceCapWei: 100n,
            signError: new Error("signer failed"),
        });
        const authorization = tokenAuthorization(100n);
        const typedData = tokenOfferTypedData(authorization);

        await assert.rejects(
            () =>
                policyWallet.authorizeOffer(authorization, async () => {
                    await assert.rejects(
                        () => requestSignature(policyWallet, typedData),
                        /signer failed/,
                    );
                    await assert.rejects(
                        () => requestSignature(policyWallet, typedData),
                        /more than one signature/,
                    );
                }),
            /completed with 0 signatures/,
        );
    });

    it("does not expose a signature that finishes after SDK work returns", async () => {
        let releaseSigner: (() => void) | undefined;
        const signGate = new Promise<void>((resolve) => {
            releaseSigner = resolve;
        });
        const policyWallet = createPolicyWallet({
            allowanceCapWei: 100n,
            signGate,
        });
        const authorization = tokenAuthorization(100n);
        const typedData = tokenOfferTypedData(authorization);
        let unawaitedSignature: Promise<Hex> | undefined;

        await assert.rejects(
            () =>
                policyWallet.authorizeOffer(authorization, async () => {
                    unawaitedSignature = requestSignature(
                        policyWallet,
                        typedData,
                    );
                }),
            /completed with 0 signatures/,
        );

        releaseSigner?.();
        await assert.rejects(
            async () => await unawaitedSignature!,
            /authorized offer is no longer active/,
        );
    });

    it("rejects a signature task that outlives its authorization", async () => {
        const policyWallet = createPolicyWallet({ allowanceCapWei: 100n });
        const authorization = tokenAuthorization(100n);
        const typedData = tokenOfferTypedData(authorization);
        let releaseDelayedSignature: (() => void) | undefined;
        const delayedStart = new Promise<void>((resolve) => {
            releaseDelayedSignature = resolve;
        });
        let delayedSignature: Promise<Hex> | undefined;

        await assert.rejects(
            () =>
                policyWallet.authorizeOffer(authorization, async () => {
                    delayedSignature = delayedStart.then(
                        async () =>
                            await requestSignature(policyWallet, typedData),
                    );
                }),
            /completed with 0 signatures/,
        );

        releaseDelayedSignature?.();
        await assert.rejects(
            async () => await delayedSignature!,
            /authorized offer is no longer active/,
        );
    });

    it("keeps the authorized target stable if the job object changes during SDK work", async () => {
        const policyWallet = createPolicyWallet({ allowanceCapWei: 100n });
        const authorization = tokenAuthorization(100n);

        await assert.rejects(
            () =>
                policyWallet.authorizeOffer(authorization, async () => {
                    if (
                        authorization.job.target.type !==
                        BIDDER_TARGET_TYPE.Token
                    ) {
                        throw new Error("expected token target");
                    }
                    authorization.job.target.tokenId = "999";
                    await requestSignature(
                        policyWallet,
                        tokenOfferTypedData(authorization),
                    );
                }),
            /target token id must be 42/,
        );
    });

    it("keeps concurrent signing authorizations isolated", async () => {
        const signedInputs: unknown[] = [];
        const policyWallet = createPolicyWallet({
            signedInputs,
            allowanceCapWei: 100n,
        });
        const first = tokenAuthorization(100n, "42");
        const second = tokenAuthorization(90n, "43");

        await Promise.all([
            policyWallet.authorizeOffer(first, async () => {
                await Promise.resolve();
                const data = tokenOfferTypedData(first);
                await requestSignature(policyWallet, data);
                return submittedOrder(data.message);
            }),
            policyWallet.authorizeOffer(second, async () => {
                await Promise.resolve();
                const data = tokenOfferTypedData(second);
                await requestSignature(policyWallet, data);
                return submittedOrder(data.message);
            }),
        ]);

        assert.equal(signedInputs.length, 2);
    });

    it("signs only the authorized order hash for pinned Seaport offchain cancellation", async () => {
        const policyWallet = createPolicyWallet({ allowanceCapWei: 100n });

        const signature = await policyWallet.authorizeOffchainCancellation(
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            ORDER_HASH,
            async () =>
                await requestSignature(policyWallet, cancellationTypedData()),
        );

        assert.equal(signature, SIGNATURE);

        const wrongHashInput = cancellationTypedData();
        wrongHashInput.message.orderHash = `0x${"33".repeat(32)}`;
        await assert.rejects(
            () =>
                policyWallet.authorizeOffchainCancellation(
                    OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                    ORDER_HASH,
                    async () =>
                        await requestSignature(policyWallet, wrongHashInput),
                ),
            /cancellation order hash must be/,
        );
    });

    it("can cancel a tracked order with placement disabled", async () => {
        const policyWallet = createPolicyWallet({ allowanceCapWei: 0n });
        let signature: Hex | null = null;
        const sdk = {
            offchainCancelOrder: async (
                protocolAddress: string,
                orderHash: string,
            ) => {
                signature = await policyWallet.authorizeOffchainCancellation(
                    protocolAddress,
                    orderHash,
                    async () =>
                        await requestSignature(
                            policyWallet,
                            cancellationTypedData(),
                        ),
                );
            },
        } as unknown as OpenSeaBiddingSdkClient;
        const service = new OpenSeaBiddingService(sdk, MAKER, {
            trustOpenSeaSignedZoneTraitOffers:
                BIDDING_DEFAULT_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
        });

        await service.cancelRecoveredOrder({
            id: ORDER_HASH,
            maker: MAKER,
            price: 1n,
            protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
        });

        assert.equal(signature, SIGNATURE);
    });
});

function createPolicyWallet(options: {
    signedInputs?: unknown[];
    allowanceCapWei: bigint;
    signError?: Error;
    signGate?: Promise<void>;
    trustOpenSeaSignedZoneTraitOffers?: boolean;
}): OpenSeaPolicyWallet {
    const signer: OpenSeaPolicyTypedDataSigner = {
        address: MAKER,
        async signTypedData(input) {
            if (options.signGate) {
                await options.signGate;
            }
            if (options.signError) {
                throw options.signError;
            }
            options.signedInputs?.push(input);
            return SIGNATURE;
        },
    };
    return new OpenSeaPolicyWallet(signer, {
        wethAddress: OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
        biddingStartPolicy: BiddingStartPolicy.parse({
            wethAllowanceCapWei: options.allowanceCapWei.toString(),
            trustOpenSeaSignedZoneTraitOffers:
                options.trustOpenSeaSignedZoneTraitOffers ?? false,
            wethApproval: {
                minPriorityFeePerGasWei: "1",
                maxFeePerGasWei: "10",
                maxTotalGasFeeWei: "1000",
                pendingNoncePolicy: "fail",
            },
            onchainCancelMaxGasFeeWei: "1000",
        }),
    });
}

function submittedOrder(message: unknown) {
    const components = extractSeaportOrderComponentsFromRawOrder(message);
    assert.ok(components);
    return {
        orderHash: hashSeaportOrderComponents(components),
        protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
    };
}

function tokenAuthorization(
    totalAmountWei: bigint,
    tokenId = "42",
): OpenSeaOfferSigningAuthorization {
    return {
        job: makeJob({ type: BIDDER_TARGET_TYPE.Token, tokenId }),
        totalAmountWei,
        expirationTime: EXPIRATION_TIME,
    };
}

function traitAuthorization(
    totalAmountWei: bigint,
): OpenSeaOfferSigningAuthorization {
    return {
        job: makeJob({
            type: BIDDER_TARGET_TYPE.Collection,
            quantity: 1,
            traits: [{ type: "Background", value: "Gold" }],
        }),
        totalAmountWei,
        expirationTime: EXPIRATION_TIME,
    };
}

function makeJob(target: BidderJob["target"]): BidderJob {
    return {
        id: "policy-test-job",
        revision: 1,
        network: "eth",
        collectionId: COLLECTION_ID,
        collectionAddress: COLLECTION,
        tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
        collectionSlug: COLLECTION_SLUG,
        target,
        config: { floor: 1n, ceiling: 100n, delta: 1n },
        state: {},
    };
}

function tokenOfferTypedData(authorization: OpenSeaOfferSigningAuthorization) {
    if (authorization.job.target.type !== BIDDER_TARGET_TYPE.Token) {
        throw new Error("Expected token authorization");
    }
    return offerTypedData(authorization, {
        itemType: 2,
        token: COLLECTION,
        identifierOrCriteria: authorization.job.target.tokenId,
        startAmount: "1",
        endAmount: "1",
        recipient: MAKER,
    });
}

function collectionOfferTypedData(
    authorization: OpenSeaOfferSigningAuthorization,
) {
    return offerTypedData(authorization, {
        itemType: 4,
        token: COLLECTION,
        identifierOrCriteria: "0",
        startAmount: "1",
        endAmount: "1",
        recipient: MAKER,
    });
}

function offerTypedData(
    authorization: OpenSeaOfferSigningAuthorization,
    targetItem: {
        itemType: number;
        token: string;
        identifierOrCriteria: string;
        startAmount: string;
        endAmount: string;
        recipient: string;
    },
) {
    return {
        domain: {
            chainId: OPENSEA_MAINNET_SECURITY_POLICY.chainId,
            name: OPENSEA_MAINNET_SECURITY_POLICY.seaportName,
            version: OPENSEA_MAINNET_SECURITY_POLICY.seaportVersion,
            verifyingContract: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
        },
        types: {
            OrderComponents: [
                { name: "offerer", type: "address" },
                { name: "zone", type: "address" },
                { name: "offer", type: "OfferItem[]" },
                { name: "consideration", type: "ConsiderationItem[]" },
                { name: "orderType", type: "uint8" },
                { name: "startTime", type: "uint256" },
                { name: "endTime", type: "uint256" },
                { name: "zoneHash", type: "bytes32" },
                { name: "salt", type: "uint256" },
                { name: "conduitKey", type: "bytes32" },
                { name: "counter", type: "uint256" },
            ],
            OfferItem: [
                { name: "itemType", type: "uint8" },
                { name: "token", type: "address" },
                { name: "identifierOrCriteria", type: "uint256" },
                { name: "startAmount", type: "uint256" },
                { name: "endAmount", type: "uint256" },
            ],
            ConsiderationItem: [
                { name: "itemType", type: "uint8" },
                { name: "token", type: "address" },
                { name: "identifierOrCriteria", type: "uint256" },
                { name: "startAmount", type: "uint256" },
                { name: "endAmount", type: "uint256" },
                { name: "recipient", type: "address" },
            ],
        },
        primaryType: "OrderComponents",
        message: {
            offerer: MAKER,
            zone: OPENSEA_MAINNET_SECURITY_POLICY.signedZoneAddress,
            offer: [
                {
                    itemType: 1,
                    token: OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
                    identifierOrCriteria: "0",
                    startAmount: authorization.totalAmountWei.toString(),
                    endAmount: authorization.totalAmountWei.toString(),
                },
            ],
            consideration: [
                targetItem,
                {
                    itemType: 1,
                    token: OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
                    identifierOrCriteria: "0",
                    startAmount: "5",
                    endAmount: "5",
                    recipient: FEE_RECIPIENT,
                },
            ],
            orderType: 3,
            startTime: String(NOW),
            endTime: authorization.expirationTime.toString(),
            zoneHash: OPENSEA_MAINNET_SECURITY_POLICY.zeroBytes32,
            salt: "0",
            conduitKey: OPENSEA_MAINNET_SECURITY_POLICY.conduitKey,
            counter: "0",
        },
    };
}

function cancellationTypedData() {
    return {
        domain: {
            chainId: OPENSEA_MAINNET_SECURITY_POLICY.chainId,
            name: OPENSEA_MAINNET_SECURITY_POLICY.seaportName,
            version: OPENSEA_MAINNET_SECURITY_POLICY.seaportVersion,
            verifyingContract: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
        },
        types: {
            OrderHash: [{ name: "orderHash", type: "bytes32" }],
        },
        primaryType: "OrderHash",
        message: { orderHash: ORDER_HASH as string },
    };
}

async function requestSignature(
    policyWallet: OpenSeaPolicyWallet,
    input: unknown,
): Promise<Hex> {
    const signTypedData = policyWallet.walletClient
        .signTypedData as unknown as (input: unknown) => Promise<Hex>;
    return await signTypedData(input);
}

async function requestWalletAction(action: unknown): Promise<unknown> {
    return await (action as () => Promise<unknown>)();
}
