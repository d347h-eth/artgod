use crate::NativeRuntime;
use serde_json::{Value, json};
use std::path::Path;

/// The generator imports actual queue vocabulary. Native renders only epoch,
/// chain and configured stream prefix; it never invents broad fallback rights.
pub fn nats_configuration(
    runtime: &NativeRuntime,
    certificate: &Path,
    key: &Path,
    ca: &Path,
    store: &Path,
    prefix: &str,
    chain_id: u64,
) -> Result<Value, String> {
    if prefix.is_empty()
        || !prefix
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err("NATS stream prefix cannot contain subject wildcards or separators".to_owned());
    }
    let permissions: Value = serde_json::from_str(include_str!(
        "../../../../shared/security/nats-role-permissions.json"
    ))
    .map_err(|_| "Invalid NATS role contract")?;
    let roles = permissions
        .get("roles")
        .and_then(Value::as_object)
        .ok_or("Missing NATS role contract")?;
    let mut users = Vec::new();
    for (role, rule) in roles {
        let mut scope = rule.clone();
        for direction in ["publish", "subscribe"] {
            let subjects = scope
                .get_mut(direction)
                .and_then(Value::as_array_mut)
                .ok_or("Invalid NATS role permissions")?;
            for subject in subjects {
                let expanded = subject
                    .as_str()
                    .ok_or("Invalid NATS subject")?
                    .replace("{prefix}", prefix)
                    .replace("{epoch}", runtime.epoch())
                    .replace("{chainId}", &chain_id.to_string());
                if expanded.contains(['{', '}']) {
                    return Err("Unresolved NATS permission template".to_owned());
                }
                *subject = Value::String(expanded);
            }
        }
        let mut permissions = json!({
            "publish":subject_permissions(&scope["publish"]),
            "subscribe":subject_permissions(&scope["subscribe"])});
        if let Some(responses) = scope.get("allow_responses") {
            let expires = responses["expires"]
                .as_str()
                .and_then(|duration| duration.strip_suffix("ms"))
                .and_then(|value| value.parse::<u64>().ok());
            if responses["max"].as_u64() != Some(1) || !expires.is_some_and(|value| value > 0) {
                return Err("Invalid bounded NATS response permission".to_owned());
            }
            permissions["allow_responses"] = responses.clone();
        }
        users.push(json!({"user":runtime.principal(role)?,"permissions":permissions}));
    }
    let url = runtime.endpoints().nats.url;
    let listen = url.strip_prefix("tls://").ok_or("NATS requires TLS")?;
    Ok(json!({"listen":listen,"jetstream":{"store_dir":store},
        "tls":{"cert_file":certificate,"key_file":key,"ca_file":ca,"verify_and_map":true,"handshake_first":true,"timeout":2},
        "authorization":{"users":users}}))
}

fn subject_permissions(subjects: &Value) -> Value {
    // NATS interprets an empty allow list as unrestricted. A role with no
    // declared rights needs an explicit deny covering every subject.
    if subjects.as_array().is_some_and(Vec::is_empty) {
        json!({"deny":[">"]})
    } else {
        json!({"allow":subjects})
    }
}
