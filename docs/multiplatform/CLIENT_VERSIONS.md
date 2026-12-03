# Optional native client compatibility policy

Self-hosted operators may set `MIN_CLIENT_VERSION` and `RECOMMENDED_CLIENT_VERSION` on their public API. Both are optional and unset by default. Versions must be canonical `major.minor.patch` decimal releases, with each component between 0 and 2147483647. Leading zeroes, prerelease labels and build metadata are not supported. When both thresholds are present, the recommended version must be at least the minimum.

The public `/capabilities` response exposes only configured thresholds. Older clients may ignore them. The private service omits both fields. No database migration or external update service is required.

Mobile reads the installed application version through Capacitor App.getInfo; desktop uses the packaged Tauri application metadata returned by the existing startup command. Browser clients, unknown installed versions and unavailable or malformed policies are not version-gated.

Below the recommended threshold, the app displays a localized advisory notice. Below the minimum, ordinary workspaces are blocked when protected work is not active. Login, profile/account data rights, legal information, offline-map management and existing ride recovery remain accessible. Starting new rides is disabled while a known minimum-version restriction applies. Existing recordings can be stopped and saved without an enforced restart.

Use the application's existing installation source to update. No arbitrary remote update URL, forced reload or automatic installer is provided. This is a compatibility policy, not an authentication or authorization mechanism. Operators must retain a working recovery path and verify their signed packages before setting a minimum version. Offline startup cannot establish a newly configured server policy.

Source regression fixtures cover parsing, numerical ordering and optional capability fields. Native package metadata and update transitions during recording and unsaved work require device verification.
