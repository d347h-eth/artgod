// Generated from runtime-contract.json and ../http/runtime-routes.json. Run yarn security:generate; do not edit.
// prettier-ignore
export const runtimeContract = {
    "version": 1,
    "browser": {
        "connectPath": "/connect",
        "returnParameter": "next"
    },
    "commands": {
        "runtimeReadiness": "runtime_probe_backend",
        "status": "userland_get_status",
        "admit": "userland_admit_session",
        "revoke": "userland_revoke_session",
        "revokeAll": "userland_revoke_all_sessions",
        "enrollTrust": "userland_enroll_trust",
        "repairTrust": "userland_repair_trust",
        "removeTrust": "userland_remove_trust",
        "resolveTrustConflict": "userland_resolve_trust_conflict",
        "replaceIdentity": "userland_replace_identity"
    },
    "env": {
        "runtimeMode": "ARTGOD_RUNTIME_MODE",
        "openSeaApiKeyConfigured": "ARTGOD_OPENSEA_API_KEY_CONFIGURED",
        "natsUrl": "NATS_URL"
    },
    "modes": {
        "installed": "installed",
        "development": "development",
        "public": "public"
    },
    "routes": {
        "session": "/auth/session",
        "pairing": "/auth/pairing",
        "redeem": "/auth/redeem",
        "logout": "/auth/logout",
        "activity": "/auth/activity",
        "authorityAccept": "/v1/authority/accept",
        "authorityValidate": "/v1/authority/validate",
        "healthRuntime": "/health/runtime"
    },
    "headers": {
        "session": "x-artgod-session",
        "operationId": "x-artgod-operation-id",
        "operationRecovery": "x-artgod-operation-recovery",
        "operationOutcome": "x-artgod-operation-outcome",
        "csrf": "x-artgod-csrf"
    },
    "operationRecovery": {
        "lookup": "lookup"
    },
    "operationOutcomes": {
        "committed": "committed",
        "rejected": "rejected",
        "expired": "expired",
        "pending": "pending",
        "unknown": "unknown"
    },
    "cookies": {
        "pairing": "__Host-artgod-pair",
        "session": "__Host-artgod-session"
    },
    "scopes": {
        "catalogRead": "catalog:read",
        "catalogConfigure": "catalog:configure",
        "biddingRead": "bidding:read",
        "biddingConfigure": "bidding:configure",
        "chatRead": "chat:read",
        "chatSend": "chat:send",
        "runtimeInspect": "runtime:inspect",
        "runtimeOperate": "runtime:operate"
    },
    "installedScopeKeys": [
        "catalogRead",
        "catalogConfigure",
        "biddingRead",
        "biddingConfigure",
        "runtimeInspect"
    ],
    "scopeLabels": {
        "catalog:read": "View collections",
        "catalog:configure": "Manage collections",
        "bidding:read": "View bidding",
        "bidding:configure": "Manage bidding",
        "chat:read": "Read chat",
        "chat:send": "Send chat messages",
        "runtime:inspect": "View runtime status",
        "runtime:operate": "Manage runtime"
    },
    "lifetimes": {
        "absoluteSeconds": 31536000,
        "idleSeconds": 0,
        "approvalSeconds": 30,
        "pairingSeconds": 300
    },
    "limits": {
        "desktopLifetimeDays": 3650,
        "sessions": 2048,
        "pairings": 2048,
        "requestBodyBytes": 1048576,
        "maxConnections": 128,
        "headerTimeoutSeconds": 10,
        "bodyTimeoutSeconds": 15,
        "upstreamHeaderTimeoutSeconds": 30,
        "streamIdleSeconds": 60,
        "sessionRecheckMillis": 250
    },
    "bootstrap": {
        "maxFrameBytes": 1048576
    },
    "tls": {
        "principalSuffix": "artgod.internal"
    },
    "roles": {
        "tradingBidding": "trading-bidding-bot",
        "tradingSniping": "trading-sniping-bot",
        "gateway": "gateway",
        "supervisor": "supervisor",
        "backend": "backend",
        "authority": "authority",
        "nats": "nats",
        "maintenance": "indexer-nats-job-stream-maintenance",
        "sqliteMaintenance": "indexer-sqlite-market-data-maintenance",
        "sqliteCompaction": "indexer-sqlite-compaction",
        "indexerScheduler": "indexer-scheduler-worker",
        "indexerSync": "indexer-sync-worker",
        "indexerReorg": "indexer-reorg-worker",
        "indexerDomain": "indexer-domain-worker",
        "indexerOffchainIngest": "indexer-offchain-ingest-worker",
        "indexerOpenSeaStream": "indexer-opensea-stream-worker",
        "indexerOpenSeaBootstrap": "indexer-opensea-bootstrap-worker",
        "indexerOpenSeaReconcile": "indexer-opensea-reconcile-worker",
        "indexerOpenSeaReconcileScheduler": "indexer-opensea-reconcile-scheduler-worker",
        "indexerBootstrap": "indexer-bootstrap-worker",
        "indexerCollectionExtension": "indexer-collection-extension-worker",
        "indexerDeadLetter": "indexer-dead-letter-worker"
    }
} as const;
