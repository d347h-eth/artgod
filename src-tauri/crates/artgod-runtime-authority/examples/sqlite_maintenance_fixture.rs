//! Disposable SQLite admission/containment fixture for the maintained runtime harness.
//! Child bootstrap credentials go directly to private stdin, never stdout or disk.
use artgod_runtime_authority::{NativeRuntime, contract};
use artgod_runtime_identity::BrowserIdentity;
use artgod_sensitive_process::{harden_current_process, run_parent_bound_child_with_input};
use std::{
    fs,
    path::Path,
    process::{Command, ExitCode},
};
use zeroize::Zeroizing;

fn run() -> Result<i32, Box<dyn std::error::Error>> {
    harden_current_process()?;
    let mut args = std::env::args_os().skip(1);
    let directory = args.next().ok_or("fresh fixture directory required")?;
    let directory = Path::new(&directory);
    let node = args.next().ok_or("existing Node executable required")?;
    let artifact = args.next().ok_or("installed SQLite artifact required")?;
    let flags: Vec<_> = args.collect();
    let parent = directory
        .parent()
        .ok_or("fixture parent required")?
        .canonicalize()?;
    let allowed = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../tmp/sqlite-storage-qa")
        .canonicalize()?;
    if !parent.starts_with(&allowed) || parent == allowed {
        return Err("fixture must be inside a disposable worktree SQLite run".into());
    }
    let database = std::env::var_os("ARTGOD_DB_PATH").ok_or("fixture database required")?;
    if Path::new(&database)
        .parent()
        .ok_or("database parent required")?
        .canonicalize()?
        != parent
    {
        return Err("database must belong to the same disposable fixture".into());
    }
    fs::create_dir(directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))?;
    }
    let browser = BrowserIdentity::load_or_create(&directory.join("browser-identity"))?;
    // Dynamic HTTPS endpoints only; SQLite never connects to the unused broker
    // endpoint. No broker, worker, wallet or browser trust enrollment is started.
    let runtime = NativeRuntime::start(&browser, 0, 0)?;
    let recovery: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../shared/market-data/recovery-runtime.json"
    ))?;
    let compact = recovery["cliArguments"]["compactOnly"]
        .as_str()
        .ok_or("missing compaction flag")?;
    let role_key = if flags.iter().any(|arg| arg == compact) {
        "sqliteCompaction"
    } else {
        "sqliteMaintenance"
    };
    let role = contract()["roles"][role_key]
        .as_str()
        .ok_or("missing SQLite role")?;
    let payload = Zeroizing::new(serde_json::to_vec(&runtime.bootstrap(role)?)?);
    let maximum = contract()["bootstrap"]["maxFrameBytes"]
        .as_u64()
        .ok_or("missing frame bound")? as usize;
    if payload.is_empty() || payload.len() > maximum {
        return Err("SQLite bootstrap exceeds native frame bound".into());
    }
    let mut frame = Zeroizing::new(Vec::with_capacity(payload.len() + 4));
    frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    frame.extend_from_slice(&payload);
    let mut command = Command::new(node);
    command
        .args(artgod_sensitive_process::protected_node_arguments(artifact))
        .args(flags)
        .env_clear()
        .current_dir(&parent);
    for key in [
        "ARTGOD_WORKSPACE_ROOT",
        "ARTGOD_ENV_FILE",
        "ARTGOD_DB_PATH",
        "TMPDIR",
        "SQLITE_TMPDIR",
    ] {
        command.env(
            key,
            std::env::var_os(key).ok_or("required fixture configuration missing")?,
        );
    }
    if let Some(options) = std::env::var_os("NODE_OPTIONS") {
        // The JS harness supplies only its explicit project PnP preload in
        // compiled-artifact mode. Bundled-resource runs have no Node overrides.
        command.env("NODE_OPTIONS", options);
    }
    command.env(
        contract()["env"]["runtimeMode"]
            .as_str()
            .ok_or("missing mode key")?,
        contract()["modes"]["installed"]
            .as_str()
            .ok_or("missing installed mode")?,
    );
    let result = run_parent_bound_child_with_input(&mut command, frame);
    runtime.stop();
    Ok(result?.code().unwrap_or(1))
}

fn main() -> ExitCode {
    match run() {
        Ok(code) => ExitCode::from(u8::try_from(code).unwrap_or(1)),
        Err(error) => {
            eprintln!("SQLite admission fixture failed: {error}");
            ExitCode::FAILURE
        }
    }
}
