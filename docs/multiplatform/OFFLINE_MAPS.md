# Offline Regional Maps

Status: catalog validation, MBTiles readers, streaming transfers, persistent package managers and restricted native bridge source implemented for Android, iOS/iPadOS, Windows, macOS and Linux. Shared English/French management screen and standalone local-only viewer implemented. Optional regional package delivery and catalog verification source is implemented. Service configuration, actual regional package publication and native acceptance remain pending. Offline maps are not enabled.

## Format

Use standalone raster PNG MBTiles 1.3 databases with physical metadata and tiles tables, no views or triggers, and a unique index on (zoom_level, tile_column, tile_row). Packages must be finalized without WAL or journal sidecars. Display uses Web Mercator, with XYZ-to-TMS row conversion. Supported zoom levels are 0 through 19. Individual PNG tiles are limited to 512 KiB and dimensions of 512 by 512 pixels.

Packages must originate from a self-hosted renderer or a provider permitting offline redistribution. Never bulk-download public OpenStreetMap raster or vector tile services. Preserve applicable data, rendering and map attribution. Initial packages are restricted to reviewed OpenStreetMap-based raster maps using the existing attribution interface.

## Optional offline skateparks

A regional package may contain the physical table skaters_parks_v1, defined in multiplatform/shared/maps/parks-v1.sql. Existing tile-only packages remain compatible without changing catalog schemaVersion.

The table contains only id, name, latitude, longitude, country_code and status. Include verified public skateparks only, never creator identities, check-ins, favorites, guardian data or other account-specific records.

- Maximum 2,000 parks per regional package.
- Unique positive 32-bit identifiers and names of at most 256 UTF-16 code units.
- Coordinates must lie inside the catalog bounds.
- Country codes are null or two uppercase ASCII letters.
- Status must be verified.
- No control characters or oversized text values.

Native readers validate included datasets before installation and when reading parks. The restricted parks operation accepts only the installed region identifier, version and SHA-256. It performs no network request. Null denotes an absent table; an empty array denotes a valid empty dataset. Malformed datasets are rejected.

The operator-side verify_distribution function also validates the optional park dataset using a read-only SQLite connection and rejects unexpected columns. Publication directories must remain immutable during verification. The dataset shares the package checksum, quota, version and atomic installation lifecycle. Publish a new package version whenever its park data changes.

## Operator package preparation

The optional backend module app.integrations.prepare_offline_package prepares a new regional MBTiles file from a reviewed standalone PNG raster MBTiles file and a UTF-8 JSON array containing only the six public skatepark fields. The source must have physical metadata and tiles tables with the standard columns and unique tile-coordinate index. This preparation profile deliberately rejects additional tables, views, triggers and hidden columns.

Provide explicit absolute source, parks and output paths, region identifier, version, display name, geographic bounds and zoom range. The output parent directory must already exist and the output file must not exist. Source files and their parent directories must be trusted and immutable during preparation. The utility never queries the application database, changes the original source or updates the distribution catalog. It creates a private staged copy, validates and inserts the park records, checks the resulting size and digest, verifies the park dataset and publishes a new output file without overwriting an existing one. The resulting catalog entry is printed as JSON.

The maintainer must review imagery redistribution rights, public-data provenance and actual package coverage, then explicitly assemble and verify the distribution directory before publication. This utility does not verify every PNG tile or replace native acceptance.

## Proposed service contract

- GET /maps/offline/catalog.json
- GET /maps/offline/packages/{id}/{version}.mbtiles

These routes are implemented in backend/app/integrations/offline_map_service.py through a separate application factory. They are not registered in the authenticated API or connected to the public reverse proxy. Catalog responses have a 128 KiB limit and contain schemaVersion: 1 and at most 128 packages. Entries contain id, version, name, sizeBytes, sha256, bounds, minZoom and maxZoom. Bounds are west, south, east, north and may not cross the antimeridian in version 1.

Package identifiers and numeric versions are validated natively. The catalog contains no URLs or filesystem paths. Downloads use the trusted native HTTPS origin, fixed routes, no cookies, no redirects and bounded streaming. Package responses use application/octet-stream. Native code must independently validate catalog contents, not trust validation performed by JavaScript.

## Distribution service

- Use a trusted, read-only distribution directory containing catalog.json and packages/{id}/{version}.mbtiles.
- The service runs independently of account authentication and database persistence.
- Reject symbolic links, duplicate JSON properties, unlisted versions, unexpected query parameters and range requests.
- Bound concurrent transfers and stream package bytes without accumulating complete files in memory.
- Run verify_distribution against an immutable publication directory before exposing its catalog.
- Never replace an already published package version with different bytes. Publish a new version instead.
- Keep package verification, renderer attribution and publication under operator control.
- Reverse-proxy configuration, TLS, infrastructure-level rate limits and regional package provisioning remain maintainer tasks.

## Storage and integrity

- Proposed package limit: 256 MiB.
- Proposed total installed and staged data budget: 512 MiB.
- Scope package storage to the trusted native service origin.
- Store maps separately from credentials and private ride recordings.
- Use app-private, backup-excluded storage. Protect region selections as potentially sensitive local preferences.
- Allow one explicit download operation at a time.
- Check the quota and available disk space before downloading.
- Stream into a private staging file with strict size enforcement and cancellation.
- Verify exact size and SHA-256 before opening the database.
- Validate the required physical tables and tile index before publishing.
- Publish atomically. Never overwrite an installed file in place or remove a file while a reader is using it.
- Keep the previous verified version usable if an update fails. Do not silently downgrade or evict user-selected maps.
- Clean up abandoned staging and unreferenced package files during explicit package operations without affecting installed packages or ride data.
- Keep registry inspection independent of abandoned-file cleanup. Preserve potentially recoverable files when a committed package is missing or truncated. Explicit removal may recover a damaged registry entry, but no automatic restoration or downgrade is performed.

