//! Portable parent lifetime for SQLite work that can block Node's event loop.
use std::{ffi::OsStr, io::Read, process::Command};

pub(crate) const SQLITE_GUARD_ARG: &str = "--run-parent-bound-sqlite";

/// Entered before Tauri initialization. The inherited pipe carries the same
/// bounded bootstrap frame as every Node child, followed by a liveness lease.
pub fn run_sqlite_guard_child() -> Option<Result<(), String>> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new(SQLITE_GUARD_ARG)) {
        return None;
    }
    Some((|| {
        artgod_sensitive_process::harden_current_process()
            .map_err(|_| "Failed to harden SQLite guard")?;
        let node = args.next().ok_or("Missing managed Node executable")?;
        let artifact = args.next().ok_or("Missing SQLite maintenance artifact")?;
        let compact = args.next();
        if args.next().is_some()
            || compact
                .as_deref()
                .is_some_and(|arg| arg != OsStr::new(super::supervisor::SQLITE_COMPACTION_ARG))
        {
            return Err("Unexpected SQLite maintenance argument".to_owned());
        }
        let mut input = std::io::stdin().lock();
        let mut length = [0u8; 4];
        input
            .read_exact(&mut length)
            .map_err(|_| "Missing native bootstrap frame")?;
        let size = u32::from_be_bytes(length) as usize;
        let maximum = artgod_runtime_authority::contract()["bootstrap"]["maxFrameBytes"]
            .as_u64()
            .ok_or("Missing bootstrap size limit")? as usize;
        if size == 0 || size > maximum {
            return Err("Invalid native bootstrap frame size".to_owned());
        }
        let mut frame = zeroize::Zeroizing::new(vec![0u8; size + 4]);
        frame[..4].copy_from_slice(&length);
        input
            .read_exact(&mut frame[4..])
            .map_err(|_| "Incomplete native bootstrap frame")?;
        drop(input);
        let mut command = build_sqlite_maintenance_command(&node, &artifact, compact.as_deref());
        let status =
            artgod_sensitive_process::run_parent_bound_child_with_input(&mut command, frame)
                .map_err(|error| format!("Managed SQLite maintenance failed: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("Managed SQLite maintenance exited: {status}"))
        }
    })())
}

fn build_sqlite_maintenance_command(
    node: &OsStr,
    artifact: &OsStr,
    compact: Option<&OsStr>,
) -> Command {
    let mut command = Command::new(node);
    command.args(artgod_sensitive_process::protected_node_arguments(artifact));
    if let Some(compact) = compact {
        command.arg(compact);
    }
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    use artgod_sensitive_process::NODE_DISABLE_SIGNAL_INSPECTOR_ARG;

    #[test]
    fn maintenance_and_compaction_protect_the_inner_node_before_artifact_arguments() {
        let node = OsStr::new("node");
        let artifact = OsStr::new("sqlite-market-data-maintenance.mjs");
        for compact in [
            None,
            Some(OsStr::new(super::super::supervisor::SQLITE_COMPACTION_ARG)),
        ] {
            let command = build_sqlite_maintenance_command(node, artifact, compact);
            assert_eq!(command.get_program(), node);
            let mut expected = vec![OsStr::new(NODE_DISABLE_SIGNAL_INSPECTOR_ARG), artifact];
            if let Some(compact) = compact {
                expected.push(compact);
            }
            assert_eq!(command.get_args().collect::<Vec<_>>(), expected);
        }
    }
}
