export const REORG_FIXTURE_CONSUMER = {
    Resync: "resync-recovery-fixture",
} as const;
export const REORG_FIXTURE_ROLE = {
    All: "all",
    Reorg: "reorg",
    Resync: "resync",
    Manual: "manual",
    Publisher: "publisher",
    Direct: "direct",
    Writer: "writer",
} as const;
export const REORG_FIXTURE_PHASE = {
    Ready: "ready",
    RpcHeld: "rpc_held",
    AcquisitionHeld: "acquisition_held",
    AmbiguousPublication: "ambiguous_publication",
    FanoutHeld: "fanout_held",
    Checked: "checked",
    Resynced: "resynced",
    Acknowledged: "acknowledged",
    Deferred: "deferred",
    Touch: "touch",
    WriterLocked: "writer_locked",
    WriterReleased: "writer_released",
} as const;
export const REORG_FIXTURE_COMMAND = {
    Stop: "stop",
    ReleaseRpc: "release_rpc",
    Check: "check",
} as const;
export const REORG_FIXTURE_PUBLICATION = {
    Healthy: "healthy",
    Ambiguous: "ambiguous",
    FailMetadata: "fail_metadata",
    HoldMetadata: "hold_metadata",
} as const;
export type ReorgFixtureConfig = {
    dbPath: string;
    natsUrl: string;
    prefix: string;
    role: (typeof REORG_FIXTURE_ROLE)[keyof typeof REORG_FIXTURE_ROLE];
    publication: (typeof REORG_FIXTURE_PUBLICATION)[keyof typeof REORG_FIXTURE_PUBLICATION];
    retryDelayMs: number;
    ackWaitMs: number;
    extendLeaseMs: number;
    maxLeaseDurationMs?: number;
    publish: boolean;
    resume: boolean;
    holdOwner?: boolean;
    holdAcquisition?: boolean;
    ownerDelayMs?: number;
    dropAckOnce?: boolean;
    sqliteBusyTimeoutMs?: number;
    writerHoldMs?: number;
};
export type ReorgFixtureReport = {
    phase: (typeof REORG_FIXTURE_PHASE)[keyof typeof REORG_FIXTURE_PHASE];
    jobId?: string;
    attempt?: number;
    completed?: boolean;
    pending?: boolean;
    elapsedMs?: number;
    revision?: number;
    ownerReads?: number;
    logReads?: number;
    rssBytes?: number;
};
