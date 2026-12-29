use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use crate::contract::{number, text};
use crate::gateway::{GatewayLoop, GatewayState};
use crate::server::{certificates, tls_config};
use crate::session::random_token;
use crate::{
    Authority, AuthorityPolicy, ClientIdentity, RuntimeBootstrap, RuntimeTls, ServerIdentity,
    ServiceEndpoint,
};
use artgod_runtime_identity::{BrowserIdentity, RuntimeIdentity, TlsIdentity};
use serde_json::Value;

/// Owns one native epoch. Dropping it first closes admission and then every
/// HTTPS connection; child credentials from this epoch are never reused.
pub struct NativeRuntime {
    pub authority: Arc<Mutex<Authority>>,
    epoch: String,
    origin: String,
    runtime_identity: RuntimeIdentity,
    endpoints: RuntimeEndpoints,
    backend_server: TlsIdentity,
    nats_server: TlsIdentity,
    supervisor_client: TlsIdentity,
    peers: Arc<RwLock<HashMap<Vec<u8>, String>>>,
    backend_nonce: String,
    gateway: Mutex<Option<GatewayLoop>>,
    public_resolver: Arc<crate::server::ExactServerName>,
}

#[derive(Clone)]
pub struct RuntimeEndpoints {
    pub authority: ServiceEndpoint,
    pub backend: ServiceEndpoint,
    pub nats: ServiceEndpoint,
}

impl NativeRuntime {
    const EPOCH_LENGTH: usize = 32;

    /// Recognize only the canonical process epoch used for private artifacts.
    pub fn is_epoch(value: &str) -> bool {
        value.len() == Self::EPOCH_LENGTH
            && value
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    }

    pub fn start(
        browser: &BrowserIdentity,
        public_port: u16,
        nats_port: u16,
    ) -> Result<Self, String> {
        Self::start_with_policy(
            browser,
            public_port,
            nats_port,
            RuntimeIdentity::DEFAULT_LIFETIME_DAYS,
            AuthorityPolicy::default(),
        )
    }

    /// Desktop settings are frozen for one epoch, including every later admission.
    pub fn start_with_policy(
        browser: &BrowserIdentity,
        public_port: u16,
        nats_port: u16,
        identity_days: u64,
        policy: AuthorityPolicy,
    ) -> Result<Self, String> {
        let epoch = random_token()[..Self::EPOCH_LENGTH].to_owned();
        let runtime_identity = RuntimeIdentity::with_lifetime_days(&epoch, identity_days)
            .map_err(|error| error.to_string())?;
        let public = TcpListener::bind((Ipv4Addr::LOCALHOST, public_port)).map_err(|error| {
            if error.kind() == std::io::ErrorKind::AddrInUse {
                "Userland HTTPS port is already in use"
            } else {
                "Failed to bind Userland HTTPS listener"
            }
        })?;
        let private = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .map_err(|_| "Failed to reserve native authority listener")?;
        // There is no trust in this reservation after release. A race occupying
        // it can deny startup, but cannot present the expected epoch certificate.
        let backend_reservation = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .map_err(|_| "Failed to reserve backend listener")?;
        let backend_port = backend_reservation
            .local_addr()
            .map_err(|_| "Failed to inspect backend listener")?
            .port();
        let authority_port = private
            .local_addr()
            .map_err(|_| "Failed to inspect authority listener")?
            .port();
        let public_port = public
            .local_addr()
            .map_err(|_| "Failed to inspect Userland listener")?
            .port();
        let endpoints = RuntimeEndpoints {
            authority: endpoint(
                "https",
                authority_port,
                runtime_identity
                    .principal(text("/roles/authority"))
                    .map_err(|error| error.to_string())?,
            ),
            backend: endpoint(
                "https",
                backend_port,
                runtime_identity
                    .principal(text("/roles/backend"))
                    .map_err(|error| error.to_string())?,
            ),
            nats: endpoint(
                "tls",
                nats_port,
                runtime_identity
                    .principal(text("/roles/nats"))
                    .map_err(|error| error.to_string())?,
            ),
        };
        let backend_server = runtime_identity
            .issue_server(text("/roles/backend"))
            .map_err(|error| error.to_string())?;
        let nats_server = runtime_identity
            .issue_server(text("/roles/nats"))
            .map_err(|error| error.to_string())?;
        let authority_server = runtime_identity
            .issue_server(text("/roles/authority"))
            .map_err(|error| error.to_string())?;
        let gateway_client = runtime_identity
            .issue_client(text("/roles/gateway"))
            .map_err(|error| error.to_string())?;
        let supervisor_client = runtime_identity
            .issue_client(text("/roles/supervisor"))
            .map_err(|error| error.to_string())?;
        let origin = format!("https://{}:{public_port}", browser.hostname());
        let scopes = crate::installed_scopes()?;
        let authority = Arc::new(Mutex::new(Authority::new(
            browser.installation_id().to_owned(),
            epoch.clone(),
            scopes,
            policy,
        )?));
        let peers = Arc::new(RwLock::new(HashMap::new()));
        let backend_client = http_client(&runtime_identity, &gateway_client, &endpoints.backend)?;
        let browser_server = browser.server_material();
        let (public_tls, public_resolver) = tls_config(
            &browser_server.certificate_pem,
            &browser_server.private_key_pem,
            &browser_server.server_name,
            None,
        )?;
        let (private_tls, _) = tls_config(
            &authority_server.certificate_pem,
            &authority_server.private_key_pem,
            &authority_server.server_name,
            Some(runtime_identity.ca_certificate_pem()),
        )?;
        let state = GatewayState {
            authority: authority.clone(),
            origin: origin.clone(),
            backend_origin: logical_url(&endpoints.backend)?,
            backend: backend_client,
        };
        drop(backend_reservation);
        let gateway = GatewayLoop::start(
            public,
            private,
            public_tls,
            private_tls,
            state,
            peers.clone(),
        )?;
        Ok(Self {
            authority,
            epoch,
            origin,
            runtime_identity,
            endpoints,
            backend_server,
            nats_server,
            supervisor_client,
            peers,
            backend_nonce: random_token(),
            gateway: Mutex::new(Some(gateway)),
            public_resolver,
        })
    }

