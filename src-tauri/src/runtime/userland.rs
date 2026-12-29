//! Native composition adapter for browser trust, admission, and private services.
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, Weak},
    thread::{self, JoinHandle},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use artgod_runtime_authority::{
    AdmissionInput, AuthorityPolicy, NativeRuntime, RuntimeBootstrap, Scope, SessionView,
};
use artgod_runtime_identity::{
    BrowserHost, BrowserIdentity, IdentityError,
    trust::{TrustManager, TrustPaths, TrustStatus},
};
use serde::Serialize;
use tauri::AppHandle;

use super::config::{RuntimeLifetimes, runtime_lifetimes, userland_port};
use super::{DesktopRuntimeConfig, ensure_desktop_config_paths, load_effective_app_config_values};
use crate::desktop_log::append_desktop_supervisor_log;

pub(super) const STOP_BEFORE_REPLACEMENT: &str =
    "Stop infra before replacing the certificate identity.";

#[derive(Clone)]
pub struct UserlandManager {
    inner: Arc<Mutex<Inner>>,
    host: Result<BrowserHost, String>,
}

impl Default for UserlandManager {
    fn default() -> Self {
        Self {
            inner: Arc::default(),
            host: configured_browser_host(),
        }
    }
}

fn configured_browser_host() -> Result<BrowserHost, String> {
    #[cfg(any(debug_assertions, feature = "desktop-local-observability"))]
    if let Some(value) = std::env::var_os(super::env_keys::DEV_USERLAND_SUFFIX) {
        let suffix = value
            .to_str()
            .ok_or("Invalid development hostname suffix")?;
        return BrowserHost::development(suffix).map_err(|error| error.to_string());
    }
    Ok(BrowserHost::default())
}

#[derive(Default)]
struct Inner {
    browser: Option<BrowserIdentity>,
    runtime: Option<Arc<NativeRuntime>>,
    maintenance: Option<CertificateMaintenance>,
    maintenance_error: Option<String>,
}

/// An owned worker with interruptible waiting. It holds only a weak reference
/// between checks, so native teardown cannot keep the identity alive forever.
struct CertificateMaintenance {
    stop: Arc<(Mutex<bool>, Condvar)>,
    worker: Option<JoinHandle<()>>,
}
impl CertificateMaintenance {
    fn start(inner: Weak<Mutex<Inner>>, logs_dir: PathBuf) -> Self {
        let stop = Arc::new((Mutex::new(false), Condvar::new()));
        let signal = stop.clone();
        let worker = thread::spawn(move || {
            loop {
                let (lock, condition) = &*signal;
                let Ok(stopped) = lock.lock() else {
                    break;
                };
                let Ok((stopped, _)) =
                    condition.wait_timeout_while(stopped, Duration::from_secs(60), |value| !*value)
                else {
                    break;
                };
                if *stopped {
                    break;
                }
                drop(stopped);
                let Some(owner) = inner.upgrade() else {
                    break;
                };
                let Ok(mut state) = owner.lock() else {
                    break;
                };
                maintenance_tick(&mut state, SystemTime::now(), &logs_dir);
            }
        });
        Self {
            stop,
            worker: Some(worker),
        }
    }
}
impl Drop for CertificateMaintenance {
    fn drop(&mut self) {
        let (lock, condition) = &*self.stop;
        if let Ok(mut stopped) = lock.lock() {
            *stopped = true;
            condition.notify_all();
        }
        if let Some(worker) = self.worker.take()
            && worker.thread().id() != thread::current().id()
        {
            let _ = worker.join();
        }
    }
}

