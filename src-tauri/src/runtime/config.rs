use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::app_config::{ensure_desktop_config_paths, load_or_materialize_process_env};
use super::bot_runtime::BotRuntimeSpec;
use super::env_keys::{
    BACKEND_HOST_ENV_KEY, BACKEND_PORT_ENV_KEY, BROWSER_SESSION_IDLE_TIMEOUT_MINUTES,
    BROWSER_SESSION_LIFETIME_DAYS, COMMON_MEDIA_CACHE_DIR_ENV_KEY, DESKTOP_AUTO_START_ENV_KEY,
    NATS_URL_ENV_KEY, OPENSEA_API_KEY_ENV_KEY, RPC_ENDPOINT_LIST_ENV_KEY,
    RUNTIME_IDENTITY_LIFETIME_DAYS, TRADING_METRICS_HOST_ENV_KEY, USERLAND_UI_DIST_DIR_ENV_KEY,
};
#[cfg(target_os = "linux")]
use super::resource_contract::LINUX_SHARED_DATA_DIR_NAME;
use super::resource_contract::{
    BUNDLED_RUNTIME_DIR_NAME, MACOS_BUNDLE_RESOURCES_DIR_NAME, NATS_BINARY_RELATIVE_PATH,
    NODE_BINARY_RELATIVE_PATH, TAURI_BUNDLED_RESOURCES_DIR_NAME, USERLAND_RUNTIME_RELATIVE_PATH,
};
use super::runtime_integrity::verify_wallet_recipient_runtime;

pub struct DesktopRuntimeConfig {
    pub(crate) runtime_security: Option<std::sync::Arc<artgod_runtime_authority::NativeRuntime>>,
    pub(super) runtime_lifetimes: RuntimeLifetimes,
    pub env_file_path: PathBuf,
    pub node_bin: PathBuf,
    pub nats_bin: PathBuf,
    pub nats_store_dir: PathBuf,
    pub runtime_dir: PathBuf,
    pub nats_host: String,
    pub nats_port: u16,
    pub nats_url: String,
    pub backend_port: u16,
    pub chain_id: u64,
    pub auto_start: bool,
    pub restart_backoff_ms: u64,
    pub process_env: HashMap<String, String>,
    pub logs_dir: PathBuf,
    pub capabilities: DesktopRuntimeCapabilities,
    #[allow(dead_code)]
    pub wallet: DesktopWalletConfig,
}

/// Frozen when infrastructure starts. Browser TLS leaf renewal is independent.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct RuntimeLifetimes {
    pub(super) identity_days: u64,
    pub(super) absolute_lifetime: Duration,
    pub(super) idle_timeout: Option<Duration>,
}

#[cfg(test)]
impl Default for RuntimeLifetimes {
    fn default() -> Self {
        let manifest = super::app_config_manifest::load_app_config_manifest().unwrap();
        runtime_lifetimes(&manifest.defaults).unwrap()
    }
}

/// Immutable executable/config snapshot used from native unlock through bot spawn.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BotRuntimeLaunchConfig {
    pub(crate) spec: BotRuntimeSpec,
    pub(crate) artifact_path: PathBuf,
    pub(crate) node_bin: PathBuf,
    pub(crate) runtime_dir: PathBuf,
    pub(crate) chain_id: u64,
    pub(crate) process_env: HashMap<String, String>,
    pub(crate) logs_dir: PathBuf,
}

/// App-data child directory passed as the embedded NATS store root.
pub(crate) const NATS_STORAGE_DIR_NAME: &str = "nats";

/// Numeric loopback address owned by the installed desktop runtime boundary.
pub(crate) const DESKTOP_IPV4_LOOPBACK_HOST: &str = "127.0.0.1";

#[derive(Clone, Debug)]
pub struct DesktopRuntimeCapabilities {
    pub opensea: RuntimeCapability,
}

#[derive(Clone, Debug)]
pub struct RuntimeCapability {
    pub enabled: bool,
    pub mode: String,
    pub reason: Option<String>,
    #[allow(dead_code)]
    pub missing_keys: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct DesktopWalletConfig {
    pub store_dir: PathBuf,
    pub index_path: PathBuf,
    #[allow(dead_code)]
    pub bot_unlock_stabilization_delay_ms: u64,
}

impl DesktopWalletConfig {
    pub fn load_or_create(app: &AppHandle) -> Result<Self, String> {
        let local_paths = ensure_desktop_config_paths(app)?;
        let process_env = load_or_materialize_process_env(app)?.unwrap_or_default();
        build_wallet_config(&local_paths.app_data_dir, &process_env)
    }
}

impl DesktopRuntimeConfig {
    pub fn load_process_env(app: &AppHandle) -> Result<HashMap<String, String>, String> {
        Ok(load_or_materialize_process_env(app)?.unwrap_or_default())
    }

    pub fn load_capabilities(app: &AppHandle) -> Result<DesktopRuntimeCapabilities, String> {
        let process_env = Self::load_process_env(app)?;
        build_runtime_capabilities(&process_env)
    }

