import { RpcBudgetDeferred } from "@artgod/shared/evm/rpc-budget";
import { describe, expect, it, vi } from "vitest";
import { BOOTSTRAP_ENUMERATION_MODE } from "@artgod/shared/bootstrap/pipeline";
import {
    enumerateBootstrapTokens,
    resolveBootstrapRunScope,
} from "../src/application/bootstrap-token-enumeration.js";
import { MemoryInventoryPages } from "./helpers/bootstrap-inventory.js";
import { bindCollectionExtensionBootstrapEnumerator } from "../src/application/collection-extensions/bootstrap-enumeration.js";
import {
    NFT111K_EXTENSION_KEY,
    NFT111K_MAINNET_CHAIN_ID,
    NFT111K_MAINNET_CONTRACT_ADDRESS,
} from "@artgod/shared/extensions/111k";
import { TERRAFORMS_EXTENSION_KEY } from "@artgod/shared/extensions/terraforms";
import {
    NFT111K_TEST_ANCHOR,
    NFT111K_TEST_OWNER,
    nft111kTestInstall,
} from "./fixtures/111k-bootstrap.js";
import type { RpcProviderPort } from "../src/ports/rpc.js";
import { BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP } from "../src/application/bootstrap-enumeration-executor.js";

const genericRun = {
    chainId: 1,
    requestAddress: "0x0000000000000000000000000000000000000001",
    anchorBlockHash: NFT111K_TEST_ANCHOR.blockHash,
    enumerationMode: BOOTSTRAP_ENUMERATION_MODE.Enumerable,
    manualRangeStartTokenId: null,
    manualRangeTotalSupply: null,
    manualTokenIdsJson: null,
};
async function collect(
    rpc: Parameters<typeof enumerateBootstrapTokens>[0],
    owner: Parameters<typeof enumerateBootstrapTokens>[1],
    run: Parameters<typeof enumerateBootstrapTokens>[2],
    block: number,
    pages = new MemoryInventoryPages(),
    extension?: Parameters<typeof enumerateBootstrapTokens>[5],
) {
    await enumerateBootstrapTokens(rpc, owner, run, block, pages, extension);
    return pages.tokens.map((row) => row.tokenId);
}
describe("extension bootstrap dispatch", () => {
    function fixture() {
        const run = {
            chainId: NFT111K_MAINNET_CHAIN_ID,
            collectionId: 7,
            requestExtensionKey: NFT111K_EXTENSION_KEY as string | null,
            requestAddress: NFT111K_MAINNET_CONTRACT_ADDRESS,
            anchorBlockHash: NFT111K_TEST_ANCHOR.blockHash as string | null,
            enumerationMode: BOOTSTRAP_ENUMERATION_MODE.Enumerable,
            manualTokenIdsJson: null,
            manualRangeStartTokenId: null,
            manualRangeTotalSupply: null,
        };
        const install = nft111kTestInstall();
        const installs = { getInstall: vi.fn(() => install) };
        const readContract = vi.fn(async () => {
            throw new Error("Height-only read");
        });
        const readContractAtBlock = vi.fn(
            async (
                input: Parameters<RpcProviderPort["readContractAtBlock"]>[0],
            ) => (input.functionName === "totalSupply" ? 1n : 42n),
        );
        const rpc = {
            getBlock: vi.fn(async () => {
                throw new Error("history unavailable");
            }),
            getLogs: vi.fn(async () => []),
            readContractAtBlock: <T>(
                input: Parameters<RpcProviderPort["readContractAtBlock"]>[0],
            ): Promise<T> => readContractAtBlock(input) as Promise<T>,
            readContract: <T>(
                input: Parameters<RpcProviderPort["readContract"]>[0],
            ): Promise<T> => readContract() as Promise<T>,
        };
        const ownership = { readOwner: vi.fn(async () => NFT111K_TEST_OWNER) };
        return {
            run,
            install,
            installs,
            rpc,
            ownership,
            readContractAtBlock,
            readContract,
        };
    }
    it("invokes the installed hook ahead of Enumerable and propagates failure without fallback", async () => {
        const f = fixture();
        const hook = bindCollectionExtensionBootstrapEnumerator(f);
        await expect(
            collect(
                f.rpc,
                f.ownership,
                f.run,
                NFT111K_TEST_ANCHOR.blockNumber,
                undefined,
                hook,
            ),
        ).rejects.toThrow("history unavailable");
        expect(f.rpc.getBlock).toHaveBeenCalledExactlyOnceWith(
            NFT111K_TEST_ANCHOR.blockNumber,
            { fresh: true },
        );
        expect(f.readContract).not.toHaveBeenCalled();
        expect(f.ownership.readOwner).not.toHaveBeenCalled();
    });
    it("requires an anchor hash before invoking the hook", async () => {
        const f = fixture();
        f.run.anchorBlockHash = null;
        await expect(
            collect(
                f.rpc,
                f.ownership,
                f.run,
                NFT111K_TEST_ANCHOR.blockNumber,
                undefined,
                bindCollectionExtensionBootstrapEnumerator(f),
            ),
        ).rejects.toThrow("Missing bootstrap anchor hash");
        expect(f.rpc.getBlock).not.toHaveBeenCalled();
        expect(f.readContract).not.toHaveBeenCalled();
    });
    it.each([
        { enabled: false },
        { extensionKey: "wrong" },
        { chainId: 10 },
        { collectionId: 99 },
    ])("rejects a missing or mismatched requested install: %j", (overrides) => {
        const f = fixture();
        Object.assign(f.install, overrides);
        expect(() => bindCollectionExtensionBootstrapEnumerator(f)).toThrow(
            "install",
        );
        expect(() =>
            bindCollectionExtensionBootstrapEnumerator({
                ...f,
                installs: { getInstall: () => null },
            }),
        ).toThrow("install");
    });
    it("fails when a requested implementation is missing", () => {
        const f = fixture();
        f.run.requestExtensionKey = f.install.extensionKey = "unregistered";
        expect(() => bindCollectionExtensionBootstrapEnumerator(f)).toThrow(
            "implementation missing",
        );
    });
    it("keeps Terraforms and unextended entire-contract runs on Enumerable", async () => {
        const f = fixture();
        f.run.requestExtensionKey = f.install.extensionKey =
            TERRAFORMS_EXTENSION_KEY;
        expect(bindCollectionExtensionBootstrapEnumerator(f)).toBeUndefined();
        expect(
            await collect(
                f.rpc,
                f.ownership,
                f.run,
                100,
                undefined,
                bindCollectionExtensionBootstrapEnumerator(f),
            ),
        ).toEqual(["42"]);
        f.run.requestExtensionKey = null;
        expect(bindCollectionExtensionBootstrapEnumerator(f)).toBeUndefined();
        expect(
            f.readContractAtBlock.mock.calls.map(([p]) => p.functionName),
        ).toEqual(["totalSupply", "tokenByIndex"]);
        expect(f.readContract).not.toHaveBeenCalled();
    });
    it("ignores extensions on manual paths and keeps the supplied anchor ownership checks", async () => {
        const f = fixture();
        const run = {
            ...f.run,
            enumerationMode: BOOTSTRAP_ENUMERATION_MODE.ManualRange,
            manualRangeStartTokenId: "111891",
            manualRangeTotalSupply: 1,
        };
        const hook = bindCollectionExtensionBootstrapEnumerator({ ...f, run });
        expect(hook).toBeUndefined();
        expect(f.installs.getInstall).not.toHaveBeenCalled();
        expect(
            await collect(
                f.rpc,
                f.ownership,
                run,
                NFT111K_TEST_ANCHOR.blockNumber,
                undefined,
                hook,
            ),
        ).toEqual(["111891"]);
        expect(f.ownership.readOwner).toHaveBeenCalledExactlyOnceWith({
            contract: run.requestAddress,
            tokenId: "111891",
            block: NFT111K_TEST_ANCHOR,
        });
        expect(f.readContract).not.toHaveBeenCalled();
        expect(f.readContractAtBlock).not.toHaveBeenCalled();
    });
});

