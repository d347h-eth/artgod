use crate::{IdentityError, Result};
use rand::{RngCore, rngs::OsRng};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::Path,
};
use zeroize::Zeroizing;

pub(crate) fn random_id() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn private_directory(path: &Path) -> Result<()> {
    #[cfg(unix)]
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(path)?;
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(IdentityError::RepairRequired(
            "identity directory is not a real directory",
        ));
    }
    #[cfg(unix)]
    if metadata.permissions().mode() & 0o077 != 0 {
        return Err(IdentityError::RepairRequired(
            "identity directory must be private to its owner",
        ));
    }
    Ok(())
}

pub(crate) struct DirectoryLock {
    file: File,
}

impl Drop for DirectoryLock {
    fn drop(&mut self) {
        // Closing this descriptor alone can leave flock held by a concurrent
        // fork until the child execs. The critical section ends here, so release
        // the shared open-file-description lock before closing our descriptor.
        let _ = self.file.unlock();
    }
}

pub(crate) fn lock_directory(path: &Path) -> Result<DirectoryLock> {
    lock_named(path, "identity.lock")
}

pub(crate) fn lock_named(path: &Path, name: &str) -> Result<DirectoryLock> {
    let lock_path = path.join(name);
    reject_symlink(&lock_path)?;
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(lock_path)?;
    file.try_lock().map_err(|_| IdentityError::IdentityBusy)?;
    Ok(DirectoryLock { file })
}

pub(crate) fn reject_symlink(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(IdentityError::RepairRequired(
            "identity file is a symbolic link",
        )),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub(crate) fn read_private(path: &Path) -> Result<Zeroizing<Vec<u8>>> {
    reject_symlink(path)?;
    let metadata = fs::metadata(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(IdentityError::RepairRequired(
                "identity file must be private to its owner",
            ));
        }
    }
    if !metadata.is_file() || metadata.len() > 64 * 1024 {
        return Err(IdentityError::RepairRequired(
            "identity file has an invalid size or type",
        ));
    }
    let mut result = Zeroizing::new(Vec::new());
    File::open(path)?
        .take(64 * 1024 + 1)
        .read_to_end(&mut result)?;
    if result.len() > 64 * 1024 {
        return Err(IdentityError::RepairRequired("identity file is too large"));
    }
    Ok(result)
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    reject_symlink(path)?;
    let parent = path
        .parent()
        .ok_or(IdentityError::InvalidInput("file needs a parent directory"))?;
    let temporary = parent.join(format!(".identity-{}.tmp", random_id()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(&temporary, path)?;
    File::open(parent)?.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_does_not_wait_for_inherited_file_description() {
        let base =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tmp/runtime-identity/lock-tests");
        fs::create_dir_all(&base).unwrap();
        let directory = tempfile::Builder::new()
            .prefix("lock-")
            .tempdir_in(base)
            .unwrap()
            .keep();
        let lock = lock_directory(&directory).unwrap();
        // dup and fork retain the same open-file description. A concurrent
        // child can retain it briefly before exec even with close-on-exec set.
        let inherited = lock.file.try_clone().unwrap();
        assert!(lock_directory(&directory).is_err());
        drop(lock);
        let next = lock_directory(&directory);
        drop(inherited);
        assert!(
            next.is_ok(),
            "leaving the critical section must release its lock"
        );
    }
}
