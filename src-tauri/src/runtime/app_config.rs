use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use super::app_config_manifest::{
    AppConfigManifestModel, AppConfigManifestSetting, load_app_config_manifest,
};
use super::log_files::ensure_runtime_log_files;
use crate::private_file::write_private_file_atomic;

const SETTINGS_VERSION: u8 = 1;
const LEGACY_BIDDING_OFFER_EXPIRATION_KEY: &str = "BIDDING_OFFER_EXPIRATION_SECONDS";
const BIDDING_ITEM_OFFER_EXPIRATION_KEY: &str = "BIDDING_ITEM_OFFER_EXPIRATION_SECONDS";
const BIDDING_COLLECTION_TRAIT_OFFER_EXPIRATION_KEY: &str =
    "BIDDING_COLLECTION_TRAIT_OFFER_EXPIRATION_SECONDS";
const BIDDING_ITEM_OFFER_MIN_EXPIRATION_SECONDS: u64 = 3_900;
const BIDDING_COLLECTION_TRAIT_OFFER_MIN_EXPIRATION_SECONDS: u64 = 900;
const BIDDING_OFFER_MAX_EXPIRATION_SECONDS: u64 = 15_552_000;

/// App-data paths used by desktop configuration, rendered env, and logs.
pub struct DesktopConfigPaths {
    pub app_data_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub env_file_path: PathBuf,
    pub settings_file_path: PathBuf,
}

/// Transport input for persisting Admin-managed application settings.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAppConfigInput {
    pub values: HashMap<String, String>,
    pub auto_launch_on_startup: bool,
}

