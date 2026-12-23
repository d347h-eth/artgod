# Browser TLS feasibility and platform coverage

Status: architecture discovery researched 2026-09-14, production identity
verification added 2026-09-19. The Rust
[identity crate](../../../src-tauri/crates/artgod-runtime-identity/README.md)
implements certificate persistence, constrained issuers, offline leaf renewal,
explicit trust enrollment/repair/removal and guarded identity replacement.
Its Linux Chromium/Firefox experiment passed 32 assertions and its lifecycle
suite passed eleven tests; see [production identity evidence](evidence/linux-production-identity.json).
All trust stores and profiles used for these tests were isolated. macOS trust
commands, packaged installers, real wallets and full gateway/backend authorization
remain separate verification gates. Earlier discovery results below remain
historical evidence for the synthetic discovery implementation.

## Recommendation and credible alternatives

Use a unique, locally generated installation identity and a native-owned HTTPS
gateway serving the entire Userland origin. Provision browser trust during
native installation/setup, before opening an admission URL. A local issuing CA
permits offline leaf renewal. Its authority and key protection need an explicit
release gate: an unconstrained CA trusted for arbitrary websites would add a
substantial new capability to whichever process can use its signing key.

This is a recommendation for the stated local-first product, conditional on the
platform gates below. Browser TLS trust and native session admission are separate
checks: a valid TLS certificate authenticates a server name; the runtime also
needs installation/epoch binding and native admission before accepting writes.

| Approach                                                                                   | Feasibility and installation                                                                                                                                          | Dependencies and tradeoff                                                                                                                                                                                                                                                     | Decision                                                                                                                                  |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Per-install local CA, native HTTPS gateway                                                 | Import that installation's public trust anchor into the selected browser/OS store using its supported trust-management mechanism; private keys are generated locally. | Initial trust consent; browser-specific integration; native protection of issuer/server keys; issuer constraints and removal must be verified. Leaf renewal can remain offline.                                                                                               | Recommended subject to constrained-authority and platform gates.                                                                          |
| Explicit trust of a per-install self-signed server certificate                             | Chromium documents direct server-certificate trust using NSS `P,,`; other platforms require separate verification.                                                    | Smaller issuing capability, but replacement/renewal generally requires updating explicit certificate trust. Native repair must work even after TLS expires.                                                                                                                   | Credible fallback for supported platforms if acceptable renewal UX is demonstrated.                                                       |
| Per-install publicly trusted certificate for a unique owned DNS name resolving to loopback | Generate each private key locally and obtain the certificate using DNS-01. No public inbound listener is necessary for DNS validation.                                | Needs a domain, DNS control/delegation, online issuance and renewal, CA availability/rate limits, and a defined offline name-resolution mechanism. An ArtGod-operated enrollment service is a new central provisioning dependency; user-owned DNS is operationally demanding. | Technically credible; weaker fit for offline installation and no ArtGod services. No infrastructure provisioned.                          |
| Public website plus local authenticated HTTPS API                                          | Ordinary browser extension wallets can stay on the public page, but the local API still needs a trustworthy certificate and admission.                                | Adds website delivery/update trust and online/bootstrap dependencies; public-to-local browser network permission behavior adds another integration surface.                                                                                                                   | Does not solve local TLS provisioning and adds dependencies.                                                                              |
| Companion extension with native messaging                                                  | A browser extension can talk to a registered native host and mediate native session setup.                                                                            | Extension installation/update/distribution per browser, message authorization, and native-host authentication remain necessary. An ordinary HTTPS Userland still needs valid TLS.                                                                                             | Possible supplemental bootstrap channel; unnecessary for the baseline unless launch-channel confidentiality cannot meet the threat model. |
| HTTP loopback with a bearer token, custom-scheme-only page, or certificate-warning bypass  | Loopback HTTP can be a secure context for some browser APIs, but it does not authenticate the serving runtime.                                                        | Fails the requirement that the full browser session, including establishment, use authenticated HTTPS.                                                                                                                                                                        | Rejected.                                                                                                                                 |
| One publicly trusted certificate/private key distributed with every app                    | Anyone obtaining an installation obtains the impersonation key.                                                                                                       | Violates key isolation and can require public CA revocation.                                                                                                                                                                                                                  | Rejected.                                                                                                                                 |

