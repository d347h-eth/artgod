//! Linux trust fixtures exercise either the system tool or the one in an
//! extracted AppImage. Production never accepts a certutil path from env.
use std::path::PathBuf;

pub fn test_certutil() -> PathBuf {
    #[cfg(target_os = "linux")]
    if let Some(usr) = std::env::var_os("ARTGOD_TEST_APPIMAGE_USR") {
        let executable = PathBuf::from(usr).join("bin/artgod-desktop");
        assert!(executable.is_file(), "AppImage executable missing");
        return artgod_runtime_identity::trust::bundled_certutil(&executable)
            .unwrap()
            .expect("AppImage certutil missing");
    }
    PathBuf::from("/usr/bin/certutil")
}

pub fn test_certutil_command() -> std::process::Command {
    let tool = test_certutil();
    let mut command = std::process::Command::new(&tool);
    if let Some(dir) = tool
        .parent()
        .filter(|path| path.ends_with(artgod_runtime_identity::trust::APPIMAGE_NSS_DIRECTORY))
    {
        command.env("LD_LIBRARY_PATH", dir);
    }
    command
}
