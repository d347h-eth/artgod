use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use artgod_secret_prompt_protocol::UnlockBiddingSettings;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use zeroize::Zeroizing;

use crate::desktop_log::append_desktop_log;
use crate::runtime::{
    BiddingStartPolicy, BotCriticalDependencyStatus, BotRuntimeLaunchConfig, BotRuntimeSnapshot,
    BotRuntimeState, BotStartReservation, DesktopRuntimeConfig, DesktopWalletConfig,
    ETHEREUM_MAINNET_CHAIN_ID, RuntimeManager, bot_runtime_spec,
    build_trading_secret_envelope_with_runtime, format_wei_as_eth, format_wei_as_gwei,
};
use crate::wallet::application::use_cases::{
    AssignWalletToBot, AssignWalletToBotError, AssignWalletToBotInput, UnlockWalletForBotStart,
    UnlockWalletForBotStartError, UnlockWalletForBotStartInput,
};
use crate::wallet::domain::{BotKind, PassphrasePolicy, WalletMetadata, WalletStatus};
use crate::wallet::infra::keystore::AlloyKeystore;
use crate::wallet::infra::prompt::{
    SecretPromptCancellation, SecretPromptError, SecretPromptSidecar,
};
use crate::wallet::infra::storage::FsWalletStore;

use super::WalletCommandState;
use crate::DesktopState;

const BIDDING_OPEN_SEA_SECRET_KEYS: &[&str] = &[
    "OPENSEA_STREAM_SECRET_KEY",
    "OPENSEA_BIDDING_SECRET_KEY",
    "OPENSEA_SNAPSHOT_SECRET_KEY",
];
const BOT_LOG_LEVEL_INFO: &str = "info";
const BOT_LOG_LEVEL_ERROR: &str = "error";

/// Tauri-managed bot command state for wallet-bound runtime control.
#[derive(Clone)]
pub struct BotCommandState {
    store: Arc<FsWalletStore>,
    keystore: Arc<AlloyKeystore>,
    passphrase_policy: PassphrasePolicy,
    prompt: SecretPromptSidecar,
    bot_unlock_stabilization_delay_ms: u64,
}

struct FrozenBotStartContext {
    launch_config: BotRuntimeLaunchConfig,
    assigned_wallet: WalletMetadata,
    bidding_start_policy: Option<BiddingStartPolicy>,
}

struct CancelledBotStartStateGuard<'a> {
    app: &'a AppHandle,
    runtime: &'a RuntimeManager,
    reservation: &'a BotStartReservation,
}

impl Drop for CancelledBotStartStateGuard<'_> {
    fn drop(&mut self) {
        if self.reservation.is_cancelled() {
            let _ = self.runtime.set_bot_runtime_state(
                self.app,
                self.reservation.bot_kind(),
                BotRuntimeState::Stopped,
                None,
            );
        }
    }
}

impl SecretPromptCancellation for BotStartReservation {
    fn is_cancelled(&self) -> bool {
        BotStartReservation::is_cancelled(self)
    }

    fn cancelled(&self) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        Box::pin(BotStartReservation::cancelled(self))
    }
}

impl BotCommandState {
    /// Derives bot command state from the composition-owned wallet state.
    pub fn from_wallet_state(
        app: &AppHandle,
        wallet_state: &WalletCommandState,
    ) -> Result<Self, String> {
        let wallet_config = DesktopWalletConfig::load_or_create(app)?;
        Ok(Self {
            store: wallet_state.store().clone(),
            keystore: wallet_state.keystore().clone(),
            passphrase_policy: wallet_state.passphrase_policy().clone(),
            prompt: wallet_state.prompt().clone(),
            bot_unlock_stabilization_delay_ms: wallet_config.bot_unlock_stabilization_delay_ms,
        })
    }

    fn assign_wallet_use_case(&self) -> AssignWalletToBot {
        AssignWalletToBot::new(self.store.clone())
    }

    fn unlock_wallet_use_case(&self) -> UnlockWalletForBotStart {
        UnlockWalletForBotStart::new(
            self.store.clone(),
            self.keystore.clone(),
            self.passphrase_policy.clone(),
        )
    }