    pub fn refresh_browser_certificate(&self, browser: &BrowserIdentity) -> Result<(), String> {
        let material = browser.server_material();
        self.public_resolver.refresh(
            &material.certificate_pem,
            &material.private_key_pem,
            &material.server_name,
        )
    }
    pub fn expires_at(&self) -> i64 {
        self.runtime_identity.expires_at()
    }
    pub fn not_before(&self) -> i64 {
        self.runtime_identity.not_before()
    }
    pub fn is_accepting(&self) -> bool {
        self.authority
            .lock()
            .is_ok_and(|authority| authority.is_accepting())
    }
    pub fn origin(&self) -> &str {
        &self.origin
    }
    pub fn epoch(&self) -> &str {
        &self.epoch
    }
    pub fn endpoints(&self) -> RuntimeEndpoints {
        self.endpoints.clone()
    }
    pub fn ca_certificate_pem(&self) -> &str {
        self.runtime_identity.ca_certificate_pem()
    }
    pub fn nats_server(&self) -> &TlsIdentity {
        &self.nats_server
    }
    pub fn principal(&self, role: &str) -> Result<String, String> {
        self.runtime_identity
            .principal(role)
            .map_err(|error| error.to_string())
    }

    pub fn bootstrap(&self, role: &str) -> Result<RuntimeBootstrap, String> {
        let client = self
            .runtime_identity
            .issue_client(role)
            .map_err(|error| error.to_string())?;
        let der = certificates(&client.certificate_pem)?
            .first()
            .ok_or("Missing child certificate")?
            .to_vec();
        self.peers
            .write()
            .map_err(|_| "Failed to register runtime identity")?
            .insert(der, role.to_owned());
        Ok(RuntimeBootstrap {
            version: number("/version"),
            epoch: self.epoch.clone(),
            role: role.to_owned(),
            userland_origin: self.origin.clone(),
            authority: self.endpoints.authority.clone(),
            backend: self.endpoints.backend.clone(),
            nats: self.endpoints.nats.clone(),
            tls: RuntimeTls {
                ca_pem: self.runtime_identity.ca_certificate_pem().to_owned(),
                client: ClientIdentity {
                    certificate_pem: client.certificate_pem.clone(),
                    private_key_pem: client.private_key_pem.clone(),
                    principal: client.server_name.clone(),
                },
                server: (role == text("/roles/backend")).then(|| ServerIdentity {
                    certificate_pem: self.backend_server.certificate_pem.clone(),
                    private_key_pem: self.backend_server.private_key_pem.clone(),
                    server_name: self.backend_server.server_name.clone(),
                }),
            },
            readiness_nonce: if role == text("/roles/backend") {
                self.backend_nonce.clone()
            } else {
                random_token()
            },
        })
    }

