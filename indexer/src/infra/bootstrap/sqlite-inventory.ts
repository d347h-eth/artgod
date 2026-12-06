import {
    BOOTSTRAP_RUN_STATUS,
    BOOTSTRAP_TASK_STATUS,
} from "@artgod/shared/bootstrap/pipeline";
import { normalizeErc721Owner } from "@artgod/shared/evm/erc721-ownership";
import { db } from "@artgod/shared/database";
import type { BootstrapSnapshotClaim } from "../../ports/bootstrap-steps.js";
import {
    BootstrapInventoryMismatch,
    type BootstrapInventoryPage,
    type BootstrapInventoryPosition,
    type BootstrapInventoryStore,
} from "../../application/bootstrap-inventory.js";
import { COLLECTION_STANDARD } from "../../domain/collections.js";
import {
    bootstrapSnapshotIdentity,
    type BootstrapSnapshotPort,
} from "../../ports/bootstrap.js";

type InventoryTasks = Pick<
    BootstrapSnapshotPort,
    | "hasCompleteInventory"
    | "resetSnapshot"
    | "resetMetadataTasks"
    | "resetOwnershipTasks"
    | "resetImageCacheTasks"
    | "insertMetadataTasks"
    | "insertOwnershipTasks"
>;

export class SqliteBootstrapInventory implements BootstrapInventoryStore {
    constructor(private readonly tasks: InventoryTasks) {}

    private readonly read = db.prepare(
        "SELECT revision, checked, total, present, first_token_id AS firstTokenId, next_block AS nextBlock, after_token_id AS afterTokenId " +
            "FROM bootstrap_enumeration_checkpoints WHERE run_id = @runId AND chain_id = @chainId AND collection_id = @collectionId AND contract_address = lower(@contract) " +
            "AND anchor_block = @anchorBlock AND anchor_hash = @anchorHash AND anchor_timestamp = @anchorTimestamp",
    );
    private readonly insertCandidate = db.prepare(
        "INSERT INTO bootstrap_enumeration_candidates (run_id,token_id) VALUES (?,?) ON CONFLICT DO NOTHING",
    );
    private readonly update = db.prepare(
        "UPDATE bootstrap_enumeration_checkpoints SET revision=revision+1, checked=@checked,total=@total,present=@present,first_token_id=@firstTokenId,next_block=@nextBlock,after_token_id=@afterTokenId WHERE run_id=@runId AND revision=@revision",
    );
    private readonly retireOlderCheckpoints = db.prepare(`
        DELETE FROM bootstrap_enumeration_checkpoints WHERE run_id IN (
            SELECT run_id FROM bootstrap_runs
            WHERE chain_id=@chainId AND collection_id=@collectionId
              AND run_id<@runId AND status=@failed
        ) RETURNING run_id AS runId
    `);