Chromium explicitly documents local CA and direct leaf trust in its
[Linux certificate-management guide][chromium-nss]. Let's Encrypt distinguishes
localhost from owned DNS names and documents why a shared shipped private key
enables impersonation in its [localhost guidance][le-localhost]. Its
[DNS-01 documentation][le-challenges] supports validation without a publicly
reachable webserver. These sources establish mechanisms, not a tested ArtGod
installer.

Chrome documents [native messaging][native-messaging] as an extension-to-native
channel. Its [extension security FAQ][native-security] explicitly cautions that
extension-ID allowlists do not authenticate against arbitrary local binaries,
which can invoke a native host themselves. A companion extension therefore
requires the same careful native IPC admission boundary; it does not eliminate
the unauthorized-local-client question.

## Installation, launch, repair, and removal

1. A verified native installation creates an unpredictable installation ID and
   separate CA/server keys. It records the intended HTTPS origin and certificate
   identity in native-owned state. Never download a common private key or copy a
   key from another installation.
2. Native setup explains that browser trust is being added for this installation,
   shows the public certificate fingerprint and destination store, and invokes
   the supported OS/browser consent mechanism. Prefer the narrowest supported
   trust scope. A browser profile choice must preserve the user's ability to use
   ordinary wallet extensions. A dedicated project test profile is an isolation
   mechanism for this discovery, not a requirement to move a user's real wallet.
3. The installer verifies trust in the browser actually selected by the user.
   A successful native TLS client request does not prove that browser's trust
   store works. Policy-managed browsers may refuse local anchors; surface that
   as unsupported configuration with a concrete browser/setup recovery action.
4. Native launch binds the loopback listener first, verifies its own gateway's
   identity, then opens the canonical HTTPS origin and starts admission. A port
   conflict fails before any credential is delivered. No HTTP redirect or
   certificate exception is an initial step. A saved browser bookmark may open a
   trusted locked page and require a fresh native admission.
5. Leaf renewal happens locally ahead of expiry while the issuer is valid and
   available. It retains the installation origin and invalidates sessions if
   the runtime identity changes. Reconnects must perform ordinary certificate
   validation; an existing connection is not evidence that the new certificate
   works. Gateway shutdown explicitly closes old connections during identity
   replacement.
6. If trust is missing, expired, or mismatched, recovery begins in native Admin.
   Recreate or re-enroll the public certificate only after the native runtime has
   verified its own identity. Never instruct users to click through a warning.
   Replacing the issuer/server identity revokes all browser sessions and requires
   fresh admission. Native recovery must remain available when browser TLS fails.
7. Uninstall/identity replacement records and removes the exact trust entry that
   this installation added, using fingerprint/store identity rather than a shared
   display name. Remove obsolete browser trust and userland storage through an
   explicit supported cleanup flow. Copied/abandoned profiles and backup restores
   need a documented manual recovery path; removing a server certificate alone
   does not remove an old CA's authority.

These are proposed UX requirements. The native installer, browser consent UI,
upgrade, uninstall, and repair sequence have not been implemented or manually
validated on release platforms by this discovery.

## Scope of the local trust anchor