The digest must originate from the trusted native catalog fetched over HTTPS. A checksum alone is not a digital signature. Independent signed distribution or arbitrary imported files are outside version 1.

## Native activation

Offline map management is disabled by default. Activation is controlled by trusted native configuration, never by browser storage, URL parameters or server API responses:

- Android application metadata: com.skaters.nativebridge.OFFLINE_MAPS_ENABLED (Boolean, default false).
- iOS application Info.plist: SkatersOfflineMapsEnabled (Boolean, default false).
- Desktop build environment: SKATERS_NATIVE_OFFLINE_MAPS=1 (unset by default).

Native commands independently enforce the activation flag. Startup advertises the capability to the shared frontend. Leave all flags disabled until native compilation, package server integration, download management, network policy and device acceptance are complete.

## User experience

Show available regions, download size, installed version, progress, cancellation and explicit removal. Bind confirmation to the selected package version, SHA-256 and exact size. Request separate consent for potentially metered or constrained downloads; never persist that consent. Android checks the active network before and during transfer, subject to network-change races. iOS uses native expensive/constrained network restrictions. Desktop requires explicit consent while network cost is unknown. Never automatically download regions based on a user's movements.

Version 1 provides a standalone regional viewer accessible without server authentication. It requests only committed local tiles matching the selected package version and digest. It does not mount online map, address search or routing services. Ordinary ride and skatepark maps support explicit selection of an installed regional basemap through a shared native control. The selection applies across ordinary map screens for the current application document and is not persisted. A missing tile, removed region or replaced package never triggers implicit online fallback. Users can return to online rendering explicitly, focus the downloaded region and retry local tiles. Missing coverage and unsupported zoom ranges are communicated explicitly. The standalone regional viewer also supports local skatepark name search, selectable markers and a keyboard-accessible results list when the optional park dataset is present. Downloaded information is a snapshot, not live verification. Check-ins, favorites and routing are unavailable in this viewer. Ordinary authenticated skatepark discovery, address search, route calculation and live sharing remain separate network-dependent features. Selecting local tiles is not a global network-disable mode. GPS recording remains independent of map coverage.

A previously started native ride can continue without connectivity. Explicit local startup is supported within an already authenticated workspace when the bounded native recording authorization and access credential remain valid. Uploading drafts requires server confirmation. Offline cold startup is not supported.

## Optional local positioning

The standalone downloaded-map viewer supports explicit one-shot foreground positioning on devices with available location services. Coordinates and reported accuracy are held in viewer memory, are not submitted to the Skaters backend, and are cleared from positioning state when the viewer closes or the application backgrounds. The user can also clear the displayed position manually. Positioning outside the downloaded region does not initiate another download. Operating-system location services may require connectivity; offline GPS availability is not guaranteed. Desktop devices without location support retain ordinary map browsing and skatepark search.

## Future offline routing specification

Offline route calculation is a separate optional capability, not a feature implied by an installed raster basemap.

Requirements for a future implementation:

- Use a reviewed, locally executable routing engine without mandatory cloud infrastructure.
- Distribute routing graphs independently from raster maps, with explicit versioning, geographic coverage, integrity verification, licensing and storage quotas.
- Support walking and cycling profiles consistent with the existing routing interface. Do not represent an ordinary pedestrian route as a verified skateboarding-safe route.
- Validate departure and destination coverage, route coordinates, response size, distance and duration before rendering.
- Bound native computation, memory usage and concurrent requests; allow cancellation and return explicit errors for unavailable routes.
- Keep manually selected departure coordinates separate from measured device location.
- Never substitute straight-line navigation when a routing graph is unavailable or incomplete.
- Require explicit download consent and never download routing graphs automatically based on user movement.

Engine selection, graph format and platform implementation remain deferred pending dependency, licensing, resource-use and route-quality review. Existing online routing remains authoritative when connected.

## Offline navigation boundaries

Downloaded raster tiles and public skatepark coordinates support local discovery and map viewing, not route calculation. Previously calculated route geometry can remain available in the current workspace, with foreground GPS progress tracking where supported. Do not infer traversable paths from raster imagery or substitute straight-line segments for navigable routes. New route calculation requires the configured online routing service. A future offline routing engine requires separately reviewed graph data, transport profiles, coverage validation, attribution and storage budgets.

## Implementation and remaining acceptance

Source implementations exist for origin-scoped installed.json registries, quota reservation, staging, verified streaming downloads, immutable file publication, registry commit, abandoned-file recovery, local readers, native commands and the shared React management interface.

Remaining work:

- Review native compilation, package schema compatibility, filesystem durability and reader ownership on every target.
- Verify iOS file protection, directory synchronization and backup exclusion; review desktop storage permissions and backup behavior.
- Verify cancellation, failed updates, interrupted publication and recovery from missing or corrupt installed files.
- Verify network-cost controls, including Android network changes and iOS constrained connections.
- Connect the optional distribution service and publish reviewed regional packages.
- Verify attribution and package redistribution rights.
- Accept ordinary-map basemap switching, navigation between map screens, missing coverage, local retry, package replacement and absence of implicit online tile fallback.
- Complete accessibility, orientation, tablet, desktop and device acceptance before activation.

No background downloads, public tile prefetch, arbitrary file import or mandatory cloud dependency are introduced.
