//! NATS credentials and subject permissions for one owned native epoch.
use super::config::DesktopRuntimeConfig;
use crate::private_file::write_private_file_atomic;
use std::{fs, path::PathBuf};

pub(crate) fn write_config(config: &DesktopRuntimeConfig) -> Result<PathBuf, String> {
    let security = config
        .runtime_security
        .as_ref()
        .ok_or("Native NATS identity is missing")?;
    let directory = config
        .nats_store_dir
        .parent()
        .ok_or("Invalid NATS store directory")?
        .join("security")
        .join(format!("runtime-{}", security.epoch()));
    fs::create_dir_all(&directory).map_err(|_| "Failed to create runtime security directory")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))
            .map_err(|_| "Failed to restrict runtime security directory")?;
    }
    let certificate = directory.join("nats.crt");
    let key = directory.join("nats.key");
    let ca = directory.join("runtime-ca.crt");
    write_private_file_atomic(
        &certificate,
        security.nats_server().certificate_pem.as_bytes(),
    )?;
    write_private_file_atomic(&key, security.nats_server().private_key_pem.as_bytes())?;
    write_private_file_atomic(&ca, security.ca_certificate_pem().as_bytes())?;
    let prefix = config
        .process_env
        .get(super::env_keys::NATS_STREAM_PREFIX_ENV_KEY)
        .ok_or("NATS stream prefix is required")?;
    let contents = artgod_runtime_authority::nats_configuration(
        security,
        &certificate,
        &key,
        &ca,
        &config.nats_store_dir,
        prefix,
        config.chain_id,
    )?;
    let path = directory.join("nats.conf");
    write_private_file_atomic(
        &path,
        &serde_json::to_vec_pretty(&contents).map_err(|_| "NATS config serialization failed")?,
    )?;
    Ok(path)
}