describe("enumerable bootstrap progress", () => {
    it.each([13, 100, 137, 3333, 10_000, 100_001])(
        "reports each whole percent or token for a supply of %i",
        async (supply) => {
            const progress: Array<{ resolved: number; total: number }> = [];
            let reads = 0;
            const rpc: Pick<RpcProviderPort, "readContractAtBlock"> = {
                readContractAtBlock: async <T>(
                    input: Parameters<
                        RpcProviderPort["readContractAtBlock"]
                    >[0],
                ) => {
                    reads += 1;
                    expect(input.block).toEqual({
                        chainId: 1,
                        blockNumber: 100,
                        blockHash: genericRun.anchorBlockHash,
                    });
                    return (
                        input.functionName === "totalSupply"
                            ? BigInt(supply)
                            : BigInt(input.args![0] as bigint) + 1n
                    ) as T;
                },
            };

            const pages = new MemoryInventoryPages();
            const tokenIds = await collect(
                rpc,
                { readOwner: vi.fn() },
                genericRun,
                100,
                pages,
            );
            progress.push(
                ...pages.progress.map((p) => ({ ...p, total: p.total! })),
            );
            expect(reads).toBe(supply + 1);
            expect(tokenIds).toHaveLength(supply);
            expect(tokenIds[0]).toBe("1");
            expect(tokenIds.at(-1)).toBe(String(supply));
            expect(progress[0]).toEqual({ resolved: 0, total: supply });
            expect(progress.at(-1)).toEqual({
                resolved: supply,
                total: supply,
            });
            for (let index = 1; index < progress.length; index += 1) {
                const gap =
                    progress[index].resolved - progress[index - 1].resolved;
                expect(gap).toBeGreaterThan(0);
                expect(gap === 1 || gap / supply <= 0.01).toBe(true);
                expect(gap).toBeLessThanOrEqual(
                    BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP,
                );
                expect(progress[index].total).toBe(supply);
            }
            // Uneven percent checkpoints must still reach the existing event milestones.
            for (
                let resolved = BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP;
                resolved < supply;
                resolved += BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP
            ) {
                expect(progress).toContainEqual({ resolved, total: supply });
            }
        },
    );

    it("retains a positive prefix on a short budget grant and never commits out-of-order IDs across an unknown candidate", async () => {
        const pages = new MemoryInventoryPages(8, 3);
        const reads: string[] = [];
        let first = true;
        const owner = {
            readOwner: async ({ tokenId }: { tokenId: string }) => {
                reads.push(tokenId);
                if (first && tokenId === "2") {
                    await new Promise((resolve) => setTimeout(resolve, 5));
                    throw new RpcBudgetDeferred(10);
                }
                return tokenId === "3" ? null : NFT111K_TEST_OWNER;
            },
        };
        const range = {
            ...genericRun,
            enumerationMode: BOOTSTRAP_ENUMERATION_MODE.ManualRange,
            manualRangeStartTokenId: "1",
            manualRangeTotalSupply: 1000,
        };
        const rpc = { readContractAtBlock: vi.fn() };
        await expect(
            collect(rpc, owner, range, 100, pages),
        ).rejects.toBeInstanceOf(RpcBudgetDeferred);
        expect(pages.position.checked).toBe(1);
        expect(pages.tokens).toEqual([
            { tokenId: "1", owner: NFT111K_TEST_OWNER },
        ]);
        first = false;
        const ids = await collect(rpc, owner, range, 100, pages);
        expect(ids).toHaveLength(999);
        expect(ids.slice(0, 3)).toEqual(["1", "2", "4"]);
        expect(reads.filter((id) => id === "1")).toHaveLength(1);
        expect(pages.position.checked).toBe(1000);
    });

    it("reports an empty supply without token reads", async () => {
        const progress: unknown[] = [];
        const reads: string[] = [];
        const rpc: Pick<RpcProviderPort, "readContractAtBlock"> = {
            readContractAtBlock: async <T>(
                input: Parameters<RpcProviderPort["readContractAtBlock"]>[0],
            ) => {
                reads.push(input.functionName);
                return 0n as T;
            },
        };
        const pages = new MemoryInventoryPages();
        expect(
            await collect(rpc, { readOwner: vi.fn() }, genericRun, 100, pages),
        ).toEqual([]);
        progress.push(...pages.progress);
        expect(progress).toEqual([{ resolved: 0, total: 0 }]);
        expect(reads).toEqual(["totalSupply"]);
    });
});

