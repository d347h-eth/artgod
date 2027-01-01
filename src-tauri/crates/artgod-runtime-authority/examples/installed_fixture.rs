//! Maintained synthetic installed-runtime driver. See examples/installed_fixture.md.
//! Stdout is a PRIVATE parent RPC pipe for native admission and test bidder credentials.
use artgod_runtime_authority::{
    AdmissionInput, AuthorityPolicy, NativeRuntime, contract, nats_configuration,
};
use artgod_runtime_identity::{BrowserIdentity, RuntimeIdentity};
use artgod_sensitive_process::{ChildProcessContainment, prepare_process_containment};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, Read, Write},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const GUARD: &str = "--fixture-nats-guard";
const COMMAND_BYTES: u64 = 32 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    directory: PathBuf,
    node_binary: PathBuf,
    backend_artifact: PathBuf,
    maintenance_artifact: PathBuf,
    nats_binary: PathBuf,
    environment: HashMap<String, String>,
    chain_id: u64,
    stream_prefix: String,
    #[serde(default)]
    orderbook_workers: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "command",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Status,
    BiddingBootstrap,
    Admit {
        challenge: String,
        scopes: Vec<String>,
    },
    Revoke {
        session_id: String,
    },
    RevokeAll,
    Restart {
        absolute_seconds: Option<u64>,
        idle_seconds: Option<u64>,
    },
    Stop,
}

struct ManagedChild {
    child: Child,
    lease: Option<ChildStdin>,
    _containment: ChildProcessContainment,
}
impl Drop for ManagedChild {
    fn drop(&mut self) {
        self.lease.take();
        let deadline = Instant::now() + Duration::from_secs(7);
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(25)),
                _ => {
                    let _ = self.child.kill();
                    let _ = self.child.wait();
                    return;
                }
            }
        }
    }
}

