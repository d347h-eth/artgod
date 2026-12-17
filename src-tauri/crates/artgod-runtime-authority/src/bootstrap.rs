use serde::{Deserialize, Serialize};

/// Private runtime credentials are deliberately not Debug; transfer only on the
/// retained parent-to-child pipe, never through environment/argv/log messages.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeBootstrap {
    pub version: u64,
    pub epoch: String,
    pub role: String,
    pub userland_origin: String,
    pub authority: ServiceEndpoint,
    pub backend: ServiceEndpoint,
    pub nats: ServiceEndpoint,
    pub tls: RuntimeTls,
    pub readiness_nonce: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServiceEndpoint {
    pub url: String,
    pub server_name: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeTls {
    pub ca_pem: String,
    pub client: ClientIdentity,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<ServerIdentity>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientIdentity {
    pub certificate_pem: String,
    pub private_key_pem: String,
    pub principal: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerIdentity {
    pub certificate_pem: String,
    pub private_key_pem: String,
    pub server_name: String,
}

impl Drop for ClientIdentity {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.private_key_pem);
    }
}
impl Drop for ServerIdentity {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.private_key_pem);
    }
}
