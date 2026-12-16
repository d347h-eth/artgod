//! NATS credentials and subject permissions for one owned native epoch.
use super::config::DesktopRuntimeConfig;
use crate::private_file::write_private_file_atomic;
use std::{fs, path::PathBuf, process::Child};

/// Only an exclusively created directory can be retired. Neither the guard's
/// command line nor a previous launch can supply a cleanup path.
pub(super) struct NatsConfig {
    directory: PathBuf,
}

impl NatsConfig {
    pub(super) fn path(&self) -> PathBuf {
        self.directory.join("nats.conf")
    }

    fn remove(&self) -> Result<(), String> {
        // Include any temporary files left by interrupted atomic writes.
        fs::remove_dir_all(&self.directory)
            .map_err(|error| format!("Could not remove this launch's NATS credentials: {error}"))
    }

    pub(super) fn startup_failed(self, error: String) -> String {
        match self.remove() {
            Ok(()) => error,
            Err(cleanup) => format!("{error}. {cleanup}"),
        }
    }

    pub(super) fn retire(&self, guard: &mut Child) -> Result<(), String> {
        if !matches!(guard.try_wait(), Ok(Some(_))) {
            return Err("Kept NATS credentials because guard exit was not confirmed".to_owned());
        }
        self.remove()
    }
}

pub(super) fn write_config(config: &DesktopRuntimeConfig) -> Result<NatsConfig, String> {
    let security = config
        .runtime_security
        .as_ref()
        .ok_or("Native NATS identity is missing")?;
    let parent = config
        .nats_store_dir
        .parent()
        .ok_or("Invalid NATS store directory")?
        .join("security");
    fs::create_dir_all(&parent).map_err(|_| "Failed to create runtime security directory")?;
    let directory = parent.join(format!("runtime-{}", security.epoch()));
    let mut builder = fs::DirBuilder::new();
    builder.recursive(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(&directory)
        .map_err(|error| format!("Cannot create NATS credential directory: {error}"))?;
    let files = NatsConfig { directory };
    match write_files(config, security, &files) {
        Ok(()) => Ok(files),
        Err(error) => Err(files.startup_failed(error)),
    }
}

fn write_files(
    config: &DesktopRuntimeConfig,
    security: &artgod_runtime_authority::NativeRuntime,
    files: &NatsConfig,
) -> Result<(), String> {
    let certificate = files.directory.join("nats.crt");
    let key = files.directory.join("nats.key");
    let ca = files.directory.join("runtime-ca.crt");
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
    write_private_file_atomic(
        &files.path(),
        &serde_json::to_vec_pretty(&contents).map_err(|_| "NATS config serialization failed")?,
    )
}
