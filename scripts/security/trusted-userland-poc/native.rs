//! Isolated native authority for the trusted Userland browser experiment.
//!
//! Build with `rustc --edition=2021 native.rs -o <worktree-tmp>/native-authority`.
//! Run with `native-authority <node-executable> <gateway-script> [gateway-args...]`.
//! This proof uses Linux `/dev/urandom`; it is not a portable production entropy
//! adapter. It never connects to ArtGod, a wallet, a database, or a marketplace.
//!
//! Two separate pipe channels use UTF-8, newline-terminated, tab-separated frames.
//! Each request begins with an opaque ASCII request ID. Responses repeat that ID
//! and contain `OK` plus result fields, or `ERR` plus a stable error code. Neither
//! channel may contain tabs/newlines inside fields. Parent stdin/stdout represents
//! native UI authority; child stdout/stdin is the gateway's private RPC channel.
//! These inherited pipes are a capability boundary, not protection from processes
//! able to inspect this process's memory or file descriptors.
//!
//! Native control requests (all values are separate fields):
//! - `ADMIT challenge ttl_ms scopes` -> `OK ticket generation`.
//! - `REVOKE session_or_ALL` -> `OK` (ALL also invalidates outstanding tickets).
//! - `STATUS` -> `OK generation origin_or_dash`.
//! - `STOP` -> `OK`, then child termination and native exit.
//!
//! Gateway requests:
//! - `READY origin` -> `OK`; register the bound local HTTPS origin once.
//! - `REDEEM ticket challenge` -> `OK session generation`.
//! - `CHECK session scope` -> `OK`.
//! - `WRITE session scope utf8_payload_hex` -> `OK subsystem_write_count`.
//! - `READ session scope` -> `OK subsystem_write_count last_payload_hex`.
//!
//! Scope names come from `scopes.tsv` and are comma-separated in ADMIT.
//! Challenges, tickets, and sessions are 64 lowercase hex characters; generation
//! is 32. TTL is 1..=3_600_000 ms from native admission, including bootstrap time.
//! Tickets last at most 30 seconds and are consumed on the first redemption
//! attempt, including a wrong challenge. Sessions have an absolute deadline;
//! renewal requires new native admission. Nothing persists across native restart.
//! The synthetic domain accepts nonblank UTF-8 text up to 512 bytes without
//! control characters. Real subsystem/domain/signer validation remains necessary.
//!
//! One event loop owns admission, authorization, and synthetic writes. A write's
//! authorization and effect cannot interleave with revocation. Effects completed
//! before revocation remain completed. Reader threads only frame input. EOF on
//! either channel terminates the child. The gateway must also fail closed on its
//! stdin EOF, including abrupt native termination where cleanup cannot execute.

use std::collections::{HashMap, HashSet};
use std::env;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, SyncSender};
use std::thread;
use std::time::{Duration, Instant};

// This file is also consumed by the gateway; native and browser-facing adapters
// share the same permission vocabulary without separately maintained manifests.
const SCOPE_DEFINITIONS: &str = include_str!("scopes.tsv");
const ADMIT: &str = "ADMIT";
const REVOKE: &str = "REVOKE";
const STATUS: &str = "STATUS";
const STOP: &str = "STOP";
const READY: &str = "READY";
const REDEEM: &str = "REDEEM";
const CHECK: &str = "CHECK";
const WRITE: &str = "WRITE";
const READ: &str = "READ";
const ALL: &str = "ALL";
const MAX_FRAME_BYTES: usize = 8_192;
const MAX_PAYLOAD_BYTES: usize = 512;
const MAX_RECORDS: usize = 4_096;
const MAX_SESSION_TTL_MS: u64 = 3_600_000;
const MAX_TICKET_TTL: Duration = Duration::from_secs(30);

type ResultFields = Result<Vec<String>, &'static str>;

#[derive(Clone, Copy, Debug)]
enum Channel {
    Native,
    Gateway,
}

enum Input {
    Frame(Channel, String),
    Closed(Channel),
    Invalid(Channel),
}

struct Ticket {
    challenge: String,
    scopes: HashSet<String>,
    ticket_deadline: Instant,
    session_deadline: Instant,
}

struct Session {
    scopes: HashSet<String>,
    deadline: Instant,
    revoked: bool,
}

