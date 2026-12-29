//! NATS credentials and subject permissions for one owned native epoch.
use super::config::DesktopRuntimeConfig;
use crate::private_file::write_private_file_atomic;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Child,
};

const CREDENTIAL_PREFIX: &str = "runtime-";

/// Only an exclusively created directory can be retired by a running guard.
pub(super) struct NatsConfig {
    directory: PathBuf,
}

fn security_directory(store: &Path) -> Result<PathBuf, String> {
    super::app_config::security_directory(store.parent().ok_or("Invalid NATS store directory")?)
}

/// The supervisor holds the store lease and preparation has confirmed that
/// no broker is listening. Only the generated epoch namespace belongs to us.
pub(super) fn remove_stale_credentials(store: &Path, active: &str) -> Result<(), String> {
    let parent = security_directory(store)?;
    let sweep = || -> std::io::Result<()> {
        for entry in fs::read_dir(parent)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(epoch) = name
                .to_str()
                .and_then(|s| s.strip_prefix(CREDENTIAL_PREFIX))
            else {
                continue;
            };
            if epoch != active
                && artgod_runtime_authority::NativeRuntime::is_epoch(epoch)
                && entry.file_type()?.is_dir()
            {
                fs::remove_dir_all(entry.path())?;
            }
        }
        Ok(())
    };
    sweep().map_err(|error| format!("Cannot retire stale NATS credentials: {error}"))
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
    let parent = security_directory(&config.nats_store_dir)?;
    let directory = parent.join(format!("{CREDENTIAL_PREFIX}{}", security.epoch()));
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::nats_store::acquire_runtime_store_lock;

    #[test]
    fn leased_sweep_preserves_active_epoch_browser_and_unrelated_paths() {
        let root = tempfile::tempdir().unwrap();
        let store = root.path().join("nats");
        fs::create_dir(&store).unwrap();
        let _lease = acquire_runtime_store_lock(&store).unwrap();
        let security = root.path().join("security");
        let active = "a".repeat(32);
        let stale = security.join(format!("runtime-{}", "b".repeat(32)));
        fs::create_dir_all(&stale).unwrap();
        fs::write(stale.join("nats.key"), "orphan").unwrap();
        fs::write(stale.join(".nats.conf.tmp-failed"), "interrupted").unwrap();
        let keep = [
            format!("runtime-{active}"),
            "userland".into(),
            "runtime-old".into(),
            format!("runtime-{}", "x".repeat(32)),
        ];
        for name in &keep {
            fs::create_dir(security.join(name)).unwrap();
            fs::write(security.join(name).join("nats.key"), "keep").unwrap();
        }
        let file = security.join(format!("runtime-{}", "c".repeat(32)));
        fs::write(&file, "keep").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(&store, security.join(format!("runtime-{}", "d".repeat(32)))).unwrap();
            symlink(&store, stale.join("redirect")).unwrap();
        }
        remove_stale_credentials(&store, &active).unwrap();
        assert!(!stale.exists());
        for name in &keep {
            assert_eq!(
                fs::read(security.join(name).join("nats.key")).unwrap(),
                b"keep"
            );
        }
        assert!(store.exists() && file.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&security).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert!(
                security
                    .join(format!("runtime-{}", "d".repeat(32)))
                    .is_symlink()
            );
        }
        remove_stale_credentials(&store, &active).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn leased_sweep_does_not_follow_a_redirected_security_directory() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let unrelated = outside.path().join(format!("runtime-{}", "e".repeat(32)));
        fs::create_dir(&unrelated).unwrap();
        symlink(outside.path(), root.path().join("security")).unwrap();
        assert!(remove_stale_credentials(&root.path().join("nats"), &"a".repeat(32)).is_err());
        assert!(unrelated.exists());
    }
}