struct Fixture {
    runtime: NativeRuntime,
    children: Vec<(String, ManagedChild)>,
    epoch_directory: PathBuf,
    parent_alive: Arc<AtomicBool>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.runtime.close_admission();
        // Optional workers stop before the backend, then the broker.
        while self.children.pop().is_some() {}
        self.runtime.stop();
    }
}
impl Fixture {
    fn start(
        config: &Config,
        browser: &BrowserIdentity,
        public_port: u16,
        nats_port: u16,
        parent_alive: Arc<AtomicBool>,
        policy: AuthorityPolicy,
    ) -> Result<Self, String> {
        let runtime = NativeRuntime::start_with_policy(
            browser,
            public_port,
            nats_port,
            RuntimeIdentity::DEFAULT_LIFETIME_DAYS,
            policy,
        )?;
        let epoch_directory = config.directory.join(runtime.epoch());
        private_directory(&epoch_directory)?;
        let mut fixture = Self {
            runtime,
            children: Vec::new(),
            epoch_directory,
            parent_alive,
        };
        let certificate = fixture.epoch_directory.join("nats.crt");
        let key = fixture.epoch_directory.join("nats.key");
        let ca = fixture.epoch_directory.join("runtime-ca.crt");
        private_file(
            &certificate,
            fixture.runtime.nats_server().certificate_pem.as_bytes(),
        )?;
        private_file(
            &key,
            fixture.runtime.nats_server().private_key_pem.as_bytes(),
        )?;
        private_file(&ca, fixture.runtime.ca_certificate_pem().as_bytes())?;
        let broker_config = nats_configuration(
            &fixture.runtime,
            &certificate,
            &key,
            &ca,
            &config.directory.join("nats-store"),
            &config.stream_prefix,
            config.chain_id,
        )?;
        let config_path = fixture.epoch_directory.join("nats.conf");
        private_file(
            &config_path,
            &serde_json::to_vec(&broker_config)
                .map_err(|_| "Broker config serialization failed")?,
        )?;
        let mut guard =
            Command::new(std::env::current_exe().map_err(|_| "Fixture executable unavailable")?);
        guard
            .arg(GUARD)
            .arg(&config.nats_binary)
            .arg(config_path)
            .arg(fixture.epoch_directory.join("nats.pid"));
        let broker = spawn(
            config,
            &fixture.epoch_directory,
            "nats",
            guard,
            None,
            &fixture.runtime.endpoints().nats.url,
        )?;
        fixture.children.push(("nats".to_owned(), broker));
        fixture.wait_until("broker", || fixture.runtime.probe_nats())?;

        let role = contract()["roles"]["maintenance"]
            .as_str()
            .ok_or("Maintenance role missing")?;
        let mut maintenance = fixture.node(config, role, &config.maintenance_artifact)?;
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            if !fixture.parent_alive.load(Ordering::SeqCst) {
                return Err("Fixture parent disconnected during startup".to_owned());
            }
            match maintenance
                .child
                .try_wait()
                .map_err(|_| "Maintenance status unavailable")?
            {
                Some(status) if status.success() => break,
                Some(_) => {
                    return Err(
                        "Installed stream maintenance failed; inspect isolated logs".to_owned()
                    );
                }
                None if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
                None => return Err("Installed stream maintenance timed out".to_owned()),
            }
        }
        drop(maintenance);
        let role = contract()["roles"]["backend"]
            .as_str()
            .ok_or("Backend role missing")?;
        let backend = fixture.node(config, role, &config.backend_artifact)?;
        fixture.children.push((role.to_owned(), backend));
        fixture.wait_until("backend", || fixture.runtime.probe_backend())?;
        // The manual packaged orderbook probe uses the same private bootstrap
        // and parent lifetime as the backend. Never accept arbitrary roles.
        if config.orderbook_workers {
            let indexer = config
                .maintenance_artifact
                .parent()
                .ok_or("Indexer artifact directory missing")?;
            for key in [
                "indexerOpenSeaReconcile",
                "indexerOpenSeaReconcileScheduler",
                "indexerOffchainIngest",
                "indexerDomain",
                "indexerDeadLetter",
            ] {
                let role = contract()["roles"][key]
                    .as_str()
                    .ok_or("Orderbook role missing")?;
                let name = role
                    .strip_prefix("indexer-")
                    .ok_or("Invalid indexer role")?;
                let worker = fixture.node(config, role, &indexer.join(format!("{name}.mjs")))?;
                fixture.children.push((role.to_owned(), worker));
            }
        }
        Ok(fixture)
    }
    fn node(&self, config: &Config, role: &str, artifact: &Path) -> Result<ManagedChild, String> {
        let mut command = Command::new(&config.node_binary);
        command.args(artgod_sensitive_process::protected_node_arguments(artifact));
        let bootstrap = self.runtime.bootstrap(role)?;
        let payload = Zeroizing::new(
            serde_json::to_vec(&bootstrap).map_err(|_| "Bootstrap serialization failed")?,
        );
        let limit = contract()["bootstrap"]["maxFrameBytes"]
            .as_u64()
            .ok_or("Bootstrap bound missing")? as usize;
        if payload.len() > limit {
            return Err("Bootstrap exceeds frame limit".to_owned());
        }
        let mut frame = Zeroizing::new(Vec::with_capacity(payload.len() + 4));
        frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        frame.extend_from_slice(&payload);
        spawn(
            config,
            &self.epoch_directory,
            role,
            command,
            Some(frame),
            &self.runtime.endpoints().nats.url,
        )
    }
    fn wait_until(
        &self,
        label: &str,
        mut ready: impl FnMut() -> Result<bool, String>,
    ) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            if !self.parent_alive.load(Ordering::SeqCst) {
                return Err("Fixture parent disconnected during startup".to_owned());
            }
            if ready().unwrap_or(false) {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(format!(
                    "Installed {label} readiness timed out; inspect isolated logs"
                ));
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
    fn status(&self, browser: &BrowserIdentity) -> Value {
        let mut authority = self.runtime.authority.lock().expect("fixture authority");
        let broker_pid: u32 = fs::read_to_string(self.epoch_directory.join("nats.pid"))
            .expect("broker PID published")
            .parse()
            .expect("broker PID");
        json!({"origin":self.runtime.origin(),"installationId":browser.installation_id(),"epoch":self.runtime.epoch(),"brokerPid":broker_pid,
            "rootCertificate":self.epoch_directory.parent().unwrap().join("browser-root.pem"),
            "rootFingerprint":browser.root_fingerprint(),"sessions":authority.sessions(),
            "children":self.children.iter().map(|(role, child)|json!({"role":role,"pid":child.child.id()})).collect::<Vec<_>>()})
    }
}

