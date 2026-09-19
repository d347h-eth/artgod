use artgod_runtime_identity::{
    BrowserIdentity, RuntimeIdentity,
    trust::{TrustManager, TrustPaths},
};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use x509_parser::{pem::parse_x509_pem, prelude::parse_x509_certificate};

fn test_directory() -> PathBuf {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tmp/runtime-identity/tests");
    fs::create_dir_all(&base).unwrap();
    // Retain artifacts under the worktree for diagnosis; never touch host stores.
    let directory = tempfile::Builder::new()
        .prefix("identity-")
        .tempdir_in(base)
        .unwrap()
        .keep();
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();
    directory
}

#[test]
fn stable_root_renewal_and_exclusive_storage() {
    let dir = test_directory();
    let now = SystemTime::now();
    let mut identity = BrowserIdentity::load_or_create_at(&dir, now).unwrap();
    let root = identity.root_fingerprint().to_owned();
    let hostname = identity.hostname().to_owned();
    let original_leaf = identity.server_material().certificate_pem.clone();
    assert!(
        BrowserIdentity::load_or_create(&dir).is_err(),
        "must have one identity owner"
    );
    assert!(
        !identity
            .renew_if_due(now + Duration::from_secs(3600))
            .unwrap()
    );
    assert!(
        identity
            .renew_if_due(now + Duration::from_secs(25 * 86400))
            .unwrap()
    );
    assert_eq!(identity.root_fingerprint(), root);
    assert_eq!(identity.hostname(), hostname);
    assert_ne!(identity.server_material().certificate_pem, original_leaf);
    drop(identity);
    let reloaded =
        BrowserIdentity::load_or_create_at(&dir, now + Duration::from_secs(26 * 86400)).unwrap();
    assert_eq!(reloaded.root_fingerprint(), root);
    assert_eq!(reloaded.hostname(), hostname);
}

#[test]
fn corrupt_or_missing_secrets_never_silently_replace_enrolled_identity() {
    let dir = test_directory();
    let identity = BrowserIdentity::load_or_create(&dir).unwrap();
    let root = fs::read(identity.root_certificate_path()).unwrap();
    drop(identity);
    fs::write(dir.join("identity.json"), b"broken").unwrap();
    assert!(BrowserIdentity::load_or_create(&dir).is_err());
    assert_eq!(fs::read(dir.join("issuer.pem")).unwrap(), root);
    fs::rename(dir.join("identity.json"), dir.join("saved-broken-state")).unwrap();
    assert!(BrowserIdentity::load_or_create(&dir).is_err());
    assert_eq!(fs::read(dir.join("issuer.pem")).unwrap(), root);
}

#[test]
fn key_substitution_is_rejected_and_expiry_remains_repairable() {
    let dir = test_directory();
    let now = SystemTime::now();
    let identity = BrowserIdentity::load_or_create_at(&dir, now).unwrap();
    let root = identity.root_fingerprint().to_owned();
    drop(identity);
    assert!(
        BrowserIdentity::load_or_create_at(&dir, now + Duration::from_secs(4 * 365 * 86400))
            .is_err()
    );
    let mut repair = BrowserIdentity::load_for_repair(&dir).unwrap();
    assert_eq!(repair.root_fingerprint(), root);
    assert!(repair.replace_after_trust_removal("wrong").is_err());
    repair.replace_after_trust_removal(&root).unwrap();
    assert_ne!(repair.root_fingerprint(), root);
    assert!(dir.join(format!("retired-{root}.pem")).exists());
    drop(repair);
    let mut bundle: serde_json::Value =
        serde_json::from_slice(&fs::read(dir.join("identity.json")).unwrap()).unwrap();
    bundle["leaf_key_pem"] =
        serde_json::Value::String(rcgen::KeyPair::generate().unwrap().serialize_pem());
    fs::write(
        dir.join("identity.json"),
        serde_json::to_vec(&bundle).unwrap(),
    )
    .unwrap();
    assert!(BrowserIdentity::load_or_create(&dir).is_err());
}

