# Native public links for self-hosted instances

Public HTTPS park and session links are optional. The native application accepts only an explicitly configured `VITE_PUBLIC_APP_ORIGIN`, such as `https://skaters.example`. Configure this public build-time value for the native frontend before packaging. The origin must be canonical HTTPS without credentials, path, query or fragment. An unset or invalid origin disables incoming links.

Supported destinations are `/?park=123` and `/?session=123,456`. IDs must be positive canonical decimal integers no greater than 2147483647. Sessions contain at most six distinct IDs. Percent-encoded commas are accepted; unknown or duplicate query keys, encoded paths, fragments, redirects and credentials are rejected. No link grants authentication or native privileges.

The Capacitor application reads its launch URL and subscribes to warm `appUrlOpen` delivery. Valid destinations pass through the existing authentication gate. Links arriving while a protected draft, recording workspace or navigation is active are discarded, not queued for a later account. Open the link again after completing the protected work. Repeated deliveries are suppressed briefly.

## Android host application

The checked-in Android manifest is a native bridge library manifest, not the final host application's activity manifest. Configure the generated Capacitor host activity with an HTTPS App Links intent filter for your own host. Do not register an unrestricted wildcard or custom authentication scheme.

```xml
<intent-filter android:autoVerify="true">
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="https" android:host="YOUR_PUBLIC_HOST" android:path="/" />
</intent-filter>
```

Serve `/.well-known/assetlinks.json` from that HTTPS origin with the actual application ID and actual SHA-256 signing-certificate fingerprints. The OS associates the signed application with the host; the TypeScript parser remains the final destination allowlist. Preserve Capacitor's activity intent forwarding.

## iOS host application

Enable Associated Domains in the signed host application's capabilities and include `applinks:YOUR_PUBLIC_HOST`. Serve `/.well-known/apple-app-site-association` on the same origin. Use the actual Apple team identifier and bundle identifier, and restrict the association to the root public page. Preserve Capacitor's Universal Link forwarding in the application delegate.

The native bridge source alone does not establish OS domain ownership. No signing identifiers, certificates or entitlements are invented or committed here. Operators must provision their own associations and test the signed host apps on devices. Normal HTTPS navigation remains available when the application is not installed or the association is unavailable.

## Required release verification

Exercise cold launch, warm launch, repeated delivery, logged-out login continuity, account changes, rejected origins and parameters, and links arriving during recording or unsaved edits. Verify Android domain association and iOS Universal Links with the actual signed host application. Source-level parser fixtures are included; device behavior is not established by those fixtures.
