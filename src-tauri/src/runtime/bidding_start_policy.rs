use std::collections::HashMap;

use alloy_primitives::U256;
use serde::{Deserialize, Serialize};

use super::env_keys::{
    BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ENV_KEY, BIDDING_TRAIT_OFFERS_ENABLED_ENV_KEY,
    BIDDING_TX_MAX_FEE_ENV_KEY, BIDDING_TX_MIN_PRIORITY_FEE_ENV_KEY,
    BIDDING_TX_PENDING_NONCE_POLICY_ENV_KEY, BIDDING_WETH_ALLOWANCE_CAP_ENV_KEY,
    BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ENV_KEY,
};

/// Serialized fail-only pending nonce policy for the wallet.
const BIDDING_PENDING_NONCE_POLICY_FAIL_VALUE: &str = "fail";

/// Wallet limits reviewed at unlock and frozen for this process.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiddingStartPolicy {
    pub weth_allowance_cap_wei: String,
    pub trust_open_sea_signed_zone_trait_offers: bool,
    pub weth_approval: BiddingWethApprovalPolicy,
    pub onchain_cancel_max_gas_fee_wei: String,
}

/// Immutable WETH approval transaction limits reviewed for one process generation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiddingWethApprovalPolicy {
    pub min_priority_fee_per_gas_wei: String,
    pub max_fee_per_gas_wei: String,
    pub max_total_gas_fee_wei: String,
    pub pending_nonce_policy: BiddingPendingNoncePolicy,
}

/// Pending transaction behavior supported by the bidding approval boundary.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BiddingPendingNoncePolicy {
    Fail,
}

impl BiddingStartPolicy {
    /// Parses immutable authority from the same frozen env passed to the bot process.
    pub fn from_process_env(env: &HashMap<String, String>) -> Result<Self, String> {
        let weth_allowance_cap_wei = parse_required_base_unit_setting(
            env,
            BIDDING_WETH_ALLOWANCE_CAP_ENV_KEY,
            18,
            ZeroPolicy::Allowed,
        )?;
        let min_priority_fee_per_gas_wei = parse_required_base_unit_setting(
            env,
            BIDDING_TX_MIN_PRIORITY_FEE_ENV_KEY,
            9,
            ZeroPolicy::Rejected,
        )?;
        let max_fee_per_gas_wei = parse_required_base_unit_setting(
            env,
            BIDDING_TX_MAX_FEE_ENV_KEY,
            9,
            ZeroPolicy::Rejected,
        )?;
        let max_total_gas_fee_wei = parse_required_base_unit_setting(
            env,
            BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ENV_KEY,
            18,
            ZeroPolicy::Rejected,
        )?;
        let onchain_cancel_max_gas_fee_wei = parse_required_base_unit_setting(
            env,
            BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ENV_KEY,
            18,
            ZeroPolicy::Allowed,
        )?;
        if canonical_uint_greater_than(
            min_priority_fee_per_gas_wei.as_str(),
            max_fee_per_gas_wei.as_str(),
        ) {
            return Err(format!(
                "Bidding setting {BIDDING_TX_MIN_PRIORITY_FEE_ENV_KEY} must not exceed {BIDDING_TX_MAX_FEE_ENV_KEY}."
            ));
        }

        Ok(Self {
            weth_allowance_cap_wei,
            trust_open_sea_signed_zone_trait_offers: parse_required_bool(
                env,
                BIDDING_TRAIT_OFFERS_ENABLED_ENV_KEY,
            )?,
            weth_approval: BiddingWethApprovalPolicy {
                min_priority_fee_per_gas_wei,
                max_fee_per_gas_wei,
                max_total_gas_fee_wei,
                pending_nonce_policy: BiddingPendingNoncePolicy::parse_process_env(env)?,
            },
            onchain_cancel_max_gas_fee_wei,
        })
    }
}

