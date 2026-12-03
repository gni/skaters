use std::sync::Arc;

use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;
use crate::location_socket::LocationSocketManager;

use crate::credential_store::{CredentialStore, CredentialStoreError};
use crate::http_client::{unix_now, ApiResponse, NativeHttpClient};
use crate::request_policy::{authorize_target, SessionPolicy};
use crate::session_cookies::CookieNames;
use crate::session_state::{invalidates_session, SessionState};

const QUEUE_CAPACITY: usize = 16;
const MAX_REQUEST_BYTES: usize = 512 * 1024;

type RequestResult = Result<ApiResponse, &'static str>;

// May contain passwords or other sensitive application data. No Debug derive.
pub(crate) struct SessionRequest {
    pub(crate) method: String,
    pub(crate) path: String,
    pub(crate) binding: Option<String>,
    pub(crate) share_revision: Option<String>,
    pub(crate) body: Option<String>,
}

enum WorkItem {
    Attach {
        reply: oneshot::Sender<Result<u32, &'static str>>,
    },
    OpenLocation {
        generation: u32,
        ticket: Uuid,
        binding: String,
        reply: oneshot::Sender<Result<(), &'static str>>,
    },
    Request {
        generation: u32,
        request: SessionRequest,
        reply: oneshot::Sender<RequestResult>,
    },
}

#[derive(Clone)]
pub(crate) struct SessionCoordinator {
    sender: mpsc::Sender<WorkItem>,
    location: LocationSocketManager,
}

struct Worker {
    client: NativeHttpClient,
    session: SessionState,
    store: Arc<dyn CredentialStore>,
    blocked: bool,
    generation: u32,
    location: LocationSocketManager,
}

// Cancel the reservation if its IPC caller disappears before acknowledgment.
struct LocationReservation<'a> {
    manager: &'a LocationSocketManager,
    ticket: Uuid,
    committed: bool,
}

impl Drop for LocationReservation<'_> {
    fn drop(&mut self) {
        if !self.committed { self.manager.close_ticket(self.ticket); }
    }
}

async fn storage_call<T: Send + 'static>(
    store: &Arc<dyn CredentialStore>,
    operation: impl FnOnce(&dyn CredentialStore) -> Result<T, CredentialStoreError> + Send + 'static,
) -> Result<T, &'static str> {
    let store = Arc::clone(store);
    tokio::task::spawn_blocking(move || operation(store.as_ref()))
        .await
        .map_err(|_| "Secure storage worker failed")?
        .map_err(CredentialStoreError::user_message)
}

impl SessionCoordinator {
    /// Call once, within the native runtime, after acquiring exclusive
    /// application-instance ownership for this credential-store scope.
    pub(crate) async fn start(
        client: NativeHttpClient,
        cookie_name: &str,
        store: Arc<dyn CredentialStore>,
    ) -> Result<Self, &'static str> {
        let names = CookieNames::new(cookie_name)?;
        let now = unix_now()?;
        let stored = storage_call(&store, |store| store.load()).await?;
        let session = match stored {
            Some(record) => match SessionState::restore(names, &record, now) {
                Ok(session) => session,
                Err(_) => {
                    storage_call(&store, |store| store.clear()).await?;
                    SessionState::new(CookieNames::new(cookie_name)?)
                }
            },
            None => SessionState::new(names),
        };
        let (sender, receiver) = mpsc::channel(QUEUE_CAPACITY);
        let location = LocationSocketManager::new(client.location_origin())?;
        let worker = Worker { client, session, store, blocked: false, generation: 0, location: location.clone() };
        tokio::spawn(worker.run(receiver));
        Ok(Self { sender, location })
    }

    /// Serialize a new document attachment with all credential operations.
    pub(crate) async fn attach(&self) -> Result<u32, &'static str> {
        let (reply, result) = oneshot::channel();
        self.sender.try_send(WorkItem::Attach { reply })
            .map_err(|_| "Native session service is busy or unavailable")?;
        result.await.map_err(|_| "Native session service stopped")?
    }

    pub(crate) fn location_manager(&self) -> &LocationSocketManager {
        &self.location
    }

    pub(crate) async fn open_location(&self, generation: u32, id: Uuid, binding: String) -> Result<(), &'static str> {
        let ticket = self.location.reserve(generation, id)?;
        let mut reservation = LocationReservation { manager: &self.location, ticket, committed: false };
        let (reply, result) = oneshot::channel();
        self.sender.try_send(WorkItem::OpenLocation { generation, ticket, binding, reply })
            .map_err(|_| "Native session service is busy or unavailable")?;
        result.await.map_err(|_| "Native session service stopped")??;
        reservation.committed = true;
        Ok(())
    }

    pub(crate) async fn send(&self, generation: u32, request: SessionRequest) -> RequestResult {
        if generation == 0 {
            return Err("Native application startup required");
        }
        authorize_target(&request.method, &request.path)?;
        if request.body.as_ref().is_some_and(|body| body.len() > MAX_REQUEST_BYTES)
            || request.binding.as_ref().is_some_and(|value| value.len() != 64)
            || request.share_revision.as_ref().is_some_and(|value| value.len() != 32)
        {
            return Err("Invalid native request");
        }
        let (reply, result) = oneshot::channel();
        self.sender.try_send(WorkItem::Request { generation, request, reply })
            .map_err(|_| "Native session service is busy or unavailable")?;
        result.await.map_err(|_| "Native session service stopped")?
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.location.close_all();
    }
}

