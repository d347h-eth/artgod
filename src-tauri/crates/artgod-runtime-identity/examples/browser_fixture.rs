//! Synthetic browser fixture only. Run against a fresh worktree tmp directory.
use artgod_runtime_identity::{
    BrowserIdentity,
    trust::{TrustManager, TrustPaths},
};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair, KeyUsagePurpose, SanType,
};
use serde_json::json;
use std::{fs, path::PathBuf};
#[path = "../tests/support/mod.rs"]
mod support;
use support::{test_certutil, test_certutil_command};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let directory = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("fresh fixture directory required")?,
    );
    fs::create_dir(&directory)?;
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
    let directory = directory.canonicalize()?;
    let identity = BrowserIdentity::load_or_create(&directory.join("identity"))?;
    let material = identity.server_material();
    fs::write(directory.join("server.pem"), &material.certificate_pem)?;
    fs::write(directory.join("server-key.pem"), &material.private_key_pem)?;
    fs::set_permissions(
        directory.join("server-key.pem"),
        fs::Permissions::from_mode(0o600),
    )?;
    fs::write(directory.join("root.pem"), identity.root_certificate_pem())?;
    // Only this freshly generated fixture's issuer is opened; no production key
    // export API is exposed by the crate.
    let stored: serde_json::Value =
        serde_json::from_slice(&fs::read(directory.join("identity/identity.json"))?)?;
    let key_pem = stored["root_key_pem"]
        .as_str()
        .ok_or("fixture issuer key missing")?;
    let issuer =
        Issuer::from_ca_cert_pem(identity.root_certificate_pem(), KeyPair::from_pem(key_pem)?)?;
    let mut unconstrained = CertificateParams::default();
    unconstrained.distinguished_name = DistinguishedName::new();
    unconstrained.distinguished_name.push(
        DnType::CommonName,
        format!("ArtGod Userland {}", identity.installation_id()),
    );
    unconstrained.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    unconstrained.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    unconstrained.not_before = ::time::OffsetDateTime::now_utc() - ::time::Duration::minutes(5);
    unconstrained.not_after = ::time::OffsetDateTime::now_utc() + ::time::Duration::days(1);
    fs::write(
        directory.join("control-root.pem"),
        unconstrained
            .self_signed(&KeyPair::from_pem(key_pem)?)?
            .pem(),
    )?;
    let child_host = format!("child.{}", identity.hostname());
    for (label, name, ip) in [
        ("other", "unrelated.localhost", false),
        ("subdomain", child_host.as_str(), false),
        ("ip", "127.0.0.1", true),
        ("ip6", "::1", true),
    ] {
        let key = KeyPair::generate()?;
        let mut params = CertificateParams::new(vec![])?;
        params.subject_alt_names = vec![if ip {
            SanType::IpAddress(name.parse()?)
        } else {
            SanType::DnsName(name.try_into()?)
        }];
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        params.not_before = ::time::OffsetDateTime::now_utc() - ::time::Duration::minutes(5);
        params.not_after = ::time::OffsetDateTime::now_utc() + ::time::Duration::days(1);
        fs::write(
            directory.join(format!("{label}.pem")),
            params.signed_by(&key, &issuer)?.pem(),
        )?;
        fs::write(
            directory.join(format!("{label}-key.pem")),
            key.serialize_pem(),
        )?;
        fs::set_permissions(
            directory.join(format!("{label}-key.pem")),
            fs::Permissions::from_mode(0o600),
        )?;
    }
    let home = directory.join("browser-home");
    fs::create_dir(&home)?;
    let firefox_base = home.join(".mozilla/firefox");
    let firefox_profile = firefox_base.join("fixture");
    fs::create_dir_all(&firefox_profile)?;
    if !test_certutil_command()
        .args(["-N", "-d"])
        .arg(format!("sql:{}", firefox_profile.display()))
        .arg("--empty-password")
        .status()?
        .success()
    {
        return Err("NSS initialization failed".into());
    }
    fs::write(
        firefox_base.join("profiles.ini"),
        "[Profile0]\nName=Fixture\nIsRelative=1\nPath=fixture\n",
    )?;
    let paths = || TrustPaths {
        home: home.clone(),
        data_home: None,
        certutil: Some(test_certutil()),
    };
    // Exercise a clean reinstall against both actual browser databases.
    let previous = BrowserIdentity::load_or_create(&directory.join("previous"))?;
    let old_manager = TrustManager::discover(&previous, paths())?;
    for target in old_manager.status()?.targets {
        old_manager.enroll(&target.id, previous.root_fingerprint())?;
    }
    let manager = TrustManager::discover(&identity, paths())?;
    for target in manager.status()?.targets {
        let [old] = target.conflicts.as_slice() else {
            return Err("Expected one previous ArtGod issuer".into());
        };
        manager.resolve_conflict(
            &target.id,
            identity.root_fingerprint(),
            &old.fingerprint,
            true,
        )?;
    }
    let control = directory.join("control-nss");
    fs::create_dir(&control)?;
    if !test_certutil_command()
        .args(["-N", "-d"])
        .arg(format!("sql:{}", control.display()))
        .arg("--empty-password")
        .status()?
        .success()
    {
        return Err("NSS control initialization failed".into());
    }
    if !test_certutil_command()
        .args(["-A", "-d"])
        .arg(format!("sql:{}", control.display()))
        .args(["-n", "Unconstrained fixture control", "-t", "C,,", "-i"])
        .arg(directory.join("control-root.pem"))
        .status()?
        .success()
    {
        return Err("NSS control enrollment failed".into());
    }
    println!(
        "{}",
        json!({"hostname": identity.hostname(), "fingerprint": identity.root_fingerprint(), "firefoxProfile": firefox_profile, "chromiumNss": home.join(".local/share/pki/nssdb"), "controlNss": control, "trust": manager.status()?})
    );
    Ok(())
}
