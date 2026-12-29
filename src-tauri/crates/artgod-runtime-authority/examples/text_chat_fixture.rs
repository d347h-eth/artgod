//! Synthetic native-authority/peer identities. Stdout is a private parent pipe.
use artgod_runtime_authority::{
    AdmissionInput, Authority, AuthorityPolicy, NativeRuntime, Scope, contract,
};
use artgod_runtime_identity::{BrowserIdentity, RuntimeIdentity, TlsIdentity};
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, Write},
    path::PathBuf,
    time::Duration,
};

fn material(value: &TlsIdentity) -> Value {
    json!({"certificatePem":value.certificate_pem,"privateKeyPem":value.private_key_pem,"serverName":value.server_name})
}

fn peer(epoch: &str) -> Result<Value, Box<dyn std::error::Error>> {
    let identity = RuntimeIdentity::new(epoch)?;
    Ok(json!({
        "caPem":identity.ca_certificate_pem(),
        "server":material(&identity.issue_server("chat-peer")?),
        "client":material(&identity.issue_client("chat-peer")?),
        "wrongClient":material(&identity.issue_client("wrong-peer")?),
    }))
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let directory = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("fresh fixture directory required")?,
    );
    fs::create_dir(&directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
    }
    let browser = BrowserIdentity::load_or_create(&directory.join("browser-identity"))?;
    let runtime = NativeRuntime::start(&browser, 0, 1)?;
    let read = contract()["scopes"]["chatRead"]
        .as_str()
        .ok_or("missing chat read scope")?
        .to_owned();
    let send = contract()["scopes"]["chatSend"]
        .as_str()
        .ok_or("missing chat send scope")?
        .to_owned();
    // Only the fixture composes chat. Installed Userland intentionally does not expose it.
    let mut authority = Authority::new(
        browser.installation_id().to_owned(),
        runtime.epoch().to_owned(),
        [read.clone(), send.clone()]
            .map(|id| Scope {
                label: id.clone(),
                id,
            })
            .into(),
        AuthorityPolicy {
            absolute_lifetime: Duration::from_secs(60),
            idle_timeout: Some(Duration::from_secs(30)),
            approval_lifetime: Duration::from_secs(30),
            pairing_lifetime: Duration::from_secs(30),
            capacity: 8,
        },
    )?;
    let mut admit = |scopes| -> Result<_, String> {
        let (proof, challenge, _) = authority.pair(None)?;
        authority.admit(AdmissionInput {
            challenge: challenge.clone(),
            scopes,
        })?;
        authority
            .redeem(&challenge, &proof, "")?
            .ok_or_else(|| "Missing native approval".to_owned())
    };
    let (read_token, read_session) = admit(vec![read.clone()])?;
    let (send_token, _) = admit(vec![send.clone()])?;
    let (both_token, _) = admit(vec![read, send])?;
    *runtime
        .authority
        .lock()
        .map_err(|_| "authority unavailable")? = authority;
    println!(
        "{}",
        json!({
            "bootstrap":runtime.bootstrap(contract()["roles"]["backend"].as_str().ok_or("missing backend role")?)?,
            "readToken":read_token,"sendToken":send_token,"bothToken":both_token,
            "peers":{"alice":peer(&"11".repeat(16))?,"bob":peer(&"22".repeat(16))?}
        })
    );
    std::io::stdout().flush()?;
    for line in std::io::stdin().lock().lines() {
        let command: Value = serde_json::from_str(&line?)?;
        match command["command"].as_str() {
            Some("revokeRead") => runtime
                .authority
                .lock()
                .map_err(|_| "authority unavailable")?
                .revoke(&read_session.id),
            Some("revokeAll") => runtime
                .authority
                .lock()
                .map_err(|_| "authority unavailable")?
                .revoke_all(),
            Some("stop") => break,
            _ => return Err("unknown fixture command".into()),
        }
        println!("{{\"ok\":true}}");
        std::io::stdout().flush()?;
    }
    runtime.stop();
    Ok(())
}
