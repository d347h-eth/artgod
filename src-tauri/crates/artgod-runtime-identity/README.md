# Native certificate identity

This crate owns the stable browser identity, private runtime PKI and explicit
browser trust lifecycle. Native composition owns admission and service restarts.
No startup path enrolls a certificate in a browser or OS trust store.

The browser issuer uses ECDSA P-256, a three-year lifetime, critical CA path-length
zero and critical name constraints. Its only permitted DNS identity is
the standard `artgod.localhost` or one explicitly selected
`artgod-<suffix>.localhost` for development. The random installation ID remains
independent of the configured address. All subdomains and IPv4/IPv6
addresses are excluded. The leaf is server-auth only, valid for 30 days, renewed
seven days before expiry under the same issuer. On day 23 the native adapter
can refresh active TLS material without changing the hostname or trust.
If saving the renewed leaf fails, the active material stays in place. Native
maintenance reports the failure in Admin and retries while the private runtime
continues. Browser access can lapse if renewal cannot finish before expiry.
Replacing an expiring issuer still requires an explicit trust operation.

Private runtime identities use a fresh in-memory CA for each epoch. Server and
client certificates have separate keys and EKUs, with a single role DNS SAN under
the suffix owned by `shared/security/runtime-contract.json`. This CA is never
offered to browser enrollment. Private listeners must additionally allowlist the
expected peer role or exact issued certificate. At infrastructure startup,
`DESKTOP_RUNTIME_IDENTITY_LIFETIME_DAYS` selects the private CA lifetime,
from 1 to 3650 days, with a default of 365. Every service identity expires
with that CA, even when issued later. The five-minute clock-skew allowance
on certificate start times does not extend the expiry. The supervisor
restarts core services as the private epoch expires. A trading bot then
requires a fresh manual unlock.

Identity files are atomically replaced, private to the owner, size bounded,
validated on load, and protected by an exclusive process lock. A malformed or
expired identity is not silently replaced. `load_for_repair` opens a valid expired
identity; `TrustManager::discover_for_removal` uses the validated public issuer
when secrets are damaged. If the public issuer is also missing or malformed,
automatic cleanup cannot prove the old fingerprint and must remain blocked.

Trust operations require a native-discovered target ID and the displayed SHA-256
issuer fingerprint. Linux uses NSS `certutil`: Chromium's existing legacy database
takes precedence over its newer XDG data location; Firefox targets come from its
profile registry. The AppImage has a private copy of the tool. Debian packaging requires
`libnss3-tools`. Source builds use a host installation of NSS tools.
No browser profile is automatically created. Initialize the profile in the
browser first. Admin checks other recognizable ArtGod issuers for overlapping
hostnames and reports their fingerprints and expiration dates before enrollment.

After a reinstall, `TrustManager::resolve_conflict` requires the selected store
ID and both reviewed fingerprints. It rediscovers the previous CA in that
store, validates its signature and constraints and checks the exact hostname.
NSS removal requires the original ArtGod nickname and TLS trust flags. On
macOS, `security delete-certificate -t -Z` targets the previous certificate and
its user trust settings in the login Keychain. Verify this path on macOS.

An explicit removal selects one previous issuer. Replace trust requires a
single conflict and a usable current CA. The installation lock covers the
checked removal and subsequent installation. These are separate platform
operations. Admin refreshes the store on failure so a missing installation
can be completed without restoring the previous CA. This flow leaves the
installation identity, workspace address and other stores unchanged.

The Linux adapter checks existing Firefox profile registries and NSS stores
in the following roots. Firefox profiles must resolve within the corresponding
root and contain a real `cert9.db`.

- Standard Firefox uses `.mozilla/firefox` and `.config/mozilla/firefox` under
  the user home directory.
