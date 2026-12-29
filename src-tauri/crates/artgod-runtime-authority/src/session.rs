use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[derive(Clone, Serialize, Deserialize)]
pub struct Scope {
    pub id: String,
    pub label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdmissionInput {
    pub challenge: String,
    pub scopes: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub id: String,
    pub scopes: Vec<String>,
    pub expires_at: String,
    pub idle_expires_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcceptOperation {
    pub session_token: String,
    pub operation_id: String,
    pub action: String,
    pub resource: Value,
    pub payload_digest: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValidateScope {
    pub session_token: String,
    pub action: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeValidation {
    pub session_handle: String,
    pub epoch: String,
    pub action: String,
}

/// An immutable receipt for authority acceptance, never a reusable credential.
/// Persistence and domain validation belong to the receiving owning use case.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Acceptance {
    pub principal_id: String,
    pub session_handle: String,
    pub epoch: String,
    pub operation_id: String,
    pub action: String,
    pub resource: Value,
    pub payload_digest: String,
    pub accepted_at: String,
}

struct Pairing {
    deadline: Instant,
    approval: Option<Approval>,
}

struct Approval {
    scopes: Vec<String>,
    claimed: tokio::sync::oneshot::Sender<String>,
}

/// Admin waits for this exact pairing without holding the authority lock.
/// Only the public session handle crosses this channel, never a credential.
pub struct PendingAdmission {
    deadline: Instant,
    claimed: tokio::sync::oneshot::Receiver<String>,
}

impl PendingAdmission {
    pub async fn wait(self) -> Result<String, String> {
        tokio::time::timeout_at(self.deadline.into(), self.claimed)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(|| "Browser approval expired or was withdrawn".to_owned())
    }
}

struct Session {
    view: SessionView,
    absolute_deadline: Instant,
    idle_deadline: Instant,
}

pub struct Authority {
    installation_id: String,
    epoch: String,
    scopes: Vec<Scope>,
    absolute_lifetime: Duration,
    idle_timeout: Duration,
    approval_lifetime: Duration,
    pairing_lifetime: Duration,
    capacity: usize,
    closed: bool,
    pairings: HashMap<String, Pairing>,
    sessions: HashMap<String, Session>,
}

pub struct AuthorityPolicy {
    pub absolute_lifetime: Duration,
    pub idle_timeout: Duration,
    pub approval_lifetime: Duration,
    pub pairing_lifetime: Duration,
    pub capacity: usize,
}

impl Authority {
    pub fn new(
        installation_id: String,
        epoch: String,
        scopes: Vec<Scope>,
        policy: AuthorityPolicy,
    ) -> Result<Self, String> {
        let AuthorityPolicy {
            absolute_lifetime,
            idle_timeout,
            approval_lifetime,
            pairing_lifetime,
            capacity,
        } = policy;
        let unique: HashSet<_> = scopes.iter().map(|scope| &scope.id).collect();
        if installation_id.is_empty()
            || epoch.is_empty()
            || scopes.is_empty()
            || unique.len() != scopes.len()
            || capacity == 0
            || [
                absolute_lifetime,
                idle_timeout,
                approval_lifetime,
                pairing_lifetime,
            ]
            .iter()
            .any(Duration::is_zero)
        {
            return Err("Invalid native authority configuration".to_owned());
        }
        Ok(Self {
            installation_id,
            epoch,
            scopes,
            absolute_lifetime,
            idle_timeout,
            approval_lifetime,
            pairing_lifetime,
            capacity,
            closed: false,
            pairings: HashMap::new(),
            sessions: HashMap::new(),
        })
    }

    pub fn is_accepting(&self) -> bool {
        !self.closed
    }
    pub fn epoch(&self) -> &str {
        &self.epoch
    }
    pub fn installation_id(&self) -> &str {
        &self.installation_id
    }
    pub fn scopes(&self) -> &[Scope] {
        &self.scopes
    }
    pub fn absolute_lifetime_seconds(&self) -> u64 {
        self.absolute_lifetime.as_secs()
    }
    pub fn idle_timeout_seconds(&self) -> u64 {
        self.idle_timeout.as_secs()
    }

    /// The proof stays in an HttpOnly cookie. Only its digest enters the UI.
    pub fn pair(
        &mut self,
        previous_proof: Option<&str>,
    ) -> Result<(String, String, String), String> {
        self.ensure_open()?;
        self.prune();
        // The proof cookie is shared by tabs in one profile. A new code
        // replaces only that profile's previous request, including approval.
        if let Some(proof) = previous_proof {
            self.pairings.remove(&digest(proof));
        }
        if self.pairings.len() >= self.capacity {
            return Err("Too many pending browser connections".to_owned());
        }
        let proof = random_token();
        let challenge = digest(&proof);
        self.pairings.insert(
            challenge.clone(),
            Pairing {
                deadline: Instant::now() + self.pairing_lifetime,
                approval: None,
            },
        );
        Ok((proof, challenge, wall_deadline(self.pairing_lifetime)))
    }

    /// Only the trusted native command may approve a code. Approval never
    /// leaves this epoch or extends the original pairing deadline.
    pub fn admit(&mut self, input: AdmissionInput) -> Result<PendingAdmission, String> {
        self.ensure_open()?;
        self.prune();
        let pairing = self
            .pairings
            .get_mut(&input.challenge)
            .filter(|pairing| pairing.approval.is_none())
            .ok_or("Copy the current connection code from your browser")?;
        let known: HashSet<_> = self.scopes.iter().map(|scope| &scope.id).collect();
        let mut unique = HashSet::new();
        if input.scopes.is_empty()
            || input
                .scopes
                .iter()
                .any(|scope| !known.contains(scope) || !unique.insert(scope))
        {
            return Err("Select valid session permissions".to_owned());
        }
        if self.sessions.len() >= self.capacity {
            return Err("Revoke an existing browser session before admitting another".to_owned());
        }
        let (sender, claimed) = tokio::sync::oneshot::channel();
        pairing.deadline = pairing
            .deadline
            .min(Instant::now() + self.approval_lifetime);
        pairing.approval = Some(Approval {
            scopes: input.scopes,
            claimed: sender,
        });
        Ok(PendingAdmission {
            deadline: pairing.deadline,
            claimed,
        })
    }

    /// The code identifies the waiting page. Its profile must independently
    /// prove possession of the matching HttpOnly cookie. A different profile
    /// or superseded tab cannot consume or cancel the approval.
    pub fn redeem(
        &mut self,
        challenge: &str,
        proof: &str,
        previous_token: &str,
    ) -> Result<Option<(String, SessionView)>, String> {
        self.ensure_open()?;
        if digest(proof) != challenge {
            return Err("Connection code does not match this browser".to_owned());
        }
        let pairing = self
            .pairings
            .get(challenge)
            .filter(|pairing| Instant::now() < pairing.deadline)
            .ok_or("Connection code expired or was already used")?;
        if pairing.approval.is_none() {
            return Ok(None);
        }
        let approval = self
            .pairings
            .remove(challenge)
            .and_then(|pairing| pairing.approval)
            .expect("approved pairing while holding the authority lock");
        self.prune();
        if self.sessions.len() >= self.capacity {
            return Err("Session capacity reached".to_owned());
        }
        let token = random_token();
        let idle = self.idle_timeout.min(self.absolute_lifetime);
        let view = SessionView {
            id: random_token(),
            scopes: approval.scopes,
            expires_at: wall_deadline(self.absolute_lifetime),
            idle_expires_at: wall_deadline(idle),
        };
        self.sessions.insert(
            digest(&token),
            Session {
                view: view.clone(),
                absolute_deadline: Instant::now() + self.absolute_lifetime,
                idle_deadline: Instant::now() + idle,
            },
        );
        self.logout(previous_token);
        let _ = approval.claimed.send(view.id.clone());
        Ok(Some((token, view)))
    }

    /// Passive status checks never extend interactive idle lifetime.
    pub fn session(&self, token: &str) -> Option<SessionView> {
        if self.closed {
            return None;
        }
        let session = self.sessions.get(&digest(token))?;
        let now = Instant::now();
        (now < session.absolute_deadline && now < session.idle_deadline)
            .then(|| session.view.clone())
    }

    pub fn activity(&mut self, token: &str) -> Result<SessionView, String> {
        self.session(token)
            .ok_or("Browser session expired; reconnect through Admin")?;
        let session = self
            .sessions
            .get_mut(&digest(token))
            .expect("validated session");
        let now = Instant::now();
        let remaining = session.absolute_deadline.saturating_duration_since(now);
        let idle = self.idle_timeout.min(remaining);
        session.idle_deadline = now + idle;
        session.view.idle_expires_at = wall_deadline(idle);
        Ok(session.view.clone())
    }

    pub fn sessions(&mut self) -> Vec<SessionView> {
        self.prune();
        let mut sessions: Vec<_> = self
            .sessions
            .values()
            .map(|session| session.view.clone())
            .collect();
        sessions.sort_by(|a, b| a.id.cmp(&b.id));
        sessions
    }

    pub fn revoke(&mut self, id: &str) {
        self.sessions.retain(|_, session| session.view.id != id);
    }
    pub fn logout(&mut self, token: &str) {
        self.sessions.remove(&digest(token));
    }
    pub fn revoke_all(&mut self) {
        self.sessions.clear();
        self.pairings.clear();
    }
    pub fn close(&mut self) {
        self.closed = true;
        self.revoke_all();
    }

    /// This lock-protected decision is the admission linearization point. A
    /// successful receipt remains accepted after interactive revocation. Domain
    /// command processing and explicit stops govern its later work.
    pub fn accept(&self, operation: AcceptOperation) -> Result<Acceptance, String> {
        let validation = self.validate_scope(ValidateScope {
            session_token: operation.session_token,
            action: operation.action,
        })?;
        if operation.operation_id.is_empty()
            || operation.operation_id.len() > 128
            || operation.operation_id.chars().any(char::is_control)
            || operation.payload_digest.len() != 64
            || !operation
                .payload_digest
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
        {
            return Err("INVALID_OPERATION".to_owned());
        }
        Ok(Acceptance {
            principal_id: self.installation_id.clone(),
            session_handle: validation.session_handle,
            epoch: self.epoch.clone(),
            operation_id: operation.operation_id,
            action: validation.action,
            resource: operation.resource,
            payload_digest: operation.payload_digest,
            accepted_at: wall_deadline(Duration::ZERO),
        })
    }

    /// Checks continuing stream access without accepting an effect or refreshing
    /// idle expiry. Callers must still use `accept` at an operation boundary.
    pub fn validate_scope(&self, input: ValidateScope) -> Result<ScopeValidation, String> {
        let session = self
            .session(&input.session_token)
            .ok_or("SESSION_REQUIRED")?;
        if !session.scopes.contains(&input.action) {
            return Err("SCOPE_DENIED".to_owned());
        }
        Ok(ScopeValidation {
            session_handle: session.id,
            epoch: self.epoch.clone(),
            action: input.action,
        })
    }

    fn ensure_open(&self) -> Result<(), String> {
        if self.closed {
            Err("Native runtime is stopping".to_owned())
        } else {
            Ok(())
        }
    }
    fn prune(&mut self) {
        let now = Instant::now();
        self.pairings.retain(|_, item| now < item.deadline);
        self.sessions
            .retain(|_, item| now < item.absolute_deadline && now < item.idle_deadline);
    }
}

pub(crate) fn digest(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
pub(crate) fn random_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
fn wall_deadline(duration: Duration) -> String {
    (OffsetDateTime::now_utc() + duration)
        .format(&Rfc3339)
        .expect("valid RFC3339 timestamp")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scope(key: &str) -> String {
        crate::contract::contract()["scopes"][key]
            .as_str()
            .unwrap()
            .to_owned()
    }
    fn authority() -> Authority {
        Authority::new(
            "installation".to_owned(),
            "epoch".to_owned(),
            ["biddingConfigure", "chatSend"]
                .map(|key| Scope {
                    id: scope(key),
                    label: key.to_owned(),
                })
                .into(),
            AuthorityPolicy {
                absolute_lifetime: Duration::from_secs(1),
                idle_timeout: Duration::from_millis(80),
                approval_lifetime: Duration::from_millis(80),
                pairing_lifetime: Duration::from_millis(80),
                capacity: 4,
            },
        )
        .unwrap()
    }
    fn admitted(authority: &mut Authority, scopes: Vec<String>) -> (String, SessionView) {
        let (proof, challenge, _) = authority.pair(None).unwrap();
        authority
            .admit(AdmissionInput {
                challenge: challenge.clone(),
                scopes,
            })
            .unwrap();
        authority.redeem(&challenge, &proof, "").unwrap().unwrap()
    }
    fn operation(token: &str, action: String) -> AcceptOperation {
        AcceptOperation {
            session_token: token.to_owned(),
            operation_id: "operation-1".to_owned(),
            action,
            resource: serde_json::json!({"collection":1}),
            payload_digest: "ab".repeat(32),
        }
    }
    #[test]
    fn only_the_approved_profile_can_consume_the_selected_grant_once() {
        let mut authority = authority();
        let (proof, challenge, _) = authority.pair(None).unwrap();
        let (other, other_code, _) = authority.pair(None).unwrap();
        let input = || AdmissionInput {
            challenge: challenge.clone(),
            scopes: vec![scope("biddingConfigure")],
        };
        assert!(authority.redeem(&challenge, &proof, "").unwrap().is_none());
        let approved = authority.admit(input()).unwrap();
        assert!(authority.admit(input()).is_err());
        assert!(authority.redeem(&challenge, &other, "").is_err());
        assert!(authority.redeem(&other_code, &proof, "").is_err());
        assert!(authority.redeem(&other_code, &other, "").unwrap().is_none());
        let (token, view) = authority.redeem(&challenge, &proof, "").unwrap().unwrap();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        assert_eq!(rt.block_on(approved.wait()).unwrap(), view.id);
        assert!(authority.redeem(&challenge, &proof, "").is_err());
        assert_eq!(authority.sessions().len(), 1);
        assert!(
            authority
                .accept(operation(&token, scope("biddingConfigure")))
                .is_ok()
        );
        assert!(
            authority
                .accept(operation(&token, scope("chatSend")))
                .is_err()
        );
    }
    #[test]
    fn passive_status_does_not_extend_idle_and_expired_sessions_cannot_touch() {
        let mut authority = authority();
        let (token, _) = admitted(&mut authority, vec![scope("biddingConfigure")]);
        for _ in 0..5 {
            std::thread::sleep(Duration::from_millis(20));
            let _ = authority.session(&token);
            let _ = authority.validate_scope(ValidateScope {
                session_token: token.clone(),
                action: scope("biddingConfigure"),
            });
        }
        assert!(authority.session(&token).is_none());
        assert!(authority.activity(&token).is_err());
        assert!(
            authority
                .accept(operation(&token, scope("biddingConfigure")))
                .is_err()
        );
    }
    #[test]
    fn renewal_retires_old_session_atomically_and_keeps_operator_identity() {
        let mut authority = authority();
        let (old, _) = admitted(&mut authority, vec![scope("biddingConfigure")]);
        let receipt = authority
            .accept(operation(&old, scope("biddingConfigure")))
            .unwrap();
        let (proof, challenge, _) = authority.pair(None).unwrap();
        authority
            .admit(AdmissionInput {
                challenge: challenge.clone(),
                scopes: vec![scope("biddingConfigure")],
            })
            .unwrap();
        let (new, _) = authority.redeem(&challenge, &proof, &old).unwrap().unwrap();
        assert!(authority.session(&old).is_none());
        let renewed = authority
            .accept(operation(&new, scope("biddingConfigure")))
            .unwrap();
        assert_eq!(receipt.principal_id, renewed.principal_id);
        assert_ne!(receipt.session_handle, renewed.session_handle);
    }
    #[test]
    fn revocation_blocks_new_acceptance_without_retracting_accepted_work() {
        let mut authority = authority();
        let (token, view) = admitted(&mut authority, vec![scope("biddingConfigure")]);
        let receipt = authority
            .accept(operation(&token, scope("biddingConfigure")))
            .unwrap();
        authority.revoke(&view.id);
        assert!(
            authority
                .accept(operation(&token, scope("biddingConfigure")))
                .is_err()
        );
        assert_eq!(receipt.operation_id, "operation-1");
        let (proof, challenge, _) = authority.pair(None).unwrap();
        authority
            .admit(AdmissionInput {
                challenge: challenge.clone(),
                scopes: vec![scope("biddingConfigure")],
            })
            .unwrap();
        authority.revoke_all();
        assert!(authority.redeem(&challenge, &proof, "").is_err());
    }
    #[test]
    fn closed_and_restarted_authorities_reject_preceding_credentials() {
        let mut first = authority();
        let (token, _) = admitted(&mut first, vec![scope("biddingConfigure")]);
        first.close();
        assert!(first.pair(None).is_err());
        assert!(first.session(&token).is_none());
        assert!(authority().session(&token).is_none());
    }
    #[test]
    fn replacing_a_code_cancels_its_approval_without_affecting_other_profiles() {
        let mut authority = authority();
        let (proof, challenge, _) = authority.pair(None).unwrap();
        let (other, other_challenge, _) = authority.pair(None).unwrap();
        let input = |code: &str| AdmissionInput {
            challenge: code.to_owned(),
            scopes: vec![scope("chatSend")],
        };
        let approved = authority.admit(input(&challenge)).unwrap();
        let (next_proof, next, _) = authority.pair(Some(&proof)).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        assert!(rt.block_on(approved.wait()).is_err());
        assert!(authority.redeem(&challenge, &proof, "").is_err());
        assert!(authority.admit(input(&challenge)).is_err());
        assert!(authority.redeem(&challenge, &next_proof, "").is_err());
        assert!(
            authority
                .redeem(&other_challenge, &other, "")
                .unwrap()
                .is_none()
        );
        assert!(authority.redeem(&next, &next_proof, "").unwrap().is_none());
        assert!(authority.sessions().is_empty());
    }
    #[test]
    fn approval_expires_without_extending_the_code_or_minting_a_session() {
        let mut authority = authority();
        let (proof, challenge, _) = authority.pair(None).unwrap();
        let deadline = authority.pairings[&challenge].deadline;
        authority.approval_lifetime = Duration::from_secs(30);
        let approved = authority
            .admit(AdmissionInput {
                challenge: challenge.clone(),
                scopes: vec![scope("chatSend")],
            })
            .unwrap();
        assert_eq!(approved.deadline, deadline);
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        assert!(rt.block_on(approved.wait()).is_err());
        assert!(authority.redeem(&challenge, &proof, "").is_err());
        assert!(authority.sessions().is_empty());
    }
    #[test]
    fn pending_admission_has_a_capacity_and_real_expiry() {
        let mut authority = authority();
        for _ in 0..4 {
            authority.pair(None).unwrap();
        }
        assert!(authority.pair(None).is_err());
        std::thread::sleep(Duration::from_millis(100));
        assert!(authority.pair(None).is_ok());
    }
}
