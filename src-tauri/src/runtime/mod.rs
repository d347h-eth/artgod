mod app_config;
mod app_config_manifest;
mod backend_bidding_policy;
pub(crate) use backend_bidding_policy::{
    BiddingPolicyReader, BiddingPolicyRevision, CanonicalBiddingPolicy,
};
mod bidding_mandate;
mod bot_lifecycle;
mod bot_runtime;
mod config;
mod env_keys;
mod http_client;
mod http_fetch_resilience;
mod http_routes;
mod log_files;
mod maintenance_guard;
pub use maintenance_guard::run_sqlite_guard_child;
mod nats_guard;
mod nats_store;
pub use nats_guard::run_nats_guard_child;
mod process_registry;
#[allow(dead_code)]
mod runtime_roles {
    include!(concat!(env!("OUT_DIR"), "/runtime_roles.rs"));
}
mod recovery;
mod resource_contract;
mod rpc_auto_sourcing;
mod runtime_integrity;
mod supervisor;

pub use app_config::{
    AppConfigState, SaveAppConfigInput, ensure_desktop_config_paths, load_app_config_state,
    load_effective_app_config_values, save_app_config, use_default_app_config,
};
pub use bidding_mandate::{
    BiddingCollectionMandate, BiddingCollectionTokenScopeSummary, BiddingMandate,
    BiddingStartPolicy, format_wei_as_eth, format_wei_as_gwei,
};
#[cfg(test)]
pub(crate) use bidding_mandate::{BiddingPendingNoncePolicy, BiddingWethApprovalPolicy};
pub(crate) use bot_lifecycle::BotStartReservation;
pub use bot_runtime::{
    BotCriticalDependencyStatus, BotRuntimeSnapshot, BotRuntimeState, bot_runtime_spec,
    build_trading_secret_envelope_with_runtime,
};
pub(crate) use config::BotRuntimeLaunchConfig;
pub use config::{DesktopRuntimeConfig, DesktopWalletConfig};
pub(crate) use env_keys::RPC_ENDPOINT_LIST_ENV_KEY;
pub(crate) use http_client::native_http_client_builder;
pub(crate) use http_routes::runtime_api_routes;
pub(crate) use log_files::ensure_runtime_log_files;
pub use nats_store::run_preparation_child;
pub use rpc_auto_sourcing::{
    RpcEndpointBenchmarkInput, RpcEndpointBenchmarkResult, benchmark_rpc_endpoints,
};
pub use supervisor::{BackendReadiness, RuntimeEndpoints, RuntimeManager, RuntimeStatus};

mod userland;
pub use userland::UserlandStatus;

mod nats_security;