    fn list_bots(
        &self,
        app: &AppHandle,
        runtime: &RuntimeManager,
    ) -> Result<Vec<BotRuntimeDto>, String> {
        let wallets = self
            .store
            .list_wallets()
            .map_err(|error| format!("Wallet metadata could not be loaded: {error}"))?;
        let runtime_snapshots = runtime.list_bot_runtime_snapshots()?;
        let mut bot_dtos = Vec::with_capacity(runtime_snapshots.len());
        for snapshot in &runtime_snapshots {
            let disabled_reason = resolve_bot_disabled_reason(app, snapshot.bot_kind)?;
            bot_dtos.push(self.to_bot_runtime_dto(snapshot, &wallets, disabled_reason));
        }
        Ok(bot_dtos)
    }

    fn assign_wallet(
        &self,
        app: &AppHandle,
        runtime: &RuntimeManager,
        bot_kind: BotKind,
        wallet_id: Option<String>,
    ) -> Result<BotRuntimeDto, String> {
        runtime.with_idle_bot_mutation(bot_kind, || {
            self.assign_wallet_while_idle(app, runtime, bot_kind, wallet_id)
        })
    }

    fn assign_wallet_while_idle(
        &self,
        app: &AppHandle,
        runtime: &RuntimeManager,
        bot_kind: BotKind,
        wallet_id: Option<String>,
    ) -> Result<BotRuntimeDto, String> {
        let snapshot = runtime.bot_runtime_state(bot_kind)?;
        if snapshot.as_ref().is_some_and(is_bot_runtime_busy) {
            return Err("Stop the bot before changing its wallet assignment.".to_owned());
        }

        self.assign_wallet_use_case()
            .execute(AssignWalletToBotInput {
                bot_kind,
                wallet_id,
            })
            .map_err(|error| {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_ERROR,
                    &format!("Bot wallet assignment failed: {error}"),
                );
                sanitize_assign_wallet_error(error)
            })?;

