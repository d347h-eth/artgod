#[cfg(target_os = "linux")]
use artgod_runtime_identity::trust::{TrustManager, TrustPaths};
use artgod_runtime_identity::{BrowserHost, BrowserIdentity, RuntimeIdentity};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use x509_parser::{pem::parse_x509_pem, prelude::parse_x509_certificate};

#[cfg(target_os = "linux")]
mod support;
#[cfg(target_os = "linux")]
use support::{test_certutil, test_certutil_command};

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
fn renewed_leaf_rejects_a_clock_before_its_start_even_when_the_root_is_valid() {
    let dir = test_directory();
    let now = SystemTime::now();
    let mut identity = BrowserIdentity::load_or_create_at(&dir, now).unwrap();
    let renewal = now + Duration::from_secs(25 * 86400);
    assert!(identity.renew_if_due(renewal).unwrap());
    assert!(
        !identity
            .renew_if_due(renewal - Duration::from_secs(30))
            .unwrap()
    );
    assert!(identity.renew_if_due(now).is_err());
    drop(identity);
    assert!(BrowserIdentity::load_or_create_at(&dir, now).is_err());
    BrowserIdentity::load_or_create_at(&dir, renewal).unwrap();
}

#[test]
fn stable_root_renewal_and_exclusive_storage() {
    let dir = test_directory();
    let now = SystemTime::now();
    let mut identity = BrowserIdentity::load_or_create_at(&dir, now).unwrap();
    let root = identity.root_fingerprint().to_owned();
    let hostname = identity.hostname().to_owned();
    assert_eq!(hostname, "artgod.localhost");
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
fn failed_leaf_save_keeps_current_material_and_retries_at_day_23() {
    let base = test_directory();
    let directory = base.join("identity");
    let moved = base.join("unavailable");
    let now = SystemTime::now();
    let mut identity = BrowserIdentity::load_or_create_at(&directory, now).unwrap();
    let original = identity.summary();
    let original_pem = identity.server_material().certificate_pem.clone();
    let start = now
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    assert_eq!(original.root_expires_at, start + 3 * 365 * 86400);
    assert_eq!(original.leaf_expires_at, start + 30 * 86400);
    let due = now + Duration::from_secs(23 * 86400);
    assert!(!identity.renew_if_due(due - Duration::from_secs(1)).unwrap());

    fs::rename(&directory, &moved).unwrap();
    assert!(identity.renew_if_due(due).is_err());
    fs::rename(&moved, &directory).unwrap();
    assert_eq!(identity.server_material().certificate_pem, original_pem);
    assert_eq!(identity.summary().leaf_expires_at, original.leaf_expires_at);
    assert!(identity.renew_if_due(due).unwrap());
    assert_ne!(identity.server_material().certificate_pem, original_pem);
    assert_eq!(identity.root_fingerprint(), original.root_fingerprint);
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
    let mut repair = BrowserIdentity::load_for_repair(&dir, &BrowserHost::default()).unwrap();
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
fn runtime_identity_defaults_to_365_days() {
    let before = SystemTime::now();
    let identity = RuntimeIdentity::new("default").unwrap();
    assert_runtime_validity(&identity, before, 365);
}

#[test]
fn runtime_lifetime_bounds_apply_to_the_issuer_and_both_service_roles() {
    for days in [1, 92, 3650] {
        let before = SystemTime::now();
        let identity = RuntimeIdentity::with_lifetime_days("configured", days).unwrap();
        assert_runtime_validity(&identity, before, days);
    }
    for days in [0, 3651, u64::MAX] {
        let error = RuntimeIdentity::with_lifetime_days("configured", days)
            .err()
            .expect("invalid runtime lifetime");
        assert!(error.to_string().contains("between 1 and 3650 days"));
    }
}

fn assert_runtime_validity(identity: &RuntimeIdentity, before: SystemTime, days: u64) {
    let after = SystemTime::now();
    let expiry = SystemTime::UNIX_EPOCH + Duration::from_secs(identity.expires_at() as u64);
    let lifetime = Duration::from_secs(days * 86400);
    // Certificate timestamps are encoded to whole seconds.
    assert!(expiry <= after + lifetime && expiry + Duration::from_secs(1) > before + lifetime);
    let server = identity.issue_server("nats").unwrap();
    let client = identity.issue_client("trading-bidding-bot").unwrap();
    for pem in [
        identity.ca_certificate_pem(),
        &server.certificate_pem,
        &client.certificate_pem,
    ] {
        let (_, parsed) = parse_x509_pem(pem.as_bytes()).unwrap();
        let (_, certificate) = parse_x509_certificate(&parsed.contents).unwrap();
        assert_eq!(
            certificate.validity().not_before.timestamp(),
            identity.not_before()
        );
        assert_eq!(
            certificate.validity().not_after.timestamp(),
            identity.expires_at()
        );
    }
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

#[cfg(target_os = "linux")]
#[test]
fn isolated_nss_enroll_repair_remove_preserves_unrelated_trust() {
    let base = test_directory();
    let home = base.join("browser-home");
    fs::create_dir(&home).unwrap();
    let identity = BrowserIdentity::load_or_create(&base.join("identity")).unwrap();
    let unrelated = BrowserIdentity::load_or_create_for(
        &base.join("unrelated"),
        &BrowserHost::development("qa").unwrap(),
    )
    .unwrap();
    let paths = || TrustPaths {
        home: home.clone(),
        data_home: None,
        certutil: Some(test_certutil()),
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

#[cfg(target_os = "linux")]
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
            certutil: Some(test_certutil()),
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

#[cfg(target_os = "linux")]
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
        certutil: Some(test_certutil()),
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
    let replacement = BrowserIdentity::replace_damaged_after_trust_removal(
        &directory,
        &fingerprint,
        &BrowserHost::default(),
    )
    .unwrap();
    assert_ne!(replacement.root_fingerprint(), fingerprint);
}

#[cfg(target_os = "linux")]
#[test]
fn enrolled_firefox_profile_remains_discoverable_after_registry_change() {
    let base = test_directory();
    let home = base.join("browser-home");
    let profile = home.join(".mozilla/firefox/profile");
    fs::create_dir_all(&profile).unwrap();
    let output = test_certutil_command()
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
        certutil: Some(test_certutil()),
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

#[cfg(target_os = "linux")]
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
            certutil: Some(test_certutil()),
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

#[test]
fn separate_development_identity_has_a_stable_validated_address() {
    let base = test_directory();
    let standard = BrowserHost::default();
    let qa = BrowserHost::development("qa-1").unwrap();
    assert_ne!(standard.directory(&base), qa.directory(&base));
    let primary = BrowserIdentity::load_or_create(&standard.directory(&base)).unwrap();
    let dir = qa.directory(&base);
    let mut dev = BrowserIdentity::load_or_create_for(&dir, &qa).unwrap();
    assert_eq!(dev.hostname(), "artgod-qa-1.localhost");
    assert_ne!(dev.installation_id(), primary.installation_id());
    let fingerprint = dev.root_fingerprint().to_owned();
    dev.renew_if_due(SystemTime::now() + Duration::from_secs(25 * 86400))
        .unwrap();
    assert_eq!(dev.root_fingerprint(), fingerprint);
    assert_eq!(
        BrowserIdentity::public_summary(&dir).unwrap().hostname,
        dev.hostname()
    );
    dev.replace_after_trust_removal(&fingerprint).unwrap();
    assert_eq!(dev.hostname(), "artgod-qa-1.localhost");
    drop(dev);
    assert!(BrowserIdentity::load_or_create(&dir).is_err());
    assert!(BrowserIdentity::load_or_create_for(&dir, &qa).is_ok());
    for invalid in [
        "",
        "a.b",
        "..",
        "qa/other",
        "-qa",
        "qa-",
        "A",
        "qa:42",
        "é",
        &"a".repeat(57),
    ] {
        assert!(BrowserHost::development(invalid).is_err());
    }
}

#[cfg(target_os = "linux")]
#[test]
fn conflicting_issuer_is_reported_before_install_and_rechecked_after_discovery() {
    let root = test_directory();
    let first = BrowserIdentity::load_or_create(&root.join("first")).unwrap();
    let second = BrowserIdentity::load_or_create(&root.join("second")).unwrap();
    let paths = || TrustPaths {
        home: root.clone(),
        data_home: None,
        certutil: Some(test_certutil()),
    };
    let active = TrustManager::discover(&first, paths()).unwrap();
    let other = TrustManager::discover(&second, paths()).unwrap();
    let target = other.status().unwrap().targets.remove(0);
    assert!(target.available && !target.enrolled);
    active.enroll(&target.id, first.root_fingerprint()).unwrap();
    let conflict = other.status().unwrap().targets.remove(0);
    assert!(!conflict.enrolled && !conflict.available);
    assert!(conflict.message.is_none() && conflict.can_replace);
    let [previous] = conflict.conflicts.as_slice() else {
        panic!("Expected one previous CA")
    };
    assert_eq!(previous.hostname, first.hostname());
    assert_eq!(previous.fingerprint, first.root_fingerprint());
    assert_eq!(previous.expires_at, first.summary().root_expires_at);
    assert!(other.enroll(&target.id, second.root_fingerprint()).is_err());
    assert!(active.status().unwrap().targets[0].enrolled);
    assert!(other.repair(&target.id, second.root_fingerprint()).is_err());
    let replace = |current: &str, old: &str| other.resolve_conflict(&target.id, current, old, true);
    assert!(replace("wrong", &previous.fingerprint).is_err());
    assert!(replace(second.root_fingerprint(), "wrong").is_err());
    assert!(
        other
            .resolve_conflict(
                "unknown",
                second.root_fingerprint(),
                &previous.fingerprint,
                false
            )
            .is_err()
    );
    assert!(active.status().unwrap().targets[0].enrolled);
    let replaced = replace(second.root_fingerprint(), &previous.fingerprint).unwrap();
    assert!(replaced.targets[0].enrolled && replaced.targets[0].conflicts.is_empty());
    assert!(!active.status().unwrap().targets[0].enrolled);
    assert!(replace(second.root_fingerprint(), &previous.fingerprint).is_err());
    assert!(other.status().unwrap().targets[0].enrolled);
    other.remove(&target.id, second.root_fingerprint()).unwrap();
}

#[cfg(target_os = "linux")]
#[test]
fn previous_trust_is_removed_only_from_the_reviewed_store() {
    let root = test_directory();
    let firefox = root.join(".mozilla/firefox");
    let profile = firefox.join("personal");
    fs::create_dir_all(&profile).unwrap();
    fs::write(
        firefox.join("profiles.ini"),
        "[Profile0]\nName=Personal\nIsRelative=1\nPath=personal\n",
    )
    .unwrap();
    assert!(
        test_certutil_command()
            .args(["-N", "-d"])
            .arg(format!("sql:{}", profile.display()))
            .arg("--empty-password")
            .status()
            .unwrap()
            .success()
    );
    let paths = || TrustPaths {
        home: root.clone(),
        data_home: None,
        certutil: Some(test_certutil()),
    };
    let old = BrowserIdentity::load_or_create(&root.join("old")).unwrap();
    let new = BrowserIdentity::load_or_create(&root.join("new")).unwrap();
    let dev = BrowserIdentity::load_or_create_for(
        &root.join("developer"),
        &BrowserHost::development("qa").unwrap(),
    )
    .unwrap();
    let previous = TrustManager::discover(&old, paths()).unwrap();
    let developer = TrustManager::discover(&dev, paths()).unwrap();
    let current = TrustManager::discover(&new, paths()).unwrap();
    let stores = previous.status().unwrap().targets;
    assert_eq!(stores.len(), 2);
    for store in &stores {
        previous.enroll(&store.id, old.root_fingerprint()).unwrap();
        developer.enroll(&store.id, dev.root_fingerprint()).unwrap();
    }
    let old_id = old.root_fingerprint().to_owned();
    drop(old);
    // A clean reinstall has no access to the previous identity or its keys.
    fs::rename(root.join("old"), root.join("discarded")).unwrap();
    let fresh = current.status().unwrap();
    assert!(
        fresh
            .targets
            .iter()
            .all(|t| t.can_replace && t.conflicts.len() == 1)
    );
    let removed = current
        .resolve_conflict(&stores[1].id, new.root_fingerprint(), &old_id, false)
        .unwrap();
    assert!(removed.targets[1].available && !removed.targets[1].enrolled);
    assert!(removed.targets[1].conflicts.is_empty());
    assert_eq!(removed.targets[0].conflicts[0].fingerprint, old_id);
    current
        .enroll(&stores[1].id, new.root_fingerprint())
        .unwrap();
    let replaced = current
        .resolve_conflict(&stores[0].id, new.root_fingerprint(), &old_id, true)
        .unwrap();
    assert!(
        replaced
            .targets
            .iter()
            .all(|t| t.enrolled && t.conflicts.is_empty())
    );
    assert!(
        developer
            .status()
            .unwrap()
            .targets
            .iter()
            .all(|t| t.enrolled)
    );
}

#[cfg(target_os = "linux")]
#[test]
fn replacement_rechecks_stale_selection_and_preflights_before_removal() {
    let root = test_directory();
    let paths = || TrustPaths {
        home: root.clone(),
        data_home: None,
        certutil: Some(test_certutil()),
    };
    let old = BrowserIdentity::load_or_create(&root.join("old")).unwrap();
    let new = BrowserIdentity::load_or_create(&root.join("new")).unwrap();
    let third = BrowserIdentity::load_or_create(&root.join("third")).unwrap();
    let previous = TrustManager::discover(&old, paths()).unwrap();
    let current = TrustManager::discover(&new, paths()).unwrap();
    let changed = TrustManager::discover(&third, paths()).unwrap();
    let target = current.status().unwrap().targets.remove(0).id;
    let replace = || {
        current.resolve_conflict(
            &target,
            new.root_fingerprint(),
            old.root_fingerprint(),
            true,
        )
    };
    previous.enroll(&target, old.root_fingerprint()).unwrap();
    let removal = TrustManager::discover_for_removal(&root.join("new"), paths()).unwrap();
    assert!(!removal.status().unwrap().targets[0].can_replace);
    assert!(
        removal
            .resolve_conflict(
                &target,
                new.root_fingerprint(),
                old.root_fingerprint(),
                true
            )
            .is_err()
    );
    fs::write(new.root_certificate_path(), third.root_certificate_pem()).unwrap();
    assert!(replace().is_err());
    fs::write(new.root_certificate_path(), new.root_certificate_pem()).unwrap();
    assert!(previous.status().unwrap().targets[0].enrolled);
    previous.remove(&target, old.root_fingerprint()).unwrap();
    changed.enroll(&target, third.root_fingerprint()).unwrap();
    assert!(replace().is_err());
    assert!(changed.status().unwrap().targets[0].enrolled);
    assert!(!current.status().unwrap().targets[0].enrolled);

    // Simulate two overlapping historical grants, which ordinary enrollment
    // never creates. Assert the existing NSS nickname format at this boundary.
    let db = format!("sql:{}", root.join(".local/share/pki/nssdb").display());
    let nickname = format!(
        "ArtGod Userland {} {}",
        old.installation_id(),
        old.root_fingerprint()
    );
    assert!(
        test_certutil_command()
            .args(["-A", "-d", &db, "-n", &nickname, "-t", "C,,", "-i"])
            .arg(old.root_certificate_path())
            .status()
            .unwrap()
            .success()
    );
    let multiple = current.status().unwrap().targets.remove(0);
    assert_eq!(multiple.conflicts.len(), 2);
    assert!(!multiple.can_replace);
    assert!(replace().is_err());
    assert_eq!(current.status().unwrap().targets[0].conflicts.len(), 2);
    let remaining = current
        .resolve_conflict(
            &target,
            new.root_fingerprint(),
            old.root_fingerprint(),
            false,
        )
        .unwrap()
        .targets
        .remove(0);
    assert!(remaining.can_replace);
    assert_eq!(remaining.conflicts[0].fingerprint, third.root_fingerprint());
    assert!(changed.status().unwrap().targets[0].enrolled);
    // A user-modified trust policy must not be silently deleted.
    let modified = format!(
        "ArtGod Userland {} {}",
        third.installation_id(),
        third.root_fingerprint()
    );
    assert!(
        test_certutil_command()
            .args(["-M", "-d", &db, "-n", &modified, "-t", "C,C,"])
            .status()
            .unwrap()
            .success()
    );
    assert!(
        current
            .resolve_conflict(
                &target,
                new.root_fingerprint(),
                third.root_fingerprint(),
                false
            )
            .is_err()
    );
    assert!(
        test_certutil_command()
            .args(["-L", "-d", &db, "-n", &modified, "-a"])
            .output()
            .unwrap()
            .status
            .success()
    );
}

#[cfg(target_os = "linux")]
#[test]
fn packaged_browsers_use_existing_profile_stores_only() {
    use std::os::unix::fs::symlink;
    let base = test_directory();
    let home = base.join("home");
    let identity = BrowserIdentity::load_or_create(&base.join("identity")).unwrap();
    let paths = || TrustPaths {
        home: home.clone(),
        data_home: None,
        certutil: Some(test_certutil()),
    };
    fs::create_dir_all(home.join("snap/chromium/10")).unwrap();
    symlink("10", home.join("snap/chromium/current")).unwrap();
    fs::create_dir_all(home.join(".var/app/org.chromium.Chromium")).unwrap();
    let empty = TrustManager::discover(&identity, paths()).unwrap();
    assert_eq!(empty.status().unwrap().targets.len(), 1);
    assert!(!home.join("snap/chromium/current/.pki/nssdb").exists());
    let initialize = |folder: &Path| {
        fs::create_dir_all(folder).unwrap();
        assert!(
            test_certutil_command()
                .args(["-N", "-d"])
                .arg(format!("sql:{}", folder.display()))
                .arg("--empty-password")
                .status()
                .unwrap()
                .success()
        );
    };
    let outside = home.join("outside");
    initialize(&outside);
    for base in [
        home.join("snap/firefox/common/.mozilla/firefox"),
        home.join(".var/app/org.mozilla.firefox/.mozilla/firefox"),
        home.join(".var/app/org.mozilla.firefox/config/mozilla/firefox"),
    ] {
        initialize(&base.join("profile"));
        symlink(&outside, base.join("wrong")).unwrap();
        fs::write(base.join("profiles.ini"), "[Profile0]\nName=My Profile\nIsRelative=1\nPath=profile\n[Profile1]\nName=Escaped\nIsRelative=1\nPath=wrong\n").unwrap();
    }
    initialize(&home.join("snap/chromium/10/.pki/nssdb"));
    initialize(&home.join("snap/chromium/9/.pki/nssdb"));
    initialize(&home.join(".var/app/org.chromium.Chromium/data/pki/nssdb"));
    initialize(&home.join(".var/app/com.google.Chrome/.pki/nssdb"));
    let manager = TrustManager::discover(&identity, paths()).unwrap();
    let targets = manager.status().unwrap().targets;
    assert_eq!(targets.len(), 7);
    assert_eq!(
        targets
            .iter()
            .filter(|t| t.label.starts_with("Firefox (Flatpak)"))
            .count(),
        2
    );
    for label in [
        "Firefox (Snap)",
        "Firefox (Flatpak)",
        "Chromium (Snap)",
        "Chromium (Flatpak)",
        "Chrome (Flatpak)",
    ] {
        let target = targets.iter().find(|t| t.label.starts_with(label)).unwrap();
        assert!(!target.label.contains("Escaped") && !target.label.contains("/9/"));
        let status = manager
            .enroll(&target.id, identity.root_fingerprint())
            .unwrap();
        assert!(
            status
                .targets
                .iter()
                .any(|t| t.id == target.id && t.enrolled)
        );
        assert_eq!(status.targets.iter().filter(|t| t.enrolled).count(), 1);
        let status = manager
            .remove(&target.id, identity.root_fingerprint())
            .unwrap();
        assert!(status.targets.iter().all(|t| !t.enrolled));
    }
    assert!(!home.join(".local/share/pki/nssdb").exists());
}

#[cfg(target_os = "linux")]
#[test]
fn a_snap_refresh_cannot_redirect_a_stale_selection() {
    use std::os::unix::fs::symlink;
    let home = test_directory();
    let root = home.join("snap/chromium");
    let current = root.join("current");
    let identity = BrowserIdentity::load_or_create(&home.join("identity")).unwrap();
    let discover = || {
        TrustManager::discover(
            &identity,
            TrustPaths {
                home: home.clone(),
                data_home: None,
                certutil: Some(test_certutil()),
            },
        )
        .unwrap()
    };
    for revision in ["17", "18"] {
        let db = root.join(revision).join(".local/share/pki/nssdb");
        fs::create_dir_all(&db).unwrap();
        assert!(
            test_certutil_command()
                .args(["-N", "-d"])
                .arg(format!("sql:{}", db.display()))
                .arg("--empty-password")
                .status()
                .unwrap()
                .success()
        );
    }
    symlink("17", &current).unwrap();
    let prior = discover().status().unwrap().targets.remove(1);
    fs::remove_file(&current).unwrap();
    symlink("18", &current).unwrap();
    let next = discover();
    assert!(next.enroll(&prior.id, identity.root_fingerprint()).is_err());
    let targets = next.status().unwrap().targets;
    assert_eq!(targets.len(), 2);
    assert_ne!(targets[1].id, prior.id);
    assert!(!targets[1].enrolled);
}
