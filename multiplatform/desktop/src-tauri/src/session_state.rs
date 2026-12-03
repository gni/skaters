use reqwest::header::{HeaderMap, HeaderValue, COOKIE};

use crate::request_policy::{authorize_target, SessionPolicy};
use crate::session_cookies::{read_cookie_update, CookieNames, CookieUpdate, SessionCookies};

const SESSION_HEADER: &str = "x-skater-session";

pub(crate) struct SessionState {
    names: CookieNames,
    cookies: Option<SessionCookies>,
    binding: Option<String>,
}

fn valid_binding(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

pub(crate) fn invalidates_session(target: &str) -> bool {
    matches!(target, "/api/auth/logout" | "/api/auth/logout-all" | "/api/auth/change-password" | "/api/users/me/delete")
}

impl SessionState {
    pub(crate) fn new(names: CookieNames) -> Self {
        Self { names, cookies: None, binding: None }
    }

    pub(crate) fn restore(names: CookieNames, record: &str, now: i64) -> Result<Self, &'static str> {
        let cookies = SessionCookies::from_refresh_record(record, now)?;
        Ok(Self { names, cookies: Some(cookies), binding: None })
    }

    pub(crate) fn refresh_record(&self, now: i64) -> Option<String> {
        self.cookies.as_ref().and_then(|cookies| cookies.refresh_record(now))
    }

    /// Called only by the serialized worker when attaching a new document.
    pub(crate) fn reset_binding_for_bootstrap(&mut self) {
        self.binding = None;
    }

    pub(crate) fn clear(&mut self) {
        self.cookies = None;
        self.binding = None;
    }

    pub(crate) fn validate_request_binding(&self, method: &str, target: &str, supplied_binding: Option<&str>) -> Result<(), &'static str> {
        use SessionPolicy::*;
        match authorize_target(method, target)? {
            Public | OptionalSession | EstablishSession => Ok(()),
            BoundSession if self.binding.is_none() => Err("Session is not established"),
            _ if supplied_binding != self.binding.as_deref() => Err("Session changed; reload before continuing"),
            _ => Ok(()),
        }
    }

    /// Internal location handshake only; callable by the serialized session worker.
    pub(crate) fn location_access_cookie(&self, expected_binding: &str, now: i64) -> Result<HeaderValue, &'static str> {
        if !valid_binding(expected_binding) || self.binding.as_deref() != Some(expected_binding) {
            return Err("Location session changed");
        }
        let cookies = self.cookies.as_ref().ok_or("Location access unavailable")?;
        let mut header = cookies.request_header(&self.names, now, false)?
            .ok_or("Location access unavailable")?;
        header.set_sensitive(true);
        Ok(header)
    }

    /// The caller must exclusively own this state throughout preparation,
    /// the HTTP exchange and response processing.
    pub(crate) fn prepare_request(
        &mut self,
        method: &str,
        target: &str,
        supplied_binding: Option<&str>,
        now: i64,
    ) -> Result<HeaderMap, &'static str> {
        use SessionPolicy::*;
        let policy = authorize_target(method, target)?;
        let mut headers = HeaderMap::new();

        if policy == EstablishSession {
            // Never restore a previous account after a failed sign-in attempt.
            self.clear();
            return Ok(headers);
        }
        if matches!(policy, Public | OptionalSession) {
            return Ok(headers);
        }

        self.validate_request_binding(method, target, supplied_binding)?;

        if let Some(binding) = self.binding.as_deref() {
            let mut value = HeaderValue::from_str(binding).map_err(|_| "Invalid session binding")?;
            value.set_sensitive(true);
            headers.insert(SESSION_HEADER, value);
        }

        if let Some(cookies) = self.cookies.as_ref() {
            let include_refresh = matches!(policy, RefreshSession | EndSession);
            if let Some(value) = cookies.request_header(&self.names, now, include_refresh)? {
                headers.insert(COOKIE, value);
            }
        }
        Ok(headers)
    }

    /// Process private response headers before exposing a filtered response.
    pub(crate) fn finish_request(
        &mut self,
        method: &str,
        target: &str,
        status: u16,
        headers: &HeaderMap,
        now: i64,
    ) -> Result<(), &'static str> {
        let result = self.apply_response(method, target, status, headers, now);
        if result.is_err() {
            self.clear();
        }
        result
    }

    fn apply_response(
        &mut self,
        method: &str,
        target: &str,
        status: u16,
        headers: &HeaderMap,
        now: i64,
    ) -> Result<(), &'static str> {
        use SessionPolicy::*;
        let policy = authorize_target(method, target)?;
        let success = (200..300).contains(&status);
        let update = read_cookie_update(headers, &self.names, now)?;

        match (policy, success, update) {
            (EstablishSession, true, CookieUpdate::Replace(cookies)) => {
                self.cookies = Some(cookies);
                self.binding = None;
            }
            (RefreshSession, true, CookieUpdate::Replace(cookies)) => {
                let previous = self.cookies.as_ref().ok_or("No session to refresh")?;
                if !previous.same_session_as(&cookies) {
                    return Err("Refresh returned a different session");
                }
                self.cookies = Some(cookies);
            }
            (BoundSession | EndSession, true, CookieUpdate::Clear) if invalidates_session(target) => {
                self.clear();
            }
            (RefreshSession, false, CookieUpdate::Clear) if status == 401 => {
                self.clear();
            }
            (EstablishSession | RefreshSession, true, _) => {
                return Err("Missing replacement credentials");
            }
            (BoundSession | EndSession, true, _) if invalidates_session(target) => {
                return Err("Missing session invalidation");
            }
            (_, _, CookieUpdate::Unchanged) => {
                if policy == RefreshSession && status == 401 {
                    self.clear();
                }
            }
            _ => return Err("Unexpected authentication cookie update"),
        }

        if policy == BootstrapSession && success {
            if self.cookies.is_none() {
                return Err("Profile returned without native credentials");
            }
            let mut values = headers.get_all(SESSION_HEADER).iter();
            let binding = values.next().and_then(|value| value.to_str().ok()).ok_or("Missing session binding")?;
            if values.next().is_some() || !valid_binding(binding) {
                return Err("Invalid session binding");
            }
            if self.binding.as_deref().is_some_and(|previous| previous != binding) {
                return Err("Session binding changed unexpectedly");
            }
            self.binding = Some(binding.to_owned());
        }
        Ok(())
    }

    /// An interrupted refresh may already have consumed its previous token.
    /// Discard ambiguous local credentials rather than automatically replaying it.
    pub(crate) fn transport_failed(&mut self, method: &str, target: &str) {
        if let Ok(policy) = authorize_target(method, target) {
            if matches!(policy, SessionPolicy::EstablishSession | SessionPolicy::RefreshSession)
                || invalidates_session(target)
            {
                self.clear();
            }
        }
    }
}
