import type { TradingJobCommandRecord } from "@artgod/shared/types";
import type { MutationUnitOfWorkPort } from "../../security/mutation-unit-of-work.js";

// TradingJobCommandSignalPort publishes best-effort wake-up signals after DB Outbox rows are committed.
export interface TradingJobCommandSignalPort {
    publishBiddingJobCommandsChanged(commands: TradingJobCommandRecord[]): void;
}

/** The receipt contains only the public result. A replay skips the callback,
 * and rollback throws before any best-effort wake can reach the publisher. */
export function commitBiddingMutation<T>(
    unit: MutationUnitOfWorkPort,
    signals: TradingJobCommandSignalPort,
    write: () => { commands: TradingJobCommandRecord[]; output: T },
): T {
    let commands: TradingJobCommandRecord[] = [];
    const output = unit.run(() => {
        const saved = write();
        commands = saved.commands;
        return saved.output;
    });
    if (commands.length) signals.publishBiddingJobCommandsChanged(commands);
    return output;
}
