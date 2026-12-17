use std::env;
use std::path::{Path, PathBuf};

#[path = "src/runtime/resource_contract.rs"]
mod resource_contract;
#[path = "build/runtime_integrity.rs"]
mod runtime_integrity;
#[path = "build/tauri_runtime_output.rs"]
mod tauri_runtime_output;

const CARGO_OUTPUT_DIR_ENV_KEY: &str = "OUT_DIR";
const CARGO_MANIFEST_DIR_ENV_KEY: &str = "CARGO_MANIFEST_DIR";
const CARGO_TARGET_OS_ENV_KEY: &str = "CARGO_CFG_TARGET_OS";
const LINUX_TARGET_OS: &str = "linux";

fn main() {
    #[cfg(feature = "desktop-local-observability")]
    resource_contract::local::validate_build_inputs().expect("invalid local desktop build inputs");
    let cargo_output_dir =
        PathBuf::from(env::var(CARGO_OUTPUT_DIR_ENV_KEY).expect("Cargo OUT_DIR is unavailable"));
    generate_runtime_roles(&cargo_output_dir);
    let profile_output_dir = tauri_runtime_output::profile_output_dir(&cargo_output_dir)
        .expect("Cargo profile output directory is unavailable");

    // Embed the exact trusted source set before Tauri copies runtime resources.
    runtime_integrity::generate_wallet_recipient_integrity_manifest(
        &cargo_output_dir,
        profile_output_dir,
    )
    .expect("failed to generate wallet recipient runtime integrity manifest");

    // Remove only Tauri's prior runtime copy so obsolete chunks cannot survive rebuilds.
    tauri_runtime_output::reconcile_tauri_runtime_output(
        &cargo_output_dir,
        Path::new(resource_contract::BUNDLED_RUNTIME_RELATIVE_PATH),
    )
    .expect("failed to reconcile copied Tauri runtime output");

    tauri_build::build();

    if env::var(CARGO_TARGET_OS_ENV_KEY).as_deref() == Ok(LINUX_TARGET_OS) {
        let manifest_dir = PathBuf::from(
            env::var(CARGO_MANIFEST_DIR_ENV_KEY).expect("Cargo manifest directory is unavailable"),
        );
        let staged_runtime_dir =
            manifest_dir.join(resource_contract::BUNDLED_RUNTIME_RELATIVE_PATH);

        // Linux bundles relocate the runtime, so preserve the adjacent no-bundle layout explicitly.
        tauri_runtime_output::copy_staged_runtime_to_tauri_output(
            &cargo_output_dir,
            &staged_runtime_dir,
            Path::new(resource_contract::BUNDLED_RUNTIME_RELATIVE_PATH),
        )
        .expect("failed to copy staged runtime beside the Linux executable");
    }
}

/// Const users (process specifications and recovery tasks) consume the same
/// semantic role owner as Node and the native authority, with no second registry.
fn generate_runtime_roles(output: &Path) {
    let contract_path = Path::new("../shared/security/runtime-contract.json");
    println!("cargo:rerun-if-changed={}", contract_path.display());
    let contract: serde_json::Value = serde_json::from_slice(
        &std::fs::read(contract_path).expect("runtime contract is readable"),
    )
    .expect("runtime contract is JSON");
    let mut generated = String::new();
    for (name, value) in contract["roles"].as_object().expect("runtime roles exist") {
        assert!(
            name.bytes().all(|byte| byte.is_ascii_alphanumeric()),
            "invalid role key"
        );
        let mut constant = String::new();
        for (index, character) in name.chars().enumerate() {
            if index > 0 && character.is_ascii_uppercase() {
                constant.push('_');
            }
            constant.push(character.to_ascii_uppercase());
        }
        let value = value.as_str().expect("runtime role is a string");
        generated.push_str(&format!("pub const {constant}: &str = {value:?};\n"));
    }
    std::fs::write(output.join("runtime_roles.rs"), generated).expect("runtime roles generated");
}