fn spawn(
    config: &Config,
    directory: &Path,
    name: &str,
    mut command: Command,
    frame: Option<Zeroizing<Vec<u8>>>,
    nats_url: &str,
) -> Result<ManagedChild, String> {
    let out = private_open(&directory.join(format!("{name}.stdout.log")))?;
    let err = private_open(&directory.join(format!("{name}.stderr.log")))?;
    command
        .env_clear()
        .envs(&config.environment)
        .env(
            contract()["env"]["natsUrl"]
                .as_str()
                .ok_or("NATS URL key missing")?,
            nats_url,
        )
        .env(
            contract()["env"]["runtimeMode"]
                .as_str()
                .ok_or("Runtime mode missing")?,
            contract()["modes"]["installed"]
                .as_str()
                .ok_or("Installed mode missing")?,
        )
        .current_dir(&config.directory)
        .stdin(Stdio::piped())
        .stdout(out)
        .stderr(err);
    let prepared = prepare_process_containment(&mut command)
        .map_err(|_| "Child containment preparation failed")?;
    let mut child = command
        .spawn()
        .map_err(|_| format!("Failed to spawn isolated {name}"))?;
    let containment = match prepared.attach(&mut child) {
        Ok(value) => value,
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Child containment attachment failed".to_owned());
        }
    };
    let lease = child.stdin.take();
    let mut child = ManagedChild {
        child,
        lease,
        _containment: containment,
    };
    if let Some(frame) = frame {
        let mut input = child
            .lease
            .take()
            .ok_or("Child private input unavailable")?;
        let (send, receive) = mpsc::channel();
        let writer = thread::spawn(move || {
            let result = input.write_all(&frame).and_then(|_| input.flush());
            let _ = send.send(result.map(|_| input));
        });
        match receive.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(input)) => child.lease = Some(input),
            _ => {
                let _ = child.child.kill();
                let _ = child.child.wait();
                let _ = writer.join();
                return Err("Child bootstrap intake failed".to_owned());
            }
        }
        writer.join().map_err(|_| "Bootstrap writer failed")?;
    }
    Ok(child)
}
fn private_directory(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|_| "Fixture directory creation failed")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|_| "Fixture directory restriction failed")?;
    }
    Ok(())
}
fn private_open(path: &Path) -> Result<fs::File, String> {
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(path)
        .map_err(|_| "Fresh private fixture file creation failed".to_owned())
}
fn private_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    private_open(path)?
        .write_all(bytes)
        .map_err(|_| "Fixture file write failed".to_owned())
}
fn emit(value: Value) -> Result<(), String> {
    let stdout = std::io::stdout();
    let mut output = stdout.lock();
    serde_json::to_writer(&mut output, &value).map_err(|_| "Private response failed")?;
    output
        .write_all(b"\n")
        .and_then(|_| output.flush())
        .map_err(|_| "Private response failed".to_owned())
}
fn run() -> Result<(), String> {
    let mut args = std::env::args_os().skip(1);
    let first = args.next().ok_or("Fixture config path is required")?;
    if first == GUARD {
        let binary = args.next().ok_or("Guard binary is missing")?;
        let config = args.next().ok_or("Guard config is missing")?;
        let pid_path = args.next().ok_or("Guard PID output is missing")?;
        if args.next().is_some() {
            return Err("Unexpected guard argument".to_owned());
        }
        let status = artgod_sensitive_process::run_parent_bound_child_with_observer(
            Command::new(binary).arg("--config").arg(config),
            |pid| {
                private_file(Path::new(&pid_path), pid.to_string().as_bytes())
                    .map_err(std::io::Error::other)
            },
        )
        .map_err(|_| "NATS guard failed")?;
        return if status.success() {
            Ok(())
        } else {
            Err("NATS guard child failed".to_owned())
        };
    }
    if args.next().is_some() {
        return Err("Only the fixture config path is accepted".to_owned());
    }
    artgod_sensitive_process::harden_current_process()
        .map_err(|_| "Fixture process hardening failed")?;
    let mut config: Config =
        serde_json::from_slice(&fs::read(first).map_err(|_| "Fixture config unavailable")?)
            .map_err(|_| "Invalid fixture config")?;
    config.directory = config
        .directory
        .canonicalize()
        .map_err(|_| "Fixture directory unavailable")?;
    let allowed = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../tmp")
        .canonicalize()
        .map_err(|_| "Worktree tmp is unavailable")?;
    if !config.directory.starts_with(allowed) {
        return Err("Fixture directory must be inside worktree tmp".to_owned());
    }
    private_directory(&config.directory)?;
    let browser = BrowserIdentity::load_or_create(&config.directory.join("browser-identity"))
        .map_err(|error| error.to_string())?;
    private_file(
        &config.directory.join("browser-root.pem"),
        browser.root_certificate_pem().as_bytes(),
    )?;
    let reservation = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|_| "Broker port reservation failed")?;
    let nats_port = reservation
        .local_addr()
        .map_err(|_| "Broker port unavailable")?
        .port();
    drop(reservation);
    let (send, receive) = mpsc::sync_channel(1);
    let parent_alive = Arc::new(AtomicBool::new(true));
    let reader_alive = parent_alive.clone();
    thread::spawn(move || {
        struct Disconnect(Arc<AtomicBool>);
        impl Drop for Disconnect {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _disconnect = Disconnect(reader_alive);
        let stdin = std::io::stdin();
        let mut input = stdin.lock();
        loop {
            let mut line = Vec::new();
            let read = std::io::Read::by_ref(&mut input)
                .take(COMMAND_BYTES + 1)
                .read_until(b'\n', &mut line);
            if !matches!(read, Ok(size) if size > 0 && size <= COMMAND_BYTES as usize) {
                return;
            }
            if send
                .send(
                    serde_json::from_slice::<Request>(&line)
                        .map_err(|_| "Invalid private command".to_owned()),
                )
                .is_err()
            {
                return;
            }
        }
    });
    let mut fixture = Some(Fixture::start(
        &config,
        &browser,
        0,
        nats_port,
        parent_alive.clone(),
        AuthorityPolicy::default(),
    )?);
    let public_port = reqwest::Url::parse(fixture.as_ref().unwrap().runtime.origin())
        .map_err(|_| "Invalid fixture origin")?
        .port()
        .ok_or("Missing fixture port")?;
    emit(json!({"event":"ready","status":fixture.as_ref().unwrap().status(&browser)}))?;
    loop {
        let request = match receive.recv_timeout(Duration::from_millis(100)) {
            Ok(Ok(request)) => request,
            Ok(Err(error)) => {
                emit(json!({"ok":false,"error":error}))?;
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                for (role, child) in &mut fixture.as_mut().unwrap().children {
                    if child
                        .child
                        .try_wait()
                        .map_err(|_| "Child status failed")?
                        .is_some()
                    {
                        return Err(format!("Installed child {role} exited unexpectedly"));
                    }
                }
                continue;
            }
        };
        let current = fixture.as_mut().unwrap();
        let result = match request {
            Request::Status => Ok(current.status(&browser)),
            Request::BiddingBootstrap => {
                let role = contract()["roles"]["tradingBidding"]
                    .as_str()
                    .ok_or("Bidding role missing")?;
                current.runtime.bootstrap(role).and_then(|bootstrap| {
                    serde_json::to_value(bootstrap)
                        .map_err(|_| "Bidding bootstrap serialization failed".to_owned())
                })
            }
            Request::Admit { challenge, scopes } => current
                .runtime
                .authority
                .lock()
                .map_err(|_| "Authority unavailable".to_owned())
                .and_then(|mut authority| authority.admit(AdmissionInput { challenge, scopes }))
                .map(|_| json!({})),
            Request::Revoke { session_id } => {
                current
                    .runtime
                    .authority
                    .lock()
                    .map_err(|_| "Authority unavailable")?
                    .revoke(&session_id);
                Ok(current.status(&browser))
            }
            Request::RevokeAll => {
                current
                    .runtime
                    .authority
                    .lock()
                    .map_err(|_| "Authority unavailable")?
                    .revoke_all();
                Ok(current.status(&browser))
            }
            Request::Restart {
                absolute_seconds,
                idle_seconds,
            } => {
                drop(fixture.take());
                let mut policy = AuthorityPolicy::default();
                if let Some(absolute) = absolute_seconds {
                    policy.absolute_lifetime = Duration::from_secs(absolute);
                }
                if let Some(idle) = idle_seconds {
                    policy.idle_timeout = (idle != 0).then(|| Duration::from_secs(idle));
                }
                fixture = Some(Fixture::start(
                    &config,
                    &browser,
                    public_port,
                    nats_port,
                    parent_alive.clone(),
                    policy,
                )?);
                Ok(fixture.as_ref().unwrap().status(&browser))
            }
            Request::Stop => {
                drop(fixture.take());
                emit(json!({"ok":true}))?;
                break;
            }
        };
        emit(match result {
            Ok(result) => json!({"ok":true,"result":result}),
            Err(error) => json!({"ok":false,"error":error}),
        })?;
    }
    Ok(())
}
fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
