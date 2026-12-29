import { runWorker as run } from "../application/worker-runner.js";

// A detached handler can keep its SQLite leases, block a backfill gate or
// write after redelivery. Stop this worker without ACK and let its owner
// restart it with a fresh connection, just as after a process crash.
export const runWorker: typeof run = (queue, options, handler, hooks) =>
    run(queue, options, handler, {
        ...hooks,
        onLeaseExpired: () => process.exit(1),
    });
