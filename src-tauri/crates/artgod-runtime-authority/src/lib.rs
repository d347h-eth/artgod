//! Native-owned browser admission and authenticated local runtime composition.
//!
//! Interactive work linearizes at authority acceptance. Revocation prevents new
//! acceptance; it does not cancel work already accepted or undo external effects.
mod bootstrap;
mod contract;
mod gateway;
mod runtime;
mod server;
mod session;

pub use session::{
    AcceptOperation, Acceptance, AdmissionInput, Authority, AuthorityPolicy, PendingAdmission,
    Scope, ScopeValidation, SessionView, ValidateScope,
};

pub use bootstrap::{
    ClientIdentity, RuntimeBootstrap, RuntimeTls, ServerIdentity, ServiceEndpoint,
};
pub use contract::{contract, installed_scopes};

pub use runtime::{NativeRuntime, RuntimeEndpoints};

mod nats;
pub use nats::nats_configuration;
