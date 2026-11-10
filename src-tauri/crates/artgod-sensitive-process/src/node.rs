use std::ffi::{OsStr, OsString};

/// Native-owned Node children must not open an inspector in response to SIGUSR1.
pub const NODE_DISABLE_SIGNAL_INSPECTOR_ARG: &str = "--disable-sigusr1";

/// Keep protected Node options before the script; later arguments belong to the
/// application. Native paths remain OsString values until a caller needs text.
pub fn protected_node_arguments(artifact: impl AsRef<OsStr>) -> [OsString; 2] {
    [
        OsString::from(NODE_DISABLE_SIGNAL_INSPECTOR_ARG),
        artifact.as_ref().to_owned(),
    ]
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::ffi::OsStringExt;

    #[test]
    fn protected_node_arguments_preserve_non_unicode_artifact_paths() {
        let artifact = OsString::from_vec(b"service-\xff.mjs".to_vec());
        let args = protected_node_arguments(&artifact);
        assert_eq!(args[0], OsStr::new(NODE_DISABLE_SIGNAL_INSPECTOR_ARG));
        assert_eq!(args[1], artifact);
    }
}
