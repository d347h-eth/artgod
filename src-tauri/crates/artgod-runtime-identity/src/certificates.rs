use crate::{IdentityError, Result, storage};
use ::time::{Duration, OffsetDateTime};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose,
    GeneralSubtree, IsCa, Issuer, KeyPair, KeyUsagePurpose, NameConstraints,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::SystemTime,
};
use x509_parser::{
    extensions::{GeneralName, ParsedExtension},
    pem::parse_x509_pem,
    prelude::*,
};
use zeroize::{Zeroize, Zeroizing};

const IDENTITY_FILE: &str = "identity.json";
const PUBLIC_ROOT_FILE: &str = "issuer.pem";
const IDENTITY_VERSION: u32 = 1;
const DEFAULT_HOST: &str = "artgod.localhost";
pub(crate) const ISSUER_PREFIX: &str = "ArtGod Userland ";

/// Selects the public address independently of the random installation ID.
/// An explicit suffix isolates a development certificate and its trust ledger.
#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct BrowserHost(Option<String>);

impl BrowserHost {
    pub fn development(suffix: &str) -> Result<Self> {
        if validate_label(suffix).is_err() || suffix.len() > 63 - "artgod-".len() {
            return Err(IdentityError::InvalidInput(
                "Use 1 to 56 lowercase letters, digits or internal hyphens for the development hostname suffix",
            ));
        }
        Ok(Self(Some(suffix.to_owned())))
    }

    pub fn hostname(&self) -> String {
        match &self.0 {
            None => DEFAULT_HOST.to_owned(),
            Some(suffix) => format!("artgod-{suffix}.localhost"),
        }
    }

    pub fn directory(&self, security: &Path) -> PathBuf {
        match &self.0 {
            None => security.join("userland"),
            Some(suffix) => security.join(format!("userland-{suffix}")),
        }
    }

    fn from_hostname(hostname: &str) -> Result<Self> {
        if hostname == DEFAULT_HOST {
            return Ok(Self::default());
        }
        let suffix = hostname
            .strip_prefix("artgod-")
            .and_then(|s| s.strip_suffix(".localhost"))
            .ok_or(IdentityError::RepairRequired("invalid Userland hostname"))?;
        Self::development(suffix)
    }
}

const ROOT_DAYS: i64 = 365 * 3;
const LEAF_DAYS: i64 = 30;
const RENEW_BEFORE_DAYS: i64 = 7;
const CLOCK_SKEW_MINUTES: i64 = 5;
const RUNTIME_CONTRACT: &str = include_str!("../../../../shared/security/runtime-contract.json");

/// Deliberately not Debug or Serialize: contains private key material.
pub struct TlsIdentity {
    pub certificate_pem: String,
    pub private_key_pem: String,
    /// Exact DNS SAN. Also the principal used for a client identity.
    pub server_name: String,
}

impl TlsIdentity {
    pub fn principal(&self) -> &str {
        &self.server_name
    }
}