    pub fn load_or_create(app: &AppHandle) -> Result<Self, String> {
        let local_paths = ensure_desktop_config_paths(app)?;
        let app_data_dir = local_paths.app_data_dir.clone();
        let env_file_path = local_paths.env_file_path.clone();
        let Some(process_env) = load_or_materialize_process_env(app)? else {
            return Err("Desktop configuration has not been saved yet.".to_owned());
        };

        let runtime_dir = resolve_runtime_resources_dir(app)?;
        #[cfg(feature = "desktop-local-observability")]
        super::resource_contract::local::validate_runtime_profiles(&runtime_dir)?;
        let node_bin = resolve_bundled_runtime_file(
            &runtime_dir,
            NODE_BINARY_RELATIVE_PATH,
            "Desktop Node binary",
        )?;
        let nats_bin = resolve_bundled_runtime_file(
            &runtime_dir,
            NATS_BINARY_RELATIVE_PATH,
            "Desktop NATS binary",
        )?;
        let nats_store_dir = build_nats_store_dir(&app_data_dir)?;
        let backend_host = parse_desktop_ipv4_loopback_host(
            get_required(&process_env, BACKEND_HOST_ENV_KEY)?,
            BACKEND_HOST_ENV_KEY,
        )?;
        let backend_port = userland_port(&process_env)?;
        let runtime_lifetimes = runtime_lifetimes(&process_env)?;
        let chain_id = parse_u64(get_required(&process_env, "CHAIN_ID")?)?;
        let auto_start = parse_bool(get_required(&process_env, DESKTOP_AUTO_START_ENV_KEY)?)?;
        let restart_backoff_ms =
            parse_u64(get_required(&process_env, "DESKTOP_RESTART_BACKOFF_MS")?)?;
        let wallet = build_wallet_config(&app_data_dir, &process_env)?;
        let capabilities = build_runtime_capabilities(&process_env)?;

        // Core runtime env is required for backend/indexer startup.
        get_required(&process_env, "ARTGOD_DB_PATH")?;
        let (nats_host, nats_port) = parse_nats_url(get_required(&process_env, NATS_URL_ENV_KEY)?)?;
        let nats_url = format!("nats://{nats_host}:{nats_port}");
        get_required(&process_env, RPC_ENDPOINT_LIST_ENV_KEY)?;
        get_required(&process_env, "WETH_ADDRESS")?;
        get_required(&process_env, "SEAPORT_CONDUIT_CONTROLLER")?;
        let userland_ui_dist_dir =
            resolve_userland_dir(&runtime_dir, USERLAND_RUNTIME_RELATIVE_PATH)?;

        let db_path =
            resolve_from_base_dir(&app_data_dir, get_required(&process_env, "ARTGOD_DB_PATH")?);
        if let Some(parent_dir) = db_path.parent() {
            fs::create_dir_all(parent_dir).map_err(|error| {
                format!(
                    "Failed to create desktop DB directory {}: {error}",
                    parent_dir.display()
                )
            })?;
        }
        let media_cache_dir = process_env
            .get(COMMON_MEDIA_CACHE_DIR_ENV_KEY)
            .map(String::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| resolve_from_base_dir(&app_data_dir, value));
        if let Some(media_cache_dir) = media_cache_dir.as_ref() {
            fs::create_dir_all(media_cache_dir).map_err(|error| {
                format!(
                    "Failed to create desktop media cache directory {}: {error}",
                    media_cache_dir.display()
                )
            })?;
        }
        let mut merged_env = process_env;
        merged_env.insert(
            "ARTGOD_WORKSPACE_ROOT".to_owned(),
            runtime_dir.to_string_lossy().into_owned(),
        );
        merged_env.insert(
            "ARTGOD_DB_PATH".to_owned(),
            db_path.to_string_lossy().into_owned(),
        );
        if let Some(media_cache_dir) = media_cache_dir {
            merged_env.insert(
                COMMON_MEDIA_CACHE_DIR_ENV_KEY.to_owned(),
                media_cache_dir.to_string_lossy().into_owned(),
            );
        }
        merged_env.insert(
            USERLAND_UI_DIST_DIR_ENV_KEY.to_owned(),
            userland_ui_dist_dir.to_string_lossy().into_owned(),
        );
        merged_env.insert(BACKEND_HOST_ENV_KEY.to_owned(), backend_host);
        merged_env.insert(BACKEND_PORT_ENV_KEY.to_owned(), backend_port.to_string());
        merged_env.insert(NATS_URL_ENV_KEY.to_owned(), nats_url.clone());
        enforce_desktop_metrics_loopback(&mut merged_env);

        Ok(Self {
            runtime_security: None,
            runtime_lifetimes,
            env_file_path,
            node_bin,
            nats_bin,
            nats_store_dir,
            runtime_dir,
            nats_host,
            nats_port,
            nats_url,
            backend_port,
            chain_id,
            auto_start,
            restart_backoff_ms,
            process_env: merged_env,
            logs_dir: local_paths.logs_dir,
            capabilities,
            wallet,
        })
    }

