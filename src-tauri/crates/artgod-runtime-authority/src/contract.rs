use serde_json::Value;
use std::sync::OnceLock;

/// Rust and TypeScript consume the same checked-in wire vocabulary.
pub fn contract() -> &'static Value {
    static CONTRACT: OnceLock<Value> = OnceLock::new();
    CONTRACT.get_or_init(|| {
        let mut contract: Value = serde_json::from_str(include_str!(
            "../../../../shared/security/runtime-contract.json"
        ))
        .expect("shared runtime security contract must be valid JSON");
        let routes: Value =
            serde_json::from_str(include_str!("../../../../shared/http/runtime-routes.json"))
                .expect("shared runtime routes must be valid JSON");
        contract["routes"]["healthRuntime"] = routes["Health"].clone();
        contract
    })
}
pub(crate) fn text(path: &str) -> &'static str {
    contract()
        .pointer(path)
        .and_then(Value::as_str)
        .expect("required runtime contract string")
}
pub(crate) fn number(path: &str) -> u64 {
    contract()
        .pointer(path)
        .and_then(Value::as_u64)
        .expect("required runtime contract integer")
}

/// Installed admission advertises and accepts only actually composed use cases.
pub fn installed_scopes() -> Result<Vec<crate::Scope>, String> {
    contract()["installedScopeKeys"]
        .as_array()
        .ok_or("Missing installed scope composition")?
        .iter()
        .map(|key| {
            let key = key.as_str().ok_or("Invalid installed scope key")?;
            let id = contract()["scopes"][key]
                .as_str()
                .ok_or("Invalid installed scope")?;
            let label = contract()["scopeLabels"][id]
                .as_str()
                .ok_or("Missing installed scope label")?;
            Ok(crate::Scope {
                id: id.to_owned(),
                label: label.to_owned(),
            })
        })
        .collect()
}
