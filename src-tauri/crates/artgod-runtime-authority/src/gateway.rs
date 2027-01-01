use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::thread::JoinHandle;
use std::time::Duration;

use axum::{
    Extension, Router,
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::sync::watch;

use crate::contract::{number, text};
use crate::server::{self, PeerRole};
use crate::{AcceptOperation, Authority, SessionView, ValidateScope};

#[derive(Clone)]
pub(crate) struct GatewayState {
    pub authority: Arc<Mutex<Authority>>,
    pub origin: String,
    pub backend_origin: String,
    pub backend: reqwest::Client,
}

pub(crate) struct GatewayLoop {
    stop: watch::Sender<bool>,
    thread: Option<JoinHandle<()>>,
}
impl GatewayLoop {
    pub(crate) fn start(
        public: std::net::TcpListener,
        private: std::net::TcpListener,
        public_tls: Arc<rustls::ServerConfig>,
        private_tls: Arc<rustls::ServerConfig>,
        state: GatewayState,
        peers: Arc<RwLock<HashMap<Vec<u8>, String>>>,
    ) -> Result<Self, String> {
        public
            .set_nonblocking(true)
            .map_err(|_| "Failed to configure HTTPS listener")?;
        private
            .set_nonblocking(true)
            .map_err(|_| "Failed to configure authority listener")?;
        let (stop, stopped) = watch::channel(false);
        let thread = std::thread::Builder::new()
            .name("artgod-native-authority".to_owned())
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .expect("native HTTPS runtime");
                runtime.block_on(async move {
                    let public =
                        tokio::net::TcpListener::from_std(public).expect("public listener");
                    let private =
                        tokio::net::TcpListener::from_std(private).expect("private listener");
                    let public_router = Router::new()
                        .fallback(public_request)
                        .with_state(state.clone());
                    let private_router = Router::new().fallback(private_request).with_state(state);
                    tokio::join!(
                        server::serve(
                            public,
                            public_tls,
                            public_router,
                            peers.clone(),
                            false,
                            stopped.clone()
                        ),
                        server::serve(private, private_tls, private_router, peers, true, stopped)
                    );
                });
            })
            .map_err(|_| "Failed to start native HTTPS runtime")?;
        Ok(Self {
            stop,
            thread: Some(thread),
        })
    }
}
impl Drop for GatewayLoop {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn error(status: StatusCode, code: &str) -> Response {
    (status, axum::Json(json!({"error": code}))).into_response()
}

/// Only local refusals before proxy dispatch can attest that this attempt had no effect.
fn before_dispatch(mut response: Response) -> Response {
    response.headers_mut().insert(
        text("/headers/operationOutcome"),
        HeaderValue::from_static(text("/operationOutcomes/rejected")),
    );
    response
}
fn json_response(value: Value) -> Response {
    axum::Json(value).into_response()
}
fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let mut found = None;
    for header in headers.get_all(axum::http::header::COOKIE) {
        for pair in header.to_str().ok()?.split(';') {
            // Ignore unrelated flags and empty segments. A valueless target
            // cookie is still an invalid credential, including alongside a valid one.
            let mut fields = pair.trim().splitn(2, '=');
            if fields.next()?.trim() == name {
                let value = fields.next()?;
                // Ambiguous cookies must not select an attacker-controlled twin.
                if found.is_some()
                    || value.len() != 64
                    || !value.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return None;
                }
                found = Some(value.to_owned());
            }
        }
    }
    found
}
fn set_cookie(response: &mut Response, name: &str, value: &str, max_age: u64) {
    let cookie =
        format!("{name}={value}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age}");
    response.headers_mut().append(
        axum::http::header::SET_COOKIE,
        HeaderValue::from_str(&cookie).expect("generated cookie"),
    );
}
fn session_status(state: &GatewayState, token: &str) -> Result<Value, StatusCode> {
    let authority = state
        .authority
        .lock()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(session_body(state, &authority, authority.session(token)))
}
fn session_body(
    state: &GatewayState,
    authority: &Authority,
    session: Option<SessionView>,
) -> Value {
    json!({"authenticated":session.is_some(),"origin":state.origin,
        "installationId":authority.installation_id(),"epoch":authority.epoch(),"session":session})
}

