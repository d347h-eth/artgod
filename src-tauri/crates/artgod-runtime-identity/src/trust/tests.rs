//! Exercise the real adapter and subprocess boundary without accessing any OS trust store.
use super::*;
use std::os::unix::fs::PermissionsExt;

struct Keychain {
    manager: TrustManager,
    directory: tempfile::TempDir,
}

impl Keychain {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let identity = BrowserIdentity::load_or_create(&root.join("identity")).unwrap();
        let mut manager = TrustManager::discover(
            &identity,
            TrustPaths {
                home: root.to_owned(),
                certutil: None,
                data_home: None,
            },
        )
        .unwrap();
        let keychain = root.join("login keychain");
        fs::write(&keychain, identity.root_certificate_pem()).unwrap();
        fs::write(root.join("leaf.pem"), identity.leaf_certificate_pem()).unwrap();
        fs::write(root.join("hash"), identity.root_fingerprint()).unwrap();
        fs::write(root.join("hostname"), identity.hostname()).unwrap();
        let tool = root.join("security");
        fs::write(&tool, r#"#!/bin/sh
set -eu
kc="$(dirname "$0")/login keychain"
cd "$(dirname "$0")"
case "$1" in
  find-certificate)
    if [ -f large ] && [ "$#" != 6 ]; then
      # Without the common-name filter an unrelated inventory exceeds the cap.
      dd if=/dev/zero bs=65536 count=17 2>/dev/null
    fi
    [ "$#" = 6 ] && [ "$2" = -a ] && [ "$3" = -c ] && [ "$4" = "ArtGod Userland " ] && [ "$5" = -p ] && [ "$6" = "$kc" ] || exit 1
    cat "$kc" ;;
  verify-cert)
    [ "$#" = 11 ] && [ "$2" = -c ] && cmp -s "$3" leaf.pem || exit 1
    [ "$4" = -p ] && [ "$5" = ssl ] && [ "$6" = -s ] && [ "$7" = "$(cat hostname)" ] || exit 1
    [ "$8" = -L ] && [ "$9" = -q ] && [ "${10}" = -k ] && [ "${11}" = "$kc" ] || exit 1
    echo "$3" > verified
    [ -f trusted ] ;;
  remove-trusted-cert)
    exit 1 ;;
  delete-certificate)
    [ "$#" = 5 ] && [ "$2" = -Z ] && [ "$3" = "$(cat hash)" ] && [ "$4" = -t ] && [ "$5" = "$kc" ] || exit 1
    if [ -f cancelled ]; then exit 1; fi
    if [ ! -f unchanged ]; then : > "$kc"; fi ;;
  *) exit 1 ;;
esac
"#).unwrap();
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o700)).unwrap();
        manager.security_fixture = Some(tool);
        manager.targets.clear();
        manager.push("Keychain fixture", Store::Keychain(keychain));
        Self { manager, directory }
    }

    fn mark(&self, name: &str) {
        fs::write(self.directory.path().join(name), "").unwrap();
    }

    fn status(&self) -> TrustTargetStatus {
        self.manager.status().unwrap().targets.remove(0)
    }

    fn remove(&self) -> Result<TrustStatus> {
        self.manager
            .remove(&self.manager.targets[0].id, &self.manager.fingerprint)
    }
}

#[test]
fn keychain_filters_by_issuer_common_name_before_export() {
    let fixture = Keychain::new();
    fixture.mark("large");
    let status = fixture.status();
    assert!(status.available && status.certificate_present);
}

#[test]
fn keychain_verifies_the_actual_leaf_with_hostname_and_no_custom_anchor() {
    let fixture = Keychain::new();
    fixture.mark("trusted");
    assert!(fixture.status().enrolled);
    let path = fs::read_to_string(fixture.directory.path().join("verified")).unwrap();
    assert!(!Path::new(path.trim_end()).exists());
}

#[test]
fn keychain_untrusted_certificate_still_blocks_identity_replacement() {
    let fixture = Keychain::new();
    let status = fixture.status();
    assert!(status.available && status.certificate_present && !status.enrolled);
    assert!(
        fixture
            .manager
            .assert_removed(&fixture.manager.fingerprint)
            .is_err()
    );
}

#[test]
fn keychain_damaged_identity_can_remove_but_cannot_enroll_or_claim_tls_trust() {
    let mut fixture = Keychain::new();
    fixture.manager.leaf_pem = None;
    fixture.mark("trusted");
    let status = fixture.status();
    assert!(!status.enrolled && status.certificate_present);
    assert!(
        fixture
            .manager
            .enroll(&status.id, &fixture.manager.fingerprint)
            .is_err()
    );
    assert!(!fixture.directory.path().join("verified").exists());
    let removed = fixture.remove().unwrap();
    assert!(!removed.targets[0].certificate_present);
}

#[test]
fn keychain_removal_tolerates_missing_user_trust_and_rechecks_absence() {
    let fixture = Keychain::new();
    fixture.remove().unwrap();
    assert_eq!(
        fs::read_to_string(fixture.directory.path().join("login keychain")).unwrap(),
        ""
    );
    fixture
        .manager
        .assert_removed(&fixture.manager.fingerprint)
        .unwrap();
}

#[test]
fn keychain_removal_refuses_a_cancelled_or_ineffective_deletion() {
    for failure in ["cancelled", "unchanged"] {
        let fixture = Keychain::new();
        fixture.mark(failure);
        assert!(fixture.remove().is_err());
        assert!(
            !fs::read_to_string(fixture.directory.path().join("login keychain"))
                .unwrap()
                .is_empty()
        );
    }
}
