//! Creates isolated, test-only credentials with the production native issuer and
//! broker configuration renderer. Caller supplies a directory under worktree tmp.
use artgod_runtime_authority::{NativeRuntime, nats_configuration};
use artgod_runtime_identity::BrowserIdentity;
use serde_json::{Value, json};
use std::{fs, path::Path};

fn write(path: &Path, value: &[u8]) {
    use std::io::Write;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    options
        .open(path)
        .expect("new fixture file")
        .write_all(value)
        .expect("fixture write");
}
fn main() {
    let args: Vec<_> = std::env::args().collect();
    assert_eq!(
        args.len(),
        5,
        "directory, broker port, stream prefix and chain ID are required"
    );
    let directory = Path::new(&args[1]);
    fs::create_dir_all(directory).expect("fixture directory");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))
            .expect("private directory");
    }
    let browser = BrowserIdentity::load_or_create(&directory.join("browser"))
        .expect("isolated browser identity");
    let runtime = NativeRuntime::start(&browser, 0, args[2].parse().expect("broker port"))
        .expect("isolated runtime");
    let certificate = directory.join("nats.crt");
    let key = directory.join("nats.key");
    let ca = directory.join("ca.crt");
    write(
        &certificate,
        runtime.nats_server().certificate_pem.as_bytes(),
    );
    write(&key, runtime.nats_server().private_key_pem.as_bytes());
    write(&ca, runtime.ca_certificate_pem().as_bytes());
    let config = nats_configuration(
        &runtime,
        &certificate,
        &key,
        &ca,
        &directory.join("store"),
        &args[3],
        args[4].parse().expect("chain ID"),
    )
    .expect("broker config");
    let config_path = directory.join("nats.conf");
    write(&config_path, &serde_json::to_vec_pretty(&config).unwrap());
    let definitions: Value = serde_json::from_str(include_str!(
        "../../../../shared/security/nats-role-permissions.json"
    ))
    .unwrap();
    let mut files = serde_json::Map::new();
    for role in definitions["roles"].as_object().unwrap().keys() {
        let path = directory.join(format!("{role}.json"));
        let bootstrap = runtime.bootstrap(role).expect("role bootstrap");
        write(&path, &serde_json::to_vec(&bootstrap).unwrap());
        files.insert(role.clone(), json!(path));
    }
    let manifest = directory.join("manifest.json");
    write(
        &manifest,
        &serde_json::to_vec_pretty(
            &json!({"epoch":runtime.epoch(),"config":config_path,"ca":ca,"roles":files}),
        )
        .unwrap(),
    );
    println!("{}", manifest.display());
}
