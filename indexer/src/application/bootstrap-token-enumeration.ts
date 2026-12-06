import { EVM_TOKEN_ID_MAX } from "@artgod/shared/evm/token-id";
import { getRpcBudgetDeferral } from "@artgod/shared/evm/rpc-budget";
import { mapWithConcurrency } from "./bounded-workers.js";
import type {
    BootstrapInventoryPages,
    BootstrapInventoryToken,
} from "./bootstrap-inventory.js";
import {
    parseBootstrapScope,
    type BootstrapScope,
} from "@artgod/shared/bootstrap/scope";
import {
    BOOTSTRAP_ENUMERATION_MODE,
    type BootstrapEnumerationMode,
} from "@artgod/shared/bootstrap/pipeline";
import { ERC721_ENUMERABLE_ABI } from "../abi/index.js";
import type { Hex, RpcProviderPort } from "../ports/rpc.js";
import { BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP } from "./bootstrap-enumeration-executor.js";
import {
    ChainSyncConflict,
    type ChainBlockReference,
} from "../domain/chain-sync.js";

export interface BootstrapTokenOwnershipPort {
    readOwner(input: {
        contract: string;
        tokenId: string;
        block: ChainBlockReference;
    }): Promise<string | null>;
}

export type BootstrapExtensionEnumerator = (input: {
    contract: string;
    anchor: ChainBlockReference;
    pages: BootstrapInventoryPages;
}) => Promise<void>;

/** Enumerate the original scope in order. Only this run's exact hash can supply reusable evidence. */
export async function enumerateBootstrapTokens(
    rpc: Pick<RpcProviderPort, "readContractAtBlock">,
    tokenOwnership: BootstrapTokenOwnershipPort,
    run: BootstrapManualTokenEnumerationInput & {
        chainId: number;
        anchorBlockHash: string | null;
        requestAddress: string;
    },
    anchorBlock: number,
    pages: BootstrapInventoryPages,
    enumerateExtension?: BootstrapExtensionEnumerator,
): Promise<void> {
    if (!run.anchorBlockHash)
        throw new ChainSyncConflict("Missing bootstrap anchor hash");
    const block = {
        chainId: run.chainId,
        blockNumber: anchorBlock,
        blockHash: run.anchorBlockHash,
    };
    const scope = resolveBootstrapRunScope(run);
    if (scope.mode === BOOTSTRAP_ENUMERATION_MODE.Enumerable) {
        if (enumerateExtension)
            return enumerateExtension({
                contract: run.requestAddress,
                anchor: block,
                pages,
            });
        const read = (functionName: string, args?: readonly bigint[]) =>
            rpc.readContractAtBlock<bigint>({
                address: run.requestAddress as Hex,
                abi: ERC721_ENUMERABLE_ABI,
                functionName,
                args,
                block,
            });
        pages.assertActive();
        const value = await read("totalSupply");
        const supply = Number(value);
        if (
            typeof value !== "bigint" ||
            !Number.isSafeInteger(supply) ||
            supply < 0
        )
            throw new Error(`Invalid totalSupply: ${String(value)}`);
        return enumerateIndices(supply, pages, async (index) => {
            const value = await read("tokenByIndex", [BigInt(index)]);
            if (
                typeof value !== "bigint" ||
                value < 0n ||
                value > EVM_TOKEN_ID_MAX
            )
                throw new Error("Invalid anchored enumerable token ID");
            return { tokenId: value.toString() };
        });
    }
    const total =
        scope.mode === BOOTSTRAP_ENUMERATION_MODE.ManualRange
            ? scope.tokenCount
            : scope.tokenIds.length;
    const start =
        scope.mode === BOOTSTRAP_ENUMERATION_MODE.ManualRange
            ? BigInt(scope.startTokenId)
            : 0n;
    return enumerateIndices(total, pages, async (index) => {
        const tokenId =
            scope.mode === BOOTSTRAP_ENUMERATION_MODE.ManualRange
                ? (start + BigInt(index)).toString()
                : scope.tokenIds[index]!;
        const owner = await tokenOwnership.readOwner({
            contract: run.requestAddress,
            tokenId,
            block,
        });
        return owner === null ? null : { tokenId, owner };
    });
}

async function enumerateIndices(
    total: number,
    pages: BootstrapInventoryPages,
    read: (index: number) => Promise<BootstrapInventoryToken | null>,
): Promise<void> {
    if (pages.position.total !== total)
        pages.saveTokens({
            checked: pages.position.checked,
            total,
            tokens: [],
        });
    const progressStep = Math.max(
        1,
        Math.min(
            BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP,
            Math.floor(total / 100),
        ),
    );
    while (pages.position.checked < total) {
        const start = pages.position.checked;
        const size = Math.min(pages.pageSize, total - start);
        const indices = Array.from(
            { length: size },
            (_, offset) => start + offset,
        );
        const rows = new Array<BootstrapInventoryToken | null | undefined>(
            size,
        );
        let confirmed = start;
        let saved = start;
        const saveThrough = (end: number) => {
            const tokens = rows
                .slice(saved - start, end - start)
                .filter((token) => token != null);
            pages.saveTokens({ checked: end, total, tokens });
            saved = end;
        };
        try {
            await mapWithConcurrency(
                indices,
                pages.concurrency,
                async (index, offset) => {
                    pages.assertActive();
                    rows[offset] = await read(index);
                    // Responses may finish out of order. Only a contiguous prefix is
                    // durable, with progress writes at 1%, 1,000 tokens or page end.
                    while (
                        confirmed < start + size &&
                        rows[confirmed - start] !== undefined
                    ) {
                        confirmed++;
                        if (
                            confirmed % progressStep === 0 ||
                            confirmed %
                                BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP ===
                                0 ||
                            confirmed === start + size
                        )
                            saveThrough(confirmed);
                    }
                },
            );
        } catch (error) {
            // A busy shared RPC budget can yield before a normal checkpoint.
            // Preserve confirmed work so repeated short grants still advance.
            if (getRpcBudgetDeferral(error) && confirmed > saved)
                saveThrough(confirmed);
            throw error;
        }
    }
}

export type BootstrapManualTokenEnumerationInput = {
    enumerationMode: BootstrapEnumerationMode;
    manualTokenIdsJson: string | null;
    manualRangeStartTokenId: string | null;
    manualRangeTotalSupply: number | null;
};

// Translate the immutable run scope once for candidate enumeration and consumers.
export function resolveBootstrapRunScope(
    input: BootstrapManualTokenEnumerationInput,
): BootstrapScope {
    return parseBootstrapScope(
        input.enumerationMode === BOOTSTRAP_ENUMERATION_MODE.ManualRange
            ? {
                  mode: input.enumerationMode,
                  startTokenId: input.manualRangeStartTokenId,
                  tokenCount: input.manualRangeTotalSupply,
              }
            : input.enumerationMode ===
                BOOTSTRAP_ENUMERATION_MODE.ManualTokenIds
              ? {
                    mode: input.enumerationMode,
                    tokenIds: input.manualTokenIdsJson
                        ? JSON.parse(input.manualTokenIdsJson)
                        : null,
                }
              : { mode: input.enumerationMode },
    );
}
