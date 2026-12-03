use cookie::Cookie;
use reqwest::header::{HeaderMap, HeaderValue, SET_COOKIE};

const MAX_ACCESS_AGE: i64 = 3600;
const MAX_REFRESH_AGE: i64 = 7 * 24 * 3600;

pub(crate) struct CookieNames {
    access: String,
    refresh: String,
}

impl CookieNames {
    pub(crate) fn new(access: &str) -> Result<Self, &'static str> {
        if !access.starts_with("__Host-")
            || access.len() <= 7
            || access.len() > 128
            || !access.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err("Invalid production session cookie name");
        }
        Ok(Self { access: access.to_owned(), refresh: format!("{access}_refresh") })
    }
}

// Deliberately do not derive Debug or Serialize for credential-bearing types.
struct Credential {
    value: String,
    expires_at: i64,
}

pub(crate) struct SessionCookies {
    access: Option<Credential>,
    refresh: Credential,
}

pub(crate) enum CookieUpdate {
    Unchanged,
    Clear,
    Replace(SessionCookies),
}

enum ParsedCookie {
    Delete,
    Credential(Credential),
}

fn valid_access_value(value: &str) -> bool {
    let parts: Vec<&str> = value.split('.').collect();
    value.len() <= 2048
        && parts.len() == 3
        && parts.iter().all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
}

fn valid_refresh_value(value: &str) -> bool {
    let Some((id, secret)) = value.split_once('.') else { return false; };
    [id, secret].iter().all(|part| part.len() == 64 && part.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f')))
}

fn parse_credential(raw: &str, cookie: &Cookie<'_>, refresh: bool, now: i64) -> Result<ParsedCookie, &'static str> {
    if cookie.secure() != Some(true)
        || cookie.http_only() != Some(true)
        || cookie.domain().is_some()
        || cookie.path() != Some("/")
        || raw.split(';').skip(1).any(|attribute| attribute.split('=').next().is_some_and(|name| name.trim().eq_ignore_ascii_case("domain")))
    {
        return Err("Unsafe session cookie attributes");
    }
    let age = cookie.max_age().ok_or("Missing session cookie lifetime")?.whole_seconds();
    if age <= 0 {
        return Ok(ParsedCookie::Delete);
    }
    let maximum = if refresh { MAX_REFRESH_AGE } else { MAX_ACCESS_AGE };
    let valid_value = if refresh { valid_refresh_value(cookie.value()) } else { valid_access_value(cookie.value()) };
    if age > maximum || !valid_value {
        return Err("Invalid session credential");
    }
    let expires_at = now.checked_add(age).ok_or("Invalid session expiration")?;
    Ok(ParsedCookie::Credential(Credential { value: cookie.value().to_owned(), expires_at }))
}

/// Call only for a response received directly from the approved HTTPS origin.
/// Credential changes are returned as a single atomic update.
pub(crate) fn read_cookie_update(headers: &HeaderMap, names: &CookieNames, now: i64) -> Result<CookieUpdate, &'static str> {
    let mut access = None;
    let mut refresh = None;
    for value in headers.get_all(SET_COOKIE).iter() {
        let raw = value.to_str().map_err(|_| "Invalid session cookie encoding")?;
        let cookie = Cookie::parse(raw).map_err(|_| "Invalid session cookie")?;
        let (slot, is_refresh) = if cookie.name() == names.access.as_str() {
            (&mut access, false)
        } else if cookie.name() == names.refresh.as_str() {
            (&mut refresh, true)
        } else {
            continue;
        };
        if slot.is_some() {
            return Err("Duplicate session cookie");
        }
        *slot = Some(parse_credential(raw, &cookie, is_refresh, now)?);
    }
    match (access, refresh) {
        (None, None) => Ok(CookieUpdate::Unchanged),
        (Some(ParsedCookie::Delete), None | Some(ParsedCookie::Delete)) |
        (None, Some(ParsedCookie::Delete)) => Ok(CookieUpdate::Clear),
        (Some(ParsedCookie::Credential(access)), Some(ParsedCookie::Credential(refresh))) => {
            Ok(CookieUpdate::Replace(SessionCookies { access: Some(access), refresh }))
        }
        _ => Err("Incomplete session credential update"),
    }
}

impl SessionCookies {
    /// Sensitive native-only record. Never return it through IPC or log it.
    pub(crate) fn refresh_record(&self, now: i64) -> Option<String> {
        if !self.refresh_is_current(now) {
            return None;
        }
        Some(format!("v1\n{}\n{}", self.refresh.expires_at, self.refresh.value))
    }

    pub(crate) fn from_refresh_record(record: &str, now: i64) -> Result<Self, &'static str> {
        if record.len() > 512 || !record.is_ascii() || now < 0 {
            return Err("Invalid stored session");
        }
        let mut fields = record.split('\n');
        if fields.next() != Some("v1") {
            return Err("Unsupported stored session version");
        }
        let expires_at = fields.next().and_then(|value| value.parse::<i64>().ok()).ok_or("Invalid stored session expiry")?;
        let value = fields.next().ok_or("Missing stored refresh credential")?;
        let maximum = now.checked_add(MAX_REFRESH_AGE).ok_or("Invalid system clock")?;
        if fields.next().is_some() || !valid_refresh_value(value) || expires_at <= now || expires_at > maximum {
            return Err("Invalid or expired stored session");
        }
        Ok(Self {
            access: None,
            refresh: Credential { value: value.to_owned(), expires_at },
        })
    }

    pub(crate) fn same_session_as(&self, other: &Self) -> bool {
        self.refresh.value.split_once('.').map(|(id, _)| id)
            == other.refresh.value.split_once('.').map(|(id, _)| id)
    }

    pub(crate) fn access_is_current(&self, now: i64) -> bool {
        self.access.as_ref().is_some_and(|access| access.expires_at > now) && self.refresh.expires_at > now
    }

    pub(crate) fn refresh_is_current(&self, now: i64) -> bool {
        self.refresh.expires_at > now
    }

    /// Construct a sensitive HTTP header inside the native transport only.
    /// Refresh credentials are attached only to refresh and logout operations.
    pub(crate) fn request_header(&self, names: &CookieNames, now: i64, include_refresh: bool) -> Result<Option<HeaderValue>, &'static str> {
        if !self.refresh_is_current(now) {
            return Ok(None);
        }
        let mut values = Vec::new();
        if let Some(access) = self.access.as_ref().filter(|access| access.expires_at > now) {
            values.push(format!("{}={}", names.access, access.value));
        }
        if include_refresh {
            values.push(format!("{}={}", names.refresh, self.refresh.value));
        }
        if values.is_empty() {
            return Ok(None);
        }
        let mut header = HeaderValue::from_str(&values.join("; ")).map_err(|_| "Invalid session header")?;
        header.set_sensitive(true);
        Ok(Some(header))
    }
}