/// Admin-facing configuration state and schema.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfigState {
    pub configured: bool,
    pub env_file_path: String,
    pub env_file_exists: bool,
    pub settings_file_path: String,
    pub settings_file_exists: bool,
    pub auto_launch_on_startup: bool,
    pub values: HashMap<String, String>,
    pub defaults: HashMap<String, String>,
    pub groups: Vec<AppConfigGroup>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfigGroup {
    pub id: String,
    pub label: String,
    pub fields: Vec<AppConfigField>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfigField {
    pub key: String,
    pub label: String,
    pub input_kind: String,
    pub secret: bool,
    pub options: Vec<String>,
    pub help: String,
    pub required_for_launch: bool,
    pub validation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppSettingsDocument {
    version: u8,
    created_at: String,
    updated_at: String,
    desktop: DesktopSettings,
    overrides: HashMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopSettings {
    auto_launch_on_startup: bool,
}

/// Ensures app-data/config/log directories exist without creating runtime `.env`.
pub fn ensure_desktop_config_paths(app: &AppHandle) -> Result<DesktopConfigPaths, String> {
    ensure_desktop_config_paths_inner(app, true)
}

fn ensure_desktop_config_paths_without_runtime_logs(
    app: &AppHandle,
) -> Result<DesktopConfigPaths, String> {
    ensure_desktop_config_paths_inner(app, false)
}

fn ensure_desktop_config_paths_inner(
    app: &AppHandle,
    provision_runtime_logs: bool,
) -> Result<DesktopConfigPaths, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve app data dir: {error}"))?;
    fs::create_dir_all(&app_data_dir).map_err(|error| {
        format!(
            "Failed to create app data dir {}: {error}",
            app_data_dir.display()
        )
    })?;

    let config_dir = app_data_dir.join("config");
    let logs_dir = app_data_dir.join("logs");
    fs::create_dir_all(&config_dir).map_err(|error| {
        format!(
            "Failed to create config dir {}: {error}",
            config_dir.display()
        )
    })?;
    fs::create_dir_all(&logs_dir)
        .map_err(|error| format!("Failed to create logs dir {}: {error}", logs_dir.display()))?;
    if provision_runtime_logs {
        ensure_runtime_log_files(&logs_dir)?;
    }

    Ok(DesktopConfigPaths {
        app_data_dir,
        logs_dir,
        env_file_path: config_dir.join(".env"),
        settings_file_path: config_dir.join("settings.json"),
    })
}

/// Loads the Admin config state without implicitly materializing a runnable `.env`.
pub fn load_app_config_state(app: &AppHandle) -> Result<AppConfigState, String> {
    let paths = ensure_desktop_config_paths(app)?;
    let model = load_app_config_manifest()?;
    let settings = read_settings_document_if_exists(&paths)?;
    Ok(build_app_config_state(&paths, settings.as_ref(), &model))
}

/// Loads effective manifest defaults plus saved overrides without rendering `.env`.
pub fn load_effective_app_config_values(
    app: &AppHandle,
) -> Result<HashMap<String, String>, String> {
    let paths = ensure_desktop_config_paths_without_runtime_logs(app)?;
    let model = load_app_config_manifest()?;
    let settings = read_settings_document_if_exists(&paths)?;
    let mut values = model.defaults.clone();
    if let Some(document) = settings {
        let effective_overrides = migrate_legacy_overrides(&document.overrides);
        merge_known_values(&mut values, &effective_overrides, &model.ordered_keys);
    }
    Ok(values)
}

fn build_app_config_state(
    paths: &DesktopConfigPaths,
    settings: Option<&AppSettingsDocument>,
    model: &AppConfigManifestModel,
) -> AppConfigState {
    let defaults = model.defaults.clone();

    let configured = settings.is_some();
    let mut values = defaults.clone();
    if let Some(document) = settings {
        let effective_overrides = migrate_legacy_overrides(&document.overrides);
        merge_known_values(&mut values, &effective_overrides, &model.ordered_keys);
    }

    let auto_launch_on_startup = settings
        .map(|document| document.desktop.auto_launch_on_startup)
        .unwrap_or(false);

    AppConfigState {
        configured,
        env_file_path: paths.env_file_path.to_string_lossy().into_owned(),
        env_file_exists: paths.env_file_path.exists(),
        settings_file_path: paths.settings_file_path.to_string_lossy().into_owned(),
        settings_file_exists: paths.settings_file_path.exists(),
        auto_launch_on_startup,
        values,
        defaults,
        groups: build_schema_groups(model),
    }
}

/// Persists Admin-managed overrides and renders the runtime `.env` from effective values.
pub fn save_app_config(
    app: &AppHandle,
    input: SaveAppConfigInput,
) -> Result<AppConfigState, String> {
    let paths = ensure_desktop_config_paths(app)?;
    let previous = read_settings_document_if_exists(&paths)?;
    let model = load_app_config_manifest()?;
    let overrides = extract_value_overrides(&input.values, &model);

    let now = now_rfc3339();
    let document = AppSettingsDocument {
        version: SETTINGS_VERSION,
        created_at: previous
            .as_ref()
            .map(|document| document.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
        desktop: DesktopSettings {
            auto_launch_on_startup: input.auto_launch_on_startup,
        },
        overrides,
    };

    write_settings_document(&paths, &document)?;
    render_env_file(&paths, &document, &model)?;
    load_app_config_state(app)
}

/// Marks desktop config as default-backed and renders the runtime `.env`.
pub fn use_default_app_config(app: &AppHandle) -> Result<AppConfigState, String> {
    save_app_config(
        app,
        SaveAppConfigInput {
            values: HashMap::new(),
            auto_launch_on_startup: false,
        },
    )
}

/// Loads process env from settings/rendered env. `Ok(None)` means first launch is unconfigured.
pub fn load_or_materialize_process_env(
    app: &AppHandle,
) -> Result<Option<HashMap<String, String>>, String> {
    let paths = ensure_desktop_config_paths(app)?;
    if let Some(document) = read_settings_document_if_exists(&paths)? {
        let model = load_app_config_manifest()?;
        render_env_file(&paths, &document, &model)?;
        return parse_env_file(&paths.env_file_path).map(Some);
    }
    Ok(None)
}

/// Parses a dotenv-style file into raw key/value pairs.
pub fn parse_env_file(path: &Path) -> Result<HashMap<String, String>, String> {
    let content = fs::read_to_string(path).map_err(|error| {
        format!(
            "Failed to read desktop env file {}: {error}",
            path.display()
        )
    })?;
    Ok(parse_env_content(&content).defaults)
}

fn parse_env_content(content: &str) -> ParsedEnvFile {
    let mut defaults = HashMap::<String, String>::new();

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((raw_key, raw_value)) = trimmed.split_once('=') else {
            continue;
        };
        let key = raw_key.trim();
        if key.is_empty() {
            continue;
        }
        let value = strip_env_value_comment(raw_value.trim());
        defaults.insert(key.to_owned(), unquote_env_value(value));
    }

    ParsedEnvFile { defaults }
}

struct ParsedEnvFile {
    defaults: HashMap<String, String>,
}

fn strip_env_value_comment(raw: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    let mut previous_was_whitespace = false;
    for (index, character) in raw.char_indices() {
        match character {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            '#' if !in_single && !in_double && previous_was_whitespace => {
                return raw[..index].trim_end();
            }
            _ => {}
        }
        previous_was_whitespace = character.is_whitespace();
    }
    raw
}

fn unquote_env_value(raw: &str) -> String {
    if let Some(without_prefix) = raw.strip_prefix('"')
        && let Some(value) = without_prefix.strip_suffix('"')
    {
        return value.to_owned();
    }
    if let Some(without_prefix) = raw.strip_prefix('\'')
        && let Some(value) = without_prefix.strip_suffix('\'')
    {
        return value.to_owned();
    }
    raw.to_owned()
}

fn migrate_legacy_overrides(overrides: &HashMap<String, String>) -> HashMap<String, String> {
    let mut migrated = overrides.clone();
    let Some(raw_legacy) = overrides.get(LEGACY_BIDDING_OFFER_EXPIRATION_KEY) else {
        return migrated;
    };
    let Ok(parsed) = raw_legacy.trim().parse::<u64>() else {
        return migrated;
    };
    if parsed == 0 {
        return migrated;
    }

    if !migrated.contains_key(BIDDING_ITEM_OFFER_EXPIRATION_KEY) {
        let clamped_item = parsed.clamp(
            BIDDING_ITEM_OFFER_MIN_EXPIRATION_SECONDS,
            BIDDING_OFFER_MAX_EXPIRATION_SECONDS,
        );
        migrated.insert(
            BIDDING_ITEM_OFFER_EXPIRATION_KEY.to_owned(),
            clamped_item.to_string(),
        );
    }
    if !migrated.contains_key(BIDDING_COLLECTION_TRAIT_OFFER_EXPIRATION_KEY) {
        let clamped_collection_trait = parsed.clamp(
            BIDDING_COLLECTION_TRAIT_OFFER_MIN_EXPIRATION_SECONDS,
            BIDDING_OFFER_MAX_EXPIRATION_SECONDS,
        );
        migrated.insert(
            BIDDING_COLLECTION_TRAIT_OFFER_EXPIRATION_KEY.to_owned(),
            clamped_collection_trait.to_string(),
        );
    }
    migrated
}

fn merge_known_values(
    target: &mut HashMap<String, String>,
    input: &HashMap<String, String>,
    ordered_keys: &[String],
) {
    for key in ordered_keys {
        if let Some(value) = input.get(key) {
            target.insert(key.clone(), value.clone());
        }
    }
}

fn extract_value_overrides(
    input: &HashMap<String, String>,
    model: &AppConfigManifestModel,
) -> HashMap<String, String> {
    let mut overrides = HashMap::<String, String>::new();
    for key in &model.ordered_keys {
        let Some(value) = input.get(key) else {
            continue;
        };
        if model.defaults.get(key) != Some(value) {
            overrides.insert(key.clone(), value.clone());
        }
    }
    overrides
}

fn read_settings_document_if_exists(
    paths: &DesktopConfigPaths,
) -> Result<Option<AppSettingsDocument>, String> {
    if !paths.settings_file_path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&paths.settings_file_path).map_err(|error| {
        format!(
            "Failed to read app settings {}: {error}",
            paths.settings_file_path.display()
        )
    })?;
    let document: AppSettingsDocument = serde_json::from_str(&raw).map_err(|error| {
        format!(
            "Failed to parse app settings {}: {error}",
            paths.settings_file_path.display()
        )
    })?;
    if document.version != SETTINGS_VERSION {
        return Err(format!(
            "Unsupported app settings version {} in {}",
            document.version,
            paths.settings_file_path.display()
        ));
    }
    Ok(Some(document))
}

fn write_settings_document(
    paths: &DesktopConfigPaths,
    document: &AppSettingsDocument,
) -> Result<(), String> {
    let payload = serde_json::to_vec_pretty(document)
        .map_err(|error| format!("Failed to serialize app settings: {error}"))?;
    write_private_file_atomic(&paths.settings_file_path, &payload)
}

fn render_env_file(
    paths: &DesktopConfigPaths,
    document: &AppSettingsDocument,
    model: &AppConfigManifestModel,
) -> Result<(), String> {
    let mut output = String::new();
    output.push_str("# ArtGod desktop runtime env\n");
    output.push_str("# Generated from Admin configuration settings.\n\n");
    output.push_str("# Desktop supervisor\n");
    push_env_line(
        &mut output,
        "DESKTOP_AUTO_START",
        if document.desktop.auto_launch_on_startup {
            "true"
        } else {
            "false"
        },
    );

    let effective_overrides = migrate_legacy_overrides(&document.overrides);

    for group in &model.groups {
        let fields = model
            .settings
            .iter()
            .filter(|setting| setting.group == group.id)
            .collect::<Vec<_>>();
        if fields.is_empty() {
            continue;
        }
        output.push('\n');
        output.push_str("# ");
        output.push_str(&group.label);
        output.push('\n');
        for setting in fields {
            let value = effective_overrides
                .get(&setting.key)
                .or_else(|| model.defaults.get(&setting.key))
                .map(String::as_str)
                .unwrap_or("");
            push_env_line(&mut output, &setting.key, value);
        }
    }

    write_private_file_atomic(&paths.env_file_path, output.as_bytes())
}

fn push_env_line(output: &mut String, key: &str, value: &str) {
    output.push_str(key);
    output.push('=');
    output.push_str(&quote_env_value(value));
    output.push('\n');
}

fn quote_env_value(value: &str) -> String {
    let needs_quotes = value
        .chars()
        .any(|character| character.is_whitespace() || character == '#');
    if !needs_quotes {
        return value.to_owned();
    }
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

fn build_schema_groups(model: &AppConfigManifestModel) -> Vec<AppConfigGroup> {
    let mut groups = model
        .groups
        .iter()
        .map(|group| AppConfigGroup {
            id: group.id.clone(),
            label: group.label.clone(),
            fields: model
                .settings
                .iter()
                .filter(|setting| setting.group == group.id)
                .map(build_schema_field)
                .collect(),
        })
        .collect::<Vec<_>>();
    groups.insert(
        0,
        AppConfigGroup {
            id: "desktop".to_owned(),
            label: "Desktop".to_owned(),
            fields: Vec::new(),
        },
    );
    groups
}

fn build_schema_field(setting: &AppConfigManifestSetting) -> AppConfigField {
    AppConfigField {
        key: setting.key.clone(),
        label: setting.label.clone(),
        input_kind: setting.input.clone(),
        secret: setting.secret,
        options: setting.options.clone(),
        help: setting.help.clone(),
        required_for_launch: setting.required_for_launch,
        validation: setting.validation.clone(),
        view: setting.view.clone(),
    }
}

fn now_rfc3339() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .expect("RFC 3339 formatter should always be valid")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(feature = "desktop-local-observability")]
    fn local_browser_fixture_matches_the_native_selected_schema() {
        let model = load_app_config_manifest().unwrap();
        let source =
            include_str!("../../../frontend/src/lib/e2e/generated-local-desktop-observability.ts");
        let json = source
            .split_once(" = ")
            .unwrap()
            .1
            .trim()
            .strip_suffix(" as const;")
            .unwrap();
        let fixture: serde_json::Value = serde_json::from_str(json).unwrap();
        let selected: serde_json::Value = serde_json::from_str(include_str!(
            "../../../config/desktop-local-observability.json"
        ))
        .unwrap();
        let keys: Vec<&str> = selected["settings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|key| key.as_str().unwrap())
            .collect();
        let groups = build_schema_groups(&model)
            .into_iter()
            .filter_map(|mut group| {
                group
                    .fields
                    .retain(|field| keys.contains(&field.key.as_str()));
                (!group.fields.is_empty()).then_some(group)
            })
            .collect::<Vec<_>>();
        let defaults: HashMap<_, _> = model
            .defaults
            .iter()
            .filter(|(key, _)| keys.contains(&key.as_str()))
            .collect();
        assert_eq!(
            fixture,
            serde_json::json!({ "groups": groups, "defaults": defaults })
        );
    }

    #[test]
    fn observability_overrides_follow_the_compiled_schema_through_save_and_env_rendering() {
        let model = load_app_config_manifest().expect("manifest");
        let enabled = "BACKEND_APM_ENABLED";
        let input = HashMap::from([
            (enabled.to_owned(), "true".to_owned()),
            ("ARTGOD_DB_PATH".to_owned(), "shared-data.sqlite".to_owned()),
            ("BACKEND_METRICS_HOST".to_owned(), "0.0.0.0".to_owned()),
        ]);
        let local = cfg!(feature = "desktop-local-observability");
        let temp = tempfile::tempdir().expect("tempdir");
        let paths = DesktopConfigPaths {
            app_data_dir: temp.path().to_path_buf(),
            logs_dir: temp.path().join("logs"),
            env_file_path: temp.path().join(".env"),
            settings_file_path: temp.path().join("settings.json"),
        };
        let document = AppSettingsDocument {
            version: SETTINGS_VERSION,
            created_at: "2026-01-01T00:00:00Z".to_owned(),
            updated_at: "2026-01-01T00:00:00Z".to_owned(),
            desktop: DesktopSettings {
                auto_launch_on_startup: false,
            },
            overrides: input.clone(),
        };
        // Both binaries may read the same JSON, including unrecognized local overrides.
        write_settings_document(&paths, &document).expect("shared settings");
        let loaded = read_settings_document_if_exists(&paths).unwrap().unwrap();
        let state = build_app_config_state(&paths, Some(&loaded), &model);
        assert_eq!(state.values.contains_key(enabled), local);
        assert_eq!(
            state
                .groups
                .iter()
                .flat_map(|group| &group.fields)
                .any(|field| field.key == enabled),
            local
        );
        assert_eq!(state.values["ARTGOD_DB_PATH"], "shared-data.sqlite");
        render_env_file(&paths, &loaded, &model).expect("render shared settings");
        let env = parse_env_content(&fs::read_to_string(&paths.env_file_path).unwrap());
        assert_eq!(env.defaults.contains_key(enabled), local);
        if local {
            assert_eq!(env.defaults[enabled], "true");
        }
        assert!(!env.defaults.contains_key("BACKEND_METRICS_HOST"));

        // Saving uses the existing recognized-key replacement behavior in both builds.
        let saved = AppSettingsDocument {
            overrides: extract_value_overrides(&input, &model),
            ..loaded
        };
        write_settings_document(&paths, &saved).expect("save selected overrides");
        let reloaded = read_settings_document_if_exists(&paths).unwrap().unwrap();
        assert_eq!(reloaded.overrides.contains_key(enabled), local);
        assert!(!reloaded.overrides.contains_key("BACKEND_METRICS_HOST"));
    }

    #[test]
    fn env_file_parser_strips_inline_comments() {
        let model = parse_env_content("RPC_RATE_LIMIT_REQUESTS_PER_SECOND=50 # requests/sec\nA='x # y'\n");

        assert_eq!(
            model.defaults.get("RPC_RATE_LIMIT_REQUESTS_PER_SECOND"),
            Some(&"50".to_owned())
        );
        assert_eq!(model.defaults.get("A"), Some(&"x # y".to_owned()));
    }

    #[test]
    fn schema_contains_every_admin_managed_manifest_key_once() {
        let model = load_app_config_manifest().expect("load settings manifest");
        let fields = build_schema_groups(&model)
            .into_iter()
            .flat_map(|group| group.fields)
            .collect::<Vec<_>>();

        assert_eq!(fields.len(), model.ordered_keys.len());
        for key in model.ordered_keys {
            assert!(fields.iter().any(|field| field.key == key));
        }
    }

    #[test]
    fn rendered_env_includes_desktop_keys_and_manifest_keys() {
        let model = load_app_config_manifest().expect("load settings manifest");
        let document = AppSettingsDocument {
            version: SETTINGS_VERSION,
            created_at: "2026-01-01T00:00:00Z".to_owned(),
            updated_at: "2026-01-01T00:00:00Z".to_owned(),
            desktop: DesktopSettings {
                auto_launch_on_startup: true,
            },
            overrides: HashMap::new(),
        };
        let temp = tempfile::tempdir().expect("tempdir");
        let paths = DesktopConfigPaths {
            app_data_dir: temp.path().to_path_buf(),
            logs_dir: temp.path().join("logs"),
            env_file_path: temp.path().join(".env"),
            settings_file_path: temp.path().join("settings.json"),
        };

        render_env_file(&paths, &document, &model).expect("render env");
        let rendered = fs::read_to_string(paths.env_file_path).expect("read env");

        assert!(rendered.contains("DESKTOP_AUTO_START=true\n"));
        assert!(rendered.contains("USERLAND_UI_DIST_DIR=frontend/userland\n"));
        assert!(rendered.contains("ARTGOD_DB_PATH=sqlite/main/db\n"));
        assert!(!rendered.contains("PUBLIC_BACKEND_ORIGIN="));
        assert!(!rendered.contains("PUBLIC_APP_DEPLOYMENT_MODE="));
        assert!(rendered.contains("BIDDING_TOKEN_CRITERIA_TRAITS_BY_COLLECTION="));
    }

    #[test]
    fn app_state_does_not_treat_legacy_env_as_configured() {
        let model = load_app_config_manifest().expect("load settings manifest");
        let temp = tempfile::tempdir().expect("tempdir");
        let paths = DesktopConfigPaths {
            app_data_dir: temp.path().to_path_buf(),
            logs_dir: temp.path().join("logs"),
            env_file_path: temp.path().join(".env"),
            settings_file_path: temp.path().join("settings.json"),
        };
        fs::write(&paths.env_file_path, "DESKTOP_AUTO_START=true\n").expect("write env");

        let state = build_app_config_state(&paths, None, &model);

        assert!(!state.configured);
        assert!(!state.auto_launch_on_startup);
        assert!(state.env_file_exists);
        assert!(!state.settings_file_exists);
    }

    #[test]
    fn rendered_env_uses_manifest_default_for_missing_document_value() {
        let model = load_app_config_manifest().expect("load settings manifest");
        let document = AppSettingsDocument {
            version: SETTINGS_VERSION,
            created_at: "2026-01-01T00:00:00Z".to_owned(),
            updated_at: "2026-01-01T00:00:00Z".to_owned(),
            desktop: DesktopSettings {
                auto_launch_on_startup: false,
            },
            overrides: HashMap::from([("ARTGOD_DB_PATH".to_owned(), "custom.sqlite".to_owned())]),
        };
        let temp = tempfile::tempdir().expect("tempdir");
        let paths = DesktopConfigPaths {
            app_data_dir: temp.path().to_path_buf(),
            logs_dir: temp.path().join("logs"),
            env_file_path: temp.path().join(".env"),
            settings_file_path: temp.path().join("settings.json"),
        };

        render_env_file(&paths, &document, &model).expect("render env");
        let rendered = fs::read_to_string(paths.env_file_path).expect("read env");

        assert!(rendered.contains("ARTGOD_DB_PATH=custom.sqlite\n"));
        assert!(rendered.contains("BIDDING_COMMAND_POLL_MS=1000\n"));
    }

    #[test]
    fn value_overrides_exclude_manifest_defaults() {
        let model = load_app_config_manifest().expect("load settings manifest");
        let input = HashMap::from([
            ("ARTGOD_DB_PATH".to_owned(), "custom.sqlite".to_owned()),
            ("BIDDING_COMMAND_POLL_MS".to_owned(), "1000".to_owned()),
        ]);

        let overrides = extract_value_overrides(&input, &model);

        assert_eq!(overrides.len(), 1);
        assert_eq!(
            overrides.get("ARTGOD_DB_PATH"),
            Some(&"custom.sqlite".to_owned())
        );
        assert!(!overrides.contains_key("BIDDING_COMMAND_POLL_MS"));
    }

    #[test]
    fn settings_document_serializes_overrides_not_full_values() {
        let document = AppSettingsDocument {
            version: SETTINGS_VERSION,
            created_at: "2026-01-01T00:00:00Z".to_owned(),
            updated_at: "2026-01-01T00:00:00Z".to_owned(),
            desktop: DesktopSettings {
                auto_launch_on_startup: false,
            },
            overrides: HashMap::new(),
        };

        let serialized = serde_json::to_string(&document).expect("serialize settings document");

        assert!(serialized.contains("\"overrides\""));
        assert!(!serialized.contains("\"values\""));
    }

    #[test]
    fn legacy_offer_expiration_override_migrates_with_scope_clamps_and_respects_explicit_keys() {
        let model = load_app_config_manifest().expect("load settings manifest");
        let temp = tempfile::tempdir().expect("tempdir");
        let paths = DesktopConfigPaths {
            app_data_dir: temp.path().to_path_buf(),
            logs_dir: temp.path().join("logs"),
            env_file_path: temp.path().join(".env"),
            settings_file_path: temp.path().join("settings.json"),
        };

        // Legacy 30-minute setting clamps item offers to 3900s while preserving collection/trait at 1800s.
        let legacy_doc = AppSettingsDocument {
            version: SETTINGS_VERSION,
            created_at: "2026-01-01T00:00:00Z".to_owned(),
            updated_at: "2026-01-01T00:00:00Z".to_owned(),
            desktop: DesktopSettings {
                auto_launch_on_startup: false,
            },
            overrides: HashMap::from([(
                LEGACY_BIDDING_OFFER_EXPIRATION_KEY.to_owned(),
                "1800".to_owned(),
            )]),
        };
        let state = build_app_config_state(&paths, Some(&legacy_doc), &model);
        assert_eq!(
            state.values.get(BIDDING_ITEM_OFFER_EXPIRATION_KEY).map(String::as_str),
            Some("3900")
        );
        assert_eq!(
            state
                .values
                .get(BIDDING_COLLECTION_TRAIT_OFFER_EXPIRATION_KEY)
                .map(String::as_str),
            Some("1800")
        );

        render_env_file(&paths, &legacy_doc, &model).expect("render migrated env");
        let rendered = fs::read_to_string(&paths.env_file_path).expect("read migrated env");
        assert!(rendered.contains("BIDDING_ITEM_OFFER_EXPIRATION_SECONDS=3900\n"));
        assert!(rendered.contains("BIDDING_COLLECTION_TRAIT_OFFER_EXPIRATION_SECONDS=1800\n"));
        assert!(!rendered.contains("BIDDING_OFFER_EXPIRATION_SECONDS="));

        // Explicit new keys always win over legacy fallback.
        let explicit_doc = AppSettingsDocument {
            overrides: HashMap::from([
                (LEGACY_BIDDING_OFFER_EXPIRATION_KEY.to_owned(), "7200".to_owned()),
                (BIDDING_ITEM_OFFER_EXPIRATION_KEY.to_owned(), "10800".to_owned()),
            ]),
            ..legacy_doc
        };
        let explicit_state = build_app_config_state(&paths, Some(&explicit_doc), &model);
        assert_eq!(
            explicit_state
                .values
                .get(BIDDING_ITEM_OFFER_EXPIRATION_KEY)
                .map(String::as_str),
            Some("10800")
        );
        assert_eq!(
            explicit_state
                .values
                .get(BIDDING_COLLECTION_TRAIT_OFFER_EXPIRATION_KEY)
                .map(String::as_str),
            Some("7200")
        );
    }
}