#[derive(Default)]
struct SyntheticState {
    count: u64,
    last_payload_hex: String,
}

struct Authority {
    generation: String,
    known_scopes: HashSet<&'static str>,
    origin: Option<String>,
    tickets: HashMap<String, Ticket>,
    sessions: HashMap<String, Session>,
    state: HashMap<String, SyntheticState>,
}

impl Authority {
    fn new() -> io::Result<Self> {
        Ok(Self {
            generation: random_hex(16)?,
            known_scopes: parse_scope_definitions(SCOPE_DEFINITIONS)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?
                .into_values()
                .collect(),
            origin: None,
            tickets: HashMap::new(),
            sessions: HashMap::new(),
            state: HashMap::new(),
        })
    }

    fn dispatch(&mut self, channel: Channel, args: &[&str]) -> ResultFields {
        let operation = args.first().copied().ok_or("INVALID_REQUEST")?;
        // The gateway cannot exercise native UI capabilities, even if it sends
        // an otherwise well-formed native command on its own inherited pipe.
        match channel {
            Channel::Native => match (operation, args.len()) {
                (ADMIT, 4) => self.admit(args[1], args[2], args[3]),
                (REVOKE, 2) => self.revoke(args[1]),
                (STATUS, 1) => Ok(vec![
                    self.generation.clone(),
                    self.origin.clone().unwrap_or_else(|| "-".to_owned()),
                ]),
                (STOP, 1) => Ok(vec![]),
                _ => Err("INVALID_REQUEST"),
            },
            Channel::Gateway => match (operation, args.len()) {
                (ADMIT | REVOKE | STATUS | STOP, _) => Err("FORBIDDEN"),
                (READY, 2) => self.ready(args[1]),
                (REDEEM, 3) => self.redeem(args[1], args[2]),
                (CHECK, 3) => {
                    self.authorize(args[1], args[2])?;
                    Ok(vec![])
                }
                (WRITE, 4) => self.write(args[1], args[2], args[3]),
                (READ, 3) => self.read(args[1], args[2]),
                _ => Err("INVALID_REQUEST"),
            },
        }
    }

    fn ready(&mut self, origin: &str) -> ResultFields {
        let port = origin
            .strip_prefix("https://127.0.0.1:")
            .or_else(|| origin.strip_prefix("https://localhost:"))
            .or_else(|| origin.strip_prefix("https://artgod-poc.localhost:"))
            .ok_or("INVALID_ORIGIN")?;
        if self.origin.is_some()
            || port.is_empty()
            || !port.bytes().all(|b| b.is_ascii_digit())
            || port.parse::<u16>().map_or(true, |p| p == 0)
        {
            return Err("INVALID_ORIGIN");
        }
        self.origin = Some(origin.to_owned());
        Ok(vec![])
    }

    fn admit(&mut self, challenge: &str, ttl: &str, scope_list: &str) -> ResultFields {
        if !valid_hex(challenge, 32) {
            return Err("INVALID_CHALLENGE");
        }
        let ttl_ms = ttl.parse::<u64>().map_err(|_| "INVALID_TTL")?;
        if !(1..=MAX_SESSION_TTL_MS).contains(&ttl_ms) {
            return Err("INVALID_TTL");
        }
        let scopes = parse_scopes(scope_list, &self.known_scopes)?;
        self.prune_expired();
        if self.tickets.len() >= MAX_RECORDS || self.sessions.len() >= MAX_RECORDS {
            return Err("CAPACITY");
        }
        let ticket_id = random_hex(32).map_err(|_| "ENTROPY_UNAVAILABLE")?;
        let now = Instant::now();
        let ttl = Duration::from_millis(ttl_ms);
        self.tickets.insert(
            ticket_id.clone(),
            Ticket {
                challenge: challenge.to_owned(),
                scopes,
                ticket_deadline: now + ttl.min(MAX_TICKET_TTL),
                session_deadline: now + ttl,
            },
        );
        Ok(vec![ticket_id, self.generation.clone()])
    }

