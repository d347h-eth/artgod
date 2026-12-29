import { readMatchingBlock } from "../sync-blocks.js";
import {
    EMPTY_BOOTSTRAP_INVENTORY_MESSAGE,
    BootstrapInventoryMismatch,
    type BootstrapInventoryToken,
} from "../bootstrap-inventory.js";
import { parseAbi, zeroAddress } from "viem";
import {
    NFT111K_METADATA,
    isNft111kBlockKey,
    nft111kTraitCatalog,
    NFT111K_EXTENSION_KEY,
    NFT111K_MAINNET_CHAIN_ID,
    NFT111K_MAINNET_CONTRACT_ADDRESS,
    NFT111K_MAINNET_DEPLOYMENT_BLOCK,
} from "@artgod/shared/extensions/111k";
import { normalizeAddressRef } from "@artgod/shared/utils/ref-resolver";
import { normalizeErc721Owner } from "@artgod/shared/evm/erc721-ownership";
import { normalizeEvmTokenId } from "@artgod/shared/evm/token-id";
import { ERC721_ABI } from "../../abi/index.js";
import { ChainSyncConflict } from "../../domain/chain-sync.js";
import { COLLECTION_STANDARD } from "../../domain/collections.js";
import type { Hex } from "../../ports/rpc.js";
import type { TokenMetadata } from "../../domain/metadata.js";
import type {
    MetadataContentRetryPolicy,
    MetadataTarget,
} from "../../domain/metadata-pending.js";
import { decodeNftTransferLog } from "../nft-transfers.js";
import { normalizeMetadataAttributes } from "../../domain/attributes.js";
import {
    METADATA_POLL_ASSESSMENT as ASSESSMENT,
    METADATA_POLL_REJECTION as REJECTION,
    type MetadataPollRejection,
    type CollectionExtensionBootstrapEnumerationContext,
    type CollectionMetadataPoll,
    type IndexerCollectionExtension,
} from "./types.js";

export const NFT111K_READ_FUNCTION = {
    BaseUri: "baseURI",
    TotalSupply: "totalSupply",
    GetTokenInfos: "getTokenInfos",
} as const;
export const NFT111K_BOOTSTRAP_ABI = parseAbi([
    `function ${NFT111K_READ_FUNCTION.TotalSupply}() view returns (uint256)`,
    `function ${NFT111K_READ_FUNCTION.GetTokenInfos}(uint256[] tokenIds) view returns ((uint8 kind, uint256 displayId, address holder)[] infos)`,
]);
export const NFT111K_ITEM_KIND = {
    None: 0,
    Artwork: 1,
    Crate: 2,
    Warehouse: 3,
    ArtworkReceipt: 4,
    CrateReceipt: 5,
    Relic: 6,
    RelicReceipt: 7,
} as const;
export const NFT111K_TOKEN_INFO_BATCH_LIMIT = 150;
// Bound each response; the RPC adapter may split this further for its endpoint pool.
export const NFT111K_MINT_LOG_PAGE_BLOCKS = 2_000;
const ITEM_KINDS = new Set<number>(Object.values(NFT111K_ITEM_KIND));

// Fixed by the deployed contract's getTokenInfo; receipts have separate ID ranges.
export const NFT111K_TOKEN_RANGES = {
    Artwork: { first: 1n, last: 111_111n },
    Crate: { first: 111_112n, last: 116_666n },
    Warehouse: { first: 116_667n, last: 117_171n },
    Relic: { first: 117_172n, last: 117_189n },
} as const;
const CONTAINER_TOKEN_RANGES = [
    NFT111K_TOKEN_RANGES.Crate,
    NFT111K_TOKEN_RANGES.Warehouse,
    NFT111K_TOKEN_RANGES.Relic,
];