impl Worker {
    async fn run(mut self, mut receiver: mpsc::Receiver<WorkItem>) {
        while let Some(item) = receiver.recv().await {
            match item {
                WorkItem::Attach { reply } => {
                    if !reply.is_closed() {
                        let result = self.attach();
                        let _ = reply.send(result);
                    }
                }
                WorkItem::OpenLocation { generation, ticket, binding, reply } => {
                    if reply.is_closed() {
                        self.location.close_ticket(ticket);
                        continue;
                    }
                    let result = self.open_location(generation, ticket, binding).await;
                    if result.is_err() { self.location.close_ticket(ticket); }
                    if reply.send(result).is_err() { self.location.close_ticket(ticket); }
                }
                WorkItem::Request { generation, request, reply } => {
                    if reply.is_closed() {
                        continue;
                    }
                    if generation == 0 || generation != self.generation {
                        let _ = reply.send(Err("Application document changed"));
                        continue;
                    }
                    // Finish dispatched credential processing even if the caller disappears.
                    let result = self.process(request).await;
                    if self.blocked || result.as_ref().map_or(true, |response| response.status == 401) {
                        self.location.close_all();
                    }
                    let _ = reply.send(result);
                }
            }
        }
    }

    async fn open_location(&mut self, generation: u32, ticket: Uuid, binding: String) -> Result<(), &'static str> {
        if self.blocked || generation != self.generation || !self.location.is_reserved(generation, ticket) {
            return Err("Location connection cancelled");
        }
        if binding.len() != 64 || !binding.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')) {
            return Err("Invalid location session binding");
        }
        let response = self.process(SessionRequest {
            method: "GET".to_owned(), path: "/api/users/session".to_owned(),
            binding: Some(binding.clone()), share_revision: None, body: None,
        }).await?;
        if response.status != 204 { return Err("Location session verification required"); }
        let cookie = self.session.location_access_cookie(&binding, unix_now()?)?;
        self.location.start(generation, ticket, &binding, cookie)
    }

    fn attach(&mut self) -> Result<u32, &'static str> {
        if self.blocked {
            return Err("Secure session storage requires recovery");
        }
        let next = self.generation.checked_add(1).ok_or("Application restart required")?;
        self.location.attach(next)?;
        self.session.reset_binding_for_bootstrap();
        self.generation = next;
        Ok(next)
    }

    async fn clear_persistent(&mut self) -> Result<(), &'static str> {
        if let Err(error) = storage_call(&self.store, |store| store.clear()).await {
            self.session.clear();
            self.blocked = true;
            return Err(error);
        }
        Ok(())
    }

    async fn persist_current(&mut self) -> Result<(), &'static str> {
        let now = match unix_now() {
            Ok(now) => now,
            Err(error) => {
                self.session.clear();
                self.clear_persistent().await?;
                return Err(error);
            }
        };
        if let Some(record) = self.session.refresh_record(now) {
            if let Err(error) = storage_call(&self.store, move |store| store.replace(&record)).await {
                self.session.clear();
                self.blocked = true;
                // Best-effort cleanup of a partially completed storage write.
                let _ = storage_call(&self.store, |store| store.clear()).await;
                return Err(error);
            }
            Ok(())
        } else {
            self.clear_persistent().await
        }
    }

    async fn process(&mut self, request: SessionRequest) -> RequestResult {
        if self.blocked {
            return Err("Secure session storage requires recovery");
        }
        let policy = authorize_target(&request.method, &request.path)?;
        self.session.validate_request_binding(&request.method, &request.path, request.binding.as_deref())?;
        let changes_credentials = matches!(policy, SessionPolicy::EstablishSession | SessionPolicy::RefreshSession)
            || invalidates_session(&request.path);
        let had_credentials = self.session.refresh_record(unix_now()?).is_some();

        // Prevent recovery from replaying a token that a dispatched request
        // may already have consumed, even if the process terminates suddenly.
        if changes_credentials {
            self.location.close_all();
            self.clear_persistent().await?;
        }

        let result = self.client.send(
            &mut self.session,
            &request.method,
            &request.path,
            request.binding.as_deref(),
            request.share_revision.as_deref(),
            request.body,
        ).await;

        if changes_credentials {
            let ambiguous = match &result {
                Err(_) => true,
                Ok(response) => response.status >= 500
                    || (policy == SessionPolicy::RefreshSession && !(200..300).contains(&response.status)),
            };
            if ambiguous {
                self.session.clear();
            }
            self.persist_current().await?;
        } else if had_credentials {
            // A malformed authentication response may have invalidated native
            // memory even on an otherwise ordinary application request.
            let now = match unix_now() {
                Ok(now) => now,
                Err(error) => {
                    self.session.clear();
                    self.clear_persistent().await?;
                    return Err(error);
                }
            };
            if self.session.refresh_record(now).is_none() {
                self.clear_persistent().await?;
            }
        }
        result
    }
}