- Firefox Snap uses the same paths under `snap/firefox/common`. Firefox
  Flatpak checks `.mozilla/firefox` and `config/mozilla/firefox` under
  `.var/app/org.mozilla.firefox`. See [Mozilla's Linux profile locations](https://support.mozilla.org/en-US/kb/install-firefox-linux).
- Chromium Snap checks `.pki/nssdb` and the newer `.local/share/pki/nssdb`
  under `snap/chromium/current` and `snap/chromium/common`. The current revision
  is resolved before approval. Old enrolled targets remain available for removal.
- Chromium and Chrome Flatpak check existing `.pki/nssdb` or `data/pki/nssdb`
  under `.var/app/org.chromium.Chromium` and `.var/app/com.google.Chrome`.
  See [Flatpak directories](https://docs.flatpak.org/en/latest/conventions.html).
  Browser versions may use another store. Only a real HTTPS visit in that
  profile can establish that its browser consumes this enrollment.

The [QA steps](../../../docs/desktop/07-local-runtime-trust.md#linux-and-macos-browser-qa)
apply to each packaging type. The automated layout tests use synthetic profiles.
They do not establish Snap or Flatpak compatibility on a real installation.

On macOS the adapter calls the built-in `security` tool and enrolls in the login
Keychain with **user-domain SSL-only** trust. It filters the listing by the signed
ArtGod issuer common name and then compares certificate fingerprints. When the
issuer is present, it checks the current public server leaf under the SSL policy
for this installation's hostname. The temporary leaf file lives in the private
identity directory only during verification and contains no key. The adapter
uses the login Keychain without supplying an explicit trust anchor.

A certificate can remain in the Keychain after its trust settings are removed.
Admin still allows removal and blocks identity replacement until the certificate
is absent. For a present issuer, `delete-certificate -Z <sha256> -t` removes the
reviewed certificate and any associated user trust. The adapter then checks
the listing again. OS authentication may prompt. It does not request system/admin trust,
an unrestricted trust policy, or hostname/application trust-settings restrictions
that Chromium and Firefox do not accept. macOS enrollment and browser constraint
behavior still require a real macOS test; Linux success does not certify them.
Windows is explicitly unsupported by private identity storage in this version.

The macOS build and release jobs run the identity tests with a simulated
Keychain command. Linux additionally runs the isolated NSS lifecycle checks.
On a macOS test account, verify install, browser access, removal and repair.
Repeat removal after resetting trust in Keychain Access while leaving the
certificate in place. Confirm unrelated certificates remain untouched.

Successful or interrupted enrollment targets remain in a private per-issuer
ledger, even if Firefox later removes them from its registry. Before replacement,
`assert_removed` requires every discovered/remembered target to be readable and
unenrolled. Its guard must remain alive throughout replacement to exclude a
concurrent enrollment. Use **Stop infra** first. The supervisor rejects
replacement unless infrastructure is stopped and holds the lifecycle lock
through the change. The retired public issuer is retained for cleanup.
Repair of missing trust merely re-enrolls the existing issuer. Removing
the app by deleting its bundle does not run an uninstall hook: remove its trust
through native setup before deleting its application data.

The Linux bundle verifier also runs the lifecycle tests with the extracted
AppImage tool. To use the helper for the browser harness, set
`ARTGOD_TEST_APPIMAGE_USR` to the extracted AppImage's absolute `usr` directory
when running the last command below. This override exists only in test code.

Run the maintained Linux checks from the repository root.

```sh
cargo test --offline --manifest-path src-tauri/crates/artgod-runtime-identity/Cargo.toml --target-dir tmp/runtime-identity/target
cargo clippy --offline --manifest-path src-tauri/crates/artgod-runtime-identity/Cargo.toml --target-dir tmp/runtime-identity/target --all-targets -- -D warnings
yarn node src-tauri/crates/artgod-runtime-identity/tests/browser-trust.mjs
```

The browser harness requires existing Playwright Chromium, Firefox, `certutil`
and `bubblewrap`. It retains synthetic artifacts under `tmp/runtime-identity/`,
does not change `HOME`, hides personal home contents in a namespace, and enrolls
only in owned NSS databases. Firefox uses its built-in WebDriver BiDi endpoint.
Both browsers run certificate verification without bypass flags. A same-key
unconstrained control root proves that rejection of other DNS, child DNS, IPv4 and
IPv6 certificates is caused by name constraints. No wallet extension, packaged
installer, macOS, or full ArtGod runtime is covered by this harness.

Primary implementation sources:

- [Chromium Linux certificate management](https://chromium.googlesource.com/chromium/src/+/main/docs/linux/cert_management.md)
- [Mozilla NSS certutil](https://nss-crypto.org/reference/security/nss/legacy/tools/nss_tools_certutil/index.html)
- [Firefox BiDi connection](https://developer.mozilla.org/en-US/docs/Web/WebDriver/How_to/Create_BiDi_connection)
- [Apple security command source](https://github.com/apple-oss-distributions/Security/blob/main/SecurityTool/macOS/security.1)
- [Chromium macOS trust restrictions](https://github.com/chromium/chromium/blob/main/net/cert/internal/trust_store_mac.cc)
- [Firefox platform root handling](https://github.com/mozilla-firefox/firefox/blob/main/security/manager/ssl/EnterpriseRoots.cpp)
