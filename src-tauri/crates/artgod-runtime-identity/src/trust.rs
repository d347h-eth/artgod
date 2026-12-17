//! Explicit per-user trust operations. Discovery and status never create a trust
//! database. Only targets discovered from native configuration may be mutated.
use crate::{BrowserIdentity, IdentityError, Result, certificates::fingerprint, storage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustStatus {
    pub fingerprint: String,
    pub expires_at: i64,
    pub targets: Vec<TrustTargetStatus>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustTargetStatus {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub enrolled: bool,
    pub message: Option<String>,
}

/// Paths come from native composition, never from a browser or command payload.
/// Explicit paths also allow tests to use wholly isolated NSS databases.
pub struct TrustPaths {
    pub home: PathBuf,
    pub data_home: Option<PathBuf>,
    pub certutil: Option<PathBuf>,
}

impl TrustPaths {
    pub fn current_user() -> Result<Self> {
        let home =
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .ok_or(IdentityError::InvalidInput(
                    "native home directory is unavailable",
                ))?;
        let data_home = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute());
        let certutil = [
            "/usr/bin/certutil",
            "/opt/homebrew/bin/certutil",
            "/usr/local/bin/certutil",
        ]
        .into_iter()
        .map(PathBuf::from)
        .find(|p| p.is_file());
        Ok(Self {
            home,
            data_home,
            certutil,
        })
    }
}

#[derive(Clone, Deserialize, Serialize)]
enum Store {
    Nss { directory: PathBuf, create: bool },
    Keychain(PathBuf),
}
#[derive(Clone, Deserialize, Serialize)]
struct Target {
    id: String,
    label: String,
    store: Store,
}

pub struct TrustManager {
    fingerprint: String,
    expires_at: i64,
    root_path: PathBuf,
    nickname: String,
    certutil: Option<PathBuf>,
    targets: Vec<Target>,
    removal_only: bool,
}

/// Held through identity replacement to prevent a concurrent native enrollment
/// from restoring the old issuer between absence verification and replacement.
pub struct TrustRemovalGuard {
    _lock: storage::DirectoryLock,
}

impl TrustManager {
    pub fn discover(identity: &BrowserIdentity, paths: TrustPaths) -> Result<Self> {
        Self::discover_summary(
            identity.summary(),
            identity.root_certificate_path(),
            paths,
            false,
        )
    }

    /// Allows exact trust removal when private state cannot be loaded. Enrollment
    /// stays disabled until native identity replacement has completed.
    pub fn discover_for_removal(directory: &Path, paths: TrustPaths) -> Result<Self> {
        let summary = BrowserIdentity::public_summary(directory)?;
        Self::discover_summary(summary, directory.join("issuer.pem"), paths, true)
    }

    fn discover_summary(
        summary: crate::BrowserIdentitySummary,
        root_path: PathBuf,
        paths: TrustPaths,
        removal_only: bool,
    ) -> Result<Self> {
        if !paths.home.is_absolute() {
            return Err(IdentityError::InvalidInput("native home must be absolute"));
        }
        let mut manager = Self {
            fingerprint: summary.root_fingerprint.clone(),
            expires_at: summary.root_expires_at,
            root_path,
            nickname: format!(
                "ArtGod Userland {} {}",
                summary.installation_id, summary.root_fingerprint
            ),
            certutil: paths.certutil,
            targets: Vec::new(),
            removal_only,
        };
        if cfg!(target_os = "linux") {
            // Chromium 146+ uses XDG_DATA_HOME unless the legacy NSS directory exists.
            let legacy = paths.home.join(".pki/nssdb");
            let directory = if legacy.is_dir() {
                legacy
            } else {
                paths
                    .data_home
                    .unwrap_or_else(|| paths.home.join(".local/share"))
                    .join("pki/nssdb")
            };
            manager.push(
                "Chrome / Chromium (user NSS)",
                Store::Nss {
                    directory,
                    create: true,
                },
            );
            for base in [
                paths.home.join(".mozilla/firefox"),
                paths.home.join(".config/mozilla/firefox"),
            ] {
                for (name, directory) in firefox_profiles(&base, &paths.home)? {
                    manager.push(
                        &format!("Firefox — {name}"),
                        Store::Nss {
                            directory,
                            create: false,
                        },
                    );
                }
            }
        } else if cfg!(target_os = "macos") {
            // Both supported browsers consume user-domain SSL trust. Application
            // and hostname policy-string restrictions are ignored/rejected by them;
            // the critical X.509 constraints instead limit the issuer's authority.
            manager.push(
                "Chrome / Chromium / Firefox (login Keychain, SSL only)",
                Store::Keychain(paths.home.join("Library/Keychains/login.keychain-db")),
            );
        }
        for target in manager.remembered_targets()? {
            if !manager
                .targets
                .iter()
                .any(|existing| existing.id == target.id)
            {
                manager.targets.push(target);
            }
        }
        Ok(manager)
    }

    fn ledger_path(&self) -> PathBuf {
        self.root_path
            .with_file_name(format!("trust-targets-{}.json", self.fingerprint))
    }
    fn remembered_targets(&self) -> Result<Vec<Target>> {
        let path = self.ledger_path();
        if !path.try_exists()? {
            return Ok(Vec::new());
        }
        serde_json::from_slice(&storage::read_private(&path)?).map_err(|_| {
            IdentityError::RepairRequired(
                "trust target history cannot be read; identity replacement is blocked",
            )
        })
    }
    fn remember(&self, target: &Target) -> Result<()> {
        let mut targets = self.remembered_targets()?;
        if !targets.iter().any(|existing| existing.id == target.id) {
            targets.push(target.clone());
        }
        storage::atomic_write(
            &self.ledger_path(),
            &serde_json::to_vec(&targets).map_err(|_| {
                IdentityError::RepairRequired("trust target history cannot be saved")
            })?,
        )
    }

    /// Replacement must fail closed if any known target cannot be inspected.
    pub fn assert_removed(&self, expected_fingerprint: &str) -> Result<TrustRemovalGuard> {
        let lock = self.mutation_lock()?;
        if expected_fingerprint != self.fingerprint {
            return Err(IdentityError::InvalidInput(
                "issuer changed since native confirmation",
            ));
        }
        let status = self.status()?;
        if status.targets.is_empty()
            || status
                .targets
                .iter()
                .any(|target| !target.available || target.enrolled || target.message.is_some())
        {
            return Err(IdentityError::Trust("Remove this issuer from every listed browser store before replacing the identity; all stores must be readable.".to_owned()));
        }
        Ok(TrustRemovalGuard { _lock: lock })
    }

    fn push(&mut self, label: &str, store: Store) {
        let path = match &store {
            Store::Nss { directory, .. } => directory,
            Store::Keychain(path) => path,
        };
        let id = format!(
            "store-{:x}",
            Sha256::digest(path.as_os_str().as_encoded_bytes())
        );
        if !self.targets.iter().any(|target| target.id == id) {
            self.targets.push(Target {
                id,
                label: format!("{label}: {}", path.display()),
                store,
            });
        }
    }

    pub fn status(&self) -> Result<TrustStatus> {
        let targets = self.targets.iter().map(|target| {
            let available = match &target.store {
                Store::Nss { .. } => self.certutil.as_ref().is_some_and(|p| p.is_file()),
                Store::Keychain(path) => path.is_file() && Path::new("/usr/bin/security").is_file(),
            };
            let (enrolled, message) = if !available {
                (false, Some("Trust tool or browser store is unavailable. Provision it, then refresh setup.".to_owned()))
            } else { match self.enrolled(target) {
                Ok(value) => (value, None),
                Err(error) => (false, Some(error.to_string())),
            }};
            TrustTargetStatus { id: target.id.clone(), label: target.label.clone(), available, enrolled, message }
        }).collect();
        Ok(TrustStatus {
            fingerprint: self.fingerprint.clone(),
            expires_at: self.expires_at,
            targets,
        })
    }

    pub fn enroll(&self, target_id: &str, expected_fingerprint: &str) -> Result<TrustStatus> {
        let _lock = self.mutation_lock()?;
        if self.removal_only {
            return Err(IdentityError::RepairRequired(
                "damaged identity permits trust removal only; replace it before enrollment",
            ));
        }
        let target = self.confirmed_target(target_id, expected_fingerprint)?;
        if self.expires_at <= time::OffsetDateTime::now_utc().unix_timestamp() {
            return Err(IdentityError::RepairRequired(
                "expired issuer must be replaced before enrollment",
            ));
        }
        // Record before mutation so even an interrupted or partially successful
        // platform operation remains discoverable during uninstall/replacement.
        self.remember(target)?;
        match &target.store {
            Store::Nss { directory, create } => {
                let binary = self.nss_tool()?;
                if !directory.join("cert9.db").is_file() {
                    if !create {
                        return Err(IdentityError::Trust(
                            "Open this Firefox profile once, close it, then retry.".to_owned(),
                        ));
                    }
                    storage::private_directory(directory)?;
                    checked(
                        binary,
                        &[
                            "-N".into(),
                            "-d".into(),
                            nss_db(directory),
                            "--empty-password".into(),
                        ],
                    )?;
                }
                let present = self.nss_certificate(directory)?;
                if let Some(pem) = present {
                    self.assert_certificate(&pem)?;
                    checked(
                        binary,
                        &[
                            "-M".into(),
                            "-d".into(),
                            nss_db(directory),
                            "-n".into(),
                            self.nickname.clone().into(),
                            "-t".into(),
                            "C,,".into(),
                        ],
                    )?;
                } else {
                    checked(
                        binary,
                        &[
                            "-A".into(),
                            "-d".into(),
                            nss_db(directory),
                            "-n".into(),
                            self.nickname.clone().into(),
                            "-t".into(),
                            "C,,".into(),
                            "-i".into(),
                            self.root_path.clone().into_os_string(),
                        ],
                    )?;
                }
            }
            Store::Keychain(path) => {
                // No -d: per-user, never the system/admin trust domain. Never sudo.
                checked(
                    Path::new("/usr/bin/security"),
                    &[
                        "add-trusted-cert".into(),
                        "-r".into(),
                        "trustRoot".into(),
                        "-p".into(),
                        "ssl".into(),
                        "-k".into(),
                        path.clone().into_os_string(),
                        self.root_path.clone().into_os_string(),
                    ],
                )?;
            }
        }
        if !self.enrolled(target)? {
            return Err(IdentityError::Trust("Trust tool completed but the exact issuer is not trusted; close the browser and repair trust.".to_owned()));
        }
        self.status()
    }

    /// Repair re-applies the exact existing issuer, never a replacement root.
    pub fn repair(&self, target_id: &str, expected_fingerprint: &str) -> Result<TrustStatus> {
        self.enroll(target_id, expected_fingerprint)
    }

    pub fn remove(&self, target_id: &str, expected_fingerprint: &str) -> Result<TrustStatus> {
        let _lock = self.mutation_lock()?;
        let target = self.confirmed_target(target_id, expected_fingerprint)?;
        match &target.store {
            Store::Nss { directory, .. } => {
                if let Some(pem) = self.nss_certificate(directory)? {
                    self.assert_certificate(&pem)?;
                    checked(
                        self.nss_tool()?,
                        &[
                            "-D".into(),
                            "-d".into(),
                            nss_db(directory),
                            "-n".into(),
                            self.nickname.clone().into(),
                        ],
                    )?;
                }
            }
            Store::Keychain(path) => {
                // Remove user-domain trust even if its Keychain copy was removed.
                checked(
                    Path::new("/usr/bin/security"),
                    &[
                        "remove-trusted-cert".into(),
                        self.root_path.clone().into_os_string(),
                    ],
                )?;
                if self.keychain_contains(path)? {
                    checked(
                        Path::new("/usr/bin/security"),
                        &[
                            "delete-certificate".into(),
                            "-Z".into(),
                            self.fingerprint.clone().into(),
                            path.clone().into_os_string(),
                        ],
                    )?;
                }
            }
        }
        self.status()
    }

    fn confirmed_target(&self, id: &str, expected: &str) -> Result<&Target> {
        if expected != self.fingerprint {
            return Err(IdentityError::InvalidInput(
                "issuer changed since native confirmation",
            ));
        }
        // Trust tooling reads a public file. Verify it still contains exactly the
        // approved issuer immediately before invoking the tool.
        self.assert_certificate(&fs::read_to_string(&self.root_path)?)?;
        self.targets
            .iter()
            .find(|t| t.id == id)
            .ok_or(IdentityError::InvalidInput("unknown native trust target"))
    }
    fn mutation_lock(&self) -> Result<storage::DirectoryLock> {
        storage::lock_named(
            self.root_path
                .parent()
                .ok_or(IdentityError::InvalidInput("issuer path has no parent"))?,
            "trust.lock",
        )
    }
    fn assert_certificate(&self, pem: &str) -> Result<()> {
        if fingerprint(pem)? != self.fingerprint {
            return Err(IdentityError::Trust(
                "Certificate fingerprint mismatch; no trust was changed.".to_owned(),
            ));
        }
        Ok(())
    }
    fn nss_tool(&self) -> Result<&Path> {
        self.certutil.as_deref().ok_or_else(|| {
            IdentityError::Trust("NSS certutil is unavailable; provision it and retry.".to_owned())
        })
    }
    fn nss_certificate(&self, directory: &Path) -> Result<Option<String>> {
        if !directory.join("cert9.db").is_file() {
            return Ok(None);
        }
        let output = run(
            self.nss_tool()?,
            &[
                "-L".into(),
                "-d".into(),
                nss_db(directory),
                "-n".into(),
                self.nickname.clone().into(),
                "-a".into(),
            ],
        )?;
        if output.success {
            return Ok(Some(output.stdout));
        }
        // Only a missing nickname is absence; a locked/corrupt DB is an error.
        if output.stderr.contains("SEC_ERROR_UNKNOWN_CERT")
            || output.stderr.contains("PR_FILE_NOT_FOUND_ERROR")
        {
            checked(
                self.nss_tool()?,
                &["-L".into(), "-d".into(), nss_db(directory)],
            )?;
            Ok(None)
        } else {
            Err(IdentityError::Trust(
                "Cannot read browser certificate store; close the browser and retry.".to_owned(),
            ))
        }
    }
    fn enrolled(&self, target: &Target) -> Result<bool> {
        match &target.store {
            Store::Nss { directory, .. } => {
                let Some(pem) = self.nss_certificate(directory)? else {
                    return Ok(false);
                };
                self.assert_certificate(&pem)?;
                let output = checked(
                    self.nss_tool()?,
                    &["-L".into(), "-d".into(), nss_db(directory)],
                )?;
                Ok(output.lines().any(|line| {
                    line.strip_prefix(&self.nickname)
                        .is_some_and(|tail| tail.trim() == "C,,")
                }))
            }
            Store::Keychain(path) => {
                if !self.keychain_contains(path)? {
                    return Ok(false);
                }
                let output = run(
                    Path::new("/usr/bin/security"),
                    &[
                        "verify-cert".into(),
                        "-c".into(),
                        self.root_path.clone().into_os_string(),
                        "-p".into(),
                        "ssl".into(),
                        "-n".into(),
                        "-q".into(),
                        "-k".into(),
                        path.clone().into_os_string(),
                    ],
                )?;
                Ok(output.success)
            }
        }
    }
    fn keychain_contains(&self, path: &Path) -> Result<bool> {
        let output = run(
            Path::new("/usr/bin/security"),
            &[
                "find-certificate".into(),
                "-a".into(),
                "-p".into(),
                path.as_os_str().to_owned(),
            ],
        )?;
        if !output.success {
            return Err(IdentityError::Trust(
                "Cannot read login Keychain.".to_owned(),
            ));
        }
        Ok(output
            .stdout
            .split_inclusive("-----END CERTIFICATE-----")
            .any(|pem| fingerprint(pem.trim()).ok().as_deref() == Some(&self.fingerprint)))
    }
}

fn nss_db(path: &Path) -> OsString {
    let mut value = OsString::from("sql:");
    value.push(path);
    value
}

fn firefox_profiles(base: &Path, home: &Path) -> Result<Vec<(String, PathBuf)>> {
    let file = base.join("profiles.ini");
    if !file.is_file() {
        return Ok(Vec::new());
    }
    if fs::metadata(&file)?.len() > 256 * 1024 {
        return Err(IdentityError::Trust(
            "Firefox profile registry is too large.".to_owned(),
        ));
    }
    let text = fs::read_to_string(file)?;
    let mut sections: Vec<BTreeMap<String, String>> = Vec::new();
    let mut current = None;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') && line.ends_with(']') {
            current = if line.starts_with("[Profile") {
                sections.push(BTreeMap::new());
                Some(sections.len() - 1)
            } else {
                None
            };
        } else if let (Some(index), Some((key, value))) = (current, line.split_once('=')) {
            sections[index].insert(key.trim().to_owned(), value.trim().to_owned());
        }
    }
    let home = home.canonicalize()?;
    let mut profiles = Vec::new();
    for section in sections {
        let Some(path) = section.get("Path") else {
            continue;
        };
        let path = if section.get("IsRelative").is_some_and(|v| v == "0") {
            PathBuf::from(path)
        } else {
            base.join(path)
        };
        let Ok(path) = path.canonicalize() else {
            continue;
        };
        if path.starts_with(&home) && path.join("cert9.db").is_file() {
            profiles.push((
                section
                    .get("Name")
                    .cloned()
                    .unwrap_or_else(|| "profile".to_owned()),
                path,
            ));
        }
    }
    Ok(profiles)
}

