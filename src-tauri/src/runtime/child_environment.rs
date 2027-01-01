//! Project the supervisor's validated settings onto one named recipient.
//! Both core and key-bearing launches go through this boundary.
use std::collections::HashMap;
use std::process::Command;

use super::env_keys::{
    BIDDING_OPEN_SEA_SECRET_KEYS, OPENSEA_API_KEY_ENV_KEY,
    RPC_AUTO_SOURCING_TRACKING_POLICY_ENV_KEY, RPC_BACKFILL_ENDPOINT_LIST_ENV_KEY,
    RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY, USERLAND_UI_DIST_DIR_ENV_KEY,
};
use super::nats_store::PREPARE_STORE_PROCESS_NAME;
use super::runtime_roles as role;

/// Hard deny loader overrides even if a future caller supplies a non-manifest
/// map. Windows variable names are case-insensitive.
fn permits(role_name: &str, key: &str) -> bool {
    if key.bytes().any(|b| b.is_ascii_lowercase())
        || key.starts_with("DESKTOP_")
        || key.starts_with("LD_")
        || key.starts_with("DYLD_")
        || key.starts_with("NODE_")
        || key.starts_with("OPENSSL_")
        || matches!(key, "ARTGOD_ENV_FILE" | "SSL_CERT_FILE" | "SSL_CERT_DIR")
    {
        return false;
    }
    match key {
        OPENSEA_API_KEY_ENV_KEY => matches!(
            role_name,
            role::BACKEND
                | role::INDEXER_OPEN_SEA_STREAM
                | role::INDEXER_OPEN_SEA_BOOTSTRAP
                | role::INDEXER_OPEN_SEA_RECONCILE
        ),
        // The scheduler budgets both HTTP pools and follows heads over WS.
        RPC_BACKFILL_ENDPOINT_LIST_ENV_KEY => {
            matches!(role_name, role::INDEXER_SCHEDULER | role::INDEXER_SYNC)
        }
        RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY => role_name == role::INDEXER_SCHEDULER,
        RPC_AUTO_SOURCING_TRACKING_POLICY_ENV_KEY => false,
        _ if key.starts_with("RPC_") => matches!(
            role_name,
            role::BACKEND
                | role::TRADING_BIDDING
                | role::INDEXER_SCHEDULER
                | role::INDEXER_SYNC
                | role::INDEXER_REORG
                | role::INDEXER_DOMAIN
                | role::INDEXER_COLLECTION_EXTENSION
                | role::INDEXER_BOOTSTRAP
        ),
        USERLAND_UI_DIST_DIR_ENV_KEY => role_name == role::BACKEND,
        _ if BIDDING_OPEN_SEA_SECRET_KEYS.contains(&key) => role_name == role::TRADING_BIDDING,
        _ if key.ends_with("_SECRET_KEY") || key.ends_with("_API_KEY") => false,
        _ => true,
    }
}