describe("bootstrap token enumeration", () => {
    it("rejects empty or non-numeric manual token ids", () => {
        expect(() =>
            resolveBootstrapRunScope({
                enumerationMode: BOOTSTRAP_ENUMERATION_MODE.ManualTokenIds,
                manualTokenIdsJson: JSON.stringify([]),
                manualRangeStartTokenId: null,
                manualRangeTotalSupply: null,
            }),
        ).toThrow();

        expect(() =>
            resolveBootstrapRunScope({
                enumerationMode: BOOTSTRAP_ENUMERATION_MODE.ManualTokenIds,
                manualTokenIdsJson: JSON.stringify(["1", "abc"]),
                manualRangeStartTokenId: null,
                manualRangeTotalSupply: null,
            }),
        ).toThrow();
    });

    it("rejects incomplete manual token ranges", () => {
        expect(() =>
            resolveBootstrapRunScope({
                enumerationMode: BOOTSTRAP_ENUMERATION_MODE.ManualRange,
                manualTokenIdsJson: null,
                manualRangeStartTokenId: "100",
                manualRangeTotalSupply: 0,
            }),
        ).toThrow();
    });
    it("keeps unknown RPC errors distinct from absent IDs", async () => {
        const failure = new Error("provider timeout");
        await expect(
            collect(
                { readContractAtBlock: vi.fn() },
                { readOwner: vi.fn().mockRejectedValue(failure) },
                {
                    ...genericRun,
                    enumerationMode: BOOTSTRAP_ENUMERATION_MODE.ManualRange,
                    manualRangeStartTokenId: "1",
                    manualRangeTotalSupply: 3,
                },
                100,
            ),
        ).rejects.toBe(failure);
    });
});

