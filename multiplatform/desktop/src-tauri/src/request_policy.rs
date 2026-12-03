#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SessionPolicy {
    Public,
    OptionalSession,
    EstablishSession,
    BootstrapSession,
    BoundSession,
    RefreshSession,
    EndSession,
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && value.parse::<i64>().is_ok_and(|id| id > 0)
}

fn valid_check_in_uuid(value: &str) -> bool {
    value.len() == 36 && value.bytes().enumerate().all(|(index, byte)| {
        if matches!(index, 8 | 13 | 18 | 23) {
            byte == b'-'
        } else {
            byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
        }
    })
}

fn valid_query(query: &str) -> bool {
    if query.is_empty() {
        return false;
    }
    let bytes = query.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len()
                || !bytes[index + 1].is_ascii_hexdigit()
                || !bytes[index + 2].is_ascii_hexdigit()
            {
                return false;
            }
            index += 3;
        } else {
            index += 1;
        }
    }
    true
}

/// Default-deny native route policy. The transport must enforce the
/// returned session policy independently of JavaScript input.
pub(crate) fn authorize_target(method: &str, target: &str) -> Result<SessionPolicy, &'static str> {
    use SessionPolicy::*;

    if target.len() > 4096
        || !target.starts_with("/api/")
        || target.bytes().any(|b| b <= 0x20 || b >= 0x7f || matches!(b, b'\\' | b'#'))
    {
        return Err("Invalid API destination");
    }

    let (path, query) = match target.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (target, None),
    };
    if path.contains('%') || path.contains(';') || path.split('/').any(|part| matches!(part, "." | "..")) {
        return Err("Invalid API path");
    }
    let parts: Vec<&str> = path.split('/').collect();
    let (policy, allows_query) = match (method, parts.as_slice()) {
        ("GET", ["", "api", "capabilities"]) => (Public, false),
        ("POST", ["", "api", "auth", "login" | "register"]) => (EstablishSession, false),
        ("POST", ["", "api", "auth", "password-reset", "request" | "confirm"]) => (Public, false),
        ("GET", ["", "api", "users", "me"]) => (BootstrapSession, false),
        ("GET", ["", "api", "users", "session"]) => (BoundSession, false),
        ("POST", ["", "api", "users", "me", "delete" | "export"]) => (BoundSession, false),
        ("POST", ["", "api", "auth", "refresh"]) => (RefreshSession, false),
        ("POST", ["", "api", "auth", "logout"]) => (EndSession, false),
        ("POST", ["", "api", "auth", "logout-all" | "change-password" | "reauthenticate"]) => (BoundSession, false),
        ("GET", ["", "api", "auth", "email-verification" | "email-change", "status"]) => (BoundSession, false),
        ("POST", ["", "api", "auth", "email-verification" | "email-change", "request" | "confirm"]) => (BoundSession, false),
        ("GET", ["", "api", "admin", "skateparks", "pending" | "corrections"]) => (BoundSession, true),
        ("POST", ["", "api", "admin", "skateparks", "corrections", id, "resolve"]) if valid_id(id) => (BoundSession, false),
        ("DELETE", ["", "api", "admin", "skateparks", id, "pending"]) if valid_id(id) => (BoundSession, false),
        ("PATCH", ["", "api", "admin", "skateparks", id, "status"]) if valid_id(id) => (BoundSession, false),
        ("GET", ["", "api", "friends", "" | "blocks"]) => (BoundSession, true),
        ("PUT", ["", "api", "friends", "accept" | "blocks", id]) if valid_id(id) => (BoundSession, false),
        ("DELETE", ["", "api", "friends", "blocks" | "friendship" | "request", id]) if valid_id(id) => (BoundSession, false),
        ("POST", ["", "api", "friends", "request"]) => (BoundSession, false),
        ("POST", ["", "api", "friends", "reports", id]) if valid_id(id) => (BoundSession, false),
        ("DELETE", ["", "api", "friends", "request", id, "cancel"]) if valid_id(id) => (BoundSession, false),
        ("GET", ["", "api", "guardians"]) => (BoundSession, true),
        ("POST", ["", "api", "guardians", "check-in" | "claim" | "confirm" | "invite"]) => (BoundSession, false),
        ("DELETE", ["", "api", "guardians", id]) if valid_id(id) => (BoundSession, false),
        ("POST" | "DELETE", ["", "api", "location", "share", id]) if valid_id(id) => (BoundSession, false),
        ("GET", ["", "api", "location", "share", id, "revision"]) if valid_id(id) => (BoundSession, false),
        ("GET", ["", "api", "location", "viewers"]) => (BoundSession, true),
        ("GET" | "PUT" | "DELETE", ["", "api", "meetups", id]) if valid_id(id) => (BoundSession, false),
        ("GET", ["", "api", "meetups", id, "revision"]) if valid_id(id) => (BoundSession, false),
        ("POST", ["", "api", "meetups", id, "route"]) if valid_id(id) && matches!(query, Some("pin=own" | "pin=friend")) => (BoundSession, true),
        ("GET", ["", "api", "rides"]) => (BoundSession, true),
        ("POST", ["", "api", "rides"]) => (BoundSession, false),
        ("GET" | "PATCH" | "DELETE", ["", "api", "rides", id]) if valid_id(id) => (BoundSession, false),
        ("GET", ["", "api", "skateparks", ""]) => (Public, true),
        ("GET", ["", "api", "skateparks", "countries"]) => (Public, false),
        ("GET", ["", "api", "skateparks", "search" | "clusters"]) => (Public, true),
        ("GET", ["", "api", "skateparks", id]) if valid_id(id) => (Public, false),
        ("POST", ["", "api", "skateparks", ""]) => (BoundSession, false),
        ("POST", ["", "api", "skateparks", id, "checkin" | "route" | "corrections"]) if valid_id(id) => (BoundSession, false),
        ("GET", ["", "api", "skateparks", id, "checkins"]) if valid_id(id) => (BoundSession, true),
        ("DELETE", ["", "api", "skateparks", "checkins", identity]) if valid_check_in_uuid(identity) => (BoundSession, false),
        ("PUT", ["", "api", "users", "me"]) => (BoundSession, false),
        ("GET", ["", "api", "users", "me", "favorite-parks" | "logbook" | "park-activity"]) => (BoundSession, true),
        ("PUT" | "DELETE", ["", "api", "users", "me", "favorite-parks", id]) if valid_id(id) => (BoundSession, false),
        _ => return Err("API operation is not permitted"),
    };

    if let Some(query) = query {
        if !allows_query || !valid_query(query) {
            return Err("Invalid API query");
        }
    }
    Ok(policy)
}