impl Drop for TlsIdentity {
    fn drop(&mut self) {
        self.private_key_pem.zeroize();
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserIdentitySummary {
    pub installation_id: String,
    pub hostname: String,
    pub root_fingerprint: String,
    pub root_expires_at: i64,
    pub leaf_expires_at: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StoredIdentity {
    version: u32,
    installation_id: String,
    root_certificate_pem: String,
    root_key_pem: Zeroizing<String>,
    leaf_certificate_pem: String,
    leaf_key_pem: Zeroizing<String>,
}

/// Stable installation identity, exclusively owned while this value is alive.
/// The private issuer is never handed to a child service or browser trust tool.
pub struct BrowserIdentity {
    directory: PathBuf,
    stored: StoredIdentity,
    summary: BrowserIdentitySummary,
    requested_host: BrowserHost,
    _lock: storage::DirectoryLock,
}

impl BrowserIdentity {
    pub fn load_or_create(directory: &Path) -> Result<Self> {
        Self::load_or_create_at(directory, SystemTime::now())
    }

    /// The clock parameter supports deterministic expiry/recovery verification.
    pub fn load_or_create_at(directory: &Path, clock: SystemTime) -> Result<Self> {
        Self::load(directory, clock, true, &BrowserHost::default())
    }

    pub fn load_or_create_for(directory: &Path, host: &BrowserHost) -> Result<Self> {
        Self::load(directory, SystemTime::now(), true, host)
    }

    /// Opens a valid stored identity even after expiry so native setup can remove
    /// its exact trust. It never silently replaces corrupt or missing secret state.
    pub fn load_for_repair(directory: &Path, host: &BrowserHost) -> Result<Self> {
        if !directory.join(IDENTITY_FILE).is_file() {
            return Err(IdentityError::RepairRequired("identity state is missing"));
        }
        Self::load(directory, SystemTime::now(), false, host)
    }

    /// Public recovery identity remains available if its secret bundle is damaged.
    pub fn public_summary(directory: &Path) -> Result<BrowserIdentitySummary> {
        let bytes = storage::read_private(&directory.join(PUBLIC_ROOT_FILE))?;
        let pem = std::str::from_utf8(&bytes)
            .map_err(|_| IdentityError::RepairRequired("invalid public issuer encoding"))?;
        validate_public_root(pem)
    }

    /// Native composition must first verify every remembered trust target is
    /// readable and no longer enrolled. The damaged bundle is replaced only after
    /// explicit fingerprint confirmation; old public issuer remains for cleanup.
    pub fn replace_damaged_after_trust_removal(
        directory: &Path,
        expected_fingerprint: &str,
        host: &BrowserHost,
    ) -> Result<Self> {
        storage::private_directory(directory)?;
        let lock = storage::lock_directory(directory)?;
        let previous = Self::public_summary(directory)?;
        if expected_fingerprint != previous.root_fingerprint {
            return Err(IdentityError::InvalidInput(
                "issuer changed since native confirmation",
            ));
        }
        let pem = storage::read_private(&directory.join(PUBLIC_ROOT_FILE))?;
        storage::atomic_write(
            &directory.join(format!("retired-{}.pem", previous.root_fingerprint)),
            &pem,
        )?;
        let generated = generate_browser(OffsetDateTime::now_utc(), host)?;
        save(directory, &generated)?;
        drop(lock);
        Self::load_or_create_for(directory, host)
    }

    fn load(directory: &Path, clock: SystemTime, renew: bool, host: &BrowserHost) -> Result<Self> {
        if !cfg!(unix) {
            return Err(IdentityError::InvalidInput(
                "private identity storage is currently supported on Linux and macOS",
            ));
        }
        storage::private_directory(directory)?;
        let lock = storage::lock_directory(directory)?;
        let file = directory.join(IDENTITY_FILE);
        let stored = if file.try_exists()? {
            serde_json::from_slice(&storage::read_private(&file)?).map_err(|_| {
                IdentityError::RepairRequired("stored identity is malformed; it was not replaced")
            })?
        } else {
            // A surviving root with missing secret state is recovery, not first setup.
            if directory.join(PUBLIC_ROOT_FILE).try_exists()? {
                return Err(IdentityError::RepairRequired(
                    "issuer exists but identity state is missing",
                ));
            }
            let generated = generate_browser(OffsetDateTime::from(clock), host)?;
            save(directory, &generated)?;
            generated
        };
        let summary = validate_browser(&stored)?;
        // Existing development data can still remove the old issuer before
        // explicitly replacing it. Never change the trusted address on load.
        if summary.hostname != host.hostname()
            && !(host.0.is_none()
                && summary.hostname == format!("artgod-{}.localhost", stored.installation_id))
        {
            return Err(IdentityError::RepairRequired(
                "unexpected hostname for the selected identity",
            ));
        }
        let mut identity = Self {
            directory: directory.to_owned(),
            requested_host: host.clone(),
            stored,
            summary,
            _lock: lock,
        };
        if renew {
            identity.renew_if_due(clock)?;
        }
        // Refresh only the public export after validating the complete private bundle.
        storage::atomic_write(
            &identity.root_certificate_path(),
            identity.root_certificate_pem().as_bytes(),
        )?;
        Ok(identity)
    }

    pub fn hostname(&self) -> &str {
        &self.summary.hostname
    }
    pub fn installation_id(&self) -> &str {
        &self.summary.installation_id
    }
    pub fn root_certificate_pem(&self) -> &str {
        &self.stored.root_certificate_pem
    }
    pub(crate) fn leaf_certificate_pem(&self) -> &str {
        &self.stored.leaf_certificate_pem
    }
    pub fn root_certificate_path(&self) -> PathBuf {
        self.directory.join(PUBLIC_ROOT_FILE)
    }
    pub fn root_fingerprint(&self) -> &str {
        &self.summary.root_fingerprint
    }
    pub fn summary(&self) -> BrowserIdentitySummary {
        self.summary.clone()
    }

    pub fn server_material(&self) -> TlsIdentity {
        TlsIdentity {
            certificate_pem: self.stored.leaf_certificate_pem.clone(),
            private_key_pem: self.stored.leaf_key_pem.to_string(),
            server_name: self.hostname().to_owned(),
        }
    }

    /// Renews a leaf under the exact enrolled issuer. The caller must replace its
    /// active TLS resolver material when true; this never changes browser trust.
    pub fn renew_if_due(&mut self, clock: SystemTime) -> Result<bool> {
        let now = OffsetDateTime::from(clock);
        let root_der = pem_der(&self.stored.root_certificate_pem)?;
        let (_, root) = parse_x509_certificate(&root_der)
            .map_err(|_| IdentityError::RepairRequired("invalid issuer certificate"))?;
        if now.unix_timestamp() < root.validity().not_before.timestamp() {
            return Err(IdentityError::RepairRequired(
                "system clock predates this installation identity",
            ));
        }
        if now.unix_timestamp() >= self.summary.root_expires_at {
            return Err(IdentityError::RepairRequired(
                "installation issuer expired; remove its trust and replace the identity in native setup",
            ));
        }
        // A renewed leaf starts later than its original installation issuer.
        let leaf_der = pem_der(&self.stored.leaf_certificate_pem)?;
        let (_, leaf) = parse_x509_certificate(&leaf_der)
            .map_err(|_| IdentityError::RepairRequired("invalid browser certificate"))?;
        if now.unix_timestamp() < leaf.validity().not_before.timestamp() {
            return Err(IdentityError::RepairRequired(
                "system clock predates this browser certificate",
            ));
        }
        if self.summary.leaf_expires_at > (now + Duration::days(RENEW_BEFORE_DAYS)).unix_timestamp()
        {
            return Ok(false);
        }
        let deadline = (now + Duration::days(LEAF_DAYS))
            .unix_timestamp()
            .min(self.summary.root_expires_at);
        if deadline <= (now + Duration::days(RENEW_BEFORE_DAYS)).unix_timestamp() {
            return Err(IdentityError::RepairRequired(
                "installation issuer requires replacement before another leaf can be issued",
            ));
        }
        let issuer = Issuer::from_ca_cert_pem(
            &self.stored.root_certificate_pem,
            KeyPair::from_pem(&self.stored.root_key_pem)?,
        )?;
        let mut leaf = issue(
            &issuer,
            self.hostname(),
            now,
            OffsetDateTime::from_unix_timestamp(deadline)
                .map_err(|_| IdentityError::InvalidInput("invalid certificate expiry"))?,
            ExtendedKeyUsagePurpose::ServerAuth,
        )?;
        // Keep serving the previous material if renewal cannot be persisted.
        // Swap only the leaf so neither key needs an extra copy.
        let mut swap_leaf = |stored: &mut StoredIdentity| {
            std::mem::swap(&mut stored.leaf_certificate_pem, &mut leaf.certificate_pem);
            std::mem::swap(&mut *stored.leaf_key_pem, &mut leaf.private_key_pem);
        };
        swap_leaf(&mut self.stored);
        match validate_browser(&self.stored).and_then(|summary| {
            save(&self.directory, &self.stored)?;
            Ok(summary)
        }) {
            Ok(summary) => self.summary = summary,
            Err(error) => {
                swap_leaf(&mut self.stored);
                return Err(error);
            }
        }
        Ok(true)
    }

    /// Explicit destructive identity recovery. Native composition must first stop
    /// the gateway, revoke sessions, and remove this fingerprint from every enrolled
    /// store. The old public issuer is retained for manual cleanup/recovery.
    pub fn replace_after_trust_removal(&mut self, expected_fingerprint: &str) -> Result<()> {
        if expected_fingerprint != self.root_fingerprint() {
            return Err(IdentityError::InvalidInput(
                "issuer changed since native confirmation",
            ));
        }
        let previous = self
            .directory
            .join(format!("retired-{}.pem", self.root_fingerprint()));
        storage::atomic_write(&previous, self.root_certificate_pem().as_bytes())?;
        let generated = generate_browser(OffsetDateTime::now_utc(), &self.requested_host)?;
        let summary = validate_browser(&generated)?;
        save(&self.directory, &generated)?;
        self.stored = generated;
        self.summary = summary;
        Ok(())
    }
}

/// Per-runtime private PKI. Its CA is never a browser/OS enrollment candidate.
pub struct RuntimeIdentity {
    epoch: String,
    certificate_pem: String,
    issuer: Issuer<'static, KeyPair>,
    created: OffsetDateTime,
    expires: OffsetDateTime,
    suffix: String,
}

impl RuntimeIdentity {
    pub const DEFAULT_LIFETIME_DAYS: u64 = 365;
    pub const MAX_LIFETIME_DAYS: u64 = 3650;

    pub fn new(epoch: &str) -> Result<Self> {
        Self::with_lifetime_days(epoch, Self::DEFAULT_LIFETIME_DAYS)
    }

    /// All certificates issued for the epoch share its original expiry.
    pub fn with_lifetime_days(epoch: &str, days: u64) -> Result<Self> {
        validate_label(epoch)?;
        if !(1..=Self::MAX_LIFETIME_DAYS).contains(&days) {
            return Err(IdentityError::InvalidInput(
                "runtime identity lifetime must be between 1 and 3650 days",
            ));
        }
        let now = OffsetDateTime::now_utc();
        let expires = now + Duration::days(days as i64);
        let contract: serde_json::Value = serde_json::from_str(RUNTIME_CONTRACT)
            .map_err(|_| IdentityError::InvalidInput("invalid compiled runtime contract"))?;
        let principal_suffix =
            contract["tls"]["principalSuffix"]
                .as_str()
                .ok_or(IdentityError::InvalidInput(
                    "missing runtime principal suffix",
                ))?;
        for label in principal_suffix.split('.') {
            validate_label(label)?;
        }
        let suffix = format!("{epoch}.{principal_suffix}");
        let key = KeyPair::generate()?;
        let params = ca_params(
            &format!("ArtGod runtime {epoch}"),
            &suffix,
            false,
            now,
            expires,
        )?;
        let certificate_pem = params.self_signed(&key)?.pem();
        Ok(Self {
            epoch: epoch.to_owned(),
            certificate_pem,
            issuer: Issuer::new(params, key),
            created: now,
            expires,
            suffix: principal_suffix.to_owned(),
        })
    }
    pub fn ca_certificate_pem(&self) -> &str {
        &self.certificate_pem
    }
    pub fn expires_at(&self) -> i64 {
        self.expires.unix_timestamp()
    }
    /// The CA and all service certificates share one epoch validity window.
    pub fn not_before(&self) -> i64 {
        certificate_start(self.created).unix_timestamp()
    }
    pub fn principal(&self, role: &str) -> Result<String> {
        validate_label(role)?;
        Ok(format!("{role}.{}.{}", self.epoch, self.suffix))
    }
    pub fn issue_server(&self, role: &str) -> Result<TlsIdentity> {
        issue(
            &self.issuer,
            &self.principal(role)?,
            self.created,
            self.expires,
            ExtendedKeyUsagePurpose::ServerAuth,
        )
    }
    pub fn issue_client(&self, role: &str) -> Result<TlsIdentity> {
        issue(
            &self.issuer,
            &self.principal(role)?,
            self.created,
            self.expires,
            ExtendedKeyUsagePurpose::ClientAuth,
        )
    }
}

fn validate_label(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 63
        || value.starts_with('-')
        || value.ends_with('-')
        || !value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(IdentityError::InvalidInput(
            "runtime epoch and role must be lowercase DNS labels",
        ));
    }
    Ok(())
}

fn certificate_start(created: OffsetDateTime) -> OffsetDateTime {
    created - Duration::minutes(CLOCK_SKEW_MINUTES)
}

fn ca_params(
    label: &str,
    hostname: &str,
    exact: bool,
    now: OffsetDateTime,
    expires: OffsetDateTime,
) -> Result<CertificateParams> {
    let mut params = CertificateParams::default();
    params.distinguished_name = DistinguishedName::new();
    params.distinguished_name.push(DnType::CommonName, label);
    params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    params.not_before = certificate_start(now);
    params.not_after = expires;
    let mut excluded = vec![
        GeneralSubtree::IpAddress(
            "0.0.0.0/0"
                .parse()
                .map_err(|_| IdentityError::InvalidInput("IPv4 constraint"))?,
        ),
        GeneralSubtree::IpAddress(
            "::/0"
                .parse()
                .map_err(|_| IdentityError::InvalidInput("IPv6 constraint"))?,
        ),
    ];
    if exact {
        excluded.push(GeneralSubtree::DnsName(format!(".{hostname}")));
    }
    params.name_constraints = Some(NameConstraints {
        permitted_subtrees: vec![GeneralSubtree::DnsName(hostname.to_owned())],
        excluded_subtrees: excluded,
    });
    Ok(params)
}

fn issue(
    issuer: &Issuer<'_, KeyPair>,
    hostname: &str,
    now: OffsetDateTime,
    expires: OffsetDateTime,
    usage: ExtendedKeyUsagePurpose,
) -> Result<TlsIdentity> {
    let key = KeyPair::generate()?;
    let mut params = CertificateParams::new(vec![hostname.to_owned()])?;
    params.distinguished_name = DistinguishedName::new();
    params.distinguished_name.push(DnType::CommonName, hostname);
    params.not_before = certificate_start(now);
    params.not_after = expires;
    params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![usage];
    Ok(TlsIdentity {
        certificate_pem: params.signed_by(&key, issuer)?.pem(),
        private_key_pem: key.serialize_pem(),
        server_name: hostname.to_owned(),
    })
}

fn generate_browser(now: OffsetDateTime, host: &BrowserHost) -> Result<StoredIdentity> {
    let id = storage::random_id();
    let hostname = host.hostname();
    let key = KeyPair::generate()?;
    let params = ca_params(
        &format!("{ISSUER_PREFIX}{id}"),
        &hostname,
        true,
        now,
        now + Duration::days(ROOT_DAYS),
    )?;
    let root_certificate_pem = params.self_signed(&key)?.pem();
    let root_key_pem = Zeroizing::new(key.serialize_pem());
    let issuer = Issuer::new(params, key);
    let leaf = issue(
        &issuer,
        &hostname,
        now,
        now + Duration::days(LEAF_DAYS),
        ExtendedKeyUsagePurpose::ServerAuth,
    )?;
    Ok(StoredIdentity {
        version: IDENTITY_VERSION,
        installation_id: id,
        root_certificate_pem,
        root_key_pem,
        leaf_certificate_pem: leaf.certificate_pem.clone(),
        leaf_key_pem: Zeroizing::new(leaf.private_key_pem.clone()),
    })
}

fn save(directory: &Path, stored: &StoredIdentity) -> Result<()> {
    let json = Zeroizing::new(
        serde_json::to_vec(stored)
            .map_err(|_| IdentityError::RepairRequired("identity encoding failed"))?,
    );
    storage::atomic_write(&directory.join(IDENTITY_FILE), &json)?;
    storage::atomic_write(
        &directory.join(PUBLIC_ROOT_FILE),
        stored.root_certificate_pem.as_bytes(),
    )
}

pub(crate) fn pem_der(pem: &str) -> Result<Vec<u8>> {
    let (rest, parsed) = parse_x509_pem(pem.as_bytes())
        .map_err(|_| IdentityError::RepairRequired("invalid PEM certificate"))?;
    if parsed.label != "CERTIFICATE" || rest.iter().any(|b| !b.is_ascii_whitespace()) {
        return Err(IdentityError::RepairRequired(
            "expected exactly one certificate",
        ));
    }
    Ok(parsed.contents)
}

pub(crate) fn fingerprint(pem: &str) -> Result<String> {
    Ok(Sha256::digest(pem_der(pem)?)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

fn validate_browser(stored: &StoredIdentity) -> Result<BrowserIdentitySummary> {
    if stored.version != IDENTITY_VERSION
        || stored.installation_id.len() != 32
        || !stored
            .installation_id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(IdentityError::RepairRequired(
            "unknown identity format or installation ID",
        ));
    }
    let root_der = pem_der(&stored.root_certificate_pem)?;
    let leaf_der = pem_der(&stored.leaf_certificate_pem)?;
    let (_, root) = parse_x509_certificate(&root_der)
        .map_err(|_| IdentityError::RepairRequired("issuer cannot be parsed"))?;
    let (_, leaf) = parse_x509_certificate(&leaf_der)
        .map_err(|_| IdentityError::RepairRequired("server certificate cannot be parsed"))?;
    root.verify_signature(None)
        .map_err(|_| IdentityError::RepairRequired("issuer signature is invalid"))?;
    leaf.verify_signature(Some(root.public_key()))
        .map_err(|_| {
            IdentityError::RepairRequired("server certificate belongs to another issuer")
        })?;
    let root_key = KeyPair::from_pem(&stored.root_key_pem)?;
    let leaf_key = KeyPair::from_pem(&stored.leaf_key_pem)?;
    if root.public_key().subject_public_key.data.as_ref() != root_key.public_key_raw()
        || leaf.public_key().subject_public_key.data.as_ref() != leaf_key.public_key_raw()
    {
        return Err(IdentityError::RepairRequired(
            "certificate and private key do not match",
        ));
    }
    let public = validate_public_root(&stored.root_certificate_pem)?;
    if public.installation_id != stored.installation_id {
        return Err(IdentityError::RepairRequired(
            "issuer belongs to another installation",
        ));
    }
    let sans = leaf
        .subject_alternative_name()
        .map_err(|_| IdentityError::RepairRequired("invalid server SAN"))?
        .ok_or(IdentityError::RepairRequired("missing server SAN"))?;
    let eku = leaf
        .extended_key_usage()
        .map_err(|_| IdentityError::RepairRequired("invalid server usage"))?
        .ok_or(IdentityError::RepairRequired("missing server usage"))?;
    if sans.value.general_names != [GeneralName::DNSName(&public.hostname)]
        || !eku.value.server_auth
        || eku.value.client_auth
        || eku.value.any
        || eku.value.code_signing
        || eku.value.email_protection
        || eku.value.time_stamping
        || eku.value.ocsp_signing
        || !eku.value.other.is_empty()
        || leaf.is_ca()
        || leaf.validity().not_after.timestamp() > root.validity().not_after.timestamp()
    {
        return Err(IdentityError::RepairRequired(
            "server certificate violates installation identity policy",
        ));
    }
    Ok(BrowserIdentitySummary {
        leaf_expires_at: leaf.validity().not_after.timestamp(),
        ..public
    })
}

pub(crate) fn validate_public_root(pem: &str) -> Result<BrowserIdentitySummary> {
    let der = pem_der(pem)?;
    let (_, root) = parse_x509_certificate(&der)
        .map_err(|_| IdentityError::RepairRequired("issuer cannot be parsed"))?;
    root.verify_signature(None)
        .map_err(|_| IdentityError::RepairRequired("issuer signature is invalid"))?;
    let common_name = root
        .subject()
        .iter_common_name()
        .next()
        .and_then(|name| name.as_str().ok())
        .ok_or(IdentityError::RepairRequired(
            "issuer installation name is missing",
        ))?;
    let id = common_name
        .strip_prefix(ISSUER_PREFIX)
        .ok_or(IdentityError::RepairRequired(
            "issuer installation name is invalid",
        ))?;
    if id.len() != 32
        || !id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(IdentityError::RepairRequired(
            "issuer installation ID is invalid",
        ));
    }
    let basic = root
        .basic_constraints()
        .map_err(|_| IdentityError::RepairRequired("invalid issuer constraints"))?
        .ok_or(IdentityError::RepairRequired("missing issuer constraints"))?;
    if !basic.critical || !basic.value.ca || basic.value.path_len_constraint != Some(0) {
        return Err(IdentityError::RepairRequired(
            "issuer allows unintended subordinate authorities",
        ));
    }
    let constraints = root
        .name_constraints()
        .map_err(|_| IdentityError::RepairRequired("invalid issuer name constraints"))?
        .ok_or(IdentityError::RepairRequired(
            "missing issuer name constraints",
        ))?;
    let permitted = constraints
        .value
        .permitted_subtrees
        .as_ref()
        .ok_or(IdentityError::RepairRequired("missing permitted hostname"))?;
    let excluded = constraints
        .value
        .excluded_subtrees
        .as_ref()
        .ok_or(IdentityError::RepairRequired("missing excluded identities"))?;
    let [allowed] = permitted.as_slice() else {
        return Err(IdentityError::RepairRequired(
            "expected one permitted hostname",
        ));
    };
    let GeneralName::DNSName(name) = allowed.base else {
        return Err(IdentityError::RepairRequired(
            "expected a permitted DNS hostname",
        ));
    };
    let hostname = BrowserHost::from_hostname(name)?.hostname();
    if !constraints.critical
        || excluded.len() != 3
        || !excluded
            .iter()
            .any(|v| v.base == GeneralName::DNSName(&format!(".{hostname}")))
        || !excluded
            .iter()
            .any(|v| v.base == GeneralName::IPAddress(&[0; 8]))
        || !excluded
            .iter()
            .any(|v| v.base == GeneralName::IPAddress(&[0; 32]))
    {
        return Err(IdentityError::RepairRequired(
            "issuer authority is not limited to this installation hostname",
        ));
    }
    let key_usage = root
        .key_usage()
        .map_err(|_| IdentityError::RepairRequired("invalid issuer key usage"))?
        .ok_or(IdentityError::RepairRequired("missing issuer key usage"))?;
    if !key_usage.value.key_cert_sign()
        || !key_usage.value.crl_sign()
        || root
            .extensions()
            .iter()
            .any(|e| matches!(e.parsed_extension(), ParsedExtension::ParseError { .. }))
    {
        return Err(IdentityError::RepairRequired(
            "issuer certificate violates installation identity policy",
        ));
    }
    Ok(BrowserIdentitySummary {
        installation_id: id.to_owned(),
        hostname,
        root_fingerprint: fingerprint(pem)?,
        root_expires_at: root.validity().not_after.timestamp(),
        leaf_expires_at: 0,
    })
}