    fn redeem(&mut self, ticket_id: &str, challenge: &str) -> ResultFields {
        // Removal comes first: a captured ticket cannot be repeatedly tested
        // against candidate browser challenges. Failed redemption needs admission.
        let ticket = self.tickets.remove(ticket_id).ok_or("INVALID_TICKET")?;
        if !constant_time_equal(ticket.challenge.as_bytes(), challenge.as_bytes()) {
            return Err("CHALLENGE_MISMATCH");
        }
        if Instant::now() >= ticket.ticket_deadline {
            return Err("EXPIRED");
        }
        self.prune_expired();
        if self.sessions.len() >= MAX_RECORDS {
            return Err("CAPACITY");
        }
        let session_id = random_hex(32).map_err(|_| "ENTROPY_UNAVAILABLE")?;
        self.sessions.insert(
            session_id.clone(),
            Session {
                scopes: ticket.scopes,
                deadline: ticket.session_deadline,
                revoked: false,
            },
        );
        Ok(vec![session_id, self.generation.clone()])
    }

    fn revoke(&mut self, session_id: &str) -> ResultFields {
        if session_id == ALL {
            self.tickets.clear();
            self.sessions.clear();
        } else {
            let session = self.sessions.get_mut(session_id).ok_or("INVALID_SESSION")?;
            session.revoked = true;
        }
        Ok(vec![])
    }

    fn authorize(&self, session_id: &str, scope: &str) -> Result<(), &'static str> {
        let session = self.sessions.get(session_id).ok_or("INVALID_SESSION")?;
        if session.revoked {
            return Err("REVOKED");
        }
        if Instant::now() >= session.deadline {
            return Err("EXPIRED");
        }
        if !session.scopes.contains(scope) {
            return Err("SCOPE_DENIED");
        }
        Ok(())
    }

    fn write(&mut self, session_id: &str, scope: &str, payload: &str) -> ResultFields {
        self.authorize(session_id, scope)?;
        validate_payload(payload)?;
        // Synthetic state and admission have the same native owner. There is no
        // TCP side door or gateway-local write that can bypass this check.
        let state = self.state.entry(scope.to_owned()).or_default();
        state.count = state.count.checked_add(1).ok_or("CAPACITY")?;
        state.last_payload_hex = payload.to_owned();
        Ok(vec![state.count.to_string()])
    }

    fn read(&self, session_id: &str, scope: &str) -> ResultFields {
        self.authorize(session_id, scope)?;
        match self.state.get(scope) {
            Some(state) => Ok(vec![
                state.count.to_string(),
                state.last_payload_hex.clone(),
            ]),
            None => Ok(vec!["0".to_owned(), String::new()]),
        }
    }

    fn prune_expired(&mut self) {
        let now = Instant::now();
        self.tickets.retain(|_, t| now < t.ticket_deadline);
        self.sessions.retain(|_, s| now < s.deadline && !s.revoked);
    }
}

fn parse_scope_definitions(value: &str) -> Result<HashMap<&str, &str>, &'static str> {
    let mut definitions = HashMap::new();
    let mut permissions = HashSet::new();
    for line in value.lines() {
        let (subsystem, permission) = line.split_once('\t').ok_or("invalid scope definitions")?;
        let (resource, action) = permission
            .split_once(':')
            .ok_or("invalid scope definitions")?;
        if !valid_identifier(subsystem)
            || !valid_identifier(resource)
            || !valid_identifier(action)
            || definitions.insert(subsystem, permission).is_some()
            || !permissions.insert(permission)
        {
            return Err("invalid scope definitions");
        }
    }
    if definitions.is_empty() {
        return Err("invalid scope definitions");
    }
    Ok(definitions)
}

fn valid_identifier(value: &str) -> bool {
    value.bytes().next().is_some_and(|b| b.is_ascii_lowercase())
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
}

fn parse_scopes(
    value: &str,
    known_scopes: &HashSet<&str>,
) -> Result<HashSet<String>, &'static str> {
    let mut scopes = HashSet::new();
    for scope in value.split(',') {
        if !known_scopes.contains(scope) || !scopes.insert(scope.to_owned()) {
            return Err("INVALID_SCOPE");
        }
    }
    Ok(scopes)
}

