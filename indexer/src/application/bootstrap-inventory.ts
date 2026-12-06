import type { BootstrapSnapshotClaim } from "../ports/bootstrap-steps.js";

export const EMPTY_BOOTSTRAP_INVENTORY_MESSAGE =
    "No tokens exist in the collection scope at the bootstrap anchor";

export type BootstrapInventoryToken = { tokenId: string; owner?: string };

export type BootstrapInventoryPosition = {
    revision: number;
    checked: number;
    total: number | null;
    present: number;
    firstTokenId: string | null;
    nextBlock: number | null;
    afterTokenId: string | null;
};

export type BootstrapInventoryPage = {
    checked: number;
    total: number;
    tokens: BootstrapInventoryToken[];
    afterTokenId?: string;
};

/** The resolver advances a contiguous prefix only after reading a complete page. */
export interface BootstrapInventoryPages {
    readonly position: BootstrapInventoryPosition;
    readonly pageSize: number;
    readonly concurrency: number;
    /** Stop admitting RPC reads when another claim owns this step. */
    assertActive(): void;
    saveTokens(page: BootstrapInventoryPage): void;
    saveCandidates(nextBlock: number, tokenIds: string[]): void;
    candidateCount(): number;
    listCandidates(after: string | null, limit: number): string[];
}

/** Writes participate in the caller's synchronous, lease-fenced SQLite transaction. */
export interface BootstrapInventoryStore {
    open(claim: BootstrapSnapshotClaim): BootstrapInventoryPosition;
    saveTokens(
        claim: BootstrapSnapshotClaim,
        previous: BootstrapInventoryPosition,
        page: BootstrapInventoryPage,
    ): BootstrapInventoryPosition;
    saveCandidates(
        runId: number,
        previous: BootstrapInventoryPosition,
        nextBlock: number,
        tokenIds: string[],
    ): BootstrapInventoryPosition;
    candidateCount(runId: number): number;
    listCandidates(
        runId: number,
        after: string | null,
        limit: number,
    ): string[];
    verifyComplete(
        claim: BootstrapSnapshotClaim,
        position: BootstrapInventoryPosition,
    ): void;
    discard(runId: number): void;
}

/** A retry must rediscover the inventory after contradictory evidence at a single anchor. */
export class BootstrapInventoryMismatch extends Error {}
