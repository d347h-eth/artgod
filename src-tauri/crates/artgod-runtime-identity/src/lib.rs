//! Native-owned certificate identities and explicit local-browser trust lifecycle.
//!
//! Browser trust enrollment is never a startup side effect. The caller must expose
//! trust changes only through authenticated native UI and show the exact public
//! fingerprint and target returned by this crate before executing the change.

mod certificates;
mod storage;
pub mod trust;

pub use certificates::{
    BrowserHost, BrowserIdentity, BrowserIdentitySummary, RuntimeIdentity, TlsIdentity,
};

#[derive(Debug, thiserror::Error)]
pub enum IdentityError {
    #[error("Certificate identity requires native repair: {0}")]
    RepairRequired(&'static str),
    #[error("Invalid identity input: {0}")]
    InvalidInput(&'static str),
    #[error("Another native process owns this installation identity")]
    IdentityBusy,
    #[error("Identity storage failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("Certificate generation failed: {0}")]
    Certificate(#[from] rcgen::Error),
    #[error("Trust operation failed: {0}")]
    Trust(String),
}

pub type Result<T> = std::result::Result<T, IdentityError>;