    pub fn backend_http_base_url(&self) -> String {
        self.runtime_security
            .as_ref()
            .map(|runtime| runtime.origin().to_owned())
            .unwrap_or_default()
    }

    pub fn nats_url(&self) -> String {
        self.nats_url.clone()
    }

    /// Freezes the exact trusted recipient and process environment before an unlock prompt.
    pub(crate) fn bot_runtime_launch_config(
        &self,
        spec: BotRuntimeSpec,
    ) -> Result<BotRuntimeLaunchConfig, String> {
        let artifact_path = resolve_bundled_runtime_file(
            &self.runtime_dir,
            spec.artifact_relative_path,
            "Trading bot runtime artifact",
        )?;
        verify_wallet_recipient_runtime(&self.runtime_dir, &[&self.node_bin, &artifact_path])?;

        Ok(BotRuntimeLaunchConfig {
            spec,
            artifact_path,
            node_bin: self.node_bin.clone(),
            runtime_dir: self.runtime_dir.clone(),
            chain_id: self.chain_id,
            process_env: self.process_env.clone(),
            logs_dir: self.logs_dir.clone(),
        })
    }
}

/// Overrides persisted process config with the native-owned metrics listener boundary.
fn enforce_desktop_metrics_loopback(process_env: &mut HashMap<String, String>) {
    #[cfg(feature = "desktop-local-observability")]
    super::app_config_manifest::local_observability::enforce_metrics_loopback(
        process_env,
        DESKTOP_IPV4_LOOPBACK_HOST,
    );
    process_env.insert(
        TRADING_METRICS_HOST_ENV_KEY.to_owned(),
        DESKTOP_IPV4_LOOPBACK_HOST.to_owned(),
    );
}

fn build_nats_store_dir(app_data_dir: &Path) -> Result<PathBuf, String> {
    let nats_store_dir = app_data_dir.join(NATS_STORAGE_DIR_NAME);
    fs::create_dir_all(&nats_store_dir).map_err(|error| {
        format!(
            "Failed to create NATS store dir {}: {error}",
            nats_store_dir.display()
        )
    })?;
    Ok(nats_store_dir)
}

fn build_wallet_config(
    app_data_dir: &Path,
    process_env: &HashMap<String, String>,
) -> Result<DesktopWalletConfig, String> {
    let wallet_store_dir = resolve_from_base_dir(
        app_data_dir,
        process_env
            .get("DESKTOP_WALLET_STORE_DIR")
            .map(String::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("wallets"),
    );
    fs::create_dir_all(&wallet_store_dir).map_err(|error| {
        format!(
            "Failed to create wallet store dir {}: {error}",
            wallet_store_dir.display()
        )
    })?;
    let bot_unlock_stabilization_delay_ms = parse_u64(
        process_env
            .get("DESKTOP_BOT_UNLOCK_STABILIZATION_DELAY_MS")
            .map(String::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("5000"),
    )?;

    Ok(DesktopWalletConfig {
        store_dir: wallet_store_dir.clone(),
        index_path: wallet_store_dir.join("index.json"),
        bot_unlock_stabilization_delay_ms,
    })
}

fn build_runtime_capabilities(
    process_env: &HashMap<String, String>,
) -> Result<DesktopRuntimeCapabilities, String> {
    Ok(DesktopRuntimeCapabilities {
        opensea: resolve_opensea_capability(process_env)?,
    })
}

fn resolve_opensea_capability(
    process_env: &HashMap<String, String>,
) -> Result<RuntimeCapability, String> {
    let mode = match parse_opensea_integration_mode(process_env.get("OPENSEA_INTEGRATION_MODE")) {
        Ok(mode) => mode,
        Err(reason) => {
            return Ok(RuntimeCapability {
                enabled: false,
                mode: "disabled".to_owned(),
                reason: Some(reason),
                missing_keys: Vec::new(),
            });
        }
    };
    let api_key = process_env
        .get(OPENSEA_API_KEY_ENV_KEY)
        .map(String::as_str)
        .unwrap_or("")
        .trim();

    if mode == "disabled" {
        return Ok(RuntimeCapability {
            enabled: false,
            mode,
            reason: Some("OPENSEA_INTEGRATION_MODE=disabled".to_owned()),
            missing_keys: Vec::new(),
        });
    }

    if !api_key.is_empty() {
        return Ok(RuntimeCapability {
            enabled: true,
            mode,
            reason: None,
            missing_keys: Vec::new(),
        });
    }

    let reason = if mode == "enabled" {
        "OpenSea integration is enabled but OPENSEA_API_KEY is not configured"
    } else {
        "OpenSea integration disabled because OPENSEA_API_KEY is not configured"
    };
    Ok(RuntimeCapability {
        enabled: false,
        mode,
        reason: Some(reason.to_owned()),
        missing_keys: vec![OPENSEA_API_KEY_ENV_KEY.to_owned()],
    })
}

fn parse_opensea_integration_mode(raw: Option<&String>) -> Result<String, String> {
    let normalized = raw
        .map(String::as_str)
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    if normalized.is_empty() {
        return Ok("auto".to_owned());
    }
    match normalized.as_str() {
        "auto" | "enabled" | "disabled" => Ok(normalized),
        _ => Err(format!(
            "Invalid OPENSEA_INTEGRATION_MODE: {}. Use auto, enabled, or disabled.",
            raw.map(String::as_str).unwrap_or("")
        )),
    }
}

fn get_required<'a>(values: &'a HashMap<String, String>, key: &str) -> Result<&'a str, String> {
    let Some(value) = values.get(key) else {
        return Err(format!("Missing required env key in desktop config: {key}"));
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("Desktop config key is empty but required: {key}"));
    }
    Ok(trimmed)
}

