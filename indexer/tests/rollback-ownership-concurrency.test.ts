import { deferred } from "./helpers/deferred.js";
import { describe, expect, it, vi } from "vitest";
import { RpcRollbackOwnershipSnapshot } from "../src/infra/ownership/rpc-rollback-snapshot.js";
import type { RpcProviderPort } from "../src/ports/rpc.js";
import { syncBlockFixture } from "./helpers/chain-fixture.js";

const fork = { chainId: 1, ...syncBlockFixture(100) };
const contract = "0x0000000000000000000000000000000000000001";
const tokens = ["1", "2", "3"].map((tokenId) => ({
    collectionId: 1,
    contract,
    tokenId,
}));

function fixture() {
    const responses = tokens.map(() => deferred<string>());
    const calls: bigint[] = [];
    const getBlock = vi.fn(async () => fork);
    const readContractAtBlock: RpcProviderPort["readContractAtBlock"] = async <
        T,
    >(
        input: Parameters<RpcProviderPort["readContractAtBlock"]>[0],
    ) => {
        expect(input.block).toEqual({
            chainId: 1,
            blockNumber: fork.number,
            blockHash: fork.hash,
        });
        const id = input.args![0] as bigint;
        calls.push(id);
        return (await responses[Number(id) - 1].promise) as T;
    };
    const reader = new RpcRollbackOwnershipSnapshot(
        { getBlock, readContractAtBlock },
        2,
    );
    return {
        responses,
        calls,
        getBlock,
        start: () => reader.readSnapshot({ fork, tokens }),
    };
}

describe("concurrent fork ownership reads", () => {
    it("preserves token identity when reads finish out of order", async () => {
        const f = fixture(),
            pending = f.start();
        await vi.waitFor(() => expect(f.calls).toEqual([1n, 2n]));
        f.responses[1].resolve(contract);
        await vi.waitFor(() => expect(f.calls).toEqual([1n, 2n, 3n]));
        f.responses[2].resolve(contract);
        f.responses[0].resolve(contract);
        expect((await pending).owners).toEqual(
            tokens.map((token) => ({ ...token, owner: contract })),
        );
        expect(f.getBlock).toHaveBeenCalledTimes(2);
    });
    it("drains in-flight work and withholds the snapshot after an uncertain read", async () => {
        const f = fixture();
        let settled = false;
        const pending = f.start().catch((error) => {
            settled = true;
            return error;
        });
        await vi.waitFor(() => expect(f.calls).toEqual([1n, 2n]));
        const unavailable = new Error("historical state unavailable");
        f.responses[0].reject(unavailable);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(settled).toBe(false);
        f.responses[1].resolve(contract);
        expect(await pending).toBe(unavailable);
        expect(f.calls).toEqual([1n, 2n]);
        expect(f.getBlock).toHaveBeenCalledTimes(1);
    });
});