impl BiddingPendingNoncePolicy {
    fn parse_process_env(env: &HashMap<String, String>) -> Result<Self, String> {
        match env
            .get(BIDDING_TX_PENDING_NONCE_POLICY_ENV_KEY)
            .map(|value| value.trim().to_ascii_lowercase())
        {
            Some(value) if value == BIDDING_PENDING_NONCE_POLICY_FAIL_VALUE => Ok(Self::Fail),
            Some(value) => Err(format!(
                "Unsupported bidding setting {BIDDING_TX_PENDING_NONCE_POLICY_ENV_KEY}: {value}."
            )),
            None => Err(format!(
                "Missing bidding setting {BIDDING_TX_PENDING_NONCE_POLICY_ENV_KEY}."
            )),
        }
    }

    /// Explains the fail-only nonce behavior in the native review.
    pub fn review_text(self) -> &'static str {
        match self {
            Self::Fail => "block new transactions",
        }
    }
}

/// Formats canonical wei for native policy review without floating-point conversion.
pub fn format_wei_as_eth(wei: &str) -> Result<String, String> {
    format_base_units(wei, 18, "Bidding settings contain an invalid ETH amount.")
}

/// Formats canonical wei as Gwei for native policy review without floating point.
pub fn format_wei_as_gwei(wei: &str) -> Result<String, String> {
    format_base_units(wei, 9, "Bidding settings contain an invalid gas price.")
}

fn format_base_units(wei: &str, decimals: usize, error: &str) -> Result<String, String> {
    let parsed = wei.parse::<U256>().map_err(|_| error.to_owned())?;
    let padded = format!("{parsed:0width$}", width = decimals + 1);
    let split_at = padded.len() - decimals;
    let whole = padded[..split_at].trim_start_matches('0');
    let whole = if whole.is_empty() { "0" } else { whole };
    let fraction = padded[split_at..].trim_end_matches('0');
    Ok(if fraction.is_empty() {
        whole.to_owned()
    } else {
        format!("{whole}.{fraction}")
    })
}

fn parse_decimal_to_base_units(raw: &str, decimals: usize) -> Result<String, ()> {
    let value = raw.trim();
    let mut parts = value.split('.');
    let whole = parts.next().unwrap_or_default();
    let fraction = parts.next();
    if parts.next().is_some()
        || whole.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || fraction.is_some_and(|digits| {
            digits.is_empty()
                || digits.len() > decimals
                || !digits.bytes().all(|byte| byte.is_ascii_digit())
        })
    {
        return Err(());
    }

    let normalized_whole = whole.trim_start_matches('0');
    let normalized_whole = if normalized_whole.is_empty() {
        "0"
    } else {
        normalized_whole
    };
    let mut fractional_wei = fraction.unwrap_or_default().to_owned();
    fractional_wei.extend(std::iter::repeat_n('0', decimals - fractional_wei.len()));
    let combined = format!("{normalized_whole}{fractional_wei}");
    let normalized_wei = combined.trim_start_matches('0');
    let normalized_wei = if normalized_wei.is_empty() {
        "0"
    } else {
        normalized_wei
    };
    normalized_wei.parse::<U256>().map_err(|_| ())?;
    Ok(normalized_wei.to_owned())
}

#[derive(Clone, Copy)]
enum ZeroPolicy {
    Allowed,
    Rejected,
}

fn parse_required_base_unit_setting(
    env: &HashMap<String, String>,
    key: &str,
    decimals: usize,
    zero_policy: ZeroPolicy,
) -> Result<String, String> {
    let value = env
        .get(key)
        .ok_or_else(|| format!("Missing bidding setting {key}."))?;
    let parsed = parse_decimal_to_base_units(value, decimals)
        .map_err(|_| format!("Invalid bidding setting {key}."))?;
    if matches!(zero_policy, ZeroPolicy::Rejected) && parsed == "0" {
        return Err(format!("Bidding setting {key} must be greater than zero."));
    }
    Ok(parsed)
}

