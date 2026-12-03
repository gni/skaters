# Native iOS privacy manifest

The checked-in PrivacyInfo.xcprivacy describes required-reason API usage in the first-party Swift sources. It is not a completed App Store privacy disclosure for every possible self-hosted application deployment.

## Source audit

- File timestamps and metadata (C617.1): RideSQLite.swift, OfflineMapStorage.swift and OfflineMapPackageReader.swift inspect application-container file types, sizes, protection and permissions.
- System boot time (35F9.1): LocationSocketManager.swift uses systemUptime for connection leases and throttling. RecordingStartLease.swift and RideRecorder.swift use monotonic timing for recording leases and elapsed-time validation. Raw uptime and boot-time identifiers must remain local.
- Disk space (E174.1): OfflineMapStorage.reserve checks available space before writing a user-requested offline map package. Raw capacity information is not transmitted.
- UserDefaults: no direct usage was found in the checked-in first-party Swift source. Do not invent a declaration for an unobserved API call. Audit the actual installed Capacitor core, App, Keyboard and Geolocation dependencies and retain their applicable privacy manifests. If the generated host or dependencies require an additional reason, document the actual use before declaring it.

Apple reference: https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype

## Host integration

The generated Xcode host project is not checked in. Add the first-party PrivacyInfo.xcprivacy to the application target's resources and verify that it is present in the archived application. Preserve dependency privacy manifests rather than replacing them with this file.

The first-party bridge does not introduce advertising tracking or fingerprinting. An empty tracking-domain array does not mean that no personal information is collected. Authentication, ride uploads and explicitly authorized live sharing can transmit personal data to the configured instance. Complete the application's NSPrivacyCollectedDataTypes declarations and App Store privacy disclosures using the actual deployment, enabled features and operator data practices. The checked-in first-party manifest deliberately does not assert an empty collection inventory or fabricate retention, recipients or purposes.

Before submission, inspect the resolved dependency versions and their source/manifests, review the aggregated Xcode privacy report, verify resource target membership, and reconcile disclosures against the actual signed application's behavior. These steps require the generated host project and are not established by the presence of the source manifest.