    pub fn probe_nats(&self) -> Result<bool, String> {
        use std::io::{BufRead, BufReader, Read, Write};
        let mut roots = rustls::RootCertStore::empty();
        for certificate in certificates(self.runtime_identity.ca_certificate_pem())? {
            roots.add(certificate).map_err(|_| "Invalid broker CA")?;
        }
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(|_| "Invalid broker TLS policy")?
            .with_root_certificates(roots)
            .with_client_auth_cert(
                certificates(&self.supervisor_client.certificate_pem)?,
                crate::server::key(&self.supervisor_client.private_key_pem)?,
            )
            .map_err(|_| "Invalid broker client certificate")?;
        let port = reqwest::Url::parse(&self.endpoints.nats.url)
            .map_err(|_| "Invalid broker endpoint")?
            .port()
            .ok_or("Missing broker port")?;
        let socket = std::net::TcpStream::connect_timeout(
            &SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
            Duration::from_millis(250),
        )
        .map_err(|_| "Owned broker is unavailable")?;
        socket
            .set_read_timeout(Some(Duration::from_millis(500)))
            .map_err(|_| "Broker timeout unavailable")?;
        socket
            .set_write_timeout(Some(Duration::from_millis(500)))
            .map_err(|_| "Broker timeout unavailable")?;
        let name = rustls::pki_types::ServerName::try_from(self.endpoints.nats.server_name.clone())
            .map_err(|_| "Invalid broker identity")?;
        let connection = rustls::ClientConnection::new(Arc::new(config), name)
            .map_err(|_| "Broker TLS startup failed")?;
        let mut stream = rustls::StreamOwned::new(connection, socket);
        stream.write_all(b"CONNECT {\"tls_required\":true,\"lang\":\"rust\",\"version\":\"native\",\"protocol\":1}\r\nPING\r\n")
            .map_err(|_| "Broker TLS authentication failed")?;
        stream.flush().map_err(|_| "Broker probe failed")?;
        let mut reader = BufReader::new(stream).take(8192);
        loop {
            let mut line = String::new();
            if reader
                .read_line(&mut line)
                .map_err(|_| "Broker probe failed")?
                == 0
            {
                return Ok(false);
            }
            if line == "PONG\r\n" {
                return Ok(true);
            }
            if line.starts_with("-ERR") {
                return Ok(false);
            }
        }
    }

    /// Authenticates the backend's exact epoch identity before checking semantic
    /// readiness; a listener with a JSON `{ok:true}` response is insufficient.
    pub fn probe_backend(&self) -> Result<bool, String> {
        let client = http_client(
            &self.runtime_identity,
            &self.supervisor_client,
            &self.endpoints.backend,
        )?;
        let url = format!(
            "{}{}",
            logical_url(&self.endpoints.backend)?,
            text("/routes/healthRuntime")
        );
        let expected_epoch = self.epoch.clone();
        let expected_nonce = self.backend_nonce.clone();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "Failed to create readiness probe")?;
        runtime.block_on(async {
            let response = client
                .get(url)
                .timeout(Duration::from_millis(750))
                .send()
                .await
                .map_err(|_| "Authenticated backend is unavailable")?;
            if !response.status().is_success() {
                return Ok(false);
            }
            let payload: Value = response
                .json()
                .await
                .map_err(|_| "Invalid authenticated readiness response")?;
            Ok(payload.get("ok").and_then(Value::as_bool) == Some(true)
                && payload.get("epoch").and_then(Value::as_str) == Some(&expected_epoch)
                && payload.get("readinessNonce").and_then(Value::as_str) == Some(&expected_nonce))
        })
    }

    pub fn backend_client(&self) -> Result<(reqwest::Client, String), String> {
        Ok((
            http_client(
                &self.runtime_identity,
                &self.supervisor_client,
                &self.endpoints.backend,
            )?,
            logical_url(&self.endpoints.backend)?,
        ))
    }
    pub fn stop(&self) {
        self.close_admission();
        if let Ok(mut gateway) = self.gateway.lock() {
            drop(gateway.take());
        }
    }
    pub fn close_admission(&self) {
        if let Ok(mut authority) = self.authority.lock() {
            authority.close();
        }
    }
}
impl Drop for NativeRuntime {
    fn drop(&mut self) {
        self.stop();
    }
}

