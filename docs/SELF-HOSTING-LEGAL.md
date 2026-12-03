# Self-hosted instances: legal and privacy configuration

Skaters is intended to run on independent instances. No subscription or paid legal, analytics or data-export API is required by these features. The instance operator is responsible for its own deployment and must assess applicable law before allowing public registration. This document and the bundled legal pages are implementation templates, not a certification of compliance.

## Configure the public documents

Complete the public `VITE_LEGAL_*` settings listed in `frontend/.env.example` in the environment used to build the frontend. These values are embedded in the resulting public bundle. Never include secrets, internal credentials or private personal information that should not be published.

- `VITE_LEGAL_OPERATOR`, `VITE_LEGAL_OPERATOR_ADDRESS`, `VITE_LEGAL_CONTACT`: actual controller/operator identity, address and contact for privacy requests.
- `VITE_LEGAL_PUBLISHER`, `VITE_LEGAL_REGISTRATION`: actual publication responsibility and applicable registration/legal status details.
- `VITE_LEGAL_HOST`: actual hosting provider identity and required contact information.
- `VITE_LEGAL_AUTHORITY`: competent supervisory authority for this deployment.
- `VITE_LEGAL_BASES_FR` and `_EN`: reviewed purposes and applicable legal bases, including legitimate interests where used and whether providing particular data is necessary.
- `VITE_LEGAL_PROCESSORS_FR` and `_EN`: actual recipients and providers, including hosting, email and maps, and any international transfers and safeguards.
- `VITE_LEGAL_RETENTION_FR` and `_EN`: actual retention periods or criteria, especially logs, security audit records and backups.

Review `/legal`, `/terms` and `/privacy` in both languages on the deployed frontend. Missing settings are displayed explicitly, not replaced with fictional publisher details. Missing settings do not automatically disable registration. Keep public registration closed using `PUBLIC_REGISTRATION_ENABLED=false` until the operator has reviewed the deployment. Supply additional notices or terms required by local law.

## Terms acceptance

New public registrations must explicitly submit the currently displayed `accepted_terms_version`. The server validates the version and records `terms_version` and `terms_accepted_at` in the same transaction as account creation. Existing accounts and accounts created by operator provisioning have null acceptance fields; no retroactive acceptance is fabricated. A database migration is required before deploying the updated API.

The initial version is `1`. When changing the terms, retain the previous published text and update the literal in `backend/app/modules/auth/contracts.py::PublicRegistration`, the frontend `TERMS_VERSION` in `frontend/src/shared/config/legal.ts`, the typed registration callers and the generated API contract together. Operators must retain the actual terms applicable to each version. The current mechanism records signup acceptance only; it does not force existing users to accept revised terms.

Privacy notices are not consent checkboxes. Optional weather, air-quality and location sharing remain separate controls.

## Younger users

Do not treat the younger-account selector or trusted-adult pairing as proof of age or parental authority. Where French rules apply, consent-based online processing for a child under 15 requires joint consent with a holder of parental responsibility. Other requirements may apply to account creation and use. Establish the appropriate authorization process before opening youth registration. Set `YOUTH_REGISTRATION_ENABLED=false` until this process has been reviewed and implemented for the instance. Existing youth restrictions must remain in force.

## Data rights and retention

Users can request a versioned JSON export or delete their account from their profile, following reauthentication. The synchronous export is limited to 3 MiB and 50,000 records. If it returns HTTP 413, arrange a secure complete export using an operator-reviewed, account-scoped extraction. Do not send a database dump containing other accounts, credentials or audit secrets. Verify the requester's identity, use immutable account UUIDs, minimize other people's data and provide a secure delivery mechanism. There is not yet a bundled unrestricted operator export command.

Document and implement actual retention for logs and backups. Account deletion cannot remotely erase files on disconnected devices or immediately remove every historical backup. Restored backups must not silently resurrect accounts whose erasure should remain effective. Maintain a suitable operator-side process for requests not covered by the application.

The bundled policy describes application defaults: one-hour live sharing and meetup windows, fifteen-minute verification and password-reset challenges, public refreshable sessions of up to seven days, and maintenance passes normally every five minutes. These are validity windows, not guarantees of immediate physical erasure. Review actual providers, runtime settings and maintenance availability before publishing the policy.

## External services

Review `MAP_SERVICES.md` and the terms of every enabled provider. Self-hosting does not grant unlimited free access to public map or routing endpoints. Configure services that the instance is authorized to use, disable unavailable optional integrations, and do not embed a maintainer's paid API credentials. Provider fees, infrastructure costs, data licences and any required attributions remain the operator's responsibility.
