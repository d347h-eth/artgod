//! Native composition adapter for browser trust, admission, and private services.
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, Weak},
    thread::{self, JoinHandle},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use artgod_runtime_authority::{
    AdmissionInput, NativeRuntime, RuntimeBootstrap, Scope, SessionView, contract,
};
use artgod_runtime_identity::{
    BrowserHost, BrowserIdentity,
    trust::{TrustManager, TrustPaths, TrustStatus},
};
use serde::Serialize;
use tauri::AppHandle;

use super::{DesktopRuntimeConfig, ensure_desktop_config_paths, load_effective_app_config_values};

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
    fn start(inner: Weak<Mutex<Inner>>) -> Self {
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
                if state.runtime.is_some()
                    && let Err(error) = maintain_certificates(&mut state)
                {
                    if let Some(runtime) = state.runtime.take() {
                        runtime.stop();
                    }
                    // Private epoch rotation requires supervised children to restart;
                    // never issue them a new CA independently from the supervisor.
                    state.maintenance_error = Some(error);
                }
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

fn maintain_certificates(inner: &mut Inner) -> Result<(), String> {
    maintain_certificates_at(inner, SystemTime::now())
}

fn maintain_certificates_at(inner: &mut Inner, now: SystemTime) -> Result<(), String> {
    if let Some(runtime) = &inner.runtime {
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
    }
    let browser = inner
        .browser
        .as_mut()
        .ok_or("Installation identity is unavailable")?;
    if browser
        .renew_if_due(now)
        .map_err(|error| error.to_string())?
        && let Some(runtime) = &inner.runtime
    {
        runtime.refresh_browser_certificate(browser)?;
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
        )
    }

    fn start_generation(
        &self,
        directory: &Path,
        public_port: u16,
        nats_port: u16,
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
        if let Err(error) = maintain_certificates(&mut inner) {
            inner.maintenance_error = Some(error.clone());
            return Err(error);
        }
        let runtime = Arc::new(NativeRuntime::start(
            inner.browser.as_ref().expect("initialized identity"),
            public_port,
            nats_port,
        )?);
        inner.runtime = Some(runtime.clone());
        if inner.maintenance.is_none() {
            inner.maintenance = Some(CertificateMaintenance::start(Arc::downgrade(&self.inner)));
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
        let port = super::config::userland_port(&load_effective_app_config_values(app)?)?;
        self.status_at(
            &self.identity_directory(app)?,
            port,
            TrustPaths::current_user().map_err(|error| error.to_string())?,
        )
    }

    // Trust setup is available before Start and after Stop. Reporting the
    // installation must never allocate a gateway, an epoch or a service key.
    fn status_at(
        &self,
        directory: &Path,
        port: u16,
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
                    runtime_error = Some(error);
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
            absolute_lifetime_seconds: lifetime("absoluteSeconds")?,
            idle_timeout_seconds: lifetime("idleSeconds")?,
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

fn lifetime(key: &str) -> Result<u64, String> {
    contract()
        .get("lifetimes")
        .and_then(|values| values.get(key))
        .and_then(serde_json::Value::as_u64)
        .ok_or_else(|| "Missing native session lifetime".to_owned())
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
        maintain_certificates_at(&mut state, now - Duration::from_secs(30)).unwrap();
        assert!(maintain_certificates_at(&mut state, now - Duration::from_secs(600)).is_err());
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
        let initial = manager.status_at(&directory, 0, paths).unwrap();
        assert_eq!(initial.origin, "https://artgod-qa.localhost:0");
        let runtime = manager.start_generation(&directory, 0, 0).unwrap();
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
        let status = |port| manager.status_at(&directory, port, paths()).unwrap();
        let initial = status(0);
        assert!(initial.epoch.is_empty() && initial.sessions.is_empty());
        assert!(manager.inner.lock().unwrap().maintenance.is_none());
        assert!(manager.bootstrap(TRADING_BIDDING).is_err());

        let runtime = manager.start_generation(&directory, 0, 0).unwrap();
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
        let restarted = manager.start_generation(&directory, port, 0).unwrap();
        assert_ne!(restarted.epoch(), active.epoch);
        assert_eq!(restarted.origin(), replaced.origin);
        assert!(status(port).sessions.is_empty());
        manager.stop();
    }
}