Use `artgod.localhost` for a standard installation and a suffixed hostname
for an independent [development identity](../../development/01-local-development.md#development-browser-identity).
Validate Origin and Host against the configured gateway.
The naming behavior is supported by [RFC 6761 section 6.3][localhost-rfc]. A
loopback IP SAN is a separate identity; include it only if that literal is an
intended entrypoint. Do not add wildcard public DNS names or broad local-network
IP ranges. Ports are part of the web origin but are not isolated by cookie
host/path rules; the application must preserve a single canonical gateway origin.

The issuer certificate should carry critical name constraints for the intended
local identity, appropriate CA/key-usage constraints, and no unnecessary EKUs.
DNS constraints alone leave IP SANs unrestricted. For a DNS-only identity,
explicitly exclude all IPv4 and IPv6 addresses; also exclude subdomains when the
intended authority is one exact hostname rather than its entire DNS subtree.
Generate an otherwise-valid certificate outside those constraints and prove each
supported browser rejects it. Check rejection of an issuer outside the trusted set.
Two trusted issuers covering the same name can both authenticate it. The
[enrollment checks](../07-local-runtime-trust.md#browser-trust-and-workspace-address)
address recognizable ArtGod conflicts. Test an exact name mismatch separately
from an untrusted issuer: each exercises a different validation step.

Do not claim that writing `nameConstraints` on a self-signed root makes its
authority narrow on every platform. [RFC 5280 section 6.1][pkix-rfc] treats the
trust anchor as a separate validation input. Chrome's
[114 enterprise release notes][chrome-anchor-constraints] report support for
constraints on local anchors beginning in 112; that is source support for Chrome,
not proof for Safari, Firefox, or all OS trust consumers. A constrained
intermediate limits that intermediate's issuing authority but leaves an
unconstrained trusted root powerful if its key is retained. If a platform ignores
anchor constraints, require a verified narrower trust mechanism, isolate the
issuer with an explicit accepted threat model, or withhold support. Do not silently
downgrade to an unconstrained host-wide CA.

The [Linux experiment](05-experiment.md) verifies the selected Chromium browser
rejects otherwise-valid certificates for another DNS name, a subdomain, and an
IPv4 literal when the constrained root is trusted. A separate isolated profile
accepts those same certificates when enrolled with an unconstrained certificate
for the same issuer key/name. This control separates constraint enforcement from
unrelated certificate failure. The source excludes both IP families; this run's
browser negative case uses IPv4 and does not independently exercise IPv6.

Browser profiles, exported cookies, the URL-launch channel, native IPC endpoints,
server private keys, and CA signing access have different access assumptions.
File mode `0600` separates other OS users but does not exclude arbitrary processes
running as the same user. OS key storage and per-process access controls must be
examined per platform. Merely excluding full-machine compromise does not establish
confidentiality from another same-user process. A compromised browser profile or
trusted-root store can also undo ordinary browser TLS assurances. These are
explicit credential/trust-store compromise cases, separate from an unprivileged
client that can only connect to loopback.

## Offline operation and operational dependencies

The recommended local-CA design has no required ArtGod DNS, public CA, enrollment
server, or certificate-renewal service. Offline first setup is feasible if the
verified package includes all trust-management dependencies and the selected
browser supports local enrollment. Leaf renewal depends on an available issuer,
the native key-protection mechanism, and a reasonably correct system clock.
Root expiry/loss or profile replacement can require native repair and consent.
Online revocation mechanisms must not be silently assumed available for a local
issuer; browser policy can change that behavior. Microsoft documents explicit
online checks for local anchors and their failure modes in its
[Edge certificate-verification notes][edge-verifier].

This does not make marketplace, blockchain RPC, extension installation/updates,
or P2P peer discovery offline. Local configuration and already-available data
remain usable according to each subsystem's domain rules. Public DNS with a
cached loopback record is not a robust offline resolution plan: caches expire and
browser resolver behavior differs. Public-certificate alternatives need a tested
local resolver/hosts strategy or another stable mapping, plus CA/DNS renewal
recovery. Publicly trusted certificate validity is changing; use actual issued
expiry and renewal guidance rather than a fixed long-lived assumption.
Let's Encrypt describes its planned shortening in
[Shorter Certificate Lifetimes and Rate Limits][le-lifetimes].

## Platform and browser matrix

`Tested` requires a recorded real-browser experiment in this worktree with TLS
validation enabled. `Source supported` means the vendor documents the underlying
mechanism. It is not an ArtGod compatibility certification. The
[experiment record](05-experiment.md) and
[machine-readable results](evidence/linux-chromium.json) record a successful
42-assertion browser experiment and ten native tests on Fedora Linux 43 x64,
Chromium 148.0.7778.96, Playwright 1.60.0, and TLS 1.3. No real wallet extension,
native trust installer, personal browser profile, or host trust store was used.
The final retained run is `tmp/trusted-userland-poc/run-NkZf0H/evidence.json`;
its tracked snapshot includes SHA-256 hashes for all six experiment source files.

| Platform / browser                                      | TLS trust mechanism and current evidence                                                                                                                                                                                  | Ordinary wallet extension position                                                                                     | Remaining verification                                                                                                                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fedora Linux 43 x64 / Playwright Chromium 148.0.7778.96 | Tested discovery: isolated NSS, TLS 1.3, wrong certificates, native admission, writes and revocation. Separately tested production identity: NSS enrollment and causal DNS/subdomain/IPv4/IPv6 constraint controls. | No real extension tested. Vendor extension support establishes feasibility only. | Packaged/default-browser setup and consent, macOS, wallet integration, and complete production gateway/backend authorization remain unverified. |
| Linux / installed Chrome                                | Source supported: local anchors and NSS store handling. Chromium experiment alone is not a test of installed Chrome or its packaging.                                                                                     | MetaMask lists Chrome as supported.                                                                                    | Release-channel browser, NSS store selection, consent/removal, constraints, wallet integration and policy behavior.                                                                                           |
| Linux / Firefox 155                                     | Tested production identity: native NSS enrollment in an isolated profile, unique `.localhost` resolution, secure context, and causal DNS/subdomain/IPv4/IPv6 anchor constraint rejection. See production evidence above. | MetaMask lists Firefox as supported; no real extension tested. | Packaged setup, macOS, real wallet integration and full gateway/backend authorization remain unverified. |
| Linux / Brave, Edge, Opera                              | Chromium lineage suggests feasibility; exact packaging/store behavior is unresolved here.                                                                                                                                 | MetaMask lists these browsers as supported.                                                                            | Each browser's actual trust/profile mechanism, wallet injection and permission behavior. No inherited tested status.                                                                                          |
| macOS / Chrome and Edge                                 | Source supported: locally installed roots remain recognized by the browser verifier.                                                                                                                                      | MetaMask lists both browsers as supported.                                                                             | macOS trust consent/privilege, Keychain protection, upgrade/removal, constraints, Intel/Apple silicon packaged runtime and wallet integration.                                                                |
| macOS / Firefox                                         | Source supported: Mozilla documents use of roots from the macOS system Keychain.                                                                                                                                          | MetaMask lists Firefox as supported.                                                                                   | Exact selected-store behavior, consent, constraints, session/connection cases, real wallet integration.                                                                                                       |
| macOS / Safari                                          | Source supported: explicit private-root trust; `.localhost` resolution was fixed in underlying OS frameworks in macOS 26 according to WebKit. ArtGod's macOS 13.5 minimum does not establish this behavior.               | MetaMask's listed desktop extension browsers do not include Safari; no equivalent wallet coverage is established here. | Verify OS-specific resolution, TLS/constraints/repair and a supported wallet. Earlier macOS requires a tested local-name mapping or browser restriction; do not rely on upstream DNS answering `.localhost`.  |
| Windows / Chrome and Edge                               | Source supported: local-root trust; Edge documents stricter RFC 5280 behavior. Windows ArtGod release artifacts remain deferred in current project README.                                                                | MetaMask lists both browsers as supported.                                                                             | User versus machine store, enrollment/removal privileges, key ACLs, packaged native runtime, constraints, wallet integration.                                                                                 |
| Windows / Firefox                                       | Source supported: Mozilla documents OS-root integration and profile CA configuration.                                                                                                                                     | MetaMask lists Firefox as supported.                                                                                   | Actual chosen user/store scope and browser setting, native bootstrap, issuer constraints, wallet integration.                                                                                                 |
| Mobile browsers / another device                        | No tested architecture here. Loopback reaches that device, not the desktop installation.                                                                                                                                  | Desktop extension compatibility does not imply mobile browser compatibility.                                           | A separate device-pairing/network/TLS threat model would be needed; excluded from this desktop local-browser recommendation.                                                                                  |

The vendor support underlying this matrix is documented by
[Chromium][chromium-nss], [Chrome's root-store FAQ][chrome-roots],
[Mozilla's platform-specific CA guide][firefox-ca],
[Apple's HTTPS test-server guidance][apple-https],
[Apple's certificate trust UI][apple-trust], and
[Microsoft Edge][edge-verifier]. MetaMask's [current FAQ][metamask-browsers]
lists desktop browser support; it does not certify this origin, installer, CSP,
or ArtGod integration. Preserve ordinary web-page provider discovery, including
[EIP-6963][eip6963], and verify it with synthetic credentials in isolated profiles.
No real-wallet operation is required to test provider discovery and user rejection.

The Safari resolution caveat is concrete: [WebKit issue 160504][safari-localhost]
reports failure on macOS 15.7 and success on macOS 26, with a WebKit maintainer
confirming implementation in lower OS networking frameworks. It does not justify
assuming that a Safari update on an older OS supplies the behavior. Mozilla's
[localhost resolver change][firefox-localhost] supports the different Firefox
approach of resolving these names to loopback inside the browser. The Chromium
experiment uses `.localhost` names without resolver overrides or host-file edits.

Serving Userland and its browser-facing API from the same local HTTPS origin
also avoids depending on public-origin-to-loopback exceptions. Chrome documents
an evolving [Local Network Access permission model][chrome-lna]; this is defense
in depth, not authorization and not a substitute for TLS. Do not assume older
Private Network Access preflight behavior or historical WebSocket gaps are
current cross-browser guarantees.

## Isolated Linux experiment requirements

The maintained project harness must import only the synthetic run's public CA
into a project-owned NSS database and launch a project-owned browser profile.
Do not disable certificate verification or use trusted-SPKI/localhost bypass
flags. Assert that a fresh browser with an empty isolated trust DB rejects the
certificate before relying on the positive trusted run.

Chromium's [current source][chromium-nss-source] checks an existing legacy
`$HOME/.pki/nssdb` before the XDG data location; setting a profile directory alone
does not isolate NSS. The [upstream XDG change][chromium-xdg-change] added
`XDG_DATA_HOME/pki/nssdb` as the next choice. An XDG override is safe only after
proving the legacy directory does not exist. Never relocate, replace, or modify
the user's real legacy database to make the test work.

When that legacy database exists, a private mount namespace can overlay its path
with the run's NSS database while leaving the actual host store untouched. Keep
the host filesystem read-only in that child namespace and grant writes only to
project-owned run state; preserve the existing `HOME` value. The root harness
must verify that the mount namespace works and record the effective store path.
If no supported namespace or Firefox-profile isolation is available, report the
environment blocker rather than testing with bypass flags or host trust changes.

An isolated namespace tests browser certificate validation using synthetic trust.
It does not prove an OS trust installer, secret storage boundary, or production
browser sandbox configuration. Retain run evidence under the worktree's `tmp/`;
keep private keys, tokens, browser profiles, and NSS databases untracked. Public
test summaries can record certificate fingerprints and validation results without
recording credentials.

## Primary references

[chromium-nss]: https://chromium.googlesource.com/chromium/src/%2B/master/docs/linux/cert_management.md
[chromium-nss-source]: https://chromium.googlesource.com/chromium/src/crypto/%2B/refs/heads/main/nss_util.cc
[chromium-xdg-change]: https://chromium.googlesource.com/chromium/src/crypto/%2B/cd0cd74231854ee6c56ae566ffd4d32bf994b8cc%5E%21/
[chrome-roots]: https://chromium.googlesource.com/chromium/src/%2B/85f3a4d935aab77e082ddeba1ab9acb00a6f42be/net/data/ssl/chrome_root_store/faq.md
[chrome-anchor-constraints]: https://storage.googleapis.com/support-kms-prod/ksbsGAY3CERd7AZ3VHO9aiUDI00f5klWFqvz
[firefox-ca]: https://support.mozilla.org/en-US/kb/setting-certificate-authorities-firefox
[apple-https]: https://developer.apple.com/library/archive/qa/qa1948/_index.html
[apple-trust]: https://support.apple.com/guide/keychain-access/change-the-trust-settings-of-a-certificate-kyca11871/mac
[edge-verifier]: https://learn.microsoft.com/en-us/deployedge/microsoft-edge-security-cert-verification
[le-localhost]: https://letsencrypt.org/docs/certificates-for-localhost/
[le-challenges]: https://letsencrypt.org/docs/challenge-types/
[le-lifetimes]: https://letsencrypt.org/2026/02/24/rate-limits-45-day-certs
[localhost-rfc]: https://www.rfc-editor.org/rfc/rfc6761#section-6.3
[pkix-rfc]: https://www.rfc-editor.org/rfc/rfc5280#section-6.1
[metamask-browsers]: https://metamask.io/faqs
[eip6963]: https://eips.ethereum.org/EIPS/eip-6963
[chrome-lna]: https://developer.chrome.com/blog/local-network-access
[native-messaging]: https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
[native-security]: https://chromium.googlesource.com/chromium/src/%2B/main/extensions/docs/security_faq.md
[safari-localhost]: https://bugs.webkit.org/show_bug.cgi?id=160504#c20
[firefox-localhost]: https://bugzilla.mozilla.org/show_bug.cgi?id=1220810