fn valid_hex(value: &str, bytes: usize) -> bool {
    value.len() == bytes * 2
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn constant_time_equal(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter().zip(right).fold(0, |acc, (a, b)| acc | (a ^ b)) == 0
}

fn random_hex(bytes: usize) -> io::Result<String> {
    let mut value = vec![0; bytes];
    File::open("/dev/urandom")?.read_exact(&mut value)?;
    Ok(value.iter().map(|b| format!("{b:02x}")).collect())
}

fn validate_payload(payload: &str) -> Result<(), &'static str> {
    if payload.is_empty()
        || payload.len() % 2 != 0
        || payload.len() > MAX_PAYLOAD_BYTES * 2
        || !valid_hex(payload, payload.len() / 2)
    {
        return Err("DOMAIN_VALIDATION");
    }
    let bytes = (0..payload.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&payload[i..i + 2], 16).map_err(|_| "DOMAIN_VALIDATION"))
        .collect::<Result<Vec<_>, _>>()?;
    let text = std::str::from_utf8(&bytes).map_err(|_| "DOMAIN_VALIDATION")?;
    if text.trim().is_empty() || text.chars().any(char::is_control) {
        return Err("DOMAIN_VALIDATION");
    }
    Ok(())
}

/// Read with a hard bound before allocation; EOF never executes a partial frame.
fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<String>> {
    let mut frame = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return if frame.is_empty() {
                Ok(None)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "incomplete frame",
                ))
            };
        }
        let end = available.iter().position(|b| *b == b'\n');
        let count = end.map_or(available.len(), |position| position + 1);
        if frame.len() + count > MAX_FRAME_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "oversized frame",
            ));
        }
        frame.extend_from_slice(&available[..count]);
        reader.consume(count);
        if end.is_some() {
            frame.pop();
            return String::from_utf8(frame)
                .map(Some)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid UTF-8"));
        }
    }
}

fn spawn_reader(input: impl Read + Send + 'static, channel: Channel, sender: SyncSender<Input>) {
    thread::spawn(move || {
        let mut reader = BufReader::new(input);
        loop {
            let message = match read_frame(&mut reader) {
                Ok(Some(frame)) => Input::Frame(channel, frame),
                Ok(None) => Input::Closed(channel),
                Err(_) => Input::Invalid(channel),
            };
            let terminal = !matches!(message, Input::Frame(_, _));
            if sender.send(message).is_err() || terminal {
                break;
            }
        }
    });
}

fn response(authority: &mut Authority, channel: Channel, frame: &str) -> (String, bool) {
    let fields: Vec<&str> = frame.split('\t').collect();
    let id = fields.first().copied().unwrap_or("");
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return ("-\tERR\tINVALID_REQUEST\n".to_owned(), false);
    }
    let result = authority.dispatch(channel, &fields[1..]);
    let stop = matches!(channel, Channel::Native)
        && fields.len() == 2
        && fields[1] == STOP
        && result.is_ok();
    let response = match result {
        Ok(values) if values.is_empty() => format!("{id}\tOK\n"),
        Ok(values) => format!("{id}\tOK\t{}\n", values.join("\t")),
        Err(code) => format!("{id}\tERR\t{code}\n"),
    };
    (response, stop)
}

fn terminate(child: &mut Child) {
    // Termination is best effort if the gateway has already exited, then reaping
    // is mandatory to avoid leaving a supervised process behind on normal exit.
    let _ = child.kill();
    let _ = child.wait();
}

fn run() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    let executable = args.next().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "gateway executable argument required",
        )
    })?;
    let mut authority = Authority::new()?;
    let mut child = Command::new(executable)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()?;
    let child_output = child.stdout.take().expect("piped gateway stdout");
    let mut child_input = child.stdin.take().expect("piped gateway stdin");
    let (sender, receiver) = mpsc::sync_channel(128);
    spawn_reader(io::stdin(), Channel::Native, sender.clone());
    spawn_reader(child_output, Channel::Gateway, sender);
    let mut control_output = io::stdout().lock();
    let result = (|| {
        for input in receiver {
            match input {
                Input::Frame(channel, frame) => {
                    let (reply, stop) = response(&mut authority, channel, &frame);
                    let output: &mut dyn Write = match channel {
                        Channel::Native => &mut control_output,
                        Channel::Gateway => &mut child_input,
                    };
                    output.write_all(reply.as_bytes())?;
                    output.flush()?;
                    if stop {
                        break;
                    }
                }
                Input::Closed(channel) => {
                    eprintln!("native authority: {channel:?} channel closed; terminating");
                    break;
                }
                Input::Invalid(channel) => {
                    eprintln!("native authority: invalid {channel:?} frame; terminating");
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "invalid RPC frame",
                    ));
                }
            }
        }
        Ok(())
    })();
    terminate(&mut child);
    result
}

