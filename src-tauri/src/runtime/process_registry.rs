use super::bot_runtime::BOT_RUNTIME_SPECS;
use super::runtime_roles;

/// Desktop backend child-process name used for supervision and app-data logs.
pub(crate) const BACKEND_PROCESS_NAME: &str = runtime_roles::BACKEND;
/// Bundled backend runtime artifact relative to the desktop runtime resource dir.
pub(crate) const BACKEND_ARTIFACT: &str = "backend/dist-desktop/server.mjs";
/// Local NATS child-process name used for supervision and app-data logs.
pub(crate) const NATS_PROCESS_NAME: &str = runtime_roles::NATS;
/// Short-lived startup process that reconciles and verifies the jobs stream.
pub(crate) const NATS_JOB_STREAM_MAINTENANCE_PROCESS_NAME: &str = runtime_roles::MAINTENANCE;
/// Bundled startup maintenance artifact that runs before normal queue producers.
pub(crate) const NATS_JOB_STREAM_MAINTENANCE_ARTIFACT: &str =
    "indexer/dist-desktop/nats-job-stream-maintenance.mjs";
/// Short-lived SQLite prerequisite; never a normal worker or wallet-bearing process.
pub(crate) const SQLITE_MARKET_DATA_MAINTENANCE_PROCESS_NAME: &str =
    "indexer-sqlite-market-data-maintenance";
pub(crate) const SQLITE_MARKET_DATA_MAINTENANCE_ARTIFACT: &str =
    "indexer/dist-desktop/sqlite-market-data-maintenance.mjs";
pub(crate) const SQLITE_COMPACTION_PROCESS_NAME: &str = "indexer-sqlite-compaction";
/// Supervisor-owned log process name for desktop runtime lifecycle messages.
pub(crate) const SUPERVISOR_PROCESS_NAME: &str = "desktop-supervisor";

/// Desktop-managed indexer workers and their bundled runtime artifacts.
pub(crate) const INDEXER_WORKERS: &[(&str, &str)] = &[
    (
        runtime_roles::INDEXER_SCHEDULER,
        "indexer/dist-desktop/scheduler-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_SYNC,
        "indexer/dist-desktop/sync-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_REORG,
        "indexer/dist-desktop/reorg-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_DOMAIN,
        "indexer/dist-desktop/domain-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_OFFCHAIN_INGEST,
        "indexer/dist-desktop/offchain-ingest-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_OPEN_SEA_STREAM,
        "indexer/dist-desktop/opensea-stream-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_OPEN_SEA_BOOTSTRAP,
        "indexer/dist-desktop/opensea-bootstrap-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_OPEN_SEA_RECONCILE,
        "indexer/dist-desktop/opensea-reconcile-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_OPEN_SEA_RECONCILE_SCHEDULER,
        "indexer/dist-desktop/opensea-reconcile-scheduler-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_BOOTSTRAP,
        "indexer/dist-desktop/bootstrap-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_COLLECTION_EXTENSION,
        "indexer/dist-desktop/collection-extension-worker.mjs",
    ),
    (
        runtime_roles::INDEXER_DEAD_LETTER,
        "indexer/dist-desktop/dead-letter-worker.mjs",
    ),
];

/// Returns every desktop runtime process name that should have an app-data log file.
pub(crate) fn runtime_log_process_names() -> Vec<&'static str> {
    let mut names = Vec::with_capacity(4 + INDEXER_WORKERS.len() + BOT_RUNTIME_SPECS.len());
    names.push(SUPERVISOR_PROCESS_NAME);
    names.push(NATS_PROCESS_NAME);
    names.push(NATS_JOB_STREAM_MAINTENANCE_PROCESS_NAME);
    names.push(SQLITE_MARKET_DATA_MAINTENANCE_PROCESS_NAME);
    names.push(SQLITE_COMPACTION_PROCESS_NAME);
    names.push(super::nats_store::PREPARE_STORE_PROCESS_NAME);
    names.push(BACKEND_PROCESS_NAME);
    names.extend(
        INDEXER_WORKERS
            .iter()
            .map(|(process_name, _)| *process_name),
    );
    names.extend(BOT_RUNTIME_SPECS.iter().map(|spec| spec.process_name));
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_log_process_names_include_core_indexer_and_bot_runtimes() {
        let names = runtime_log_process_names();

        assert!(names.contains(&SUPERVISOR_PROCESS_NAME));
        assert!(names.contains(&NATS_PROCESS_NAME));
        assert!(names.contains(&NATS_JOB_STREAM_MAINTENANCE_PROCESS_NAME));
        assert!(names.contains(&SQLITE_MARKET_DATA_MAINTENANCE_PROCESS_NAME));
        assert!(names.contains(&BACKEND_PROCESS_NAME));
        assert!(names.contains(&runtime_roles::INDEXER_SYNC));
        assert!(names.contains(&runtime_roles::TRADING_BIDDING));
        assert!(names.contains(&runtime_roles::TRADING_SNIPING));
    }
}
