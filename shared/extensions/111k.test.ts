import { describe, expect, it } from "vitest";
import { ORDERBOOK_VENUE } from "../market-data/orders.js";
import { passiveMarketRoute } from "../market-data/route.js";
import { BOOTSTRAP_ENUMERATION_MODE as Mode } from "../bootstrap/pipeline.js";
import { EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND as ScopeKind } from "./index.js";
import {
    resolveEmbeddedCollectionBootstrapPreset,
    resolveEmbeddedCollectionExtensionInstall,
    resolveEmbeddedCollectionExtensionInstallByKey,
} from "./built-ins.js";
import {
    NFT111K_EXTENSION_KEY,
    NFT111K_MAINNET_CHAIN_ID,
    NFT111K_MAINNET_CONTRACT_ADDRESS,
    NFT111K_MAINNET_DEPLOYMENT_BLOCK,
} from "./111k.js";
import {
    TERRAFORMS_MAINNET_CHAIN_ID,
    TERRAFORMS_MAINNET_CONTRACT_ADDRESS,
} from "./terraforms.js";

const identity = {
    chainId: NFT111K_MAINNET_CHAIN_ID,
    contractAddress: NFT111K_MAINNET_CONTRACT_ADDRESS,
};

describe("111K embedded definition", () => {
    it("opens a token only on the verified VVV market", () => {
        const market = {
            venue: ORDERBOOK_VENUE.Vvv,
            slug: NFT111K_EXTENSION_KEY,
            chainId: identity.chainId,
            contract: identity.contractAddress,
            chainSlug: "ethereum",
            confirmedAt: 1,
        };
        expect(passiveMarketRoute({ ...market, tokenId: "16113" }).href).toBe(
            "https://www.vvv.so/111k/floor?item=16113",
        );
        for (const tokenId of ["0", "9007199254740993"]) {
            const route = passiveMarketRoute({ ...market, tokenId });
            expect(new URL(route.href!).searchParams.get("item")).toBe(tokenId);
        }
        for (const tokenId of [null, "16113&item=12"]) {
            expect(passiveMarketRoute({ ...market, tokenId }).href).toBe(
                "https://www.vvv.so/111k/floor",
            );
        }
        for (const mismatch of [
            { chainId: 10 },
            { contract: TERRAFORMS_MAINNET_CONTRACT_ADDRESS },
            { slug: "other" },
        ]) {
            const route = passiveMarketRoute({
                ...market,
                ...mismatch,
                tokenId: "16113",
            });
            expect(route.href).toBeNull();
        }
    });
    it.each([identity.contractAddress, identity.contractAddress.toUpperCase()])(
        "recommends full scope before installation for %s",
        (contractAddress) => {
            expect(
                resolveEmbeddedCollectionBootstrapPreset({
                    ...identity,
                    contractAddress,
                }),
            ).toEqual({
                extensionKey: NFT111K_EXTENSION_KEY,
                scope: { mode: Mode.Enumerable },
            });
            const install = resolveEmbeddedCollectionExtensionInstall({
                ...identity,
                contractAddress,
                scope: { kind: ScopeKind.AllContractTokens },
            });
            expect(install).toEqual(
                resolveEmbeddedCollectionExtensionInstallByKey({
                    chainId: identity.chainId,
                    extensionKey: NFT111K_EXTENSION_KEY,
                }),
            );
            expect(JSON.parse(install!.configJson)).toEqual({
                mainContractAddress: identity.contractAddress,
                deploymentBlock: NFT111K_MAINNET_DEPLOYMENT_BLOCK,
            });
        },
    );
    it.each([
        { ...identity, chainId: 10 },
        { ...identity, contractAddress: "0x" + "12".repeat(20) },
        {
            chainId: TERRAFORMS_MAINNET_CHAIN_ID,
            contractAddress: TERRAFORMS_MAINNET_CONTRACT_ADDRESS,
        },
    ])("withholds the preset for another identity: %j", (input) => {
        expect(resolveEmbeddedCollectionBootstrapPreset(input)).toBeNull();
    });
    it.each([
        { kind: ScopeKind.TokenRange, startTokenId: "1", totalSupply: 100 },
        { kind: ScopeKind.ExplicitTokenIds, tokenIds: ["1", "111891"] },
    ])("does not install for a manual scope: %j", (scope) => {
        expect(
            resolveEmbeddedCollectionExtensionInstall({ ...identity, scope }),
        ).toBeNull();
    });
});