fn endpoint(protocol: &str, port: u16, server_name: String) -> ServiceEndpoint {
    ServiceEndpoint {
        url: format!("{protocol}://127.0.0.1:{port}"),
        server_name,
    }
}
fn logical_url(endpoint: &ServiceEndpoint) -> Result<String, String> {
    let url = reqwest::Url::parse(&endpoint.url).map_err(|_| "Invalid private service endpoint")?;
    Ok(format!(
        "https://{}:{}",
        endpoint.server_name,
        url.port().ok_or("Missing private service port")?
    ))
}
fn http_client(
    identity: &RuntimeIdentity,
    client: &TlsIdentity,
    endpoint: &ServiceEndpoint,
) -> Result<reqwest::Client, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let cert = reqwest::Certificate::from_pem(identity.ca_certificate_pem().as_bytes())
        .map_err(|_| "Invalid private service CA")?;
    let pem = zeroize::Zeroizing::new(format!(
        "{}\n{}",
        client.certificate_pem, client.private_key_pem
    ));
    let identity = reqwest::Identity::from_pem(pem.as_bytes())
        .map_err(|_| "Invalid private service client identity")?;
    let url = reqwest::Url::parse(&endpoint.url).map_err(|_| "Invalid private service endpoint")?;
    let port = url.port().ok_or("Missing private service port")?;
    reqwest::Client::builder()
        .tls_backend_rustls()
        .min_tls_version(reqwest::tls::Version::TLS_1_3)
        .tls_certs_only([cert])
        .identity(identity)
        .resolve(
            &endpoint.server_name,
            SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
        )
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .build()
        .map_err(|_| "Failed to construct authenticated service client".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AdmissionInput;
    use serde_json::json;

    fn directory() -> std::path::PathBuf {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../tmp/runtime-authority/tests");
        std::fs::create_dir_all(&base).unwrap();
        tempfile::Builder::new()
            .prefix("native-")
            .tempdir_in(base)
            .unwrap()
            .keep()
    }
    fn browser_client(browser: &BrowserIdentity, origin: &str) -> reqwest::Client {
        let url = reqwest::Url::parse(origin).unwrap();
        reqwest::Client::builder()
            .tls_backend_rustls()
            .tls_certs_only([reqwest::Certificate::from_pem(
                browser.root_certificate_pem().as_bytes(),
            )
            .unwrap()])
            .resolve(
                url.host_str().unwrap(),
                SocketAddr::from((Ipv4Addr::LOCALHOST, url.port().unwrap())),
            )
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
    }
    #[test]
    fn native_https_admission_role_checks_revocation_and_restart() {
        let browser = BrowserIdentity::load_or_create(&directory().join("browser")).unwrap();
        let policy = AuthorityPolicy {
            absolute_lifetime: Duration::from_secs(2 * 86_400),
            idle_timeout: Some(Duration::from_secs(600)),
            ..AuthorityPolicy::default()
        };
        let native = NativeRuntime::start_with_policy(&browser, 0, 44222, 14, policy).unwrap();
        let client = browser_client(&browser, native.origin());
        let async_runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let origin = native.origin().to_owned();
        let scope = text("/scopes/biddingConfigure").to_owned();
        let session_cookie = async_runtime.block_on(async {
            let status: Value = client.get(format!("{origin}{}",text("/routes/session"))).send().await.unwrap().json().await.unwrap();
            assert_eq!(status["authenticated"], false);
            let rejected = client.post(format!("{origin}{}",text("/routes/pairing"))).header("origin","https://hostile.invalid").json(&json!({})).send().await.unwrap();
            assert_eq!(rejected.status(), reqwest::StatusCode::FORBIDDEN);
            let paired = client.post(format!("{origin}{}",text("/routes/pairing"))).header("origin",&origin).json(&json!({})).send().await.unwrap();
            let proof_cookie = paired.headers().get("set-cookie").unwrap().to_str().unwrap().split(';').next().unwrap().to_owned();
            let challenge: Value = paired.json().await.unwrap();
            let challenge = challenge["challenge"].as_str().unwrap();
            let redeem = |proof: &str| client.post(format!("{origin}{}",text("/routes/redeem")))
                .header("origin",&origin).header("cookie",proof).json(&json!({"challenge":challenge})).send();
            let pending = redeem(&proof_cookie).await.unwrap();
            assert_eq!(pending.status(), reqwest::StatusCode::NO_CONTENT);
            assert!(!pending.headers().contains_key("set-cookie"));
            let approval = native.authority.lock().unwrap().admit(AdmissionInput { challenge: challenge.to_owned(), scopes: vec![scope.clone()] }).unwrap();
            let wrong_profile = format!("{}={}", text("/cookies/pairing"), random_token());
            let rejected = redeem(&wrong_profile).await.unwrap();
            assert_eq!(rejected.status(),reqwest::StatusCode::UNAUTHORIZED);
            assert!(!rejected.headers().contains_key("set-cookie"));
            let redeemed = redeem(&proof_cookie).await.unwrap();
            assert_eq!(redeemed.status(), reqwest::StatusCode::OK);
            let header = redeemed.headers().get_all("set-cookie").iter().map(|value|value.to_str().unwrap())
                .find(|value|value.starts_with(text("/cookies/session"))).unwrap();
            assert!(header.contains("Max-Age=172800"), "Expected the configured two-day session lifetime");
            let session_cookie = header.split(';').next().unwrap().to_owned();
            let status: Value = redeemed.json().await.unwrap();
            assert_eq!(status["authenticated"],true);
            assert!(status["session"]["idleExpiresAt"].is_string());
            assert_eq!(approval.wait().await.unwrap(), status["session"]["id"]);
            let reused = redeem(&proof_cookie).await.unwrap();
            assert_eq!(reused.status(),reqwest::StatusCode::UNAUTHORIZED);
            let bootstrap = native.bootstrap(text("/roles/backend")).unwrap();
            let role_identity = TlsIdentity { certificate_pem: bootstrap.tls.client.certificate_pem.clone(), private_key_pem: bootstrap.tls.client.private_key_pem.clone(), server_name: bootstrap.tls.client.principal.clone() };
            let backend = http_client(&native.runtime_identity,&role_identity,&native.endpoints.authority).unwrap();
            let token = session_cookie.split_once('=').unwrap().1;
            let operation = json!({"sessionToken":token,"operationId":"test-operation","action":scope,"resource":{},"payloadDigest":"ab".repeat(32)});
            let authority_url = format!("{}{}",logical_url(&native.endpoints.authority).unwrap(),text("/routes/authorityAccept"));
            let validation_url = format!("{}{}",logical_url(&native.endpoints.authority).unwrap(),text("/routes/authorityValidate"));
            let validation: Value = backend.post(&validation_url).json(&json!({"sessionToken":token,"action":scope})).send().await.unwrap().json().await.unwrap();
            assert_eq!(validation["sessionHandle"], status["session"]["id"]);
            assert!(validation.get("acceptedAt").is_none());
            assert_eq!(backend.post(&authority_url).json(&operation).send().await.unwrap().status(),reqwest::StatusCode::OK);
            let wrong_role = native.bootstrap(text("/roles/supervisor")).unwrap();
            let wrong_identity = TlsIdentity { certificate_pem: wrong_role.tls.client.certificate_pem.clone(), private_key_pem: wrong_role.tls.client.private_key_pem.clone(), server_name: wrong_role.tls.client.principal.clone() };
            let forbidden = http_client(&native.runtime_identity,&wrong_identity,&native.endpoints.authority).unwrap();
            assert_eq!(forbidden.post(&authority_url).json(&operation).send().await.unwrap().status(),reqwest::StatusCode::FORBIDDEN);
            native.authority.lock().unwrap().revoke(status["session"]["id"].as_str().unwrap());
            assert_eq!(backend.post(&authority_url).json(&operation).send().await.unwrap().status(),reqwest::StatusCode::UNAUTHORIZED);
            // Restart must reject a session that was still valid, independently
            // of the explicit revocation exercised above.
            let fresh_token = {
                let mut authority = native.authority.lock().unwrap();
                let (proof, challenge, _) = authority.pair(None).unwrap();
                authority.admit(AdmissionInput { challenge: challenge.clone(), scopes: vec![scope.clone()] }).unwrap();
                authority.redeem(&challenge, &proof, "").unwrap().unwrap().0
            };
            let fresh_cookie = format!("{}={fresh_token}", text("/cookies/session"));
            let status: Value = client.get(format!("{origin}{}",text("/routes/session"))).header("cookie", &fresh_cookie).send().await.unwrap().json().await.unwrap();
            assert_eq!(status["authenticated"],true);
            fresh_cookie
        });
        let previous_epoch = native.epoch().to_owned();
        let port = reqwest::Url::parse(native.origin())
            .unwrap()
            .port()
            .unwrap();
        drop(native);
        let restarted = NativeRuntime::start(&browser, port, 44222).unwrap();
        assert_ne!(previous_epoch, restarted.epoch());
        let client = browser_client(&browser, restarted.origin());
        async_runtime.block_on(async {
            let status: Value = client
                .get(format!("{origin}{}", text("/routes/session")))
                .header("cookie", session_cookie)
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(status["authenticated"], false);
        });
    }
}