pub(super) fn userland_port(values: &HashMap<String, String>) -> Result<u16, String> {
    parse_port(get_required(values, BACKEND_PORT_ENV_KEY)?)
}

pub(super) fn runtime_lifetimes(
    values: &HashMap<String, String>,
) -> Result<RuntimeLifetimes, String> {
    let max_days = artgod_runtime_authority::contract()["limits"]["desktopLifetimeDays"]
        .as_u64()
        .ok_or("Missing desktop lifetime limit")?;
    let integer = |key: &str, min: u64, max: u64| {
        let text = get_required(values, key)?;
        text.parse::<u64>()
            .ok()
            .filter(|n| n.to_string() == text && (min..=max).contains(n))
            .ok_or_else(|| format!("{key} must be a whole number from {min} to {max}."))
    };
    let identity_days = integer(RUNTIME_IDENTITY_LIFETIME_DAYS, 1, max_days)?;
    let days = integer(BROWSER_SESSION_LIFETIME_DAYS, 1, max_days)?;
    let idle_minutes = integer(BROWSER_SESSION_IDLE_TIMEOUT_MINUTES, 0, max_days * 24 * 60)?;
    let absolute_lifetime = Duration::from_secs(days * 86_400);
    let idle_timeout =
        (idle_minutes != 0).then(|| Duration::from_secs(idle_minutes * 60).min(absolute_lifetime));
    Ok(RuntimeLifetimes {
        identity_days,
        absolute_lifetime,
        idle_timeout,
    })
}

fn parse_port(raw: &str) -> Result<u16, String> {
    raw.parse::<u16>()
        .map_err(|error| format!("Invalid port value \"{raw}\": {error}"))
}

fn parse_nats_url(raw: &str) -> Result<(String, u16), String> {
    let trimmed = raw.trim();
    let without_scheme = trimmed.strip_prefix("nats://").ok_or_else(|| {
        format!("Invalid {NATS_URL_ENV_KEY} \"{raw}\": expected nats://<host>:<port>")
    })?;
    let authority = without_scheme.split('/').next().unwrap_or("").trim();
    if authority.is_empty() {
        return Err(format!(
            "Invalid {NATS_URL_ENV_KEY} \"{raw}\": missing authority section",
        ));
    }

    let host_port = authority
        .rsplit_once('@')
        .map(|(_, value)| value)
        .unwrap_or(authority);

    let (host, raw_port) = if let Some(rest) = host_port.strip_prefix('[') {
        let Some(end_idx) = rest.find(']') else {
            return Err(format!(
                "Invalid {NATS_URL_ENV_KEY} \"{raw}\": malformed IPv6 host segment",
            ));
        };
        let host = &rest[..end_idx];
        let after = &rest[end_idx + 1..];
        let Some(raw_port) = after.strip_prefix(':') else {
            return Err(format!(
                "Invalid {NATS_URL_ENV_KEY} \"{raw}\": missing port after IPv6 host",
            ));
        };
        (host.trim(), raw_port.trim())
    } else {
        let Some((host, raw_port)) = host_port.rsplit_once(':') else {
            return Err(format!(
                "Invalid {NATS_URL_ENV_KEY} \"{raw}\": missing host or port",
            ));
        };
        (host.trim(), raw_port.trim())
    };

    if host.is_empty() {
        return Err(format!(
            "Invalid {NATS_URL_ENV_KEY} \"{raw}\": host is empty"
        ));
    }
    let host = parse_desktop_ipv4_loopback_host(host, NATS_URL_ENV_KEY)?;
    let port = parse_port(raw_port)?;
    Ok((host, port))
}

fn parse_desktop_ipv4_loopback_host(raw: &str, setting_key: &str) -> Result<String, String> {
    let normalized = raw.trim();
    let parsed = normalized.parse::<IpAddr>().map_err(|_| {
        format!(
            "Invalid {setting_key} host \"{raw}\": desktop runtime requires numeric IPv4 loopback {DESKTOP_IPV4_LOOPBACK_HOST}",
        )
    })?;
    if parsed != IpAddr::V4(Ipv4Addr::LOCALHOST) {
        return Err(format!(
            "Invalid {setting_key} host \"{raw}\": desktop runtime requires numeric IPv4 loopback {DESKTOP_IPV4_LOOPBACK_HOST}",
        ));
    }
    Ok(DESKTOP_IPV4_LOOPBACK_HOST.to_owned())
}

