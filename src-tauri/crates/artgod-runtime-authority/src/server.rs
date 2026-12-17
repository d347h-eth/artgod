use std::collections::HashMap;
use std::io::Cursor;
use std::sync::Arc;
use std::time::Duration;

use axum::{Extension, Router};
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    service::TowerToHyperService,
};
use rustls::{
    RootCertStore, ServerConfig,
    crypto::ring,
    pki_types::PrivateKeyDer,
    server::{ClientHello, ResolvesServerCert, WebPkiClientVerifier},
    sign::CertifiedKey,
};
use tokio::{
    net::TcpListener,
    sync::{Semaphore, watch},
    task::JoinSet,
};
use tokio_rustls::TlsAcceptor;

#[derive(Clone)]
pub(crate) struct PeerRole(pub String);

#[derive(Debug)]
pub(crate) struct ExactServerName {
    name: String,
    key: std::sync::RwLock<Arc<CertifiedKey>>,
}
impl ResolvesServerCert for ExactServerName {
    fn resolve(&self, hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        (hello.server_name() == Some(self.name.as_str()))
            .then(|| self.key.read().ok().map(|key| key.clone()))
            .flatten()
    }
}

pub(crate) fn certificates(
    pem: &str,
) -> Result<Vec<rustls::pki_types::CertificateDer<'static>>, String> {
    rustls_pemfile::certs(&mut Cursor::new(pem.as_bytes()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid certificate material".to_owned())
}
pub(crate) fn key(pem: &str) -> Result<PrivateKeyDer<'static>, String> {
    rustls_pemfile::private_key(&mut Cursor::new(pem.as_bytes()))
        .map_err(|_| "Invalid private key material")?
        .ok_or("Missing private key material".to_owned())
}
pub(crate) fn tls_config(
    cert: &str,
    private_key: &str,
    name: &str,
    client_ca: Option<&str>,
) -> Result<(Arc<ServerConfig>, Arc<ExactServerName>), String> {
    let provider = Arc::new(ring::default_provider());
    let builder = ServerConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| "Unsupported TLS versions")?;
    let builder = if let Some(ca) = client_ca {
        let mut roots = RootCertStore::empty();
        for cert in certificates(ca)? {
            roots.add(cert).map_err(|_| "Invalid runtime CA")?;
        }
        builder.with_client_cert_verifier(
            WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider.clone())
                .build()
                .map_err(|_| "Invalid runtime client verifier")?,
        )
    } else {
        builder.with_no_client_auth()
    };
    let certified = CertifiedKey::from_der(certificates(cert)?, key(private_key)?, &provider)
        .map_err(|_| "Invalid TLS certificate/key pair")?;
    let resolver = Arc::new(ExactServerName {
        name: name.to_owned(),
        key: std::sync::RwLock::new(Arc::new(certified)),
    });
    let mut config = builder.with_cert_resolver(resolver.clone());
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok((Arc::new(config), resolver))
}

/// Client certificates are chain-verified by rustls and then matched exactly to
/// the issued role certificate. Possessing another valid epoch role is insufficient.
pub(crate) async fn serve(
    listener: TcpListener,
    config: Arc<ServerConfig>,
    router: Router,
    peers: Arc<std::sync::RwLock<HashMap<Vec<u8>, String>>>,
    require_peer: bool,
    mut stop: watch::Receiver<bool>,
) {
    let acceptor = TlsAcceptor::from(config);
    let mut connections = JoinSet::new();
    let permits = Arc::new(Semaphore::new(
        crate::contract::number("/limits/maxConnections") as usize,
    ));
    loop {
        tokio::select! {
            _ = stop.changed() => break,
            Some(_) = connections.join_next(), if !connections.is_empty() => {},
            connection = listener.accept() => {
                let Ok((socket, _)) = connection else { break; };
                // Reject immediately at capacity; queued tasks would defeat the bound.
                let Ok(permit) = permits.clone().try_acquire_owned() else { continue; };
                let acceptor = acceptor.clone();
                let peers = peers.clone();
                let router = router.clone();
                connections.spawn(async move {
                    let _permit = permit;
                    let Ok(Ok(stream)) = tokio::time::timeout(Duration::from_secs(5), acceptor.accept(socket)).await else { return; };
                    let role = stream.get_ref().1.peer_certificates().and_then(|certs| certs.first())
                        .and_then(|cert| peers.read().ok()?.get(cert.as_ref()).cloned());
                    if require_peer && role.is_none() { return; }
                    let service = TowerToHyperService::new(router.layer(Extension(PeerRole(role.unwrap_or_default()))));
                    let _ = hyper::server::conn::http1::Builder::new()
                        .timer(TokioTimer::new())
                        .header_read_timeout(Duration::from_secs(crate::contract::number("/limits/headerTimeoutSeconds")))
                        .max_buf_size(32 * 1024)
                        .serve_connection(TokioIo::new(stream), service).await;
                });
            }
        }
    }
    connections.abort_all();
    while connections.join_next().await.is_some() {}
}

impl ExactServerName {
    pub(crate) fn refresh(
        &self,
        certificate: &str,
        private_key: &str,
        name: &str,
    ) -> Result<(), String> {
        if name != self.name {
            return Err("TLS renewal changed canonical identity".to_owned());
        }
        let certified = CertifiedKey::from_der(
            certificates(certificate)?,
            key(private_key)?,
            &ring::default_provider(),
        )
        .map_err(|_| "Invalid renewed TLS material")?;
        *self.key.write().map_err(|_| "TLS resolver unavailable")? = Arc::new(certified);
        Ok(())
    }
}