pub(super) fn configure(
    command: &mut Command,
    role_name: &str,
    settings: &HashMap<String, String>,
) {
    command.env_clear();
    // These native guards and their children consume only explicit arguments
    // and the parent liveness pipe. They need no application environment.
    if matches!(role_name, role::NATS | PREPARE_STORE_PROCESS_NAME) {
        return;
    }
    let contract = artgod_runtime_authority::contract();
    let mode = contract["env"]["runtimeMode"]
        .as_str()
        .expect("runtime mode key");
    let availability = contract["env"]["openSeaApiKeyConfigured"]
        .as_str()
        .expect("OpenSea availability key");
    command.envs(settings.iter().filter(|(key, _)| {
        key.as_str() != availability && key.as_str() != mode && permits(role_name, key)
    }));
    command.env(
        mode,
        contract["modes"]["installed"]
            .as_str()
            .expect("installed mode"),
    );
    // These roles schedule work, but never call OpenSea. Share only the fact
    // that a key exists; mode and venue setting checks still run in TypeScript.
    if matches!(
        role_name,
        role::INDEXER_BOOTSTRAP | role::INDEXER_OPEN_SEA_RECONCILE_SCHEDULER
    ) && settings
        .get(OPENSEA_API_KEY_ENV_KEY)
        .is_some_and(|key| !key.trim().is_empty())
    {
        command.env(availability, "true");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::app_config_manifest::load_app_config_manifest;
    use crate::runtime::env_keys::RPC_ENDPOINT_LIST_ENV_KEY;
    use crate::runtime::process_registry::runtime_log_process_names;

    #[test]
    fn desktop_lifetime_settings_and_other_native_controls_stay_out_of_child_environments() {
        let mut settings = load_app_config_manifest().unwrap().defaults;
        settings.insert(
            super::super::env_keys::DESKTOP_AUTO_START_ENV_KEY.into(),
            "true".into(),
        );
        for role in runtime_log_process_names() {
            let mut command = Command::new("not-executed");
            configure(&mut command, role, &settings);
            assert!(
                !command
                    .get_envs()
                    .any(|(key, _)| key.to_string_lossy().starts_with("DESKTOP_")),
                "{role}"
            );
        }
    }

    #[test]
    fn every_desktop_secret_and_endpoint_has_an_explicit_recipient_set() {
        let manifest = load_app_config_manifest().unwrap();
        let configured = artgod_runtime_authority::contract()["env"]["openSeaApiKeyConfigured"]
            .as_str()
            .unwrap();
        let mut settings = HashMap::new();
        for setting in manifest.settings.iter().filter(|s| s.secret) {
            assert!(
                setting.key == OPENSEA_API_KEY_ENV_KEY
                    || BIDDING_OPEN_SEA_SECRET_KEYS.contains(&setting.key.as_str()),
                "assign recipients to the new secret {}",
                setting.key
            );
            settings.insert(setting.key.clone(), "synthetic".to_owned());
        }
        for key in [
            RPC_ENDPOINT_LIST_ENV_KEY,
            RPC_BACKFILL_ENDPOINT_LIST_ENV_KEY,
            RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY,
            USERLAND_UI_DIST_DIR_ENV_KEY,
            configured,
        ] {
            settings.insert(key.to_owned(), "synthetic".to_owned());
        }
        let recipients = |key: &str| {
            let mut actual = runtime_log_process_names()
                .into_iter()
                .filter(|name| {
                    let mut command = Command::new("not-executed");
                    configure(&mut command, name, &settings);
                    command.get_envs().any(|(k, v)| k == key && v.is_some())
                })
                .collect::<Vec<_>>();
            actual.sort_unstable();
            actual
        };
        for key in BIDDING_OPEN_SEA_SECRET_KEYS {
            assert_eq!(recipients(key), [role::TRADING_BIDDING]);
        }
        assert_eq!(
            recipients(OPENSEA_API_KEY_ENV_KEY),
            [
                role::BACKEND,
                role::INDEXER_OPEN_SEA_BOOTSTRAP,
                role::INDEXER_OPEN_SEA_RECONCILE,
                role::INDEXER_OPEN_SEA_STREAM
            ]
        );
        assert_eq!(
            recipients(configured),
            [
                role::INDEXER_BOOTSTRAP,
                role::INDEXER_OPEN_SEA_RECONCILE_SCHEDULER
            ]
        );
        assert_eq!(
            recipients(RPC_ENDPOINT_LIST_ENV_KEY),
            [
                role::BACKEND,
                role::INDEXER_BOOTSTRAP,
                role::INDEXER_COLLECTION_EXTENSION,
                role::INDEXER_DOMAIN,
                role::INDEXER_REORG,
                role::INDEXER_SCHEDULER,
                role::INDEXER_SYNC,
                role::TRADING_BIDDING,
            ]
        );
        assert_eq!(
            recipients(RPC_BACKFILL_ENDPOINT_LIST_ENV_KEY),
            [role::INDEXER_SCHEDULER, role::INDEXER_SYNC]
        );
        assert_eq!(
            recipients(RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY),
            [role::INDEXER_SCHEDULER]
        );
        assert_eq!(recipients(USERLAND_UI_DIST_DIR_ENV_KEY), [role::BACKEND]);
        settings.remove(OPENSEA_API_KEY_ENV_KEY);
        let mut command = Command::new("not-executed");
        configure(&mut command, role::INDEXER_BOOTSTRAP, &settings);
        assert!(!command.get_envs().any(|(key, _)| key == configured));
    }
}