it("preserves a synthetic Grailers 0-999 declaration while materializing 704 minted IDs", async () => {
    const declaration = {
        enumerationMode: BOOTSTRAP_ENUMERATION_MODE.ManualRange,
        manualRangeStartTokenId: "0",
        manualRangeTotalSupply: 1000,
        manualTokenIdsJson: null,
    };
    const minted = new Set(
        Array.from({ length: 990 }, (_, i) => i + 10)
            .filter((id) => id % 7 !== 0)
            .slice(0, 704)
            .map(String),
    );
    const requested: string[] = [];
    const pages = new MemoryInventoryPages(32, 4);
    const present = await collect(
        { readContractAtBlock: vi.fn() },
        {
            readOwner: async ({ tokenId: id }) => {
                requested.push(id);
                return minted.has(id) ? NFT111K_TEST_OWNER : null;
            },
        },
        { ...genericRun, ...declaration },
        100,
        pages,
    );
    expect(
        pages.tokens.every((token) => token.owner === NFT111K_TEST_OWNER),
    ).toBe(true);
    expect(present).toEqual([...minted]);
    expect(present).toHaveLength(704);
    expect(requested).toHaveLength(1000);
    expect(requested[0]).toBe("0");
    expect(requested.at(-1)).toBe("999");
    expect(declaration.manualRangeStartTokenId).toBe("0");
    expect(declaration.manualRangeTotalSupply).toBe(1000);
});