/// Only a private epoch failure requires a supervised core restart. A browser
/// renewal warning is local to HTTPS and must not interrupt the wallet process.
fn maintenance_tick(state: &mut Inner, now: SystemTime, logs_dir: &Path) {
    let Some(runtime) = &state.runtime else {
        return;
    };
    if let Err(error) = validate_epoch_at(runtime, now) {
        runtime.stop();
        state.runtime = None;
        append_desktop_supervisor_log(logs_dir, "error", &error);
        state.maintenance_error = Some(error);
        return;
    }

    // A previous attempt may have persisted the leaf but failed to install it
    // in the live resolver. Retry that swap even if no new issuance is due.
    let retry = state.maintenance_error.is_some();
    const RETRY: &str = "Browser certificate renewal failed. ArtGod will retry.";
    let result = match state.browser.as_mut() {
        Some(browser) => match browser.renew_if_due(now) {
            Ok(renewed) if renewed || retry => runtime
                .refresh_browser_certificate(browser)
                .map_err(|detail| (RETRY, detail)),
            Ok(_) => Ok(()),
            Err(error) => {
                let message = match &error {
                    IdentityError::RepairRequired(reason) => *reason,
                    _ => RETRY,
                };
                Err((message, error.to_string()))
            }
        },
        None => Err((RETRY, "Installation identity is unavailable".to_owned())),
    };
    if let Err((message, detail)) = result {
        if state.maintenance_error.as_deref() != Some(message) {
            append_desktop_supervisor_log(
                logs_dir,
                "warn",
                &format!("Browser certificate renewal failed: {detail}"),
            );
        }
        state.maintenance_error = Some(message.to_owned());
    } else if state.maintenance_error.take().is_some() {
        append_desktop_supervisor_log(
            logs_dir,
            "info",
            "Browser certificate maintenance recovered.",
        );
    }
}