fn canonical_uint_greater_than(left: &str, right: &str) -> bool {
    left.len() > right.len() || (left.len() == right.len() && left > right)
}

fn parse_required_bool(env: &HashMap<String, String>, key: &str) -> Result<bool, String> {
    match env.get(key).map(|value| value.trim().to_ascii_lowercase()) {
        Some(value) if value == "true" => Ok(true),
        Some(value) if value == "false" => Ok(false),
        Some(value) => Err(format!("Invalid bidding setting {key}: {value}.")),
        None => Err(format!("Missing bidding setting {key}.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start_policy() -> BiddingStartPolicy {
        BiddingStartPolicy {
            weth_allowance_cap_wei: "500000000000000000".to_owned(),
            trust_open_sea_signed_zone_trait_offers: true,
            weth_approval: BiddingWethApprovalPolicy {
                min_priority_fee_per_gas_wei: "100000000".to_owned(),
                max_fee_per_gas_wei: "10000000000".to_owned(),
                max_total_gas_fee_wei: "10000000000000000".to_owned(),
                pending_nonce_policy: BiddingPendingNoncePolicy::Fail,
            },
            onchain_cancel_max_gas_fee_wei: "10000000000000000".to_owned(),
        }
    }

    fn policy_env() -> HashMap<String, String> {
        HashMap::from([
            (
                BIDDING_TRAIT_OFFERS_ENABLED_ENV_KEY.to_owned(),
                "true".to_owned(),
            ),
            (
                BIDDING_WETH_ALLOWANCE_CAP_ENV_KEY.to_owned(),
                "1.2500".to_owned(),
            ),
            (
                BIDDING_TX_MIN_PRIORITY_FEE_ENV_KEY.to_owned(),
                "0.1".to_owned(),
            ),
            (BIDDING_TX_MAX_FEE_ENV_KEY.to_owned(), "10".to_owned()),
            (
                BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ENV_KEY.to_owned(),
                "0.01".to_owned(),
            ),
            (
                BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ENV_KEY.to_owned(),
                "0.01".to_owned(),
            ),
            (
                BIDDING_TX_PENDING_NONCE_POLICY_ENV_KEY.to_owned(),
                "fail".to_owned(),
            ),
        ])
    }

    #[test]
    fn parses_canonical_frozen_start_policy_without_floating_point() {
        let policy = BiddingStartPolicy::from_process_env(&policy_env()).unwrap();

        assert!(policy.trust_open_sea_signed_zone_trait_offers);
        assert_eq!(policy.weth_allowance_cap_wei, "1250000000000000000");
        assert_eq!(
            policy.weth_approval.min_priority_fee_per_gas_wei,
            "100000000"
        );
        assert_eq!(policy.weth_approval.max_fee_per_gas_wei, "10000000000");
        assert_eq!(
            policy.weth_approval.max_total_gas_fee_wei,
            "10000000000000000"
        );
        assert_eq!(policy.onchain_cancel_max_gas_fee_wei, "10000000000000000");
        assert_eq!(
            policy.weth_approval.pending_nonce_policy,
            BiddingPendingNoncePolicy::Fail
        );
        assert_eq!(format_wei_as_gwei("100000000").unwrap(), "0.1");
        assert_eq!(
            format_wei_as_eth(&policy.weth_approval.max_total_gas_fee_wei).unwrap(),
            "0.01"
        );
        assert_eq!(
            format_wei_as_eth(&policy.onchain_cancel_max_gas_fee_wei).unwrap(),
            "0.01"
        );
    }

    #[test]
    fn permits_zero_allowance_and_onchain_cancel_but_rejects_zero_positive_policy_fields() {
        let mut env = policy_env();
        env.insert(
            BIDDING_WETH_ALLOWANCE_CAP_ENV_KEY.to_owned(),
            "0".to_owned(),
        );
        env.insert(
            BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ENV_KEY.to_owned(),
            "0".to_owned(),
        );
        let parsed = BiddingStartPolicy::from_process_env(&env).unwrap();
        assert_eq!(parsed.weth_allowance_cap_wei, "0");
        assert_eq!(parsed.onchain_cancel_max_gas_fee_wei, "0");

        for key in [
            BIDDING_TX_MIN_PRIORITY_FEE_ENV_KEY,
            BIDDING_TX_MAX_FEE_ENV_KEY,
            BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ENV_KEY,
        ] {
            let mut env = policy_env();
            env.insert(key.to_owned(), "0".to_owned());
            assert!(
                BiddingStartPolicy::from_process_env(&env)
                    .unwrap_err()
                    .contains(key)
            );
        }
    }

    #[test]
    fn rejects_missing_precision_overflow_relationship_and_nonce_policy() {
        for (key, invalid) in [
            (BIDDING_TX_MIN_PRIORITY_FEE_ENV_KEY, "0.0000000001"),
            (BIDDING_TX_MAX_FEE_ENV_KEY, "0.0000000001"),
            (
                BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ENV_KEY,
                "0.0000000000000000001",
            ),
            (
                BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ENV_KEY,
                "0.0000000000000000001",
            ),
            (
                BIDDING_WETH_ALLOWANCE_CAP_ENV_KEY,
                "115792089237316195423570985008687907853269984665640564039458",
            ),
        ] {
            let mut env = policy_env();
            env.insert(key.to_owned(), invalid.to_owned());
            assert!(
                BiddingStartPolicy::from_process_env(&env)
                    .unwrap_err()
                    .contains(key)
            );
        }

        let mut missing = policy_env();
        missing.remove(BIDDING_TX_MAX_FEE_ENV_KEY);
        assert!(
            BiddingStartPolicy::from_process_env(&missing)
                .unwrap_err()
                .contains(BIDDING_TX_MAX_FEE_ENV_KEY)
        );

        let mut relationship = policy_env();
        relationship.insert(
            BIDDING_TX_MIN_PRIORITY_FEE_ENV_KEY.to_owned(),
            "10.1".to_owned(),
        );
        assert!(
            BiddingStartPolicy::from_process_env(&relationship)
                .unwrap_err()
                .contains("must not exceed")
        );

        let mut nonce = policy_env();
        nonce.insert(
            BIDDING_TX_PENDING_NONCE_POLICY_ENV_KEY.to_owned(),
            "replace".to_owned(),
        );
        assert!(
            BiddingStartPolicy::from_process_env(&nonce)
                .unwrap_err()
                .contains("Unsupported")
        );
    }

    #[test]
    fn equality_covers_every_start_policy_field() {
        let baseline = start_policy();
        let mutations = [
            BiddingStartPolicy {
                weth_allowance_cap_wei: "1".to_owned(),
                ..baseline.clone()
            },
            BiddingStartPolicy {
                trust_open_sea_signed_zone_trait_offers: false,
                ..baseline.clone()
            },
            BiddingStartPolicy {
                weth_approval: BiddingWethApprovalPolicy {
                    min_priority_fee_per_gas_wei: "1".to_owned(),
                    ..baseline.weth_approval.clone()
                },
                ..baseline.clone()
            },
            BiddingStartPolicy {
                weth_approval: BiddingWethApprovalPolicy {
                    max_fee_per_gas_wei: "2".to_owned(),
                    ..baseline.weth_approval.clone()
                },
                ..baseline.clone()
            },
            BiddingStartPolicy {
                weth_approval: BiddingWethApprovalPolicy {
                    max_total_gas_fee_wei: "3".to_owned(),
                    ..baseline.weth_approval.clone()
                },
                ..baseline.clone()
            },
            BiddingStartPolicy {
                onchain_cancel_max_gas_fee_wei: "0".to_owned(),
                ..baseline.clone()
            },
        ];
        for mutation in mutations {
            assert_ne!(baseline, mutation);
        }
    }
}