/// Host/Origin/Fetch Metadata defend browser confused-deputy paths. Authentication
/// is still required: local clients can forge all three HTTP fields.
fn browser_boundary(request: &Request, origin: &str) -> bool {
    let expected_host = origin.strip_prefix("https://").unwrap_or("");
    if request
        .headers()
        .get(axum::http::header::HOST)
        .and_then(|value| value.to_str().ok())
        != Some(expected_host)
    {
        return false;
    }
    let supplied_origin = request
        .headers()
        .get(axum::http::header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    if supplied_origin.is_some_and(|value| value != origin) {
        return false;
    }
    if !matches!(*request.method(), Method::GET | Method::HEAD) && supplied_origin != Some(origin) {
        return false;
    }
    !request
        .headers()
        .get("sec-fetch-site")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|site| !matches!(site, "same-origin" | "none"))
}
async fn json_body(request: Request) -> Result<Value, Response> {
    if request
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_none_or(|value| value.split(';').next() != Some("application/json"))
    {
        return Err(error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "JSON_REQUIRED"));
    }
    let bytes = bounded_body(request.into_body()).await?;
    serde_json::from_slice(&bytes).map_err(|_| error(StatusCode::BAD_REQUEST, "INVALID_JSON"))
}

async fn bounded_body(body: Body) -> Result<axum::body::Bytes, Response> {
    tokio::time::timeout(
        Duration::from_secs(number("/limits/bodyTimeoutSeconds")),
        to_bytes(body, number("/limits/requestBodyBytes") as usize),
    )
    .await
    .map_err(|_| error(StatusCode::REQUEST_TIMEOUT, "BODY_TIMEOUT"))?
    .map_err(|_| error(StatusCode::PAYLOAD_TOO_LARGE, "BODY_TOO_LARGE"))
}

async fn public_request(State(state): State<GatewayState>, request: Request) -> Response {
    if !browser_boundary(&request, &state.origin) {
        return before_dispatch(error(StatusCode::FORBIDDEN, "ORIGIN_REJECTED"));
    }
    let path = request.uri().path().to_owned();
    let method = request.method().clone();
    let token = cookie(request.headers(), text("/cookies/session")).unwrap_or_default();
    let mut response = if path == text("/routes/session") && method == Method::GET {
        match session_status(&state, &token) {
            Ok(status) => json_response(status),
            Err(status) => error(status, "AUTHORITY_UNAVAILABLE"),
        }
    } else if path == text("/routes/pairing") && method == Method::POST {
        let previous = cookie(request.headers(), text("/cookies/pairing"));
        if let Err(response) = json_body(request).await {
            return response;
        }
        let mut authority = match state.authority.lock() {
            Ok(value) => value,
            Err(_) => return error(StatusCode::SERVICE_UNAVAILABLE, "AUTHORITY_UNAVAILABLE"),
        };
        match authority.pair(previous.as_deref()) {
            Ok((proof, challenge, expires_at)) => {
                let mut response = json_response(
                    json!({"challenge":challenge,"expiresAt":expires_at,
                    "origin":state.origin,"installationId":authority.installation_id(),"epoch":authority.epoch()}),
                );
                set_cookie(
                    &mut response,
                    text("/cookies/pairing"),
                    &proof,
                    number("/lifetimes/pairingSeconds"),
                );
                response
            }
            Err(_) => error(StatusCode::TOO_MANY_REQUESTS, "PAIRING_UNAVAILABLE"),
        }
    } else if path == text("/routes/redeem") && method == Method::POST {
        let proof = cookie(request.headers(), text("/cookies/pairing")).unwrap_or_default();
        let body = match json_body(request).await {
            Ok(body) => body,
            Err(response) => return response,
        };
        let Some(challenge) = body.get("challenge").and_then(Value::as_str) else {
            return error(StatusCode::BAD_REQUEST, "CHALLENGE_REQUIRED");
        };
        let mut authority = match state.authority.lock() {
            Ok(value) => value,
            Err(_) => return error(StatusCode::SERVICE_UNAVAILABLE, "AUTHORITY_UNAVAILABLE"),
        };
        match authority.redeem(challenge, &proof, &token) {
            Ok(None) => StatusCode::NO_CONTENT.into_response(),
            Ok(Some((session_token, session))) => {
                let mut response = json_response(session_body(&state, &authority, Some(session)));
                set_cookie(
                    &mut response,
                    text("/cookies/session"),
                    &session_token,
                    authority.absolute_lifetime_seconds(),
                );
                set_cookie(&mut response, text("/cookies/pairing"), "", 0);
                response
            }
            Err(_) => error(StatusCode::UNAUTHORIZED, "ADMISSION_REJECTED"),
        }
    } else if path == text("/routes/logout") && method == Method::POST {
        if let Err(response) = json_body(request).await {
            return response;
        }
        if let Ok(mut authority) = state.authority.lock() {
            authority.logout(&token);
        }
        let mut response = match session_status(&state, "") {
            Ok(status) => json_response(status),
            Err(status) => return error(status, "AUTHORITY_UNAVAILABLE"),
        };
        set_cookie(&mut response, text("/cookies/session"), "", 0);
        response
    } else if path == text("/routes/activity") && method == Method::POST {
        if let Err(response) = json_body(request).await {
            return response;
        }
        if !state
            .authority
            .lock()
            .is_ok_and(|mut authority| authority.activity(&token).is_ok())
        {
            return error(StatusCode::UNAUTHORIZED, "SESSION_REQUIRED");
        }
        match session_status(&state, &token) {
            Ok(status) => json_response(status),
            Err(status) => error(status, "AUTHORITY_UNAVAILABLE"),
        }
    } else {
        proxy(&state, request, token).await
    };
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    response
        .headers_mut()
        .insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    response.headers_mut().insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    response
}