fn validate_epoch_at(runtime: &NativeRuntime, now: SystemTime) -> Result<(), String> {
    let seconds = now
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "System clock is invalid")?
        .as_secs() as i64;
    if seconds < runtime.not_before() {
        return Err("System clock predates the local runtime certificate.".to_owned());
    }
    if runtime.expires_at() <= seconds + 300 {
        return Err(
            "Local runtime identity is due for renewal. Stop and start the local runtime."
                .to_owned(),
        );
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserlandStatus {
    pub origin: String,
    pub installation_id: String,
    pub epoch: String,
    pub trust: TrustStatus,
    pub available_scopes: Vec<Scope>,
    pub absolute_lifetime_seconds: u64,
    pub idle_timeout_seconds: u64,
    pub sessions: Vec<SessionView>,
    pub runtime_error: Option<String>,
}

impl UserlandManager {
    fn host(&self) -> Result<&BrowserHost, String> {
        self.host.as_ref().map_err(Clone::clone)
    }

    fn identity_directory(&self, app: &AppHandle) -> Result<PathBuf, String> {
        let security =
            super::app_config::security_directory(&ensure_desktop_config_paths(app)?.app_data_dir)?;
        Ok(self.host()?.directory(&security))
    }

    fn initialize_identity(&self, inner: &mut Inner, directory: &Path) -> Result<(), String> {
        if inner.browser.is_none() {
            match BrowserIdentity::load_or_create_for(directory, self.host()?) {
                Ok(browser) => inner.browser = Some(browser),
                Err(error) => {
                    // Expiry must not hide native removal/replacement controls.
                    // A malformed bundle is handled through its public issuer only.
                    inner.browser = BrowserIdentity::load_for_repair(directory, self.host()?).ok();
                    return Err(error.to_string());
                }
            }
        }
        Ok(())
    }
    /// Only the supervisor creates a runtime generation and binds its listeners.
    pub(crate) fn restart(
        &self,
        app: &AppHandle,
        config: &DesktopRuntimeConfig,
    ) -> Result<Arc<NativeRuntime>, String> {
        self.start_generation(
            &self.identity_directory(app)?,
            config.backend_port,
            config.nats_port,
            config.runtime_lifetimes,
            &config.logs_dir,
        )
    }

    fn start_generation(
        &self,
        directory: &Path,
        public_port: u16,
        nats_port: u16,
        lifetimes: RuntimeLifetimes,
        logs_dir: &Path,
    ) -> Result<Arc<NativeRuntime>, String> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Native Userland state is unavailable")?;
        if let Some(previous) = inner.runtime.take() {
            previous.stop();
        }
        inner.maintenance_error = None;
        self.initialize_identity(&mut inner, directory)?;
        let browser = inner.browser.as_mut().expect("initialized identity");
        // Startup still requires usable browser TLS material before binding.
        if let Err(error) = browser.renew_if_due(SystemTime::now()) {
            inner.maintenance_error = Some(error.to_string());
            return Err(error.to_string());
        }
        let runtime = Arc::new(NativeRuntime::start_with_policy(
            browser,
            public_port,
            nats_port,
            lifetimes.identity_days,
            AuthorityPolicy {
                absolute_lifetime: lifetimes.absolute_lifetime,
                idle_timeout: lifetimes.idle_timeout,
                ..AuthorityPolicy::default()
            },
        )?);
        inner.runtime = Some(runtime.clone());
        if inner.maintenance.is_none() {
            inner.maintenance = Some(CertificateMaintenance::start(
                Arc::downgrade(&self.inner),
                logs_dir.to_owned(),
            ));
        }
        Ok(runtime)
    }
    pub(crate) fn current(&self) -> Result<Arc<NativeRuntime>, String> {
        self.inner
            .lock()
            .map_err(|_| "Native Userland state is unavailable")?
            .runtime
            .clone()
            .filter(|runtime| runtime.is_accepting())
            .ok_or("Start the local runtime first".to_owned())
    }
    pub(crate) fn stop(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            if let Some(runtime) = inner.runtime.take() {
                runtime.stop();
            }
            inner.maintenance_error = None;
        }
    }
    pub fn status(&self, app: &AppHandle) -> Result<UserlandStatus, String> {
        let values = load_effective_app_config_values(app)?;
        self.status_at(
            &self.identity_directory(app)?,
            userland_port(&values)?,
            runtime_lifetimes(&values)?,
            TrustPaths::current_user().map_err(|error| error.to_string())?,
        )
    }

    // Trust setup is available before Start and after Stop. Reporting the
    // installation must never allocate a gateway, an epoch or a service key.
    fn status_at(
        &self,
        directory: &Path,
        port: u16,
        lifetimes: RuntimeLifetimes,
        paths: TrustPaths,
    ) -> Result<UserlandStatus, String> {
        let (summary, manager, mut runtime_error) = {
            let mut inner = self
                .inner
                .lock()
                .map_err(|_| "Native Userland state is unavailable")?;
            let error = self.initialize_identity(&mut inner, directory).err();
            let summary = match &inner.browser {
                Some(browser) => browser.summary(),
                None => {
                    BrowserIdentity::public_summary(directory).map_err(|error| error.to_string())?
                }
            };
            (
                summary,
                Self::discover_trust(&inner, directory, paths),
                inner.maintenance_error.clone().or(error),
            )
        };
        // Certificate tools can take time. Look up the current runtime after
        // inspection, without holding the lifecycle lock across native tools.
        let trust =
            match manager.and_then(|manager| manager.status().map_err(|error| error.to_string())) {
                Ok(trust) => trust,
                Err(error) => {
                    runtime_error.get_or_insert(error);
                    TrustStatus {
                        fingerprint: summary.root_fingerprint,
                        expires_at: summary.root_expires_at,
                        targets: Vec::new(),
                    }
                }
            };
        if let Ok(runtime) = self.current() {
            let mut authority = runtime
                .authority
                .lock()
                .map_err(|_| "Native authority is unavailable")?;
            return Ok(UserlandStatus {
                origin: runtime.origin().to_owned(),
                installation_id: authority.installation_id().to_owned(),
                epoch: runtime.epoch().to_owned(),
                trust,
                available_scopes: authority.scopes().to_vec(),
                absolute_lifetime_seconds: authority.absolute_lifetime_seconds(),
                idle_timeout_seconds: authority.idle_timeout_seconds(),
                sessions: authority.sessions(),
                runtime_error,
            });
        }
        Ok(UserlandStatus {
            origin: format!("https://{}:{}", summary.hostname, port),
            installation_id: summary.installation_id,
            epoch: String::new(),
            trust,
            available_scopes: configured_scopes()?,
            absolute_lifetime_seconds: lifetimes.absolute_lifetime.as_secs(),
            idle_timeout_seconds: lifetimes.idle_timeout.map_or(0, |idle| idle.as_secs()),
            sessions: Vec::new(),
            runtime_error,
        })
    }
    /// Approve exactly the code supplied via Admin IPC. The browser claims
    /// the decision over HTTPS. Never wait while holding a runtime lock.
    pub async fn admit(&self, input: AdmissionInput) -> Result<Vec<SessionView>, String> {
        let runtime = self.current()?;
        let approval = runtime
            .authority
            .lock()
            .map_err(|_| "Native authority is unavailable")?
            .admit(input)?;
        let handle = approval.wait().await?;
        let sessions = runtime
            .authority
            .lock()
            .map_err(|_| "Native authority is unavailable")?
            .sessions();
        if !sessions.iter().any(|session| session.id == handle) {
            return Err("Browser session is no longer active".to_owned());
        }
        Ok(sessions)
    }
    pub fn revoke(&self, session_id: &str) -> Result<(), String> {
        self.current()?
            .authority
            .lock()
            .map_err(|_| "Native authority is unavailable")?
            .revoke(session_id);
        Ok(())
    }
    pub fn revoke_all(&self) -> Result<(), String> {
        self.current()?
            .authority
            .lock()
            .map_err(|_| "Native authority is unavailable")?
            .revoke_all();
        Ok(())
    }
    pub fn trust_manager(&self, app: &AppHandle) -> Result<TrustManager, String> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Native Userland state is unavailable")?;
        let directory = self.identity_directory(app)?;
        let _ = self.initialize_identity(&mut inner, &directory);
        Self::discover_trust(
            &inner,
            &directory,
            TrustPaths::current_user().map_err(|error| error.to_string())?,
        )
    }

    fn discover_trust(
        inner: &Inner,
        directory: &Path,
        paths: TrustPaths,
    ) -> Result<TrustManager, String> {
        match &inner.browser {
            Some(browser) => TrustManager::discover(browser, paths),
            None => TrustManager::discover_for_removal(directory, paths),
        }
        .map_err(|error| error.to_string())
    }

    /// The supervisor holds the lifecycle lock while the old trust is checked.
    pub(super) fn replace_identity(
        &self,
        app: &AppHandle,
        expected_fingerprint: &str,
    ) -> Result<UserlandStatus, String> {
        self.replace_identity_at(
            &self.identity_directory(app)?,
            TrustPaths::current_user().map_err(|error| error.to_string())?,
            expected_fingerprint,
        )?;
        self.status(app)
    }
    fn replace_identity_at(
        &self,
        directory: &Path,
        paths: TrustPaths,
        expected_fingerprint: &str,
    ) -> Result<(), String> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "Native Userland state is unavailable")?;
        if inner.runtime.is_some() {
            return Err(STOP_BEFORE_REPLACEMENT.to_owned());
        }
        let _ = self.initialize_identity(&mut inner, directory);
        let manager = Self::discover_trust(&inner, directory, paths)?;
        let removal_guard = manager
            .assert_removed(expected_fingerprint)
            .map_err(|error| error.to_string())?;
        match &mut inner.browser {
            Some(browser) => browser
                .replace_after_trust_removal(expected_fingerprint)
                .map_err(|error| error.to_string())?,
            None => {
                inner.browser = Some(
                    BrowserIdentity::replace_damaged_after_trust_removal(
                        directory,
                        expected_fingerprint,
                        self.host()?,
                    )
                    .map_err(|error| error.to_string())?,
                )
            }
        }
        inner.maintenance_error = None;
        drop(removal_guard);
        Ok(())
    }
    pub(crate) fn bootstrap(&self, role: &str) -> Result<RuntimeBootstrap, String> {
        self.current()?.bootstrap(role)
    }
}

