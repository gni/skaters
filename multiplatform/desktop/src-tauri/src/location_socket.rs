use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

use futures_util::{SinkExt, StreamExt};
use reqwest::Url;
use serde::Serialize;
use tokio::{task::AbortHandle, time};
use tokio_tungstenite::{connect_async_with_config, tungstenite::{
    client::IntoClientRequest,
    http::{header, HeaderValue},
    protocol::{Message, WebSocketConfig},
}};
use uuid::Uuid;

const PROTOCOL: &str = "skaters.location.v1";
const MAX_MESSAGE_BYTES: usize = 1024;
const MAX_PENDING: usize = 32;
const OPEN_AGE: Duration = Duration::from_secs(45);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const POLL_LEASE: Duration = Duration::from_secs(15);

#[derive(Serialize)]
pub(crate) struct LocationSnapshot {
    state: &'static str,
    messages: Vec<String>,
}

struct Connection {
    id: Uuid,
    ticket: Uuid,
    reserved_at: Instant,
    last_poll: Instant,
    opened: bool,
    messages: VecDeque<String>,
    task: Option<AbortHandle>,
}

impl Drop for Connection {
    fn drop(&mut self) {
        if let Some(task) = self.task.take() { task.abort(); }
    }
}

#[derive(Default)]
struct State {
    generation: u32,
    active: Option<Connection>,
}

/// Shared only between the serialized credential worker and local control commands.
/// Neither credentials nor locations are persisted. No application-data send API exists.
#[derive(Clone)]
pub(crate) struct LocationSocketManager {
    state: Arc<Mutex<State>>,
    destination: Url,
    origin: String,
}

impl LocationSocketManager {
    pub(crate) fn new(origin: &Url) -> Result<Self, &'static str> {
        if origin.scheme() != "https" || origin.host_str().is_none() ||
            !origin.username().is_empty() || origin.password().is_some() ||
            origin.path() != "/" || origin.query().is_some() || origin.fragment().is_some() {
            return Err("Invalid location backend origin");
        }
        let mut destination = origin.join("/location/ws").map_err(|_| "Invalid location destination")?;
        destination.set_scheme("wss").map_err(|_| "Invalid location destination")?;
        Ok(Self {
            state: Arc::new(Mutex::new(State::default())),
            destination,
            origin: origin.origin().ascii_serialization(),
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, State>, &'static str> {
        self.state.lock().map_err(|_| "Location service requires restart")
    }

    fn check_generation(state: &State, generation: u32) -> Result<(), &'static str> {
        if generation == 0 || state.generation != generation { return Err("Application document changed"); }
        Ok(())
    }

    fn expired(connection: &Connection) -> bool {
        if connection.opened { connection.last_poll.elapsed() >= POLL_LEASE }
        else { connection.reserved_at.elapsed() >= OPEN_AGE }
    }

