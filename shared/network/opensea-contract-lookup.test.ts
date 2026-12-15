import { describe, expect, it } from "vitest";
import { OpenSeaContractLookupClient } from "./opensea-contract-lookup.js";
import {
    HTTP_FETCH_PHASE as Phase,
    type HttpFetchObservation,
} from "./http-fetch-observation.js";

const CONTRACT_ADDRESS = "0x1111111111111111111111111111111111111111";

describe("OpenSeaContractLookupClient", () => {
    it("aborts a pending NFT response body without retrying the lookup", async () => {
        const controller = new AbortController();
        const config = makeConfig();
        config.retryPolicy.maxAttempts = 3;
        let attempts = 0;
        let start!: () => void;
        const reading = new Promise<void>((resolve) => {
            start = resolve;
        });
        const client = new OpenSeaContractLookupClient(config, {
            fetch: async (_url, init) => {
                attempts++;
                return new Response(
                    new ReadableStream({
                        start: (body) => {
                            init?.signal?.addEventListener(
                                "abort",
                                () => body.error(init.signal?.reason),
                                { once: true },
                            );
                            start();
                        },
                    }),
                );
            },
        });
        const lookup = client.resolveCollectionByToken({
            address: CONTRACT_ADDRESS,
            tokenId: "42",
            signal: controller.signal,
        });
        await reading;
        controller.abort(new Error("probe expired"));
        await expect(lookup).rejects.toThrow("probe expired");
        expect(attempts).toBe(1);
    });
    it("cancels a rate-limited NFT lookup before it issues any request", async () => {
        const config = makeConfig();
        config.rateLimiter.getMax = 1;
        config.rateLimiter.getRefillPerSecond = 0;
        let attempts = 0;
        const client = new OpenSeaContractLookupClient(config, {
            fetch: async () => {
                attempts++;
                return Response.json({ nft: { collection: "fixture" } });
            },
        });
        const input = { address: CONTRACT_ADDRESS, tokenId: "42" };
        await client.resolveCollectionByToken(input);
        const controller = new AbortController();
        const lookup = client.resolveCollectionByToken({
            ...input,
            signal: controller.signal,
        });
        controller.abort();
        await expect(lookup).rejects.toThrow();
        expect(attempts).toBe(1);
    });
    it("reports exact NFT URLs and normal retries without exposing the API key", async () => {
        const output: HttpFetchObservation[] = [];
        let attempts = 0;
        const config = makeConfig();
        config.retryPolicy.maxAttempts = 3;
        const client = new OpenSeaContractLookupClient(config, {
            fetch: async () =>
                ++attempts === 1
                    ? new Response(null, { status: 429 })
                    : Response.json({ nft: { collection: "milady" } }),
        });
        await expect(
            client.resolveCollectionByToken(
                { address: CONTRACT_ADDRESS, tokenId: "42" },
                (event) => output.push(event),
            ),
        ).resolves.toEqual({ slug: "milady" });
        expect(output.map((event) => event.phase)).toEqual([
            Phase.Request,
            Phase.Response,
            Phase.Retry,
            Phase.Request,
            Phase.Response,
        ]);
        expect(
            output.every(
                (event) =>
                    event.url ===
                    `https://api.opensea.io/api/v2/chain/ethereum/contract/${CONTRACT_ADDRESS}/nfts/42`,
            ),
        ).toBe(true);
        expect(output[2]).toMatchObject({
            attempt: 1,
            maxAttempts: 3,
            delayMs: 0,
            status: 429,
        });
        expect(JSON.stringify(output)).not.toContain(config.apiKey);
    });
    it("fetches the OpenSea contract endpoint with the configured API key", async () => {
        const requests: Array<{ url: string; apiKey: string | null }> = [];
        const client = new OpenSeaContractLookupClient(makeConfig(), {
            fetch: async (input, init) => {
                requests.push({
                    url: String(input),
                    apiKey: new Headers(init?.headers).get("X-API-KEY"),
                });
                return Response.json({
                    address: CONTRACT_ADDRESS,
                    collection: "Milady-Maker",
                });
            },
        });

        const collection = await client.resolveCollectionByContract({
            address: CONTRACT_ADDRESS,
        });

        expect(collection).toEqual({
            slug: "milady-maker",
            contractAddresses: [CONTRACT_ADDRESS],
        });
        expect(requests).toEqual([
            {
                url: `https://api.opensea.io/api/v2/chain/ethereum/contract/${CONTRACT_ADDRESS}`,
                apiKey: "test-opensea-api-key",
            },
        ]);
    });

    it("returns null for contracts without an OpenSea collection", async () => {
        const client = new OpenSeaContractLookupClient(makeConfig(), {
            fetch: async () =>
                Response.json(
                    { errors: ["not found"] },
                    {
                        status: 404,
                    },
                ),
        });

        await expect(
            client.resolveCollectionByContract({
                address: CONTRACT_ADDRESS,
            }),
        ).resolves.toBeNull();
    });

    it("fetches the OpenSea collection endpoint with the configured API key", async () => {
        const requests: Array<{ url: string; apiKey: string | null }> = [];
        const client = new OpenSeaContractLookupClient(makeConfig(), {
            fetch: async (input, init) => {
                requests.push({
                    url: String(input),
                    apiKey: new Headers(init?.headers).get("X-API-KEY"),
                });
                return Response.json({
                    collection: "Milady-Maker",
                    contracts: [{ address: CONTRACT_ADDRESS }],
                });
            },
        });

        const collection = await client.resolveCollectionBySlug({
            slug: "Milady-Maker",
        });

        expect(collection).toEqual({
            slug: "milady-maker",
            contractAddresses: [CONTRACT_ADDRESS],
        });
        expect(requests).toEqual([
            {
                url: "https://api.opensea.io/api/v2/collections/milady-maker",
                apiKey: "test-opensea-api-key",
            },
        ]);
    });

    it("returns null when a requested OpenSea collection slug is not found", async () => {
        const client = new OpenSeaContractLookupClient(makeConfig(), {
            fetch: async () =>
                Response.json(
                    { errors: ["not found"] },
                    {
                        status: 404,
                    },
                ),
        });

        await expect(
            client.resolveCollectionBySlug({
                slug: "missing-collection",
            }),
        ).resolves.toBeNull();
    });

    it("resolves an NFT's OpenSea collection through its contract and token ID", async () => {
        const requests: string[] = [];
        const client = new OpenSeaContractLookupClient(makeConfig(), {
            fetch: async (input) => {
                requests.push(String(input));
                return Response.json({
                    nft: {
                        identifier: "462000000",
                        collection: "Gumbo-By-Mathias-Isaksen",
                    },
                });
            },
        });

        await expect(
            client.resolveCollectionByToken({
                address: CONTRACT_ADDRESS,
                tokenId: "462000000",
            }),
        ).resolves.toEqual({ slug: "gumbo-by-mathias-isaksen" });
        expect(requests).toEqual([
            `https://api.opensea.io/api/v2/chain/ethereum/contract/${CONTRACT_ADDRESS}/nfts/462000000`,
        ]);
    });

    it("returns null when an OpenSea NFT is not found", async () => {
        const client = new OpenSeaContractLookupClient(makeConfig(), {
            fetch: async () =>
                Response.json(
                    { errors: ["not found"] },
                    {
                        status: 404,
                    },
                ),
        });

        await expect(
            client.resolveCollectionByToken({
                address: CONTRACT_ADDRESS,
                tokenId: "462000000",
            }),
        ).resolves.toBeNull();
    });
});

function makeConfig() {
    return {
        apiKey: "test-opensea-api-key",
        retryPolicy: {
            maxAttempts: 1,
            baseDelayMs: 0,
            maxDelayMs: 0,
            jitterRatio: 0,
        },
        rateLimiter: {
            getMax: 100,
            getRefillPerSecond: 100,
            postMax: 1,
            postRefillPerSecond: 1,
        },
    };
}