async fn proxy(state: &GatewayState, request: Request, token: String) -> Response {
    let path = request.uri().path();
    if path.starts_with("/auth/")
        || matches!(
            *request.method(),
            Method::CONNECT | Method::TRACE | Method::OPTIONS
        )
    {
        return error(StatusCode::NOT_FOUND, "ROUTE_UNAVAILABLE");
    }
    let authenticated = state
        .authority
        .lock()
        .is_ok_and(|authority| authority.session(&token).is_some());
    let document = request.method() == Method::GET
        && request
            .headers()
            .get("sec-fetch-dest")
            .and_then(|value| value.to_str().ok())
            == Some("document");
    if document && !authenticated && path != text("/browser/connectPath") {
        return (
            StatusCode::SEE_OTHER,
            [(axum::http::header::LOCATION, text("/browser/connectPath"))],
        )
            .into_response();
    }
    let target = format!(
        "{}{}",
        state.backend_origin,
        request
            .uri()
            .path_and_query()
            .map(|value| value.as_str())
            .unwrap_or("/")
    );
    let (parts, body) = request.into_parts();
    let bytes = match bounded_body(body).await {
        Ok(bytes) => bytes,
        Err(response) => return before_dispatch(response),
    };
    let mut outbound = state
        .backend
        .request(parts.method, target)
        .body(bytes)
        .header(
            axum::http::header::HOST,
            state.origin.strip_prefix("https://").expect("HTTPS origin"),
        );
    let forwarded_cookies = parts
        .headers
        .get_all(axum::http::header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter(|pair| {
            pair.trim().split_once('=').is_some_and(|(name, _)| {
                name.trim() != text("/cookies/session") && name.trim() != text("/cookies/pairing")
            })
        })
        .map(str::trim)
        .collect::<Vec<_>>()
        .join("; ");
    if !forwarded_cookies.is_empty() {
        outbound = outbound.header(axum::http::header::COOKIE, forwarded_cookies);
    }
    for (name, value) in &parts.headers {
        if forwarded_request_header(name.as_str()) {
            outbound = outbound.header(name, value);
        }
    }
    if authenticated {
        outbound = outbound.header(text("/headers/session"), &token);
    }
    let upstream = match tokio::time::timeout(
        Duration::from_secs(number("/limits/upstreamHeaderTimeoutSeconds")),
        outbound.send(),
    )
    .await
    {
        Ok(Ok(response)) => response,
        _ => return error(StatusCode::SERVICE_UNAVAILABLE, "RUNTIME_UNAVAILABLE"),
    };
    let mut builder = axum::http::Response::builder().status(upstream.status());
    for (name, value) in upstream.headers() {
        let native_cookie = name == axum::http::header::SET_COOKIE
            && value
                .to_str()
                .ok()
                .and_then(|value| value.split_once('='))
                .is_some_and(|(name, _)| {
                    name == text("/cookies/session") || name == text("/cookies/pairing")
                });
        if !hop_header(name.as_str()) && !native_cookie {
            builder = builder.header(name, value);
        }
    }
    let authority = state.authority.clone();
    // Recheck idle streams as well as deliveries. Already-buffered bytes may
    // arrive after revocation acknowledgement; transport retraction is impossible.
    let stream = futures_util::stream::unfold(
        (
            Box::pin(upstream.bytes_stream()),
            tokio::time::Instant::now(),
            authority,
            token,
        ),
        move |(mut upstream, mut last_data, authority, token)| async move {
            loop {
                if authenticated
                    && !authority
                        .lock()
                        .is_ok_and(|value| value.session(&token).is_some())
                {
                    return None;
                }
                if last_data.elapsed() >= Duration::from_secs(number("/limits/streamIdleSeconds")) {
                    return None;
                }
                tokio::select! {
                    item = upstream.next() => {
                        let item = item?;
                        last_data = tokio::time::Instant::now();
                        if authenticated && !authority.lock().is_ok_and(|value| value.session(&token).is_some()) { return None; }
                        return Some((item, (upstream, last_data, authority, token)));
                    }
                    _ = tokio::time::sleep(Duration::from_millis(number("/limits/sessionRecheckMillis"))) => {}
                }
            }
        },
    );
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| error(StatusCode::BAD_GATEWAY, "INVALID_RUNTIME_RESPONSE"))
}
fn forwarded_request_header(name: &str) -> bool {
    !hop_header(name)
        && !matches!(name, "host" | "cookie" | "authorization")
        && (!name.starts_with("x-artgod-")
            || name == text("/headers/operationId")
            || name == text("/headers/operationRecovery")
            || name == text("/headers/csrf"))
}
fn hop_header(name: &str) -> bool {
    matches!(
        name,
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}

async fn private_request(
    State(state): State<GatewayState>,
    Extension(peer): Extension<PeerRole>,
    request: Request,
) -> Response {
    if peer.0 != text("/roles/backend") {
        return error(StatusCode::FORBIDDEN, "SERVICE_ROLE_DENIED");
    }
    let validate = request.uri().path() == text("/routes/authorityValidate");
    if (!validate && request.uri().path() != text("/routes/authorityAccept"))
        || request.method() != Method::POST
    {
        return error(StatusCode::NOT_FOUND, "ROUTE_UNAVAILABLE");
    }
    let body = match json_body(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    if validate {
        let input: ValidateScope = match serde_json::from_value(body) {
            Ok(value) => value,
            Err(_) => return error(StatusCode::BAD_REQUEST, "INVALID_VALIDATION"),
        };
        return match state.authority.lock() {
            Ok(authority) => match authority.validate_scope(input) {
                Ok(validation) => axum::Json(validation).into_response(),
                Err(code) => error(
                    if code == "SCOPE_DENIED" {
                        StatusCode::FORBIDDEN
                    } else {
                        StatusCode::UNAUTHORIZED
                    },
                    &code,
                ),
            },
            Err(_) => error(StatusCode::SERVICE_UNAVAILABLE, "AUTHORITY_UNAVAILABLE"),
        };
    }
    let operation: AcceptOperation = match serde_json::from_value(body) {
        Ok(value) => value,
        Err(_) => return error(StatusCode::BAD_REQUEST, "INVALID_OPERATION"),
    };
    match state.authority.lock() {
        Ok(authority) => match authority.accept(operation) {
            Ok(receipt) => axum::Json(receipt).into_response(),
            Err(code) => error(
                if code == "SCOPE_DENIED" {
                    StatusCode::FORBIDDEN
                } else {
                    StatusCode::UNAUTHORIZED
                },
                &code,
            ),
        },
        Err(_) => error(StatusCode::SERVICE_UNAVAILABLE, "AUTHORITY_UNAVAILABLE"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookie_skips_empty_and_valueless_siblings_but_never_accepts_ambiguous_credentials() {
        let token = "ab".repeat(32);
        for name in [text("/cookies/pairing"), text("/cookies/session")] {
            let mut headers = HeaderMap::new();
            headers.append(
                axum::http::header::COOKIE,
                format!("flag; ; {name}={token}; other;").parse().unwrap(),
            );
            assert_eq!(cookie(&headers, name).as_deref(), Some(token.as_str()));
            headers.append(
                axum::http::header::COOKIE,
                format!("{name}={token}").parse().unwrap(),
            );
            assert!(cookie(&headers, name).is_none());
            for value in [
                format!("{name}; {name}={token}"),
                format!("{name}={token}; {name}"),
                format!("{name}={token}; flag; {name}={token}"),
                format!("{name}=bogus; {name}={token}"),
            ] {
                headers.insert(axum::http::header::COOKIE, value.parse().unwrap());
                assert!(cookie(&headers, name).is_none());
            }
        }
    }

    #[test]
    fn proxy_preserves_csrf_and_idempotency_without_forwarding_authority_credentials() {
        assert!(forwarded_request_header(text("/headers/csrf")));
        assert!(forwarded_request_header(text("/headers/operationId")));
        assert!(forwarded_request_header(text("/headers/operationRecovery")));
        assert!(!forwarded_request_header(text("/headers/operationOutcome")));
        assert!(forwarded_request_header("origin"));
        assert!(!forwarded_request_header(text("/headers/session")));
        assert!(!forwarded_request_header("x-artgod-principal"));
        assert!(!forwarded_request_header("authorization"));
    }
}