export { NFT111K_METADATA } from "@artgod/shared/extensions/111k";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
export const NFT111K_METADATA_CONTENT_RETRY_POLICY = {
    attemptAgesMs: [
        0,
        5 * MINUTE_MS,
        15 * MINUTE_MS,
        HOUR_MS,
        3 * HOUR_MS,
        5 * HOUR_MS,
        8 * HOUR_MS,
        13 * HOUR_MS,
        21 * HOUR_MS,
        24 * HOUR_MS,
    ],
} as const satisfies MetadataContentRetryPolicy;

export function isNft111kMetadataReady(
    target: MetadataTarget,
    metadata: TokenMetadata,
): boolean {
    return inspectRepresentation(target.tokenId, metadata).ready;
}

function isArtworkId(id: bigint): boolean {
    return (
        id >= NFT111K_TOKEN_RANGES.Artwork.first &&
        id <= NFT111K_TOKEN_RANGES.Artwork.last
    );
}

/** Ordinary refreshes can accept an egg. A poll can only replace it with artwork. */
function inspectRepresentation(
    id: string,
    metadata: TokenMetadata,
):
    | { ready: true; egg: boolean }
    | { ready: false; reason: MetadataPollRejection } {
    const image = metadata.image?.trim().split(/[?#]/, 1)[0];
    if (!image) return { ready: false, reason: REJECTION.MissingImage };
    if (image === NFT111K_METADATA.PlaceholderImage)
        return { ready: false, reason: REJECTION.Placeholder };
    let raw: unknown;
    try {
        raw = JSON.parse(metadata.rawJson);
    } catch {
        return { ready: false, reason: REJECTION.Incomplete };
    }
    const normalizedId = normalizeEvmTokenId(id);
    if (
        !raw ||
        typeof raw !== "object" ||
        Array.isArray(raw) ||
        normalizedId === null
    )
        return { ready: false, reason: REJECTION.Incomplete };
    const tokenId = BigInt(normalizedId);
    if (
        CONTAINER_TOKEN_RANGES.some(
            (range) => tokenId >= range.first && tokenId <= range.last,
        )
    )
        return { ready: true, egg: false };
    if (
        isArtworkId(tokenId) &&
        Reflect.get(raw, NFT111K_METADATA.Category) === NFT111K_METADATA.Egg
    )
        // An egg is a complete current representation, independent of its future artwork reveal.
        return { ready: true, egg: true };
    if (
        NFT111K_METADATA.RevealStatus in raw &&
        Reflect.get(raw, NFT111K_METADATA.RevealStatus) !==
            NFT111K_METADATA.Revealed
    )
        return { ready: false, reason: REJECTION.Unrevealed };
    const hasBlock = metadata.attributes.some(
        (attribute) =>
            isNft111kBlockKey(attribute.traitType) &&
            typeof attribute.value === "string" &&
            attribute.value.trim().length > 0,
    );
    return hasBlock
        ? { ready: true, egg: false }
        : { ready: false, reason: REJECTION.Incomplete };
}

const baseUriAbi = parseAbi([
    `function ${NFT111K_READ_FUNCTION.BaseUri}() view returns (string)`,
]);

export const nft111kEggPoll: CollectionMetadataPoll = {
    chainId: NFT111K_MAINNET_CHAIN_ID,
    contract: NFT111K_MAINNET_CONTRACT_ADDRESS,
    trait: { key: NFT111K_METADATA.Type, value: NFT111K_METADATA.Egg },
    minimumSweepMs: 15 * MINUTE_MS,
    refreshArtifacts: false,
    includes: (id) => normalizeEvmTokenId(id) === id && isArtworkId(BigInt(id)),
    createUriReader(rpc) {
        let base: string | undefined;
        return async (tokenId) => {
            if (!base) {
                const uri = await rpc.readContract({
                    address: NFT111K_MAINNET_CONTRACT_ADDRESS as Hex,
                    abi: baseUriAbi,
                    functionName: NFT111K_READ_FUNCTION.BaseUri,
                });
                if (
                    typeof uri !== "string" ||
                    !uri.startsWith("https://") ||
                    !uri.endsWith("/")
                )
                    throw new Error("Invalid 111K metadata base URI");
                base = uri;
            }
            // The deployed contract builds tokenURI from the mutable base and decimal token ID.
            return base + tokenId + ".json";
        };
    },
    assess(tokenId, metadata) {
        const state = inspectRepresentation(tokenId, metadata);
        if (!state.ready)
            return { kind: ASSESSMENT.Rejected, reason: state.reason };
        const traits = normalizeMetadataAttributes(metadata.attributes);
        if (state.egg) {
            const conflict = traits.some(
                ({ key, value }) =>
                    isNft111kBlockKey(key) ||
                    (key === NFT111K_METADATA.Type &&
                        value !== NFT111K_METADATA.Egg),
            );
            if (!conflict) return { kind: ASSESSMENT.Unchanged };
        } else if (nft111kTraitCatalog.classify(traits).parent !== null) {
            return { kind: ASSESSMENT.Transition };
        }
        return { kind: ASSESSMENT.Rejected, reason: REJECTION.Ambiguous };
    },
};

export const nft111kIndexerExtension: IndexerCollectionExtension = {
    key: NFT111K_EXTENSION_KEY,
    traitCatalog: nft111kTraitCatalog,
    isMetadataReady: isNft111kMetadataReady,
    metadataContentRetryPolicy: NFT111K_METADATA_CONTENT_RETRY_POLICY,
    metadataPoll: nft111kEggPoll,
    enumerateBootstrapTokenIds,
    buildSyncWatchSpecs: () => [],
    // Existing canonical-metadata follow-ups can schedule these harmless jobs.
    refreshArtifacts: async () => ({ attributesChanged: false }),
};

async function enumerateBootstrapTokenIds(
    context: CollectionExtensionBootstrapEnumerationContext,
): Promise<void> {
    const { rpc, anchor, install, pages } = context;
    const config: unknown = JSON.parse(install.configJson);
    if (
        !install.enabled ||
        install.extensionKey !== NFT111K_EXTENSION_KEY ||
        install.chainId !== NFT111K_MAINNET_CHAIN_ID ||
        anchor.chainId !== install.chainId ||
        normalizeAddressRef(context.contract) !==
            NFT111K_MAINNET_CONTRACT_ADDRESS ||
        !config ||
        typeof config !== "object" ||
        !("mainContractAddress" in config) ||
        typeof config.mainContractAddress !== "string" ||
        normalizeAddressRef(config.mainContractAddress) !==
            NFT111K_MAINNET_CONTRACT_ADDRESS ||
        !("deploymentBlock" in config) ||
        config.deploymentBlock !== NFT111K_MAINNET_DEPLOYMENT_BLOCK
    )
        throw new Error(
            "111K bootstrap requires the embedded Ethereum mainnet deployment",
        );
    if (
        !Number.isSafeInteger(anchor.blockNumber) ||
        anchor.blockNumber < NFT111K_MAINNET_DEPLOYMENT_BLOCK ||
        !/^0x[0-9a-fA-F]{64}$/.test(anchor.blockHash)
    )
        throw new ChainSyncConflict("Invalid 111K bootstrap anchor");
    const contract = NFT111K_MAINNET_CONTRACT_ADDRESS as Hex;
    const verifyHeader = async () => {
        pages.assertActive();
        await readMatchingBlock(
            rpc,
            { number: anchor.blockNumber, hash: anchor.blockHash },
            "111K bootstrap anchor changed",
        );
    };
    const readSupply = async () => {
        pages.assertActive();
        const supply = await rpc.readContractAtBlock({
            address: contract,
            abi: NFT111K_BOOTSTRAP_ABI,
            functionName: NFT111K_READ_FUNCTION.TotalSupply,
            block: anchor,
        });
        if (typeof supply !== "bigint" || supply < 0n)
            throw new Error("Invalid 111K anchored totalSupply");
        return supply;
    };
    await verifyHeader();
    const supply = await readSupply();
    for (
        let fromBlock =
            pages.position.nextBlock ?? NFT111K_MAINNET_DEPLOYMENT_BLOCK;
        fromBlock <= anchor.blockNumber;
        fromBlock += NFT111K_MINT_LOG_PAGE_BLOCKS
    ) {
        const toBlock = Math.min(
            anchor.blockNumber,
            fromBlock + NFT111K_MINT_LOG_PAGE_BLOCKS - 1,
        );
        pages.assertActive();
        const logs = await rpc.getLogs({
            address: contract,
            event: ERC721_ABI[0],
            args: { from: zeroAddress },
            fromBlock,
            toBlock,
        });
        const issued = new Set<string>();
        for (const log of logs) {
            const events = decodeNftTransferLog(log);
            const event = events[0];
            if (
                normalizeAddressRef(log.address) !== contract ||
                !Number.isSafeInteger(log.blockNumber) ||
                log.blockNumber < fromBlock ||
                log.blockNumber > toBlock ||
                events.length !== 1 ||
                event?.kind !== COLLECTION_STANDARD.Erc721 ||
                event.decoded.from.toLowerCase() !== zeroAddress ||
                event.decoded.to.toLowerCase() === zeroAddress
            )
                throw new Error("Invalid selected 111K mint Transfer log");
            issued.add(event.decoded.tokenId);
        }
        pages.saveCandidates(toBlock + 1, [...issued]);
    }
    const total = pages.candidateCount();
    if (pages.position.total !== total)
        pages.saveTokens({
            checked: pages.position.checked,
            total,
            tokens: [],
        });
    while (pages.position.checked < total) {
        const batch = pages.listCandidates(
            pages.position.afterTokenId,
            Math.min(pages.pageSize, NFT111K_TOKEN_INFO_BATCH_LIMIT),
        );
        if (!batch.length)
            throw new BootstrapInventoryMismatch(
                "111K inventory cursor is incomplete",
            );
        const present: BootstrapInventoryToken[] = [];
        pages.assertActive();
        const infos = await rpc.readContractAtBlock({
            address: contract,
            abi: NFT111K_BOOTSTRAP_ABI,
            functionName: NFT111K_READ_FUNCTION.GetTokenInfos,
            args: [batch.map(BigInt)],
            block: anchor,
        });
        if (!Array.isArray(infos) || infos.length !== batch.length)
            throw new Error("Invalid 111K getTokenInfos result count");
        for (let index = 0; index < infos.length; index += 1) {
            const info: unknown = infos[index];
            if (
                !info ||
                typeof info !== "object" ||
                !("kind" in info) ||
                typeof info.kind !== "number" ||
                !ITEM_KINDS.has(info.kind) ||
                !("displayId" in info) ||
                typeof info.displayId !== "bigint" ||
                !("holder" in info) ||
                typeof info.holder !== "string"
            )
                throw new Error("Malformed 111K token info");
            if (info.kind === NFT111K_ITEM_KIND.None) {
                if (
                    info.displayId !== 0n ||
                    info.holder.toLowerCase() !== zeroAddress
                )
                    throw new Error("Inconsistent absent 111K token info");
            } else {
                if (info.displayId <= 0n)
                    throw new Error("Invalid 111K token display ID");
                present.push({
                    tokenId: batch[index]!,
                    owner: normalizeErc721Owner(info.holder),
                });
            }
        }
        pages.saveTokens({
            checked: pages.position.checked + batch.length,
            total,
            tokens: present,
            afterTokenId: batch[batch.length - 1],
        });
    }
    // The unique, anchor-present subset must account for the entire contract.
    if (
        BigInt(pages.position.present) !== supply ||
        (await readSupply()) !== supply
    )
        throw new BootstrapInventoryMismatch(
            "111K anchored inventory does not match totalSupply",
        );
    await verifyHeader();
    if (pages.position.present === 0)
        throw new Error(EMPTY_BOOTSTRAP_INVENTORY_MESSAGE);
}