#[test]
fn runtime_roles_epochs_and_usage_are_distinct() {
    let first = RuntimeIdentity::new("first-epoch").unwrap();
    let second = RuntimeIdentity::new("second-epoch").unwrap();
    assert_ne!(first.ca_certificate_pem(), second.ca_certificate_pem());
    let server = first.issue_server("backend").unwrap();
    let client = first.issue_client("backend").unwrap();
    assert_eq!(server.server_name, client.server_name);
    assert_ne!(server.private_key_pem, client.private_key_pem);
    for (material, is_server) in [(&server, true), (&client, false)] {
        let (_, pem) = parse_x509_pem(material.certificate_pem.as_bytes()).unwrap();
        let (_, cert) = parse_x509_certificate(&pem.contents).unwrap();
        let eku = cert.extended_key_usage().unwrap().unwrap();
        assert_eq!(eku.value.server_auth, is_server);
        assert_eq!(eku.value.client_auth, !is_server);
        let names = cert.subject_alternative_name().unwrap().unwrap();
        assert_eq!(names.value.general_names.len(), 1);
    }
    for invalid in [
        "",
        "Backend",
        "backend.example",
        "-backend",
        "backend-",
        "backend\nadmin",
    ] {
        assert!(first.issue_client(invalid).is_err());
    }
}

#[test]
fn private_permissions_and_symlinks_are_rejected() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let dir = test_directory();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(BrowserIdentity::load_or_create(&dir).is_err());
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    let outside = test_directory();
    fs::write(outside.join("identity.json"), "sentinel").unwrap();
    symlink(outside.join("identity.json"), dir.join("identity.json")).unwrap();
    assert!(BrowserIdentity::load_or_create(&dir).is_err());
    assert_eq!(
        fs::read_to_string(outside.join("identity.json")).unwrap(),
        "sentinel"
    );
}

#[test]
fn isolated_nss_enroll_repair_remove_preserves_unrelated_trust() {
    let base = test_directory();
    let home = base.join("browser-home");
    fs::create_dir(&home).unwrap();
    let identity = BrowserIdentity::load_or_create(&base.join("identity")).unwrap();
    let unrelated = BrowserIdentity::load_or_create(&base.join("unrelated")).unwrap();
    let paths = || TrustPaths {
        home: home.clone(),
        data_home: None,
        certutil: Some("/usr/bin/certutil".into()),
    };
    let manager = TrustManager::discover(&identity, paths()).unwrap();
    let status = manager.status().unwrap();
    let target = &status.targets[0].id;
    assert!(!status.targets[0].enrolled);
    assert!(
        !home.join(".local/share/pki/nssdb").exists(),
        "discovery must not initialize stores"
    );
    assert!(manager.enroll(target, "stale-confirmation").is_err());
    assert!(
        manager
            .enroll("attacker-selected-path", identity.root_fingerprint())
            .is_err()
    );
    let status = manager.enroll(target, identity.root_fingerprint()).unwrap();
    assert!(status.targets[0].enrolled);
    let other = TrustManager::discover(&unrelated, paths()).unwrap();
    assert!(
        other
            .enroll(target, unrelated.root_fingerprint())
            .unwrap()
            .targets[0]
            .enrolled
    );
    assert!(
        manager
            .repair(target, identity.root_fingerprint())
            .unwrap()
            .targets[0]
            .enrolled
    );
    assert!(
        !manager
            .remove(target, identity.root_fingerprint())
            .unwrap()
            .targets[0]
            .enrolled
    );
    assert!(other.status().unwrap().targets[0].enrolled);
    assert!(
        !manager
            .remove(target, identity.root_fingerprint())
            .unwrap()
            .targets[0]
            .enrolled
    );
}

#[test]
fn public_export_substitution_cannot_enroll_another_issuer() {
    let base = test_directory();
    let home = base.join("browser-home");
    fs::create_dir(&home).unwrap();
    let identity = BrowserIdentity::load_or_create(&base.join("identity")).unwrap();
    let other = BrowserIdentity::load_or_create(&base.join("other")).unwrap();
    let manager = TrustManager::discover(
        &identity,
        TrustPaths {
            home,
            data_home: None,
            certutil: Some("/usr/bin/certutil".into()),
        },
    )
    .unwrap();
    let target = manager.status().unwrap().targets[0].id.clone();
    fs::write(
        identity.root_certificate_path(),
        other.root_certificate_pem(),
    )
    .unwrap();
    assert!(
        manager
            .enroll(&target, identity.root_fingerprint())
            .is_err()
    );
    assert!(!manager.status().unwrap().targets[0].enrolled);
}