        let _ = runtime.clear_bot_runtime_state(app, bot_kind);
        let snapshot = runtime
            .bot_runtime_state(bot_kind)?
            .ok_or_else(|| "Bot runtime snapshot is unavailable.".to_owned())?;
        let wallets = self
            .store
            .list_wallets()
            .map_err(|error| format!("Wallet metadata could not be loaded: {error}"))?;
        let disabled_reason = resolve_bot_disabled_reason(app, bot_kind)?;
        Ok(self.to_bot_runtime_dto(&snapshot, &wallets, disabled_reason))
    }

    async fn start_bot(
        &self,
        app: &AppHandle,
        runtime: &RuntimeManager,
        bot_kind: BotKind,
    ) -> Result<BotRuntimeDto, String> {
        // Reserve the bot generation before waiting on dependencies or starting wallet unlock.
        let reservation = runtime.begin_bot_unlock(app, bot_kind)?;
        let _cancelled_start_state = CancelledBotStartStateGuard {
            app,
            runtime,
            reservation: &reservation,
        };

        // Freeze all bot process inputs before showing the native unlock prompt.
        let runtime_config = match DesktopRuntimeConfig::load_or_create(app) {
            Ok(config) => config,
            Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
        };
        match resolve_bot_disabled_reason_from_config(&runtime_config, bot_kind) {
            Ok(Some(reason)) => {
                runtime.set_reserved_bot_runtime_state(
                    app,
                    &reservation,
                    BotRuntimeState::Disabled,
                    Some(reason.clone()),
                )?;
                return Err(reason);
            }
            Ok(None) => {}
            Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
        }
        let launch_config = match runtime_config
            .bot_runtime_launch_config(*bot_runtime_spec(bot_kind))
            .map_err(|error| {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_ERROR,
                    &format!("Trading bot recipient validation failed: {error}"),
                );
                "Trading bot runtime failed security validation. See desktop-app logs.".to_owned()
            }) {
            Ok(config) => config,
            Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
        };

        let assigned_wallet = match self.load_assigned_wallet(bot_kind) {
            Ok(wallet) => wallet,
            Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
        };

        if let Err(error) = runtime.wait_until_bot_dependencies_stable(
            &reservation,
            self.bot_unlock_stabilization_delay_ms,
        ) {
            return self.fail_bot_start(app, runtime, &reservation, error);
        }

        // Only the assigned wallet and process-wide settings are frozen at unlock.
        // The bot loads its own job schedule after accepting the secret envelope.
        let bidding_start_policy = match bot_kind {
            BotKind::Bidding => {
                if launch_config.chain_id != ETHEREUM_MAINNET_CHAIN_ID {
                    return self.fail_bot_start(
                        app,
                        runtime,
                        &reservation,
                        "Bidding requires Ethereum mainnet. Check the configured chain.".to_owned(),
                    );
                }
                match BiddingStartPolicy::from_process_env(&launch_config.process_env) {
                    Ok(policy) => Some(policy),
                    Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
                }
            }
            BotKind::Sniping => None,
        };
        let prompt_settings = match bidding_start_policy
            .as_ref()
            .map(build_prompt_settings)
            .transpose()
        {
            Ok(settings) => settings,
            Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
        };
        let frozen = FrozenBotStartContext {
            launch_config,
            assigned_wallet,
            bidding_start_policy,
        };

        let prompt_output = match self
            .prompt
            .request_unlock(
                app,
                frozen.assigned_wallet.label.as_str().to_owned(),
                frozen.assigned_wallet.address.as_str().to_owned(),
                bot_runtime_spec(bot_kind).startup_reason.to_owned(),
                prompt_settings,
                &reservation,
            )
            .await
        {
            Ok(output) => output,
            Err(SecretPromptError::LifecycleCancelled { .. }) => {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_INFO,
                    &format!("{bot_kind:?} bot start cancelled by lifecycle owner"),
                );
                runtime.set_bot_runtime_state(app, bot_kind, BotRuntimeState::Stopped, None)?;
                return self.get_bot_runtime_dto(app, runtime, bot_kind);
            }
            Err(SecretPromptError::Cancelled { .. }) => {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_INFO,
                    &format!("{bot_kind:?} bot unlock prompt cancelled"),
                );
                runtime.set_reserved_bot_runtime_state(
                    app,
                    &reservation,
                    BotRuntimeState::Locked,
                    None,
                )?;
                return self.get_bot_runtime_dto(app, runtime, bot_kind);
            }
            Err(error @ SecretPromptError::Busy { .. }) => {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_INFO,
                    &format!("Bot unlock prompt deferred: {error}"),
                );
                runtime.set_reserved_bot_runtime_state(
                    app,
                    &reservation,
                    BotRuntimeState::Locked,
                    None,
                )?;
                return Err(sanitize_prompt_error(&error));
            }
            Err(error) => {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_ERROR,
                    &format!("Bot unlock prompt failed: {error}"),
                );
                runtime.set_reserved_bot_runtime_state(
                    app,
                    &reservation,
                    BotRuntimeState::Error,
                    Some(sanitize_prompt_error(&error)),
                )?;
                return Err(sanitize_prompt_error(&error));
            }
        };

        // Reject any config, assignment or core change before decrypting.
        if let Err(error) =
            self.validate_frozen_bot_start_context(app, runtime, &reservation, &frozen)
        {
            return self.fail_bot_start(app, runtime, &reservation, error);
        }

        let unlock_use_case = self.unlock_wallet_use_case();
        let unlock_input = UnlockWalletForBotStartInput {
            wallet_id: frozen.assigned_wallet.wallet_id.clone(),
            bot_kind,
            passphrase: prompt_output.passphrase,
        };
        let unlocked_wallet =
            tauri::async_runtime::spawn_blocking(move || unlock_use_case.execute(unlock_input))
                .await;
        let unlocked_wallet = match unlocked_wallet {
            Ok(result) => result.map_err(|error| {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_ERROR,
                    &format!("Bot wallet unlock failed: {error}"),
                );
                sanitize_unlock_wallet_error(error)
            }),
            Err(error) => {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_ERROR,
                    &format!("Bot wallet decrypt task failed: {error}"),
                );
                Err("Wallet could not be unlocked. See desktop-app logs.".to_owned())
            }
        };
        let unlocked_wallet = match unlocked_wallet {
            Ok(wallet) => wallet,
            Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
        };
        if unlocked_wallet.bot_kind != bot_kind
            || unlocked_wallet.metadata.wallet_id != frozen.assigned_wallet.wallet_id
            || unlocked_wallet.metadata.address != frozen.assigned_wallet.address
        {
            return self.fail_bot_start(
                app,
                runtime,
                &reservation,
                "Wallet assignment changed during unlock. Review it, then start the bot again."
                    .to_owned(),
            );
        }

        // Strong KDF work may outlive a stop request; fence every input again before handoff.
        if let Err(error) =
            self.validate_frozen_bot_start_context(app, runtime, &reservation, &frozen)
        {
            return self.fail_bot_start(app, runtime, &reservation, error);
        }

        let runtime_bootstrap = match runtime
            .userland
            .bootstrap(bot_runtime_spec(bot_kind).process_name)
        {
            Ok(bootstrap) => bootstrap,
            Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
        };
        let secret_envelope = build_trading_secret_envelope_with_runtime(
            &unlocked_wallet.metadata.wallet_id,
            unlocked_wallet.metadata.address.as_str(),
            bot_kind,
            frozen.launch_config.chain_id,
            frozen.bidding_start_policy.as_ref(),
            &unlocked_wallet.private_key,
            Some(&runtime_bootstrap),
        )
        .map_err(|error| {
            append_desktop_log(
                app,
                BOT_LOG_LEVEL_ERROR,
                &format!("Trading secret envelope build failed: {error}"),
            );
            "Trading bot secret handoff failed.".to_owned()
        });
        let secret_envelope = match secret_envelope {
            Ok(envelope) => Zeroizing::new(envelope),
            Err(error) => return self.fail_bot_start(app, runtime, &reservation, error),
        };

        if let Err(error) = runtime.validate_bot_start(&reservation) {
            return self.fail_bot_start(app, runtime, &reservation, error);
        }
        runtime.set_reserved_bot_bidding_start_policy(
            app,
            &reservation,
            frozen.bidding_start_policy.clone(),
        )?;
        runtime.set_reserved_bot_runtime_state(
            app,
            &reservation,
            BotRuntimeState::Starting,
            None,
        )?;
        runtime
            .start_bot_runtime(
                app.clone(),
                &reservation,
                frozen.launch_config,
                secret_envelope,
            )
            .map_err(|error| {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_ERROR,
                    &format!("Trading bot start failed: {error}"),
                );
                "Trading bot failed to start. See desktop-app logs.".to_owned()
            })
            .or_else(|error| self.fail_bot_start(app, runtime, &reservation, error))?;

        self.get_bot_runtime_dto(app, runtime, bot_kind)
    }

    fn validate_frozen_bot_start_context(
        &self,
        app: &AppHandle,
        runtime: &RuntimeManager,
        reservation: &BotStartReservation,
        frozen: &FrozenBotStartContext,
    ) -> Result<(), String> {
        runtime.validate_bot_start(reservation)?;

        // Reload native config and require the exact reviewed launch recipient and environment.
        let current_runtime_config = DesktopRuntimeConfig::load_or_create(app)?;
        if let Some(reason) = resolve_bot_disabled_reason_from_config(
            &current_runtime_config,
            reservation.bot_kind(),
        )? {
            return Err(reason);
        }
        let current_launch_config = current_runtime_config
            .bot_runtime_launch_config(*bot_runtime_spec(reservation.bot_kind()))
            .map_err(|error| {
                append_desktop_log(
                    app,
                    BOT_LOG_LEVEL_ERROR,
                    &format!("Trading bot revalidation failed: {error}"),
                );
                "Trading bot runtime failed security validation. See desktop-app logs.".to_owned()
            })?;
        if current_launch_config != frozen.launch_config {
            return Err(
                "Desktop configuration changed. Review it, then start the bot again.".to_owned(),
            );
        }

        let current_wallet = self.load_assigned_wallet(reservation.bot_kind())?;
        if current_wallet.wallet_id != frozen.assigned_wallet.wallet_id
            || current_wallet.address != frozen.assigned_wallet.address
        {
            return Err(
                "Wallet assignment changed. Review it, then start the bot again.".to_owned(),
            );
        }

        runtime.validate_bot_start(reservation)
    }

    fn load_assigned_wallet(&self, bot_kind: BotKind) -> Result<WalletMetadata, String> {
        self.store
            .list_wallets()
            .map_err(|error| format!("Wallet metadata could not be loaded: {error}"))?
            .into_iter()
            .find(|wallet| wallet.is_assigned_to_bot(bot_kind))
            .ok_or_else(|| "Assign a wallet to this bot before starting it.".to_owned())
    }

    fn fail_bot_start<T>(
        &self,
        app: &AppHandle,
        runtime: &RuntimeManager,
        reservation: &BotStartReservation,
        error: String,
    ) -> Result<T, String> {
        if reservation.is_cancelled() {
            let _ = runtime.set_bot_runtime_state(
                app,
                reservation.bot_kind(),
                BotRuntimeState::Stopped,
                None,
            );
            return Err("Bot start was cancelled.".to_owned());
        }

        let _ = runtime.set_reserved_bot_runtime_state(
            app,
            reservation,
            BotRuntimeState::Error,
            Some(error.clone()),
        );
        Err(error)
    }

    fn stop_bot(
        &self,
        app: &AppHandle,
        runtime: &RuntimeManager,
        bot_kind: BotKind,
    ) -> Result<BotRuntimeDto, String> {
        runtime.stop_bot_runtime(app, bot_kind)?;
        self.get_bot_runtime_dto(app, runtime, bot_kind)
    }

    fn get_bot_runtime_dto(
        &self,
        app: &AppHandle,
        runtime: &RuntimeManager,
        bot_kind: BotKind,
    ) -> Result<BotRuntimeDto, String> {
        let wallets = self
            .store
            .list_wallets()
            .map_err(|error| format!("Wallet metadata could not be loaded: {error}"))?;
        let snapshot = runtime
            .bot_runtime_state(bot_kind)?
            .ok_or_else(|| "Bot runtime snapshot is unavailable.".to_owned())?;
        let disabled_reason = resolve_bot_disabled_reason(app, bot_kind)?;
        Ok(self.to_bot_runtime_dto(&snapshot, &wallets, disabled_reason))
    }

    fn to_bot_runtime_dto(
        &self,
        snapshot: &BotRuntimeSnapshot,
        wallets: &[WalletMetadata],
        disabled_reason: Option<String>,
    ) -> BotRuntimeDto {
        let assigned_wallet = wallets
            .iter()
            .find(|wallet| wallet.is_assigned_to_bot(snapshot.bot_kind))
            .map(BotAssignedWalletDto::from_metadata);

        BotRuntimeDto {
            bot_kind: BotKindDto::from_domain(snapshot.bot_kind),
            process_name: snapshot.process_name.clone(),
            state: BotRuntimeStateDto::from_runtime_snapshot(
                snapshot.state,
                assigned_wallet.is_some(),
                disabled_reason.as_deref(),
            ),
            last_error: snapshot.last_error.clone(),
            disabled_reason,
            critical_dependencies: snapshot
                .critical_dependencies
                .iter()
                .map(BotCriticalDependencyStatusDto::from_runtime)
                .collect(),
            assigned_wallet,
            bidding_start_policy: snapshot.bidding_start_policy.clone(),
        }
    }
}

