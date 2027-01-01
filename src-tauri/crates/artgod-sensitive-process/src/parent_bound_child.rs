//! A small native guard for programs (notably NATS) which do not watch stdin.
//! Run only in a dedicated process, before starting other threads. Its parent
//! retains a private stdin writer; EOF or shutdown stops and reaps the child.
use std::io::{self, Write};
use std::process::{ChildStdin, Command, ExitStatus, Stdio};

/// Relays an already bounded frame before keeping the child's writer open.
/// The owner may supply a zeroizing buffer; this crate never copies its bytes.
/// Handoff stays concurrent with parent EOF monitoring, including a child that
/// never reads stdin or blocks its event loop in synchronous storage work.
struct InputHandoff {
    writer: Option<std::thread::JoinHandle<io::Result<ChildStdin>>>,
    started: std::time::Instant,
    _liveness: Option<ChildStdin>,
}

impl InputHandoff {
    fn start(input: impl AsRef<[u8]> + Send + 'static, mut stdin: ChildStdin) -> Self {
        Self {
            writer: Some(std::thread::spawn(move || {
                stdin.write_all(input.as_ref())?;
                stdin.flush()?;
                Ok(stdin)
            })),
            started: std::time::Instant::now(),
            _liveness: None,
        }
    }
    fn poll(&mut self) -> io::Result<()> {
        if self
            .writer
            .as_ref()
            .is_some_and(|writer| writer.is_finished())
        {
            self._liveness = Some(
                self.writer
                    .take()
                    .unwrap()
                    .join()
                    .map_err(|_| io::Error::other("Child input writer stopped"))??,
            );
        } else if self.writer.is_some()
            && self.started.elapsed() >= std::time::Duration::from_secs(10)
        {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Child input intake timed out",
            ));
        }
        Ok(())
    }
}
impl Drop for InputHandoff {
    fn drop(&mut self) {
        // Every return below has already observed exit or killed/reaped the
        // child. Its closed reader releases even a pipe-capacity-blocked writer.
        if let Some(writer) = self.writer.take() {
            let _ = writer.join();
        }
    }
}

#[cfg(unix)]
pub fn run(command: &mut Command) -> io::Result<ExitStatus> {
    run_with_observer(command, |_| Ok(()))
}

/// The observer receives only the managed PID, after containment is installed.
#[cfg(unix)]
pub fn run_with_observer(
    command: &mut Command,
    on_spawn: impl FnOnce(u32) -> io::Result<()>,
) -> io::Result<ExitStatus> {
    run_inner::<Vec<u8>>(command, on_spawn, None)
}

#[cfg(unix)]
pub fn run_with_input(
    command: &mut Command,
    input: impl AsRef<[u8]> + Send + 'static,
) -> io::Result<ExitStatus> {
    run_inner(command, |_| Ok(()), Some(input))
}

#[cfg(unix)]
fn run_inner<T: AsRef<[u8]> + Send + 'static>(
    command: &mut Command,
    on_spawn: impl FnOnce(u32) -> io::Result<()>,
    initial_input: Option<T>,
) -> io::Result<ExitStatus> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};
    static STOP: AtomicBool = AtomicBool::new(false);
    extern "C" fn stop(_: libc::c_int) {
        STOP.store(true, Ordering::SeqCst);
    }

    super::harden_current_process()?;
    STOP.store(false, Ordering::SeqCst);
    // The handler only stores a lock-free atomic; cleanup stays in ordinary code.
    let mut action: libc::sigaction = unsafe { std::mem::zeroed() };
    action.sa_sigaction = stop as *const () as libc::sighandler_t;
    if unsafe { libc::sigemptyset(&mut action.sa_mask) } != 0
        || unsafe { libc::sigaction(libc::SIGTERM, &action, std::ptr::null_mut()) } != 0
        || unsafe { libc::sigaction(libc::SIGINT, &action, std::ptr::null_mut()) } != 0
    {
        return Err(io::Error::last_os_error());
    }
    command
        .stdin(if initial_input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    let prepared = super::prepare_process_containment(command)?;
    let mut child = command.spawn()?;
    let _containment = match prepared.attach(&mut child) {
        Ok(value) => value,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    if let Err(error) = on_spawn(child.id()) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let mut handoff = initial_input.map(|input| {
        InputHandoff::start(input, child.stdin.take().expect("configured child input"))
    });
    let mut handoff_error = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        }
        if STOP.load(Ordering::SeqCst) {
            break;
        }
        if let Some(handoff) = handoff.as_mut()
            && let Err(error) = handoff.poll()
        {
            handoff_error = Some(error);
            break;
        }
        let mut descriptor = libc::pollfd {
            fd: libc::STDIN_FILENO,
            events: libc::POLLIN | libc::POLLHUP,
            revents: 0,
        };
        let polled = unsafe { libc::poll(&mut descriptor, 1, 25) };
        // No bytes are valid on this liveness-only channel. HUP, invalid fd,
        // unexpected data or an IO failure all terminate the managed program.
        if (polled > 0 && descriptor.revents != 0)
            || (polled < 0 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted)
        {
            break;
        }
    }
    unsafe {
        libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return handoff_error.map_or(Ok(status), Err),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            Ok(None) => {
                child.kill()?;
                return child
                    .wait()
                    .and_then(|status| handoff_error.map_or(Ok(status), Err));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        }
    }
}

