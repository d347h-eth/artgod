use std::ffi::OsStr;
use std::process::Command;

pub(crate) const NATS_GUARD_ARG: &str = "--run-parent-bound-nats";

/// Native child mode is selected before initializing Tauri or opening a WebView.
pub fn run_nats_guard_child() -> Option<Result<(), String>> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new(NATS_GUARD_ARG)) {
        return None;
    }
    Some((|| {
        let binary = args.next().ok_or("Missing managed NATS executable")?;
        let config = args.next().ok_or("Missing managed NATS configuration")?;
        if args.next().is_some() {
            return Err("Unexpected managed NATS argument".to_owned());
        }
        artgod_sensitive_process::read_parent_bound_child_start_marker(
            &mut std::io::stdin().lock(),
        )
        .map_err(|error| format!("Managed NATS start was not admitted: {error}"))?;
        let status = artgod_sensitive_process::run_parent_bound_child(
            Command::new(binary).arg("--config").arg(config),
        )
        .map_err(|error| format!("Managed NATS failed: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("Managed NATS exited: {status}"))
        }
    })())
}