struct CommandOutput {
    success: bool,
    stdout: String,
    stderr: String,
}
fn checked(binary: &Path, args: &[OsString]) -> Result<String> {
    let output = run(binary, args)?;
    if !output.success {
        return Err(IdentityError::Trust("Trust tool failed or authorization was cancelled; close the browser and retry native setup.".to_owned()));
    }
    Ok(output.stdout)
}
fn run(binary: &Path, args: &[OsString]) -> Result<CommandOutput> {
    let mut child = Command::new(binary)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("LC_ALL", "C")
        .spawn()?;
    // Drain concurrently so subprocess output cannot fill its pipe and deadlock.
    fn drain(stream: impl Read + Send + 'static) -> thread::JoinHandle<std::io::Result<String>> {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            stream.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
            if bytes.len() > 1024 * 1024 {
                return Err(std::io::Error::other("trust tool output limit exceeded"));
            }
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        })
    }
    let stdout = drain(
        child
            .stdout
            .take()
            .ok_or_else(|| std::io::Error::other("missing stdout"))?,
    );
    let stderr = drain(
        child
            .stderr
            .take()
            .ok_or_else(|| std::io::Error::other("missing stderr"))?,
    );
    let deadline = Instant::now() + Duration::from_secs(120);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(IdentityError::Trust(
                "Trust operation timed out; refresh setup before retrying.".to_owned(),
            ));
        }
        thread::sleep(Duration::from_millis(25));
    };
    Ok(CommandOutput {
        success: status.success(),
        stdout: stdout
            .join()
            .map_err(|_| std::io::Error::other("trust output reader failed"))??,
        stderr: stderr
            .join()
            .map_err(|_| std::io::Error::other("trust output reader failed"))??,
    })
}