    pub(crate) fn attach(&self, generation: u32) -> Result<(), &'static str> {
        let mut state = self.lock()?;
        state.active = None;
        state.generation = generation;
        Ok(())
    }

    pub(crate) fn close_all(&self) {
        // Cancel even if the mutex has been poisoned. Future work remains unavailable.
        self.state.lock().unwrap_or_else(|error| error.into_inner()).active = None;
    }

    pub(crate) fn reserve(&self, generation: u32, id: Uuid) -> Result<Uuid, &'static str> {
        let mut state = self.lock()?;
        Self::check_generation(&state, generation)?;
        if state.active.as_ref().is_some_and(Self::expired) { state.active = None; }
        if state.active.is_some() { return Err("Location connection already active"); }
        let ticket = Uuid::new_v4();
        let now = Instant::now();
        state.active = Some(Connection { id, ticket, reserved_at: now, last_poll: now,
            opened: false, messages: VecDeque::new(), task: None });
        Ok(ticket)
    }

    pub(crate) fn is_reserved(&self, generation: u32, ticket: Uuid) -> bool {
        self.lock().is_ok_and(|state| state.generation == generation &&
            state.active.as_ref().is_some_and(|connection| connection.ticket == ticket &&
                !Self::expired(connection) && connection.task.is_none()))
    }

    pub(crate) fn close_ticket(&self, ticket: Uuid) {
        if let Ok(mut state) = self.lock() {
            if state.active.as_ref().is_some_and(|connection| connection.ticket == ticket) {
                state.active = None;
            }
        }
    }

    pub(crate) fn close(&self, generation: u32, id: Uuid) -> Result<(), &'static str> {
        let mut state = self.lock()?;
        Self::check_generation(&state, generation)?;
        if state.active.as_ref().is_some_and(|connection| connection.id == id) { state.active = None; }
        Ok(())
    }

    pub(crate) fn poll(&self, generation: u32, id: Uuid) -> Result<LocationSnapshot, &'static str> {
        let mut state = self.lock()?;
        Self::check_generation(&state, generation)?;
        if state.active.as_ref().is_some_and(Self::expired) { state.active = None; }
        let Some(connection) = state.active.as_mut().filter(|connection| connection.id == id) else {
            return Ok(LocationSnapshot { state: "closed", messages: Vec::new() });
        };
        connection.last_poll = Instant::now();
        Ok(LocationSnapshot {
            state: if connection.opened { "open" } else { "connecting" },
            messages: connection.messages.drain(..).collect(),
        })
    }

    /// The credential worker calls this only after a successful bound session probe.
    pub(crate) fn start(&self, generation: u32, ticket: Uuid, binding: &str,
                        cookie: reqwest::header::HeaderValue) -> Result<(), &'static str> {
        if binding.len() != 64 || !binding.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')) {
            return Err("Invalid location session binding");
        }
        let mut request = self.destination.as_str().into_client_request().map_err(|_| "Invalid location destination")?;
        let mut access = HeaderValue::from_bytes(cookie.as_bytes()).map_err(|_| "Invalid location credential")?;
        access.set_sensitive(true);
        let mut protocols = HeaderValue::from_str(&format!("{PROTOCOL}, skaters.session.{binding}"))
            .map_err(|_| "Invalid location session binding")?;
        protocols.set_sensitive(true);
        request.headers_mut().insert(header::COOKIE, access);
        request.headers_mut().insert(header::ORIGIN, HeaderValue::from_str(&self.origin).map_err(|_| "Invalid location origin")?);
        request.headers_mut().insert(header::SEC_WEBSOCKET_PROTOCOL, protocols);
        request.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

        let mut state = self.lock()?;
        Self::check_generation(&state, generation)?;
        let connection = state.active.as_mut().filter(|entry| entry.ticket == ticket &&
            entry.task.is_none() && !Self::expired(entry)).ok_or("Location connection cancelled")?;
        let manager = self.clone();
        let task = tokio::spawn(async move {
            let _ = manager.receive(ticket, request).await;
            manager.close_ticket(ticket);
        });
        connection.task = Some(task.abort_handle());
        Ok(())
    }

    fn mark_open(&self, ticket: Uuid) -> Result<(), &'static str> {
        let mut state = self.lock()?;
        let connection = state.active.as_mut().filter(|entry| entry.ticket == ticket && !Self::expired(entry))
            .ok_or("Location connection cancelled")?;
        connection.opened = true;
        connection.last_poll = Instant::now();
        Ok(())
    }

    fn check_lease(&self, ticket: Uuid) -> Result<(), &'static str> {
        let state = self.lock()?;
        state.active.as_ref().filter(|entry| entry.ticket == ticket && !Self::expired(entry))
            .map(|_| ()).ok_or("Location connection expired")
    }

    fn receive_text(&self, ticket: Uuid, text: String) -> Result<(), &'static str> {
        if text.is_empty() || text.len() > MAX_MESSAGE_BYTES { return Err("Invalid location message"); }
        let mut state = self.lock()?;
        let connection = state.active.as_mut().filter(|entry| entry.ticket == ticket && entry.opened && !Self::expired(entry))
            .ok_or("Location connection cancelled")?;
        if connection.messages.len() >= MAX_PENDING { return Err("Location message queue full"); }
        connection.messages.push_back(text);
        Ok(())
    }

    async fn receive(&self, ticket: Uuid, request: tokio_tungstenite::tungstenite::handshake::client::Request) -> Result<(), &'static str> {
        let config = WebSocketConfig::default().read_buffer_size(4096)
            .write_buffer_size(0).max_write_buffer_size(4096)
            .max_message_size(Some(MAX_MESSAGE_BYTES)).max_frame_size(Some(MAX_MESSAGE_BYTES));
        let (mut socket, response) = time::timeout(HANDSHAKE_TIMEOUT,
            connect_async_with_config(request, Some(config), false)).await
            .map_err(|_| "Location connection timed out")?.map_err(|_| "Location connection failed")?;
        let mut protocols = response.headers().get_all(header::SEC_WEBSOCKET_PROTOCOL).iter();
        if response.status().as_u16() != 101 || protocols.next().and_then(|value| value.to_str().ok()) != Some(PROTOCOL) ||
            protocols.next().is_some() || response.headers().contains_key(header::SET_COOKIE) ||
            response.headers().contains_key(header::SEC_WEBSOCKET_EXTENSIONS) {
            return Err("Invalid location handshake");
        }
        self.mark_open(ticket)?;
        let mut lease = time::interval(Duration::from_secs(1));
        let mut last_activity = Instant::now();
        loop {
            tokio::select! {
                _ = lease.tick() => {
                    self.check_lease(ticket)?;
                    if last_activity.elapsed() >= Duration::from_secs(90) { return Err("Location connection inactive"); }
                }
                incoming = socket.next() => {
                    last_activity = Instant::now();
                    self.check_lease(ticket)?;
                    match incoming {
                        Some(Ok(Message::Text(text))) => self.receive_text(ticket, text.to_string())?,
                        Some(Ok(Message::Ping(_))) => {
                            // Tungstenite queues the protocol-required pong automatically.
                            time::timeout(Duration::from_secs(5), socket.flush()).await
                                .map_err(|_| "Location control timeout")?.map_err(|_| "Location control failed")?;
                        }
                        Some(Ok(Message::Pong(_))) => {},
                        Some(Ok(Message::Close(_))) | None => return Ok(()),
                        _ => return Err("Invalid location message"),
                    }
                }
            }
        }
    }
}