fn configured_scopes() -> Result<Vec<Scope>, String> {
    artgod_runtime_authority::installed_scopes()
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use crate::runtime::runtime_roles::TRADING_BIDDING;
    use std::net::{Ipv4Addr, TcpListener};

    #[test]
    fn renewal_retries_without_restarting_the_epoch_but_private_expiry_stops_it() {
        let home = tempfile::tempdir().unwrap();
        let directory = home.path().join("identity");
        let moved = home.path().join("unavailable");
        let now = SystemTime::now();
        let browser = BrowserIdentity::load_or_create_at(&directory, now).unwrap();
        let original = browser.summary();
        let runtime = Arc::new(NativeRuntime::start(&browser, 0, 0).unwrap());
        let mut state = Inner {
            browser: Some(browser),
            runtime: Some(runtime.clone()),
            ..Inner::default()
        };
        let due = now + Duration::from_secs(23 * 86_400);
        std::fs::rename(&directory, &moved).unwrap();
        let logs = home.path().join("logs");
        maintenance_tick(&mut state, due, &logs);
        std::fs::rename(&moved, &directory).unwrap();
        assert!(state.maintenance_error.is_some());
        assert!(runtime.is_accepting());
        assert!(Arc::ptr_eq(&runtime, state.runtime.as_ref().unwrap()));
        assert_eq!(
            state.browser.as_ref().unwrap().summary().leaf_expires_at,
            original.leaf_expires_at
        );
        maintenance_tick(&mut state, due + Duration::from_secs(60), &logs);
        assert!(state.maintenance_error.is_none());
        assert!(runtime.is_accepting());
        let renewed = state.browser.as_ref().unwrap().summary();
        assert!(renewed.leaf_expires_at > original.leaf_expires_at);
        assert_eq!(renewed.root_fingerprint, original.root_fingerprint);
        let expiry = UNIX_EPOCH + Duration::from_secs(runtime.expires_at() as u64);
        maintenance_tick(&mut state, expiry - Duration::from_secs(300), &logs);
        assert!(state.maintenance_error.is_some());
        assert!(!runtime.is_accepting());
        assert!(state.runtime.is_none());
    }

    #[test]
    fn browser_status_uses_saved_settings_when_stopped_and_frozen_settings_when_running() {
        let home = tempfile::tempdir().unwrap();
        let directory = home.path().join("identity");
        let manager = UserlandManager::default();
        let status = |lifetimes| {
            manager
                .status_at(
                    &directory,
                    0,
                    lifetimes,
                    TrustPaths {
                        home: home.path().to_owned(),
                        data_home: None,
                        certutil: None,
                    },
                )
                .unwrap()
        };
        let defaults = RuntimeLifetimes::default();
        let mut values = super::super::app_config_manifest::load_app_config_manifest()
            .unwrap()
            .defaults;
        use super::super::env_keys::{
            BROWSER_SESSION_IDLE_TIMEOUT_MINUTES, BROWSER_SESSION_LIFETIME_DAYS,
            RUNTIME_IDENTITY_LIFETIME_DAYS,
        };
        values.insert(RUNTIME_IDENTITY_LIFETIME_DAYS.into(), "60".into());
        values.insert(BROWSER_SESSION_LIFETIME_DAYS.into(), "2".into());
        values.insert(BROWSER_SESSION_IDLE_TIMEOUT_MINUTES.into(), "90".into());
        let configured = runtime_lifetimes(&values).unwrap();
        let before = status(configured);
        assert_eq!(before.absolute_lifetime_seconds, 2 * 86_400);
        assert_eq!(before.idle_timeout_seconds, 90 * 60);
        let runtime = manager
            .start_generation(&directory, 0, 0, configured, &home.path().join("logs"))
            .unwrap();
        let active = status(defaults);
        assert_eq!(
            active.absolute_lifetime_seconds,
            before.absolute_lifetime_seconds
        );
        assert_eq!(active.idle_timeout_seconds, before.idle_timeout_seconds);
        let after_month = SystemTime::now() + Duration::from_secs(31 * 86_400);
        assert!(validate_epoch_at(&runtime, after_month).is_ok());
        assert!(
            validate_epoch_at(&runtime, after_month + Duration::from_secs(30 * 86_400)).is_err()
        );
        manager.stop();
        let stopped = status(defaults);
        assert_eq!(stopped.absolute_lifetime_seconds, 31_536_000);
        assert_eq!(stopped.idle_timeout_seconds, 0);
    }

    #[test]
    fn browser_issuer_replacement_is_not_a_private_epoch_failure() {
        let home = tempfile::tempdir().unwrap();
        let directory = home.path().join("identity");
        let browser = BrowserIdentity::load_or_create(&directory).unwrap();
        let root_expiry =
            UNIX_EPOCH + Duration::from_secs(browser.summary().root_expires_at as u64);
        let runtime = Arc::new(
            NativeRuntime::start_with_policy(&browser, 0, 0, 1200, AuthorityPolicy::default())
                .unwrap(),
        );
        let manager = UserlandManager::default();
        {
            let mut state = manager.inner.lock().unwrap();
            state.browser = Some(browser);
            state.runtime = Some(runtime.clone());
            maintenance_tick(
                &mut state,
                root_expiry - Duration::from_secs(86_400),
                &home.path().join("logs"),
            );
        }
        let status = manager
            .status_at(
                &directory,
                0,
                RuntimeLifetimes::default(),
                TrustPaths {
                    home: home.path().to_owned(),
                    data_home: None,
                    certutil: None,
                },
            )
            .unwrap();
        assert!(
            status
                .runtime_error
                .unwrap()
                .contains("issuer requires replacement")
        );
        assert_eq!(status.epoch, runtime.epoch());
        assert!(runtime.is_accepting());
        assert!(manager.bootstrap(TRADING_BIDDING).is_ok());
        manager.stop();
    }

    #[test]
    fn maintenance_rejects_a_clock_before_the_runtime_but_after_browser_creation() {
        let home = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        let browser = BrowserIdentity::load_or_create_at(
            &home.path().join("identity"),
            now - Duration::from_secs(86_400),
        )
        .unwrap();
        let runtime = Arc::new(NativeRuntime::start(&browser, 0, 0).unwrap());
        let mut state = Inner {
            browser: Some(browser),
            runtime: Some(runtime),
            ..Inner::default()
        };
        let logs = home.path().join("logs");
        maintenance_tick(&mut state, now - Duration::from_secs(30), &logs);
        assert!(state.runtime.is_some());
        maintenance_tick(&mut state, now - Duration::from_secs(600), &logs);
        assert!(state.runtime.is_none());
        assert!(state.maintenance_error.unwrap().contains("predates"));
    }

    #[test]
    fn developer_suffix_selects_the_same_address_before_and_after_start() {
        let home = tempfile::tempdir().unwrap();
        let host = BrowserHost::development("qa").unwrap();
        let directory = host.directory(home.path());
        let manager = UserlandManager {
            inner: Arc::default(),
            host: Ok(host),
        };
        let paths = TrustPaths {
            home: home.path().to_owned(),
            data_home: None,
            certutil: None,
        };
        let initial = manager
            .status_at(&directory, 0, RuntimeLifetimes::default(), paths)
            .unwrap();
        assert_eq!(initial.origin, "https://artgod-qa.localhost:0");
        let runtime = manager
            .start_generation(
                &directory,
                0,
                0,
                RuntimeLifetimes::default(),
                &home.path().join("logs"),
            )
            .unwrap();
        assert!(runtime.origin().starts_with("https://artgod-qa.localhost:"));
        assert_eq!(
            initial.installation_id,
            runtime.authority.lock().unwrap().installation_id()
        );
        manager.stop();
    }

    #[test]
    fn stopped_status_and_identity_replacement_leave_the_gateway_closed() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("identity");
        // No NSS databases exist here. Discovery checks tool availability
        // without invoking it or consulting any of the operator's profiles.
        let paths = || TrustPaths {
            home: root.path().join("browser-home"),
            data_home: None,
            certutil: Some(std::env::current_exe().unwrap()),
        };
        let manager = UserlandManager::default();
        let status = |port| {
            manager
                .status_at(&directory, port, RuntimeLifetimes::default(), paths())
                .unwrap()
        };
        let initial = status(0);
        assert!(initial.epoch.is_empty() && initial.sessions.is_empty());
        assert!(manager.inner.lock().unwrap().maintenance.is_none());
        assert!(manager.bootstrap(TRADING_BIDDING).is_err());

        let runtime = manager
            .start_generation(
                &directory,
                0,
                0,
                RuntimeLifetimes::default(),
                &root.path().join("logs"),
            )
            .unwrap();
        let port = runtime
            .origin()
            .rsplit_once(':')
            .unwrap()
            .1
            .parse()
            .unwrap();
        let (proof, challenge, _) = runtime.authority.lock().unwrap().pair(None).unwrap();
        let scopes = vec![initial.available_scopes[0].id.clone()];
        tauri::async_runtime::block_on(async {
            let mut admission = std::pin::pin!(manager.admit(AdmissionInput {
                challenge: challenge.clone(),
                scopes: scopes.clone(),
            }));
            // The IPC command must wait for the browser without retaining the
            // authority lock, rescanning trust, or returning a launch URL.
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(admission.as_mut().poll(&mut cx).is_pending());
            let (_, granted) = runtime
                .authority
                .try_lock()
                .unwrap()
                .redeem(&challenge, &proof, "")
                .unwrap()
                .unwrap();
            let sessions = admission.await.unwrap();
            assert_eq!(sessions.len(), 1);
            assert_eq!(sessions[0].id, granted.id);
            assert_eq!(sessions[0].scopes, scopes);
        });
        let active = status(port);
        assert_eq!(active.installation_id, initial.installation_id);
        assert_eq!(active.epoch, runtime.epoch());
        assert_eq!(active.sessions.len(), 1);
        assert_eq!(
            manager.replace_identity_at(&directory, paths(), &active.trust.fingerprint),
            Err(STOP_BEFORE_REPLACEMENT.to_owned())
        );
        let unchanged = status(port);
        assert_eq!(unchanged.epoch, active.epoch);
        assert_eq!(unchanged.trust.fingerprint, active.trust.fingerprint);
        assert_eq!(unchanged.sessions[0].id, active.sessions[0].id);
        assert!(Arc::ptr_eq(&manager.current().unwrap(), &runtime));
        runtime.close_admission();
        assert!(manager.bootstrap(TRADING_BIDDING).is_err());
        assert!(
            manager
                .replace_identity_at(&directory, paths(), &active.trust.fingerprint)
                .is_err()
        );
        manager.stop();
        let stopped = status(port);
        assert_eq!(stopped.origin, active.origin);
        assert_eq!(stopped.trust.fingerprint, initial.trust.fingerprint);
        assert!(stopped.epoch.is_empty() && stopped.sessions.is_empty());
        assert!(manager.current().is_err());
        let occupied = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
        assert!(status(port).runtime_error.is_none());
        assert!(
            manager
                .replace_identity_at(&directory, paths(), "stale")
                .is_err()
        );
        assert_eq!(status(port).trust.fingerprint, stopped.trust.fingerprint);
        manager
            .replace_identity_at(&directory, paths(), &stopped.trust.fingerprint)
            .unwrap();
        let replaced = status(port);
        assert_ne!(replaced.installation_id, initial.installation_id);
        assert!(replaced.epoch.is_empty() && replaced.sessions.is_empty());
        assert!(manager.current().is_err());
        drop(occupied);
        let restarted = manager
            .start_generation(
                &directory,
                port,
                0,
                RuntimeLifetimes::default(),
                &root.path().join("logs"),
            )
            .unwrap();
        assert_ne!(restarted.epoch(), active.epoch);
        assert_eq!(restarted.origin(), replaced.origin);
        assert!(status(port).sessions.is_empty());
        manager.stop();
    }
}
