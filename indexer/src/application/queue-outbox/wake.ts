// Coalesce a transaction's appends into one non-durable hint after its
// synchronous writer has returned. A rollback can only produce an empty poll.
let wake: (() => void) | undefined;
let scheduled = false;
export function registerPublicationWake(callback: () => void) {
    wake = callback;
    return () => {
        if (wake === callback) wake = undefined;
    };
}
export function wakeAfterCommit() {
    if (!wake || scheduled) return;
    scheduled = true;
    setImmediate(() => {
        scheduled = false;
        wake?.();
    });
}