fn parse_u64(raw: &str) -> Result<u64, String> {
    raw.parse::<u64>()
        .map_err(|error| format!("Invalid integer value \"{raw}\": {error}"))
}

fn parse_bool(raw: &str) -> Result<bool, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        _ => Err(format!(
            "Invalid boolean value \"{raw}\". Use true/false, 1/0, yes/no, on/off."
        )),
    }
}

fn resolve_from_base_dir(base_dir: &Path, raw_path: &str) -> PathBuf {
    let raw = PathBuf::from(raw_path);
    if raw.is_absolute() {
        return raw;
    }
    base_dir.join(raw)
}

fn resolve_runtime_resources_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let resource_dir = app.path().resource_dir().ok();
    let current_exe = std::env::current_exe().ok();
    let exe_dir = current_exe.as_deref().and_then(Path::parent);
    let candidates = build_runtime_resources_dir_candidates(
        resource_dir.as_deref(),
        exe_dir,
        app.package_info().name.as_str(),
    );

    for candidate in &candidates {
        if !candidate.exists() {
            continue;
        }
        let metadata = fs::symlink_metadata(candidate).map_err(|error| {
            format!(
                "Failed to inspect bundled runtime resources {}: {error}",
                candidate.display()
            )
        })?;
        if metadata.file_type().is_symlink() {
            return Err(format!(
                "Bundled runtime resources directory must not be a symbolic link: {}",
                candidate.display()
            ));
        }
        if !metadata.is_dir() {
            return Err(format!(
                "Bundled runtime resources path is not a directory: {}",
                candidate.display()
            ));
        }
        return fs::canonicalize(candidate).map_err(|error| {
            format!(
                "Failed to canonicalize bundled runtime resources {}: {error}",
                candidate.display()
            )
        });
    }

    let checked = if candidates.is_empty() {
        "none".to_owned()
    } else {
        candidates
            .iter()
            .map(|path| path.display().to_string())
            .collect::<Vec<_>>()
            .join(", ")
    };

    Err(format!(
        "DESKTOP runtime resources directory not found. Checked: {checked}. Build runtime resources with `yarn build:desktop-runtime && yarn build:desktop-runtime-resources`.",
    ))
}

fn build_runtime_resources_dir_candidates(
    resource_dir: Option<&Path>,
    exe_dir: Option<&Path>,
    product_name: &str,
) -> Vec<PathBuf> {
    let mut candidates = Vec::<PathBuf>::new();

    if let Some(resource_dir) = resource_dir {
        candidates.push(resource_dir.join(BUNDLED_RUNTIME_DIR_NAME));
        candidates.push(resolve_from_base_dir(
            resource_dir,
            &format!("{TAURI_BUNDLED_RESOURCES_DIR_NAME}/{BUNDLED_RUNTIME_DIR_NAME}"),
        ));
    }

    if let Some(exe_dir) = exe_dir {
        #[cfg(target_os = "linux")]
        if let Some(install_prefix) = exe_dir.parent() {
            candidates.push(
                install_prefix
                    .join(LINUX_SHARED_DATA_DIR_NAME)
                    .join(product_name)
                    .join(TAURI_BUNDLED_RESOURCES_DIR_NAME)
                    .join(BUNDLED_RUNTIME_DIR_NAME),
            );
        }
        candidates.push(exe_dir.join(BUNDLED_RUNTIME_DIR_NAME));
        candidates.push(resolve_from_base_dir(
            exe_dir,
            &format!("{TAURI_BUNDLED_RESOURCES_DIR_NAME}/{BUNDLED_RUNTIME_DIR_NAME}"),
        ));
        candidates.push(resolve_from_base_dir(
            exe_dir,
            &format!("../{MACOS_BUNDLE_RESOURCES_DIR_NAME}/{BUNDLED_RUNTIME_DIR_NAME}"),
        ));
    }

    let mut seen = HashSet::<String>::new();
    candidates.retain(|path| seen.insert(path.to_string_lossy().to_string()));
    candidates
}

fn resolve_bundled_runtime_file(
    runtime_dir: &Path,
    relative_path: &str,
    label: &str,
) -> Result<PathBuf, String> {
    let (path, metadata) = resolve_bundled_runtime_path(runtime_dir, relative_path, label)?;
    if !metadata.is_file() {
        return Err(format!("{label} is not a file: {}", path.display()));
    }
    Ok(path)
}

fn resolve_userland_dir(runtime_dir: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let (path, metadata) =
        resolve_bundled_runtime_path(runtime_dir, relative_path, "Bundled Userland")?;
    if !metadata.is_dir() {
        return Err(format!(
            "Bundled Userland is not a directory: {}",
            path.display()
        ));
    }
    Ok(path)
}

