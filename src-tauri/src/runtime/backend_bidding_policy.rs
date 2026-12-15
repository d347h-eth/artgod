//! Native adapter for the backend-owned, accepted Userland bidding policy.
//! The snapshot is display data and a startup consistency fence, never a bearer.
use artgod_runtime_authority::contract;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::bidding_mandate::BiddingCollectionCandidate;
use super::bidding_mandate::{
    BIDDING_MANDATE_MAX_OFFER_QUANTITY, BiddingCollectionMandateDraft,
    BiddingCollectionTokenScopeSummary, BiddingMandate, BiddingMandateDraft, BiddingStartPolicy,
    format_wei_as_eth,
};
use super::http_fetch_resilience::{HttpFetchClient, HttpFetchError, HttpFetchResilienceConfig};

/// Only the Admin display needs the per-job and unresolved submission details.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalBiddingPolicy {
    #[serde(flatten)]
    review: BiddingPolicyReview,
    jobs: Vec<Value>,
    unresolved_leases: Vec<Value>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct BiddingPolicyReview {
    #[serde(flatten)]
    summary: PolicySummary,
    collections: Vec<CanonicalBiddingCollection>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PolicySummary {
    chain: BiddingChainIdentity,
    requested_revision: u64,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    effective_revision: Option<u64>,
    content_digest: String,
    legacy_job_count: u64,
    invalidated_job_count: u64,
    #[serde(skip_serializing)]
    enabled_job_count: usize,
    #[serde(skip_serializing)]
    collection_count: usize,
    #[serde(skip_serializing)]
    unresolved_lease_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PolicyPage<T> {
    requested_revision: u64,
    content_digest: String,
    items: Vec<T>,
    // A missing cursor is a malformed page. Only explicit null marks the end.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    next_cursor: Option<String>,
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

impl PolicySummary {
    fn validate(&self, expected_chain_id: u64) -> Result<(), String> {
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
        if (self.collection_count == 0) != (self.enabled_job_count == 0)
            || self.collection_count > self.enabled_job_count
        {
            return Err(
                "Canonical bidding policy has inconsistent active collection counts.".to_owned(),
            );
        }
        Ok(())
    }
}

impl BiddingPolicyReview {
    pub(crate) fn chain_name(&self) -> &str {
        &self.summary.chain.name
    }

    fn validate(&self, expected_chain_id: u64) -> Result<(), String> {
        self.summary.validate(expected_chain_id)?;
        if self.collections.len() != self.summary.collection_count {
            return Err("Incomplete bidding policy collection data.".to_owned());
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
            requested_revision: self.summary.requested_revision,
            content_digest: self.summary.content_digest.clone(),
        }
    }

    /// Derives the startup review solely from canonical accepted jobs. Final
    /// signing still acquires a backend lease for the exact current job payload.
    pub(crate) fn startup_mandate(
        &self,
        start_policy: BiddingStartPolicy,
    ) -> Result<BiddingMandate, String> {
        self.validate(self.summary.chain.chain_id)?;
        if self.collections.is_empty() {
            if self.summary.unresolved_lease_count > 0 {
                // Reconciliation may need custody after every job was disabled.
                // Empty offer authority cannot authorize any new collection.
                return Ok(BiddingMandate {
                    chain_id: self.summary.chain.chain_id,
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
                chain_id: self.summary.chain.chain_id,
                collection_id: collection.collection_id,
                artgod_slug: collection.slug.clone(),
                contract_address: collection.contract_address.clone(),
                opensea_slug: collection.opensea_slug.clone(),
                token_scope: collection.token_scope.clone(),
            })
            .collect();
        BiddingMandate::resolve(self.summary.chain.chain_id, start_policy, draft, candidates)
    }
}

/// Uses only the supervisor's authenticated service client. Every page is
/// bounded independently, and the policy version is frozen by the first read.
pub(crate) struct BiddingPolicyReader {
    client: HttpFetchClient,
    origin: String,
    chain_id: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PolicyList {
    Collections,
    Jobs,
    Leases,
}

#[derive(Debug, thiserror::Error)]
enum PolicyReadError {
    #[error("Canonical bidding policy request failed: {0}")]
    Request(HttpFetchError),
    #[error("Canonical bidding policy changed while loading.")]
    Changed,
    #[error("Invalid or incomplete canonical bidding policy page.")]
    InvalidPage,
    #[error("Pending offer submissions changed while loading.")]
    LeasesChanged,
}

impl BiddingPolicyReader {
    pub(crate) fn new(
        client: reqwest::Client,
        origin: String,
        resilience: &HttpFetchResilienceConfig,
        chain_id: u64,
    ) -> Self {
        Self {
            client: HttpFetchClient::with_client(resilience, client),
            origin,
            chain_id,
        }
    }

    /// Native startup and revalidation need only collection limits and whether
    /// any submissions still require custody for recovery.
    pub(crate) async fn review(&self) -> Result<BiddingPolicyReview, String> {
        let summary: PolicySummary = self
            .get("biddingPolicy", &[])
            .await
            .map_err(|e| e.to_string())?;
        summary.validate(self.chain_id)?;
        let collections = self
            .pages(
                &summary,
                PolicyList::Collections,
                |row: &CanonicalBiddingCollection| Some(row.collection_id),
            )
            .await
            .map_err(|e| e.to_string())?;
        let review = BiddingPolicyReview {
            summary,
            collections,
        };
        review.validate(self.chain_id)?;
        Ok(review)
    }

    pub(crate) async fn catalog(&self) -> Result<CanonicalBiddingPolicy, String> {
        // Leases settle independently of the job revision. If their count changes
        // mid-read, start once more from a fresh summary before reporting failure.
        let mut review = self.review().await?;
        let unresolved_leases = match self.leases(&review.summary).await {
            Err(PolicyReadError::LeasesChanged) => {
                review = self.review().await?;
                self.leases(&review.summary).await
            }
            result => result,
        }
        .map_err(|error| error.to_string())?;
        let jobs = self
            .pages(&review.summary, PolicyList::Jobs, |job: &Value| {
                let id = job.get("collectionId")?.as_u64()?;
                review
                    .collections
                    .binary_search_by_key(&id, |row| row.collection_id)
                    .ok()?;
                display_id(job, "jobId")
            })
            .await
            .map_err(|error| error.to_string())?;
        Ok(CanonicalBiddingPolicy {
            review,
            jobs,
            unresolved_leases,
        })
    }

    async fn leases(&self, summary: &PolicySummary) -> Result<Vec<Value>, PolicyReadError> {
        self.pages(summary, PolicyList::Leases, |lease: &Value| {
            display_id(lease, "leaseId")
        })
        .await
    }

    async fn get<T: DeserializeOwned>(
        &self,
        route: &str,
        query: &[(&str, String)],
    ) -> Result<T, PolicyReadError> {
        let route = contract()["routes"][route]
            .as_str()
            .expect("bidding policy route");
        self.client
            .get_json(
                &format!("{}{route}", self.origin),
                query,
                response_limit("requestBodyBytes"),
            )
            .await
            .map_err(PolicyReadError::Request)
    }

    async fn pages<T: DeserializeOwned, K: Ord + ToString>(
        &self,
        summary: &PolicySummary,
        list: PolicyList,
        item_id: impl Fn(&T) -> Option<K>,
    ) -> Result<Vec<T>, PolicyReadError> {
        let (route, expected) = match list {
            PolicyList::Collections => ("biddingPolicyCollections", summary.collection_count),
            PolicyList::Jobs => ("biddingPolicyJobs", summary.enabled_job_count),
            PolicyList::Leases => ("biddingPolicyLeases", summary.unresolved_lease_count),
        };
        let mut items = Vec::new();
        if expected == 0 {
            return Ok(items);
        }
        let mut query = Vec::new();
        let limit = if list == PolicyList::Leases {
            response_limit("biddingLeasePageItems")
        } else {
            query.push((
                query_key("requestedRevision"),
                summary.requested_revision.to_string(),
            ));
            query.push((query_key("contentDigest"), summary.content_digest.clone()));
            response_limit("biddingPageItems")
        };
        let fixed_params = query.len();
        let mut previous = None;
        loop {
            let page: PolicyPage<T> = self.get(route, &query).await?;
            if page.requested_revision != summary.requested_revision
                || page.content_digest != summary.content_digest
            {
                return Err(PolicyReadError::Changed);
            }
            if page.items.len() > limit || (page.items.is_empty() && page.next_cursor.is_some()) {
                return Err(PolicyReadError::InvalidPage);
            }
            for item in &page.items {
                let id = item_id(item).ok_or(PolicyReadError::InvalidPage)?;
                if previous.as_ref().is_some_and(|last| last >= &id) {
                    return Err(PolicyReadError::InvalidPage);
                }
                previous = Some(id);
            }
            items.extend(page.items);
            if items.len() > expected || page.next_cursor.is_some() != (items.len() < expected) {
                return Err(if list == PolicyList::Leases {
                    PolicyReadError::LeasesChanged
                } else {
                    PolicyReadError::InvalidPage
                });
            }
            let Some(cursor) = page.next_cursor else {
                return Ok(items);
            };
            if !previous.as_ref().is_some_and(|id| id.to_string() == cursor) {
                return Err(PolicyReadError::InvalidPage);
            }
            query.truncate(fixed_params);
            query.push((query_key("cursor"), cursor));
        }
    }
}

fn query_key(key: &str) -> &'static str {
    contract()["biddingPolicyQuery"][key]
        .as_str()
        .expect("bidding policy query key")
}

fn response_limit(key: &str) -> usize {
    contract()["limits"][key]
        .as_u64()
        .and_then(|value| usize::try_from(value).ok())
        .expect("bidding policy response limit")
}

fn display_id(item: &Value, key: &str) -> Option<String> {
    item.get(key)?
        .as_str()
        .filter(|id| !id.trim().is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::super::bidding_mandate::BiddingCollectionTokenScopeItem;
    use super::super::http_fetch_resilience::test_server::{TestHttpServer, TestResponse};
    use super::*;
    use serde_json::json;

    fn policy() -> BiddingPolicyReview {
        BiddingPolicyReview {
            summary: PolicySummary {
                chain: BiddingChainIdentity {
                    chain_id: 1,
                    name: "Ethereum".to_owned(),
                },
                requested_revision: 2,
                effective_revision: None,
                content_digest: "ab".repeat(32),
                legacy_job_count: 0,
                invalidated_job_count: 0,
                enabled_job_count: 1,
                collection_count: 1,
                unresolved_lease_count: 0,
            },
            collections: vec![CanonicalBiddingCollection {
                collection_id: 7,
                name: "Example".to_owned(),
                slug: "example".to_owned(),
                contract_address: "0x1111111111111111111111111111111111111111".to_owned(),
                opensea_slug: "example".to_owned(),
                max_unit_bid_wei: "1000000000000000000".to_owned(),
                max_quantity: BIDDING_MANDATE_MAX_OFFER_QUANTITY,
                token_scope: BiddingCollectionTokenScopeSummary {
                    label: "explicit token ids".to_owned(),
                    items: vec![
                        BiddingCollectionTokenScopeItem {
                            label: "scope".to_owned(),
                            value: "explicit token ids".to_owned(),
                        },
                        BiddingCollectionTokenScopeItem {
                            label: "token count".to_owned(),
                            value: "2500".to_owned(),
                        },
                    ],
                },
            }],
        }
    }

    // Assert the actual query at the wire boundary, including the revision, digest and continuation.
    fn summary(enabled_jobs: usize, collections: usize, unresolved: usize) -> TestResponse {
        TestResponse::Json {
            target: "/v1/internal/bidding-policy".to_owned(),
            body: json!({
                "chain": { "chainId": 1, "name": "Ethereum" },
                "requestedRevision": 2, "effectiveRevision": null,
                "contentDigest": "ab".repeat(32),
                "legacyJobCount": 0, "invalidatedJobCount": 0,
                "enabledJobCount": enabled_jobs, "collectionCount": collections,
                "unresolvedLeaseCount": unresolved,
            }),
        }
    }

    fn page(list: &str, suffix: &str, items: Value, next: Option<&str>) -> TestResponse {
        let digest = "ab".repeat(32);
        let pin = if list == "leases" {
            String::new()
        } else {
            format!("?requestedRevision=2&contentDigest={digest}")
        };
        TestResponse::Json {
            target: format!("/v1/internal/bidding-policy/{list}{pin}{suffix}"),
            body: json!({
                "requestedRevision": 2, "contentDigest": digest,
                "items": items, "nextCursor": next,
            }),
        }
    }

    fn reader(server: &TestHttpServer) -> BiddingPolicyReader {
        BiddingPolicyReader {
            client: HttpFetchClient::new(&HttpFetchResilienceConfig::test_fixture()).unwrap(),
            origin: server.url.clone(),
            chain_id: 1,
        }
    }

    #[test]
    fn startup_reads_only_aggregate_collection_limits_even_with_large_job_and_lease_history() {
        let server = TestHttpServer::start(vec![
            summary(2500, 1, 3500),
            page("collections", "", json!(policy().collections), None),
        ]);
        let review = tauri::async_runtime::block_on(reader(&server).review()).unwrap();
        assert_eq!(review.collections[0].collection_id, 7);
        assert_eq!(server.request_count(), 2);
    }

    #[test]
    fn admin_catalog_preserves_job_and_lease_details_across_bounded_pages() {
        let first = &policy().collections[0];
        let mut last = first.clone();
        last.collection_id = 10;
        let server = TestHttpServer::start(vec![
            summary(2, 2, 2),
            page("collections", "", json!([first]), Some("7")),
            page("collections", "&cursor=7", json!([last]), None),
            page(
                "leases",
                "",
                json!([{"leaseId": "lease-1"}]),
                Some("lease-1"),
            ),
            page(
                "leases",
                "?cursor=lease-1",
                json!([{"leaseId": "lease-2"}]),
                None,
            ),
            page(
                "jobs",
                "",
                json!([{"jobId":"id-1", "collectionId":7}]),
                Some("id-1"),
            ),
            page(
                "jobs",
                "&cursor=id-1",
                json!([{"jobId":"id-2", "collectionId":10}]),
                None,
            ),
        ]);
        let display = tauri::async_runtime::block_on(reader(&server).catalog()).unwrap();
        let wire = serde_json::to_value(display).unwrap();
        assert_eq!(wire["collections"][1]["collectionId"], 10);
        assert_eq!(
            wire["collections"][1]["tokenScope"]["items"][1]["value"],
            "2500"
        );
        assert_eq!(wire["jobs"][1]["jobId"], "id-2");
        assert_eq!(wire["unresolvedLeases"][1]["leaseId"], "lease-2");
        assert_eq!(wire["requestedRevision"], 2);
        assert_eq!(wire["contentDigest"], "ab".repeat(32));
        assert!(wire.get("enabledJobCount").is_none());
        assert_eq!(server.request_count(), 7);
    }

    #[test]
    fn admin_restarts_once_when_recovery_finishes_between_summary_and_lease_page() {
        let server = TestHttpServer::start(vec![
            summary(0, 0, 1),
            page("leases", "", json!([]), None),
            summary(0, 0, 0),
        ]);
        let display = tauri::async_runtime::block_on(reader(&server).catalog()).unwrap();
        assert!(display.unresolved_leases.is_empty());
        assert_eq!(server.request_count(), 3);
    }

    #[test]
    fn admin_rejects_changed_or_incomplete_policy_and_invalid_cursors() {
        let first = json!([{"jobId":"id-1", "collectionId":7}]);
        let final_item = json!([{"jobId":"id-2", "collectionId":7}]);
        for (field, value) in [
            ("requestedRevision", json!(3)),
            ("contentDigest", json!("cd".repeat(32))),
            ("items", first.clone()),
            ("items", json!([])),
            ("items", json!([{"collectionId":7}])),
            ("items", json!([{"jobId":"id-2", "collectionId":8}])),
            ("nextCursor", json!("id-2")),
            ("nextCursor", Value::Null),
        ] {
            let mut last = page("jobs", "&cursor=id-1", final_item.clone(), None);
            let TestResponse::Json { body, .. } = &mut last else {
                unreachable!()
            };
            if value.is_null() {
                body.as_object_mut().unwrap().remove(field);
            } else {
                body[field] = value;
            }
            let server = TestHttpServer::start(vec![
                summary(2, 1, 0),
                page("collections", "", json!(policy().collections), None),
                page("jobs", "", first.clone(), Some("id-1")),
                last,
            ]);
            assert!(
                tauri::async_runtime::block_on(reader(&server).catalog()).is_err(),
                "{field}"
            );
            assert_eq!(server.request_count(), 4);
        }
        let server = TestHttpServer::start(vec![
            summary(2, 1, 0),
            page("collections", "", json!(policy().collections), None),
            page("jobs", "", first, Some("wrong-id")),
        ]);
        assert!(tauri::async_runtime::block_on(reader(&server).catalog()).is_err());
        assert_eq!(server.request_count(), 3);
    }

    #[test]
    fn revision_fence_rejects_job_changes_even_when_collection_caps_do_not_change() {
        let reviewed = policy();
        let mut updated = reviewed.clone();
        updated.summary.requested_revision += 1;
        assert_ne!(reviewed.revision(), updated.revision());
        updated.summary.requested_revision = reviewed.summary.requested_revision;
        updated.summary.content_digest = "cd".repeat(32);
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
            wire["collections"][0]["tokenScope"]["items"][1]["value"],
            "2500"
        );
    }

    #[test]
    fn empty_offer_authority_is_available_only_for_outstanding_reconciliation() {
        let mut value = policy();
        value.collections.clear();
        value.summary.enabled_job_count = 0;
        value.summary.collection_count = 0;
        let start_policy: BiddingStartPolicy = serde_json::from_value(serde_json::json!({
            "wethAllowanceCapWei":"0", "trustOpenSeaSignedZoneTraitOffers":false,
            "wethApproval":{"minPriorityFeePerGasWei":"1","maxFeePerGasWei":"1","maxTotalGasFeeWei":"1","pendingNoncePolicy":"fail"}
        })).unwrap();
        assert!(value.startup_mandate(start_policy.clone()).is_err());
        value.summary.unresolved_lease_count = 1;
        assert!(
            value
                .startup_mandate(start_policy)
                .unwrap()
                .collections
                .is_empty()
        );
    }
}
