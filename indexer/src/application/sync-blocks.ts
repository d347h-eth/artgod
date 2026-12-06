import { ChainSyncConflict } from "../domain/chain-sync.js";
import { assertSyncBlockHeaders } from "../domain/sync-result.js";
import type { RpcBlock, RpcProviderPort } from "../ports/rpc.js";

/** Verify a previously selected block against a fresh canonical header. */
export async function readMatchingBlock(
    rpc: Pick<RpcProviderPort, "getBlock">,
    expected: { number: number; hash: string },
    conflictMessage: string,
): Promise<RpcBlock> {
    const block = await rpc.getBlock(expected.number, { fresh: true });
    if (
        block.number !== expected.number ||
        block.hash.toLowerCase() !== expected.hash.toLowerCase()
    )
        throw new ChainSyncConflict(conflictMessage);
    return block;
}

// Read after all logs, bypass the block cache, and recheck the range tip. Parent
// links prove a consistent range; the tip check catches a reorg during the reads.
export async function fetchCanonicalSyncBlocks(input: {
    rpc: Pick<RpcProviderPort, "getBlock">;
    fromBlock: number;
    toBlock: number;
}): Promise<RpcBlock[]> {
    const blocks: RpcBlock[] = [];
    for (let number = input.fromBlock; number <= input.toBlock; number += 1) {
        const block = await input.rpc.getBlock(number, { fresh: true });
        if (block.number !== number) {
            throw new ChainSyncConflict("Sync RPC returned the wrong block");
        }
        blocks.push(block);
    }
    assertSyncBlockHeaders(blocks);
    const tip = blocks.at(-1);
    if (tip) {
        await readMatchingBlock(
            input.rpc,
            tip,
            "Sync range changed during header reads",
        );
    }
    return blocks;
}