fn main() {
    if let Err(error) = run() {
        // Error formatting intentionally never includes admission or session data.
        eprintln!("native authority failed: {}", error.kind());
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope(subsystem: &str) -> &'static str {
        parse_scope_definitions(SCOPE_DEFINITIONS)
            .unwrap()
            .get(subsystem)
            .copied()
            .expect("test subsystem is defined by the shared scope contract")
    }

    fn challenge() -> String {
        "ab".repeat(32)
    }

    #[test]
    fn shared_scope_contract_rejects_ambiguous_or_malformed_definitions() {
        // These intentionally assert malformed serialized boundary inputs rather
        // than duplicating the real permission vocabulary from scopes.tsv.
        for definitions in [
            "",
            "module permission",
            "module\tresource:action\nmodule\tresource:other\n",
            "first\tresource:action\nsecond\tresource:action\n",
            "module\tresource:action:extra\n",
            "module\tresource:action\textra\n",
            "module\tresource:\n",
        ] {
            assert!(parse_scope_definitions(definitions).is_err());
        }
        let definitions = parse_scope_definitions(SCOPE_DEFINITIONS).unwrap();
        assert!(!definitions.is_empty());
        assert!(definitions
            .values()
            .all(|permission| { Authority::new().unwrap().known_scopes.contains(permission) }));
    }

    fn admitted(authority: &mut Authority, scopes: &str) -> String {
        let ticket = authority.admit(&challenge(), "10000", scopes).unwrap()[0].clone();
        authority.redeem(&ticket, &challenge()).unwrap()[0].clone()
    }

    #[test]
    fn gateway_cannot_admit_revoke_or_control_native() {
        let mut authority = Authority::new().unwrap();
        for operation in [ADMIT, REVOKE, STATUS, STOP] {
            assert_eq!(
                authority.dispatch(Channel::Gateway, &[operation]),
                Err("FORBIDDEN")
            );
        }
        assert!(authority.tickets.is_empty());
        assert!(authority.sessions.is_empty());
    }

    #[test]
    fn ticket_is_single_use_and_wrong_challenge_consumes_it() {
        let mut authority = Authority::new().unwrap();
        let ticket = authority
            .admit(&challenge(), "10000", scope("bidding"))
            .unwrap()[0]
            .clone();
        authority.redeem(&ticket, &challenge()).unwrap();
        assert_eq!(
            authority.redeem(&ticket, &challenge()),
            Err("INVALID_TICKET")
        );
        let other = authority
            .admit(&challenge(), "10000", scope("bidding"))
            .unwrap()[0]
            .clone();
        assert_eq!(
            authority.redeem(&other, &"cd".repeat(32)),
            Err("CHALLENGE_MISMATCH")
        );
        assert_eq!(
            authority.redeem(&other, &challenge()),
            Err("INVALID_TICKET")
        );
    }

    #[test]
    fn each_scope_authorizes_only_its_subsystem_and_domain_checks_still_apply() {
        let mut authority = Authority::new().unwrap();
        let session = admitted(&mut authority, scope("bidding"));
        assert_eq!(
            authority.write(&session, scope("chat"), "6869"),
            Err("SCOPE_DENIED")
        );
        assert_eq!(
            authority.write(&session, scope("bidding"), "0a"),
            Err("DOMAIN_VALIDATION")
        );
        assert_eq!(
            authority.write(&session, scope("bidding"), "ff"),
            Err("DOMAIN_VALIDATION")
        );
        assert_eq!(
            authority.write(&session, scope("bidding"), "20"),
            Err("DOMAIN_VALIDATION")
        );
        assert_eq!(authority.read(&session, scope("bidding")).unwrap()[0], "0");
        assert_eq!(
            authority.write(&session, scope("bidding"), "6869").unwrap()[0],
            "1"
        );
        let both = admitted(
            &mut authority,
            &format!("{},{}", scope("bidding"), scope("chat")),
        );
        assert_eq!(
            authority.write(&both, scope("chat"), "6869").unwrap()[0],
            "1"
        );
        assert_eq!(authority.read(&both, scope("bidding")).unwrap()[0], "1");
    }

    #[test]
    fn native_revocation_blocks_checks_reads_and_writes_but_preserves_prior_effects() {
        let mut authority = Authority::new().unwrap();
        let session = admitted(&mut authority, scope("bidding"));
        authority.write(&session, scope("bidding"), "6869").unwrap();
        authority.revoke(&session).unwrap();
        assert_eq!(
            authority.authorize(&session, scope("bidding")),
            Err("REVOKED")
        );
        assert_eq!(authority.read(&session, scope("bidding")), Err("REVOKED"));
        assert_eq!(
            authority.write(&session, scope("bidding"), "6869"),
            Err("REVOKED")
        );
        let new_session = admitted(&mut authority, scope("bidding"));
        assert_eq!(
            authority.read(&new_session, scope("bidding")).unwrap()[0],
            "1"
        );
    }

    #[test]
    fn revoke_all_also_removes_unredeemed_admissions() {
        let mut authority = Authority::new().unwrap();
        let session = admitted(&mut authority, scope("bidding"));
        let ticket = authority
            .admit(&challenge(), "10000", scope("chat"))
            .unwrap()[0]
            .clone();
        authority.revoke(ALL).unwrap();
        assert_eq!(
            authority.authorize(&session, scope("bidding")),
            Err("INVALID_SESSION")
        );
        assert_eq!(
            authority.redeem(&ticket, &challenge()),
            Err("INVALID_TICKET")
        );
    }

    #[test]
    fn real_monotonic_deadlines_expire_sessions_and_unredeemed_tickets() {
        let mut authority = Authority::new().unwrap();
        let ticket = authority
            .admit(&challenge(), "15", scope("bidding"))
            .unwrap()[0]
            .clone();
        let session = authority.redeem(&ticket, &challenge()).unwrap()[0].clone();
        let unredeemed = authority
            .admit(&challenge(), "15", scope("bidding"))
            .unwrap()[0]
            .clone();
        thread::sleep(Duration::from_millis(25));
        assert_eq!(
            authority.authorize(&session, scope("bidding")),
            Err("EXPIRED")
        );
        assert_eq!(authority.redeem(&unredeemed, &challenge()), Err("EXPIRED"));
    }

    #[test]
    fn restart_has_a_new_generation_and_rejects_old_credentials() {
        let mut first = Authority::new().unwrap();
        let session = admitted(&mut first, scope("bidding"));
        let ticket = first
            .admit(&challenge(), "10000", scope("bidding"))
            .unwrap()[0]
            .clone();
        let mut restarted = Authority::new().unwrap();
        assert_ne!(first.generation, restarted.generation);
        assert_eq!(
            restarted.authorize(&session, scope("bidding")),
            Err("INVALID_SESSION")
        );
        assert_eq!(
            restarted.redeem(&ticket, &challenge()),
            Err("INVALID_TICKET")
        );
    }

    #[test]
    fn admission_rejects_malformed_scope_challenge_and_lifetime() {
        let mut authority = Authority::new().unwrap();
        assert_eq!(
            authority.admit("", "1000", scope("bidding")),
            Err("INVALID_CHALLENGE")
        );
        for ttl in ["0", "-1", "3600001", "abc"] {
            assert_eq!(
                authority.admit(&challenge(), ttl, scope("bidding")),
                Err("INVALID_TTL")
            );
        }
        let duplicate = format!("{},{}", scope("chat"), scope("chat"));
        let trailing_separator = format!("{},", scope("chat"));
        for scopes in ["", "admin", &duplicate, &trailing_separator] {
            assert_eq!(
                authority.admit(&challenge(), "1000", scopes),
                Err("INVALID_SCOPE")
            );
        }
    }

    #[test]
    fn frames_are_bounded_and_partial_frames_never_execute() {
        assert!(read_frame(&mut io::Cursor::new("x".repeat(MAX_FRAME_BYTES + 1))).is_err());
        assert!(read_frame(&mut io::Cursor::new("1\tSTOP")).is_err());
        assert_eq!(
            read_frame(&mut io::Cursor::new("1\tSTOP\n"))
                .unwrap()
                .unwrap(),
            "1\tSTOP"
        );
        assert!(read_frame(&mut io::Cursor::new(vec![0xff, b'\n'])).is_err());
    }
}
