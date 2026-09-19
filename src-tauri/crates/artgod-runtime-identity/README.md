# Native certificate identity

This crate owns the stable browser identity, private runtime PKI and explicit
browser trust lifecycle. Native composition owns admission and service restarts.
No startup path enrolls a certificate in a browser or OS trust store.

The browser issuer uses ECDSA P-256, a three-year lifetime, critical CA path-length
zero and critical name constraints. Its only permitted DNS identity is
`artgod-<random-installation-id>.localhost`; all its subdomains and all IPv4/IPv6
addresses are excluded. The leaf is server-auth only, valid for 30 days, renewed
seven days before expiry under the same issuer. Renewal works offline and changes
neither hostname nor trust. The native adapter refreshes active TLS material.

Private runtime identities use a fresh in-memory CA for each epoch. Server and
client certificates have separate keys and EKUs, with a single role DNS SAN under
the suffix owned by `shared/security/runtime-contract.json`. This CA is never
offered to browser enrollment. Private listeners must additionally allowlist the
expected peer role or exact issued certificate. Runtime certificates expire after
30 days; native composition must restart all services together before that limit.

Identity files are atomically replaced, private to the owner, size bounded,
validated on load, and protected by an exclusive process lock. A malformed or
expired identity is not silently replaced. `load_for_repair` opens a valid expired
identity; `TrustManager::discover_for_removal` uses the validated public issuer
when secrets are damaged. If the public issuer is also missing or malformed,
automatic cleanup cannot prove the old fingerprint and must remain blocked.

Trust operations require a native-discovered target ID and the displayed SHA-256
issuer fingerprint. Linux uses NSS `certutil`: Chromium's existing legacy database
takes precedence over its newer XDG data location; Firefox targets come from its
profile registry. No browser profile is automatically created. An unavailable
`certutil` or a locked/corrupt store produces an actionable unavailable/error
state. System package provisioning is an installer/administrator responsibility.
Snap/Flatpak and custom Firefox profile locations outside the user home have not
been implemented as supported discovery targets.

On macOS the adapter calls the built-in `security` tool, enrolls in the login
Keychain with **user-domain SSL-only** trust, and deletes only the exact SHA-256
certificate. OS authentication may prompt. It does not request system/admin trust,
an unrestricted trust policy, or hostname/application trust-settings restrictions
that Chromium and Firefox do not accept. macOS enrollment and browser constraint
behavior still require a real macOS test; Linux success does not certify them.
Windows is explicitly unsupported by private identity storage in this version.

Successful or interrupted enrollment targets remain in a private per-issuer
ledger, even if Firefox later removes them from its registry. Before replacement,
`assert_removed` requires every discovered/remembered target to be readable and
unenrolled. Its guard must remain alive throughout replacement to exclude a
concurrent enrollment. The native command stops supervised services, closes
admission and revokes sessions first. The retired public issuer is retained for
cleanup; repair of missing trust merely re-enrolls the existing issuer. Removing
the app by deleting its bundle does not run an uninstall hook: remove its trust
through native setup before deleting its application data.

Run the maintained Linux checks from the repository root:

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