/// The runtime root is canonical. Check each component, including an
/// intermediate symlink that happens to point to another bundled asset.
fn resolve_bundled_runtime_path(
    runtime_dir: &Path,
    relative_path: &str,
    label: &str,
) -> Result<(PathBuf, fs::Metadata), String> {
    let relative_path = Path::new(relative_path);
    if relative_path
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(format!(
            "{label} path must be a normalized bundled-resource path: {}",
            relative_path.display()
        ));
    }
    let mut candidate = runtime_dir.to_path_buf();
    let mut metadata = None;
    for part in relative_path.components() {
        candidate.push(part);
        let current = fs::symlink_metadata(&candidate).map_err(|error| {
            format!("{label} is unavailable at {}: {error}", candidate.display())
        })?;
        if current.file_type().is_symlink() {
            return Err(format!(
                "{label} must not use a symbolic link: {}",
                candidate.display()
            ));
        }
        metadata = Some(current);
    }
    let metadata = metadata.ok_or_else(|| format!("{label} requires a bundled resource path"))?;
    let canonical = fs::canonicalize(&candidate).map_err(|error| {
        format!(
            "Failed to canonicalize {label} {}: {error}",
            candidate.display()
        )
    })?;
    if !canonical.starts_with(runtime_dir) {
        return Err(format!(
            "{label} escapes bundled runtime resources: {}",
            canonical.display()
        ));
    }
    Ok((canonical, metadata))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::bot_runtime::BIDDING_BOT_SPEC;

    #[test]
    fn desktop_lifetime_settings_resolve_custom_values_and_cap_idle_at_session_expiry() {
        let mut values = super::super::app_config_manifest::load_app_config_manifest()
            .unwrap()
            .defaults;
        assert_eq!(
            runtime_lifetimes(&values).unwrap(),
            RuntimeLifetimes {
                identity_days: 365,
                absolute_lifetime: Duration::from_secs(31_536_000),
                idle_timeout: None,
            }
        );
        values.insert(RUNTIME_IDENTITY_LIFETIME_DAYS.into(), "3650".into());
        values.insert(BROWSER_SESSION_LIFETIME_DAYS.into(), " 1 ".into());
        values.insert(BROWSER_SESSION_IDLE_TIMEOUT_MINUTES.into(), "30".into());
        assert_eq!(
            runtime_lifetimes(&values).unwrap(),
            RuntimeLifetimes {
                identity_days: 3650,
                absolute_lifetime: Duration::from_secs(86_400),
                idle_timeout: Some(Duration::from_secs(1_800)),
            }
        );
        values.insert(
            BROWSER_SESSION_IDLE_TIMEOUT_MINUTES.into(),
            "5256000".into(),
        );
        assert_eq!(
            runtime_lifetimes(&values).unwrap().idle_timeout,
            Some(Duration::from_secs(86_400))
        );
    }

    #[test]
    fn desktop_lifetime_settings_reject_invalid_saved_values_on_launch() {
        let defaults = super::super::app_config_manifest::load_app_config_manifest()
            .unwrap()
            .defaults;
        for (key, out_of_range) in [
            (RUNTIME_IDENTITY_LIFETIME_DAYS, "3651"),
            (BROWSER_SESSION_LIFETIME_DAYS, "3651"),
            (BROWSER_SESSION_IDLE_TIMEOUT_MINUTES, "5256001"),
        ] {
            let mut values = defaults.clone();
            values.remove(key);
            assert!(runtime_lifetimes(&values).unwrap_err().contains(key));
            for bad in [
                "",
                " ",
                "-1",
                "+1",
                "01",
                "1e2",
                "0.5",
                "0x10",
                "18446744073709551616",
                out_of_range,
            ] {
                values.insert(key.into(), bad.into());
                assert!(runtime_lifetimes(&values).unwrap_err().contains(key));
            }
        }
    }

    fn write_runtime_file(runtime_dir: &Path, relative_path: &str) -> PathBuf {
        let path = runtime_dir.join(relative_path);
        fs::create_dir_all(path.parent().expect("runtime file parent")).expect("create parent");
        fs::write(&path, relative_path.as_bytes()).expect("write runtime file");
        fs::canonicalize(path).expect("canonical runtime file")
    }

    fn build_snapshot_test_config(runtime_dir: &Path) -> DesktopRuntimeConfig {
        let runtime_dir = fs::canonicalize(runtime_dir).expect("canonical runtime dir");
        let node_bin = write_runtime_file(&runtime_dir, NODE_BINARY_RELATIVE_PATH);
        let nats_bin = write_runtime_file(&runtime_dir, NATS_BINARY_RELATIVE_PATH);
        write_runtime_file(&runtime_dir, BIDDING_BOT_SPEC.artifact_relative_path);
        let app_data_dir = runtime_dir.join("app-data");

        DesktopRuntimeConfig {
            runtime_security: None,
            runtime_lifetimes: RuntimeLifetimes::default(),
            env_file_path: app_data_dir.join("config/.env"),
            node_bin,
            nats_bin,
            nats_store_dir: app_data_dir.join(NATS_STORAGE_DIR_NAME),
            runtime_dir: runtime_dir.clone(),
            nats_host: DESKTOP_IPV4_LOOPBACK_HOST.to_owned(),
            nats_port: 42720,
            nats_url: format!("nats://{DESKTOP_IPV4_LOOPBACK_HOST}:42720"),
            backend_port: 42710,
            chain_id: 1,
            auto_start: true,
            restart_backoff_ms: 1_500,
            process_env: HashMap::from([(
                COMMON_MEDIA_CACHE_DIR_ENV_KEY.to_owned(),
                app_data_dir.join("media").to_string_lossy().into_owned(),
            )]),
            logs_dir: app_data_dir.join("logs"),
            capabilities: build_runtime_capabilities(&HashMap::new())
                .expect("test capabilities should resolve"),
            wallet: DesktopWalletConfig {
                store_dir: app_data_dir.join("wallets"),
                index_path: app_data_dir.join("wallets/index.json"),
                bot_unlock_stabilization_delay_ms: 5_000,
            },
        }
    }

    #[test]
    #[cfg(unix)]
    fn userland_dist_rejects_a_symlink_even_when_it_resolves_inside_runtime() {
        let temp = tempfile::tempdir().unwrap();
        let runtime = fs::canonicalize(temp.path()).unwrap();
        fs::create_dir_all(runtime.join("other/userland")).unwrap();
        std::os::unix::fs::symlink("other", runtime.join("frontend")).unwrap();
        assert!(resolve_userland_dir(&runtime, USERLAND_RUNTIME_RELATIVE_PATH).is_err());
    }

    #[test]
    fn userland_dist_rejects_unbundled_paths_and_symlinks() {
        let temp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(temp.path()).unwrap();
        let runtime = root.join("runtime");
        let userland = USERLAND_RUNTIME_RELATIVE_PATH;
        let bundled = runtime.join(userland);
        let outside = root.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(&bundled).unwrap();
        assert_eq!(resolve_userland_dir(&runtime, userland).unwrap(), bundled);
        assert!(resolve_userland_dir(&runtime, outside.to_str().unwrap()).is_err());
        assert!(resolve_userland_dir(&runtime, "../outside").is_err());
        fs::remove_dir(&bundled).unwrap();
        fs::write(&bundled, b"file").unwrap();
        assert!(resolve_userland_dir(&runtime, userland).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            fs::remove_file(&bundled).unwrap();
            symlink(&outside, &bundled).unwrap();
            assert!(resolve_userland_dir(&runtime, userland).is_err());
            fs::remove_file(&bundled).unwrap();
            fs::remove_dir(runtime.join("frontend")).unwrap();
            fs::create_dir(outside.join("userland")).unwrap();
            symlink(&outside, runtime.join("frontend")).unwrap();
            assert!(resolve_userland_dir(&runtime, userland).is_err());
        }
    }

    #[test]
    fn desktop_metrics_host_overrides_persisted_non_loopback_value() {
        let mut process_env = HashMap::from([(
            TRADING_METRICS_HOST_ENV_KEY.to_owned(),
            "0.0.0.0".to_owned(),
        )]);

        enforce_desktop_metrics_loopback(&mut process_env);

        assert_eq!(
            process_env
                .get(TRADING_METRICS_HOST_ENV_KEY)
                .map(String::as_str),
            Some(DESKTOP_IPV4_LOOPBACK_HOST)
        );
    }

    #[test]
    fn opensea_auto_without_api_key_is_disabled() {
        let capabilities =
            build_runtime_capabilities(&HashMap::new()).expect("capabilities should resolve");

        assert!(!capabilities.opensea.enabled);
        assert_eq!(capabilities.opensea.mode, "auto");
        assert_eq!(
            capabilities.opensea.reason.as_deref(),
            Some("OpenSea integration disabled because OPENSEA_API_KEY is not configured")
        );
        assert_eq!(
            capabilities.opensea.missing_keys,
            vec![OPENSEA_API_KEY_ENV_KEY]
        );
    }

    #[test]
    fn missing_key_or_invalid_mode_disables_only_opensea() {
        for mode in ["enabled", "invalid"] {
            let capabilities = build_runtime_capabilities(&HashMap::from([(
                "OPENSEA_INTEGRATION_MODE".to_owned(),
                mode.to_owned(),
            )]))
            .expect("shared startup should succeed");
            assert!(!capabilities.opensea.enabled);
            assert!(capabilities.opensea.reason.is_some());
        }
    }

    #[test]
    fn opensea_auto_with_api_key_is_enabled() {
        let capabilities = build_runtime_capabilities(&HashMap::from([(
            OPENSEA_API_KEY_ENV_KEY.to_owned(),
            "test-opensea-api-key".to_owned(),
        )]))
        .expect("capabilities should resolve");

        assert!(capabilities.opensea.enabled);
        assert_eq!(capabilities.opensea.mode, "auto");
        assert!(capabilities.opensea.reason.is_none());
    }

    #[test]
    fn nats_store_dir_is_the_nats_root_under_app_data() {
        let temp = tempfile::tempdir().expect("tempdir");
        let store_dir = build_nats_store_dir(temp.path()).expect("NATS store dir should resolve");

        assert_eq!(store_dir, temp.path().join(NATS_STORAGE_DIR_NAME));
        assert!(store_dir.exists());
    }

    #[test]
    fn desktop_listener_configuration_requires_numeric_ipv4_loopback() {
        assert_eq!(
            parse_desktop_ipv4_loopback_host(DESKTOP_IPV4_LOOPBACK_HOST, BACKEND_HOST_ENV_KEY)
                .expect("numeric IPv4 loopback backend host should parse"),
            DESKTOP_IPV4_LOOPBACK_HOST
        );
        assert_eq!(
            parse_nats_url(&format!("nats://{DESKTOP_IPV4_LOOPBACK_HOST}:42720"))
                .expect("numeric IPv4 loopback NATS URL should parse"),
            (DESKTOP_IPV4_LOOPBACK_HOST.to_owned(), 42720)
        );

        for rejected_host in [
            "localhost",
            "::1",
            "0.0.0.0",
            "::",
            "192.168.1.25",
            "nats.internal",
        ] {
            let backend_error =
                parse_desktop_ipv4_loopback_host(rejected_host, BACKEND_HOST_ENV_KEY)
                    .expect_err("non-canonical backend listener host should be rejected");
            assert!(backend_error.contains(BACKEND_HOST_ENV_KEY));
            assert!(backend_error.contains(DESKTOP_IPV4_LOOPBACK_HOST));

            let nats_host = if rejected_host.contains(':') {
                format!("[{rejected_host}]")
            } else {
                rejected_host.to_owned()
            };
            let nats_error = parse_nats_url(&format!("nats://{nats_host}:42720"))
                .expect_err("non-canonical NATS listener host should be rejected");
            assert!(nats_error.contains(NATS_URL_ENV_KEY));
            assert!(nats_error.contains(DESKTOP_IPV4_LOOPBACK_HOST));
        }

        for malformed_url in [
            format!("http://{DESKTOP_IPV4_LOOPBACK_HOST}:42720"),
            format!("nats://{DESKTOP_IPV4_LOOPBACK_HOST}"),
            format!("nats://{DESKTOP_IPV4_LOOPBACK_HOST}:not-a-port"),
        ] {
            assert!(
                parse_nats_url(&malformed_url).is_err(),
                "malformed NATS URL should be rejected: {malformed_url}"
            );
        }
    }

    #[test]
    fn runtime_resource_candidates_include_standard_and_no_bundle_layouts() {
        let resource_dir = Path::new("/tmp/.mount_ArtGod/usr/lib/ArtGod");
        let exe_dir = Path::new("/tmp/.mount_ArtGod/usr/bin");

        let candidates =
            build_runtime_resources_dir_candidates(Some(resource_dir), Some(exe_dir), "ArtGod");

        let relative_path = super::super::resource_contract::BUNDLED_RUNTIME_RELATIVE_PATH;
        assert!(candidates.contains(&resource_dir.join(relative_path)));
        assert!(candidates.contains(&resource_dir.join(BUNDLED_RUNTIME_DIR_NAME)));
        assert!(candidates.contains(&exe_dir.join(relative_path)));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn runtime_resource_candidates_include_linux_bundle_layout() {
        let exe_dir = Path::new("/tmp/.mount_ArtGod/usr/bin");
        let candidates = build_runtime_resources_dir_candidates(None, Some(exe_dir), "ArtGod");

        assert!(
            candidates.contains(
                &Path::new("/tmp/.mount_ArtGod/usr/share/ArtGod")
                    .join(super::super::resource_contract::BUNDLED_RUNTIME_RELATIVE_PATH)
            )
        );
    }

    #[test]
    fn bot_launch_snapshot_ignores_config_mutation_while_prompt_is_open() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut config = build_snapshot_test_config(temp.path());
        let launch = config
            .bot_runtime_launch_config(BIDDING_BOT_SPEC)
            .expect("launch config should freeze");
        let original_node = launch.node_bin.clone();
        let original_runtime_dir = launch.runtime_dir.clone();
        let original_artifact = launch.artifact_path.clone();
        let original_media_dir = launch
            .process_env
            .get(COMMON_MEDIA_CACHE_DIR_ENV_KEY)
            .cloned();

        // This represents Admin settings changing after the native prompt opens.
        config.node_bin = temp.path().join("attacker-node");
        config.runtime_dir = temp.path().join("attacker-runtime");
        config.chain_id = 31337;
        config.process_env.insert(
            COMMON_MEDIA_CACHE_DIR_ENV_KEY.to_owned(),
            temp.path()
                .join("attacker-media")
                .to_string_lossy()
                .into_owned(),
        );

        assert_eq!(launch.node_bin, original_node);
        assert_eq!(launch.runtime_dir, original_runtime_dir);
        assert_eq!(launch.artifact_path, original_artifact);
        assert_eq!(launch.chain_id, 1);
        assert_eq!(
            launch.process_env.get(COMMON_MEDIA_CACHE_DIR_ENV_KEY),
            original_media_dir.as_ref()
        );
    }
}