    open(claim: BootstrapSnapshotClaim): BootstrapInventoryPosition {
        const identity = bootstrapSnapshotIdentity(claim);
        const saved = this.read.get(identity) as
            | BootstrapInventoryPosition
            | undefined;
        if (saved) return saved;
        // A replacement makes older failed runs ineligible for retry. Removing
        // an unfinished checkpoint also deletes its candidates by cascade.
        const retired = this.retireOlderCheckpoints.all({
            ...identity,
            failed: BOOTSTRAP_RUN_STATUS.Failed,
        }) as { runId: number }[];
        for (const { runId } of retired) {
            db.prepare(
                "DELETE FROM bootstrap_metadata_snapshot_tasks WHERE run_id=? AND status=?",
            ).run(runId, BOOTSTRAP_TASK_STATUS.Pending);
            db.prepare(
                "DELETE FROM bootstrap_ownership_snapshot_tasks WHERE run_id=? AND status=?",
            ).run(runId, BOOTSTRAP_TASK_STATUS.Pending);
        }
        // Also handles pre-journal partial seeds and a replaced anchor. No dependent
        // step may run until the enumeration owner seals this generation.
        this.discard(claim.run.runId);
        db.prepare(
            "INSERT INTO bootstrap_enumeration_checkpoints (run_id,chain_id,collection_id,contract_address,anchor_block,anchor_hash,anchor_timestamp) VALUES (@runId,@chainId,@collectionId,lower(@contract),@anchorBlock,@anchorHash,@anchorTimestamp)",
        ).run(identity);
        return this.read.get(identity) as BootstrapInventoryPosition;
    }
    discard(runId: number): void {
        db.prepare(
            "DELETE FROM bootstrap_enumeration_checkpoints WHERE run_id=?",
        ).run(runId);
        this.tasks.resetMetadataTasks(runId);
        this.tasks.resetOwnershipTasks(runId);
        this.tasks.resetImageCacheTasks(runId);
        this.tasks.resetSnapshot(runId);
    }
    saveTokens(
        claim: BootstrapSnapshotClaim,
        previous: BootstrapInventoryPosition,
        page: BootstrapInventoryPage,
    ): BootstrapInventoryPosition {
        if (
            !Number.isSafeInteger(page.checked) ||
            !Number.isSafeInteger(page.total) ||
            page.checked < previous.checked ||
            page.checked > page.total ||
            page.tokens.length > page.checked - previous.checked ||
            (previous.total !== null && previous.total !== page.total)
        )
            throw new BootstrapInventoryMismatch(
                "Inconsistent anchored enumeration progress",
            );
        const identity = bootstrapSnapshotIdentity(claim);
        const rows = page.tokens.map((token) => ({
            ...identity,
            standard: COLLECTION_STANDARD.Erc721,
            tokenId: token.tokenId,
            anchorOwner:
                token.owner === undefined
                    ? null
                    : normalizeErc721Owner(token.owner),
        }));
        if (this.tasks.insertMetadataTasks(rows) !== rows.length)
            throw new BootstrapInventoryMismatch(
                "Duplicate token in anchored enumeration",
            );
        this.tasks.insertOwnershipTasks(rows);
        return this.advance(identity.runId, {
            ...previous,
            checked: page.checked,
            total: page.total,
            firstTokenId:
                previous.firstTokenId ?? page.tokens[0]?.tokenId ?? null,
            present: previous.present + rows.length,
            afterTokenId: page.afterTokenId ?? previous.afterTokenId,
        });
    }
    saveCandidates(
        runId: number,
        previous: BootstrapInventoryPosition,
        nextBlock: number,
        tokenIds: string[],
    ): BootstrapInventoryPosition {
        if (
            previous.total !== null ||
            !Number.isSafeInteger(nextBlock) ||
            nextBlock <= (previous.nextBlock ?? -1)
        )
            throw new BootstrapInventoryMismatch(
                "Invalid inventory discovery cursor",
            );
        for (const id of tokenIds) this.insertCandidate.run(runId, id);
        return this.advance(runId, { ...previous, nextBlock });
    }
    candidateCount(runId: number): number {
        return (
            db
                .prepare(
                    "SELECT COUNT(*) n FROM bootstrap_enumeration_candidates WHERE run_id=?",
                )
                .get(runId) as { n: number }
        ).n;
    }
    listCandidates(
        runId: number,
        after: string | null,
        limit: number,
    ): string[] {
        const rows = db
            .prepare(
                "SELECT token_id FROM bootstrap_enumeration_candidates WHERE run_id=? AND (length(token_id),token_id) > (?,?) ORDER BY length(token_id),token_id LIMIT ?",
            )
            .all(runId, after?.length ?? 0, after ?? "", limit) as {
            token_id: string;
        }[];
        return rows.map((row) => row.token_id);
    }
    verifyComplete(
        claim: BootstrapSnapshotClaim,
        position: BootstrapInventoryPosition,
    ): void {
        const identity = bootstrapSnapshotIdentity(claim);
        const current = this.read.get(identity) as
            | BootstrapInventoryPosition
            | undefined;
        if (
            !current ||
            current.revision !== position.revision ||
            current.firstTokenId === null ||
            current.checked !== current.total ||
            current.present < 1 ||
            !this.tasks.hasCompleteInventory(identity, current.present)
        )
            throw new BootstrapInventoryMismatch(
                "Incomplete anchored bootstrap task set",
            );
        db.prepare(
            "DELETE FROM bootstrap_enumeration_checkpoints WHERE run_id=?",
        ).run(identity.runId);
    }
    private advance(
        runId: number,
        position: BootstrapInventoryPosition,
    ): BootstrapInventoryPosition {
        if (this.update.run({ runId, ...position }).changes !== 1)
            throw new Error("Bootstrap inventory page was already replaced");
        return { ...position, revision: position.revision + 1 };
    }
}
