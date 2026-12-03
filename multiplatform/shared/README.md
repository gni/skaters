# Shared Native Integration

This directory defines integration responsibilities common to Capacitor and Tauri. The canonical TypeScript platform interfaces live in frontend/src/shared/platform.

## Native integration requirements

- Authenticated API transport restricted to approved HTTPS destinations.
- Native credential storage inaccessible through generic JavaScript secret-reading commands.
- Serialized authentication, refresh and account transitions.
- Session-bound WebSocket transport with explicit connection lifecycle.
- Foreground geolocation and independent native ride recording.
- Account-scoped durable recording storage.
- Exclusive recording ownership and concurrency protection.
- Operating-system lifecycle and permission events.
- Validated external navigation through the system browser.

## Trust boundaries

The WebView is not a trusted security principal. Native code must validate bridge inputs and enforce destination, method, permission and account restrictions. The backend remains authoritative for authorization. Never expose unrestricted networking, shell execution, filesystem access or arbitrary credential access.

## Integration status

Browser adapters are implemented incrementally in the canonical frontend. Native implementations are pending. Unsupported capabilities must fail safely and must not silently fall back to browser-only behavior in native releases.

Native packages must not receive production frontend assets until secure transport, destination configuration and navigation restrictions are implemented and reviewed.