fn build_prompt_settings(policy: &BiddingStartPolicy) -> Result<UnlockBiddingSettings, String> {
    Ok(UnlockBiddingSettings {
        chain_id: ETHEREUM_MAINNET_CHAIN_ID,
        chain_name: "Ethereum".to_owned(),
        weth_allowance_cap_eth: format_wei_as_eth(policy.weth_allowance_cap_wei.as_str())?,
        min_priority_fee_per_gas_gwei: format_wei_as_gwei(
            policy.weth_approval.min_priority_fee_per_gas_wei.as_str(),
        )?,
        max_fee_per_gas_gwei: format_wei_as_gwei(
            policy.weth_approval.max_fee_per_gas_wei.as_str(),
        )?,
        max_total_gas_fee_eth: format_wei_as_eth(
            policy.weth_approval.max_total_gas_fee_wei.as_str(),
        )?,
        onchain_cancel_max_gas_fee_eth: format_wei_as_eth(
            policy.onchain_cancel_max_gas_fee_wei.as_str(),
        )?,
        pending_nonce_policy: policy
            .weth_approval
            .pending_nonce_policy
            .review_text()
            .to_owned(),
        trait_offers_enabled: policy.trust_open_sea_signed_zone_trait_offers,
    })
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BotKindDto {
    Bidding,
    Sniping,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BotRuntimeStateDto {
    Disabled,
    Locked,
    AwaitingUnlock,
    Starting,
    Bootstrapping,
    Running,
    Stopped,
    Error,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotAssignedWalletDto {
    wallet_id: String,
    label: String,
    address: String,
    status: WalletStatusDto,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WalletStatusDto {
    Stored,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotCriticalDependencyStatusDto {
    process: String,
    healthy: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotRuntimeDto {
    bot_kind: BotKindDto,
    process_name: String,
    state: BotRuntimeStateDto,
    last_error: Option<String>,
    disabled_reason: Option<String>,
    critical_dependencies: Vec<BotCriticalDependencyStatusDto>,
    assigned_wallet: Option<BotAssignedWalletDto>,
    bidding_start_policy: Option<BiddingStartPolicy>,
}

impl BotKindDto {
    fn into_domain(self) -> BotKind {
        match self {
            Self::Bidding => BotKind::Bidding,
            Self::Sniping => BotKind::Sniping,
        }
    }

    fn from_domain(bot_kind: BotKind) -> Self {
        match bot_kind {
            BotKind::Bidding => Self::Bidding,
            BotKind::Sniping => Self::Sniping,
        }
    }
}

impl BotRuntimeStateDto {
    fn from_runtime_snapshot(
        state: BotRuntimeState,
        has_assignment: bool,
        disabled_reason: Option<&str>,
    ) -> Self {
        if disabled_reason.is_some() && !is_runtime_state_active(state) {
            return Self::Disabled;
        }
        match state {
            BotRuntimeState::Disabled if has_assignment => Self::Locked,
            BotRuntimeState::Disabled => Self::Disabled,
            BotRuntimeState::Locked => Self::Locked,
            BotRuntimeState::AwaitingUnlock => Self::AwaitingUnlock,
            BotRuntimeState::Starting => Self::Starting,
            BotRuntimeState::Bootstrapping => Self::Bootstrapping,
            BotRuntimeState::Running => Self::Running,
            BotRuntimeState::Stopped => Self::Stopped,
            BotRuntimeState::Error => Self::Error,
        }
    }
}

fn is_runtime_state_active(state: BotRuntimeState) -> bool {
    matches!(
        state,
        BotRuntimeState::AwaitingUnlock
            | BotRuntimeState::Starting
            | BotRuntimeState::Bootstrapping
            | BotRuntimeState::Running
    )
}

impl BotAssignedWalletDto {
    fn from_metadata(metadata: &WalletMetadata) -> Self {
        Self {
            wallet_id: metadata.wallet_id.as_str().to_owned(),
            label: metadata.label.as_str().to_owned(),
            address: metadata.address.as_str().to_owned(),
            status: WalletStatusDto::from_domain(metadata.status),
        }
    }
}

impl WalletStatusDto {
    fn from_domain(status: WalletStatus) -> Self {
        match status {
            WalletStatus::Stored => Self::Stored,
        }
    }
}

impl BotCriticalDependencyStatusDto {
    fn from_runtime(status: &BotCriticalDependencyStatus) -> Self {
        Self {
            process: status.process.clone(),
            healthy: status.healthy,
        }
    }
}

fn is_bot_runtime_busy(snapshot: &BotRuntimeSnapshot) -> bool {
    is_runtime_state_active(snapshot.state)
}

fn resolve_bot_disabled_reason(
    app: &AppHandle,
    bot_kind: BotKind,
) -> Result<Option<String>, String> {
    let capabilities = DesktopRuntimeConfig::load_capabilities(app)?;
    let process_env = DesktopRuntimeConfig::load_process_env(app)?;
    resolve_bot_disabled_reason_from_parts(
        capabilities.opensea.enabled,
        capabilities.opensea.reason.as_deref(),
        &process_env,
        bot_kind,
    )
}

fn resolve_bot_disabled_reason_from_config(
    config: &DesktopRuntimeConfig,
    bot_kind: BotKind,
) -> Result<Option<String>, String> {
    resolve_bot_disabled_reason_from_parts(
        config.capabilities.opensea.enabled,
        config.capabilities.opensea.reason.as_deref(),
        &config.process_env,
        bot_kind,
    )
}

fn resolve_bot_disabled_reason_from_parts(
    opensea_enabled: bool,
    opensea_reason: Option<&str>,
    process_env: &std::collections::HashMap<String, String>,
    bot_kind: BotKind,
) -> Result<Option<String>, String> {
    if !opensea_enabled {
        return Ok(Some(
            opensea_reason
                .unwrap_or("OpenSea integration is disabled")
                .to_owned(),
        ));
    }

    if bot_kind == BotKind::Bidding {
        if !parse_optional_bool(process_env, "BIDDING_ENABLED", true)? {
            return Ok(Some("BIDDING_ENABLED=false".to_owned()));
        }
        let missing = missing_env_keys(process_env, BIDDING_OPEN_SEA_SECRET_KEYS);
        if !missing.is_empty() {
            return Ok(Some(format!(
                "Bidding bot disabled because {} {} not configured",
                join_key_list(&missing),
                if missing.len() == 1 { "is" } else { "are" }
            )));
        }
    }

    Ok(None)
}

fn missing_env_keys(
    process_env: &std::collections::HashMap<String, String>,
    keys: &[&str],
) -> Vec<String> {
    keys.iter()
        .filter(|key| {
            process_env
                .get(**key)
                .map(String::as_str)
                .unwrap_or("")
                .trim()
                .is_empty()
        })
        .map(|key| (*key).to_owned())
        .collect()
}

fn parse_optional_bool(
    process_env: &std::collections::HashMap<String, String>,
    key: &str,
    default_value: bool,
) -> Result<bool, String> {
    let Some(value) = process_env.get(key) else {
        return Ok(default_value);
    };
    let normalized = value.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return Ok(default_value);
    }
    match normalized.as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        _ => Err(format!(
            "Invalid {key}: {value}. Use true/false, 1/0, yes/no, on/off."
        )),
    }
}

fn join_key_list(keys: &[String]) -> String {
    if keys.len() == 1 {
        return keys[0].clone();
    }
    keys.join(", ")
}

fn sanitize_assign_wallet_error(error: AssignWalletToBotError) -> String {
    match error {
        AssignWalletToBotError::InvalidWalletId(_) => "Wallet identifier is invalid.".to_owned(),
        AssignWalletToBotError::WalletNotFound { .. } => "Wallet does not exist.".to_owned(),
        AssignWalletToBotError::StorageFailure { .. } => {
            "Wallet assignment could not be updated. See desktop-app logs.".to_owned()
        }
    }
}

fn sanitize_unlock_wallet_error(error: UnlockWalletForBotStartError) -> String {
    match error {
        UnlockWalletForBotStartError::InvalidPassphraseInput(error) => error.to_string(),
        UnlockWalletForBotStartError::WalletNotFound { .. } => "Wallet does not exist.".to_owned(),
        UnlockWalletForBotStartError::UnlockRejected => {
            "Wallet passphrase was rejected or the keystore is unreadable.".to_owned()
        }
        UnlockWalletForBotStartError::StorageFailure { .. } => {
            "Wallet metadata could not be loaded. See desktop-app logs.".to_owned()
        }
    }
}

fn sanitize_prompt_error(error: &SecretPromptError) -> String {
    match error {
        SecretPromptError::SpawnFailure { .. }
        | SecretPromptError::ContainmentFailure { .. }
        | SecretPromptError::StdinFailure { .. } => {
            "Native wallet prompt is unavailable. See desktop-app logs.".to_owned()
        }
        SecretPromptError::HelperFailure { .. }
        | SecretPromptError::UnexpectedResponse { .. }
        | SecretPromptError::ProtocolFailure { .. }
        | SecretPromptError::Timeout { .. }
        | SecretPromptError::CoordinatorFailure => {
            "Native wallet prompt failed. See desktop-app logs.".to_owned()
        }
        SecretPromptError::Busy { .. } => {
            "Finish or cancel the current wallet prompt before starting this bot.".to_owned()
        }
        SecretPromptError::LifecycleCancelled { .. } => "Bot start was cancelled.".to_owned(),
        SecretPromptError::Cancelled { .. } => "Wallet prompt was cancelled.".to_owned(),
    }
}

#[tauri::command]
pub fn bot_list(
    app: AppHandle,
    desktop: State<'_, DesktopState>,
    state: State<'_, BotCommandState>,
) -> Result<Vec<BotRuntimeDto>, String> {
    state.list_bots(&app, &desktop.runtime)
}

#[tauri::command]
pub fn bot_assign_wallet(
    app: AppHandle,
    desktop: State<'_, DesktopState>,
    state: State<'_, BotCommandState>,
    bot_kind: BotKindDto,
    wallet_id: Option<String>,
) -> Result<BotRuntimeDto, String> {
    state.assign_wallet(&app, &desktop.runtime, bot_kind.into_domain(), wallet_id)
}

#[tauri::command]
pub async fn bot_start(
    app: AppHandle,
    desktop: State<'_, DesktopState>,
    state: State<'_, BotCommandState>,
    bot_kind: BotKindDto,
) -> Result<BotRuntimeDto, String> {
    let command_state = state.inner().clone();
    command_state
        .start_bot(&app, &desktop.runtime, bot_kind.into_domain())
        .await
}

#[tauri::command]
pub async fn bot_stop(
    app: AppHandle,
    desktop: State<'_, DesktopState>,
    state: State<'_, BotCommandState>,
    bot_kind: BotKindDto,
) -> Result<BotRuntimeDto, String> {
    let command_state = state.inner().clone();
    let runtime = desktop.runtime.clone();
    let task_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        command_state.stop_bot(&task_app, &runtime, bot_kind.into_domain())
    })
    .await;
    match result {
        Ok(result) => result,
        Err(error) => {
            append_desktop_log(
                &app,
                BOT_LOG_LEVEL_ERROR,
                &format!("Bot stop task failed: {error}"),
            );
            Err("Bot could not be stopped. See desktop-app logs.".to_owned())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wallet_review_uses_the_same_limits_as_the_trading_frame() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../trading/src/runtime/fixtures/secret-envelope-v5.json"
        ))
        .unwrap();
        let limits: BiddingStartPolicy =
            serde_json::from_value(fixture["biddingStartPolicy"].clone()).unwrap();
        let review = build_prompt_settings(&limits).unwrap();
        assert_eq!(review.chain_id, fixture["chainId"].as_u64().unwrap());
        assert_eq!(review.weth_allowance_cap_eth, "0.5");
        assert_eq!(review.min_priority_fee_per_gas_gwei, "0.1");
        assert_eq!(review.max_fee_per_gas_gwei, "10");
        assert_eq!(review.max_total_gas_fee_eth, "0.01");
        assert_eq!(review.onchain_cancel_max_gas_fee_eth, "0.01");
        assert!(review.trait_offers_enabled);
        assert_eq!(
            serde_json::to_value(limits).unwrap(),
            fixture["biddingStartPolicy"]
        );
    }
}
