//! Native adapter for the backend-owned, accepted Userland bidding policy.
//! The snapshot is display data and a startup consistency fence, never a bearer.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::bidding_mandate::BiddingCollectionCandidate;
use super::bidding_mandate::{
    BIDDING_MANDATE_MAX_OFFER_QUANTITY, BiddingCollectionMandateDraft,
    BiddingCollectionTokenScopeSummary, BiddingMandate, BiddingMandateDraft, BiddingStartPolicy,
    format_wei_as_eth,
};
use super::http_fetch_resilience::{HttpFetchClient, HttpFetchResilienceConfig};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalBiddingPolicy {
    pub chain: BiddingChainIdentity,
    pub requested_revision: u64,
    pub effective_revision: Option<u64>,
    pub content_digest: String,
    pub collections: Vec<CanonicalBiddingCollection>,
    // Job target and lease DTOs belong to the shared backend/trading contract;
    // native forwards their complete display representation without deriving rules.
    pub jobs: Vec<Value>,
    pub legacy_job_count: u64,
    pub invalidated_job_count: u64,
    pub unresolved_leases: Vec<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiddingChainIdentity {
    pub chain_id: u64,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalBiddingCollection {
    pub collection_id: u64,
    pub name: String,
    pub slug: String,
    pub contract_address: String,
    pub opensea_slug: String,
    pub max_unit_bid_wei: String,
    pub max_quantity: u32,
    pub token_scope: BiddingCollectionTokenScopeSummary,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BiddingPolicyRevision {
    requested_revision: u64,
    content_digest: String,
}

impl CanonicalBiddingPolicy {
    pub(crate) fn validate(&self, expected_chain_id: u64) -> Result<(), String> {
        if self.chain.chain_id != expected_chain_id
            || self.chain.name.trim().is_empty()
            || self.content_digest.len() != 64
            || !self
                .content_digest
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(
                "Canonical bidding policy has invalid chain or revision identity.".to_owned(),
            );
        }
        let mut ids = std::collections::HashSet::new();
        for collection in &self.collections {
            if collection.collection_id == 0
                || !ids.insert(collection.collection_id)
                || collection
                    .contract_address
                    .parse::<alloy_primitives::Address>()
                    .is_err()
                || collection.slug.trim().is_empty()
                || collection.opensea_slug.trim().is_empty()
                || collection.max_quantity != BIDDING_MANDATE_MAX_OFFER_QUANTITY
            {
                return Err(
                    "Canonical bidding policy has an invalid collection identity or quantity."
                        .to_owned(),
                );
            }
            format_wei_as_eth(&collection.max_unit_bid_wei)?;
        }
        Ok(())
    }

    pub(crate) fn revision(&self) -> BiddingPolicyRevision {
        BiddingPolicyRevision {
            requested_revision: self.requested_revision,
            content_digest: self.content_digest.clone(),
        }
    }

    /// Derives the startup review solely from canonical accepted jobs. Final
    /// signing still acquires a backend lease for the exact current job payload.
    pub(crate) fn startup_mandate(
        &self,
        start_policy: BiddingStartPolicy,
    ) -> Result<BiddingMandate, String> {
        self.validate(self.chain.chain_id)?;
        if self.collections.is_empty() {
            if !self.unresolved_leases.is_empty() {
                // Reconciliation may need custody after every job was disabled.
                // Empty offer authority cannot authorize any new collection.
                return Ok(BiddingMandate {
                    chain_id: self.chain.chain_id,
                    start_policy,
                    collections: Vec::new(),
                });
            }
            return Err("Enable a bidding job in Userland before starting the bot.".to_owned());
        }
        let draft = BiddingMandateDraft {
            collections: self
                .collections
                .iter()
                .map(|collection| {
                    Ok(BiddingCollectionMandateDraft {
                        collection_id: collection.collection_id,
                        max_unit_bid_eth: format_wei_as_eth(&collection.max_unit_bid_wei)?,
                    })
                })
                .collect::<Result<_, String>>()?,
        };
        let candidates = self
            .collections
            .iter()
            .map(|collection| BiddingCollectionCandidate {
                chain_id: self.chain.chain_id,
                collection_id: collection.collection_id,
                artgod_slug: collection.slug.clone(),
                contract_address: collection.contract_address.clone(),
                opensea_slug: collection.opensea_slug.clone(),
                token_scope: collection.token_scope.clone(),
            })
            .collect();
        BiddingMandate::resolve(self.chain.chain_id, start_policy, draft, candidates)
    }
}

pub(crate) async fn load_bidding_policy(
    client: reqwest::Client,
    origin: &str,
    resilience: &HttpFetchResilienceConfig,
    chain_id: u64,
) -> Result<CanonicalBiddingPolicy, String> {
    let route = artgod_runtime_authority::contract()["routes"]["biddingPolicy"]
        .as_str()
        .expect("bidding policy route");
    let query: [(&str, &str); 0] = [];
    let policy: CanonicalBiddingPolicy = HttpFetchClient::with_client(resilience, client)
        .get_json(&format!("{origin}{route}"), &query)
        .await
        .map_err(|error| format!("Canonical bidding policy request failed: {error}"))?;
    policy.validate(chain_id)?;
    Ok(policy)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn policy() -> CanonicalBiddingPolicy {
        CanonicalBiddingPolicy {
            chain: BiddingChainIdentity {
                chain_id: 1,
                name: "Ethereum".to_owned(),
            },
            requested_revision: 2,
            effective_revision: None,
            content_digest: "ab".repeat(32),
            collections: vec![CanonicalBiddingCollection {
                collection_id: 7,
                name: "Example".to_owned(),
                slug: "example".to_owned(),
                contract_address: "0x1111111111111111111111111111111111111111".to_owned(),
                opensea_slug: "example".to_owned(),
                max_unit_bid_wei: "1000000000000000000".to_owned(),
                max_quantity: BIDDING_MANDATE_MAX_OFFER_QUANTITY,
                token_scope: BiddingCollectionTokenScopeSummary {
                    label: "Explicit token IDs".to_owned(),
                    items: vec![
                        super::super::bidding_mandate::BiddingCollectionTokenScopeItem {
                            label: "Tokens".to_owned(),
                            value: "3, 9".to_owned(),
                        },
                    ],
                },
            }],
            jobs: Vec::new(),
            legacy_job_count: 0,
            invalidated_job_count: 0,
            unresolved_leases: Vec::new(),
        }
    }
    #[test]
    fn revision_fence_rejects_job_changes_even_when_collection_caps_do_not_change() {
        let reviewed = policy();
        let mut updated = reviewed.clone();
        updated.requested_revision += 1;
        assert_ne!(reviewed.revision(), updated.revision());
        updated.requested_revision = reviewed.requested_revision;
        updated.content_digest = "cd".repeat(32);
        assert_ne!(reviewed.revision(), updated.revision());
    }
    #[test]
    fn canonical_policy_rejects_wrong_chain_and_broadened_quantity() {
        let mut value = policy();
        assert!(value.validate(2).is_err());
        value.collections[0].max_quantity += 1;
        assert!(value.validate(1).is_err());
    }

    #[test]
    fn startup_review_preserves_canonical_token_scope() {
        let value = policy();
        let start_policy: BiddingStartPolicy = serde_json::from_value(serde_json::json!({
            "wethAllowanceCapWei":"0", "trustOpenSeaSignedZoneTraitOffers":false,
            "wethApproval":{"minPriorityFeePerGasWei":"1","maxFeePerGasWei":"1","maxTotalGasFeeWei":"1","pendingNoncePolicy":"fail"}
        })).unwrap();
        let mandate = value.startup_mandate(start_policy).unwrap();
        assert_eq!(
            mandate.collections[0].token_scope,
            value.collections[0].token_scope
        );
        let wire = serde_json::to_value(&value).unwrap();
        assert_eq!(wire["invalidatedJobCount"], 0);
        assert_eq!(
            wire["collections"][0]["tokenScope"]["items"][0]["value"],
            "3, 9"
        );
    }

    #[test]
    fn empty_offer_authority_is_available_only_for_outstanding_reconciliation() {
        let mut value = policy();
        value.collections.clear();
        let start_policy: BiddingStartPolicy = serde_json::from_value(serde_json::json!({
            "wethAllowanceCapWei":"0", "trustOpenSeaSignedZoneTraitOffers":false,
            "wethApproval":{"minPriorityFeePerGasWei":"1","maxFeePerGasWei":"1","maxTotalGasFeeWei":"1","pendingNoncePolicy":"fail"}
        })).unwrap();
        assert!(value.startup_mandate(start_policy.clone()).is_err());
        value
            .unresolved_leases
            .push(serde_json::json!({"leaseId":"pending"}));
        assert!(
            value
                .startup_mandate(start_policy)
                .unwrap()
                .collections
                .is_empty()
        );
    }
}