#[test]
fn damaged_identity_allows_only_removal_until_verified_replacement() {
    let base = test_directory();
    let home = base.join("browser-home");
    fs::create_dir(&home).unwrap();
    let directory = base.join("identity");
    let identity = BrowserIdentity::load_or_create(&directory).unwrap();
    let fingerprint = identity.root_fingerprint().to_owned();
    let paths = || TrustPaths {
        home: home.clone(),
        data_home: None,
        certutil: Some("/usr/bin/certutil".into()),
    };
    let manager = TrustManager::discover(&identity, paths()).unwrap();
    let target = manager.status().unwrap().targets[0].id.clone();
    manager.enroll(&target, &fingerprint).unwrap();
    drop(identity);
    fs::write(directory.join("identity.json"), "damaged secret bundle").unwrap();
    let removal = TrustManager::discover_for_removal(&directory, paths()).unwrap();
    assert!(removal.enroll(&target, &fingerprint).is_err());
    assert!(removal.assert_removed(&fingerprint).is_err());
    removal.remove(&target, &fingerprint).unwrap();
    removal.assert_removed(&fingerprint).unwrap();
    let no_tool = TrustManager::discover_for_removal(
        &directory,
        TrustPaths {
            home,
            data_home: None,
            certutil: None,
        },
    )
    .unwrap();
    assert!(
        no_tool.assert_removed(&fingerprint).is_err(),
        "unknown trust is never absence"
    );
    let replacement =
        BrowserIdentity::replace_damaged_after_trust_removal(&directory, &fingerprint).unwrap();
    assert_ne!(replacement.root_fingerprint(), fingerprint);
}

#[test]
fn enrolled_firefox_profile_remains_discoverable_after_registry_change() {
    let base = test_directory();
    let home = base.join("browser-home");
    let profile = home.join(".mozilla/firefox/profile");
    fs::create_dir_all(&profile).unwrap();
    let output = std::process::Command::new("/usr/bin/certutil")
        .args(["-N", "-d"])
        .arg(format!("sql:{}", profile.display()))
        .arg("--empty-password")
        .output()
        .unwrap();
    assert!(output.status.success());
    let registry = home.join(".mozilla/firefox/profiles.ini");
    fs::write(
        &registry,
        "[Profile0]\nName=Fixture\nIsRelative=1\nPath=profile\n",
    )
    .unwrap();
    let identity = BrowserIdentity::load_or_create(&base.join("identity")).unwrap();
    let paths = || TrustPaths {
        home: home.clone(),
        data_home: None,
        certutil: Some("/usr/bin/certutil".into()),
    };
    let manager = TrustManager::discover(&identity, paths()).unwrap();
    let target = manager
        .status()
        .unwrap()
        .targets
        .into_iter()
        .find(|target| target.label.starts_with("Firefox"))
        .unwrap()
        .id;
    manager
        .enroll(&target, identity.root_fingerprint())
        .unwrap();
    fs::write(registry, "[General]\nStartWithLastProfile=1\n").unwrap();
    let manager = TrustManager::discover(&identity, paths()).unwrap();
    assert!(
        manager
            .status()
            .unwrap()
            .targets
            .iter()
            .any(|status| status.id == target && status.enrolled)
    );
    assert!(manager.assert_removed(identity.root_fingerprint()).is_err());
    manager
        .remove(&target, identity.root_fingerprint())
        .unwrap();
    manager.assert_removed(identity.root_fingerprint()).unwrap();
}

#[test]
fn replacement_guard_prevents_concurrent_reenrollment_of_retired_root() {
    let base = test_directory();
    let home = base.join("browser-home");
    fs::create_dir(&home).unwrap();
    let identity = BrowserIdentity::load_or_create(&base.join("identity")).unwrap();
    let manager = TrustManager::discover(
        &identity,
        TrustPaths {
            home,
            data_home: None,
            certutil: Some("/usr/bin/certutil".into()),
        },
    )
    .unwrap();
    let target = manager.status().unwrap().targets[0].id.clone();
    let guard = manager.assert_removed(identity.root_fingerprint()).unwrap();
    assert!(
        manager
            .enroll(&target, identity.root_fingerprint())
            .is_err()
    );
    drop(guard);
    assert!(
        manager
            .enroll(&target, identity.root_fingerprint())
            .unwrap()
            .targets[0]
            .enrolled
    );
}