#[cfg(not(unix))]
pub fn run(command: &mut Command) -> io::Result<ExitStatus> {
    run_with_observer(command, |_| Ok(()))
}

#[cfg(not(unix))]
pub fn run_with_observer(
    command: &mut Command,
    on_spawn: impl FnOnce(u32) -> io::Result<()>,
) -> io::Result<ExitStatus> {
    // Windows uses the parent's kill-on-close job, inherited by descendants.
    super::harden_current_process()?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()?;
    if let Err(error) = on_spawn(child.id()) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    child.wait()
}

#[cfg(not(unix))]
pub fn run_with_input(
    command: &mut Command,
    input: impl AsRef<[u8]> + Send + 'static,
) -> io::Result<ExitStatus> {
    // The supervising Windows job contains this guard and every descendant.
    super::harden_current_process()?;
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()?;
    let mut handoff = InputHandoff::start(input, child.stdin.take().unwrap());
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        }
        if let Err(error) = handoff.poll() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{
        fs,
        path::{Path, PathBuf},
        process::Child,
        thread,
        time::{Duration, Instant},
    };
    const ENTRY: &str = "parent_bound_child::tests::fixture";
    const MODE: &str = "ARTGOD_PARENT_BOUND_FIXTURE";
    const DIRECTORY: &str = "ARTGOD_PARENT_BOUND_DIRECTORY";
    fn fixture_command(mode: &str, directory: &Path) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--ignored", "--exact", ENTRY, "--nocapture"])
            .env(MODE, mode)
            .env(DIRECTORY, directory)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command
    }
    #[test]
    #[ignore = "dedicated child entrypoint"]
    fn fixture() {
        let directory = PathBuf::from(std::env::var_os(DIRECTORY).unwrap());
        match std::env::var(MODE).unwrap().as_str() {
            mode @ ("parent" | "parent-input" | "parent-unread") => {
                let guard = match mode {
                    "parent-input" => "guard-input",
                    "parent-unread" => "guard-unread",
                    _ => "guard",
                };
                let mut child = fixture_command(guard, &directory)
                    .stdin(Stdio::piped())
                    .spawn()
                    .unwrap();
                // Deliberately do not install Linux PDEATHSIG here: this test
                // exercises the EOF guard also used on macOS.
                let _lease = child.stdin.take().unwrap();
                child.wait().unwrap();
            }
            "guard" => {
                run(&mut fixture_command("activity", &directory)).unwrap();
            }
            "guard-input" => {
                run_with_input(
                    &mut fixture_command("activity-input", &directory),
                    b"native-input",
                )
                .unwrap();
            }
            "guard-unread" => {
                run_with_input(
                    &mut fixture_command("activity", &directory),
                    vec![0u8; 1024 * 1024],
                )
                .unwrap();
            }
            mode @ ("activity" | "activity-input") => {
                if mode == "activity-input" {
                    use std::io::Read;
                    let mut input = [0u8; 12];
                    std::io::stdin().read_exact(&mut input).unwrap();
                    assert_eq!(&input, b"native-input");
                }
                fs::write(directory.join("child.pid"), std::process::id().to_string()).unwrap();
                let mut count = 0u64;
                loop {
                    count += 1;
                    fs::write(directory.join("heartbeat"), count.to_string()).unwrap();
                    thread::sleep(Duration::from_millis(20));
                }
            }
            _ => panic!("unknown fixture mode"),
        }
    }
    struct Cleanup(Child);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    #[test]
    fn hard_parent_death_stops_and_reaps_a_program_without_stdin_liveness() {
        assert_parent_death("parent");
    }
    #[test]
    fn initial_frame_is_forwarded_without_losing_parent_death_containment() {
        assert_parent_death("parent-input");
    }
    #[test]
    fn parent_death_interrupts_an_unread_initial_frame() {
        assert_parent_death("parent-unread");
    }
    fn assert_parent_death(mode: &str) {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tmp/parent-bound-child");
        fs::create_dir_all(&base).unwrap();
        let directory = tempfile::Builder::new()
            .prefix("case-")
            .tempdir_in(base)
            .unwrap()
            .keep();
        let mut parent = Cleanup(fixture_command(mode, &directory).spawn().unwrap());
        let deadline = Instant::now() + Duration::from_secs(10);
        while !directory.join("heartbeat").exists() {
            assert!(Instant::now() < deadline, "child did not start");
            thread::sleep(Duration::from_millis(20));
        }
        let pid: libc::pid_t = fs::read_to_string(directory.join("child.pid"))
            .unwrap()
            .parse()
            .unwrap();
        parent.0.kill().unwrap();
        parent.0.wait().unwrap();
        while unsafe { libc::kill(pid, 0) } == 0 {
            assert!(
                Instant::now() < deadline,
                "guard did not reap orphaned program"
            );
            thread::sleep(Duration::from_millis(20));
        }
        let stopped = fs::read(directory.join("heartbeat")).unwrap();
        thread::sleep(Duration::from_millis(100));
        assert_eq!(stopped, fs::read(directory.join("heartbeat")).unwrap());
    }
}
