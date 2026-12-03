# Static Skaters deployment

The GitHub Pages build reuses the actual application shell, React providers, routes, screens and styles without adding demo conditions to production source files. Demo fixtures, transport adapters and the isolated compilation overlay live under `src/demo/` and are enabled exclusively by `vite.demo.config.ts`. The overlay uses exact source anchors and fails the demo build if those anchors change. The production build does not use this configuration or overlay.

## Build and preview

From `frontend/`:

```sh
npm ci --include=dev --include=optional
npm run typecheck
npx vite build --config vite.demo.config.ts --base /skaters/
cp dist-demo/demo.html dist-demo/index.html
npx vite preview --config vite.demo.config.ts --base /skaters/
```

Open `http://127.0.0.1:4173/skaters/`. Replace `/skaters/` with the repository's Pages base path when necessary.

## Standalone Docker demo

From the repository root, generate local development certificates if needed, then start the demo:

```sh
make dev-certs
docker compose --project-directory . -f docker/docker-compose.demo.yml up --build -d --wait
```

Open `https://localhost:4173/skaters/` to test the static demo. The container runs the type checker, builds the demo using the GitHub Pages base path, and serves the resulting static assets over HTTPS. It has an independent Compose project and HTTPS health check. No backend, database or production environment files are required.

The demo reuses `.skaters-dev-tls/public/fullchain.pem` and `.skaters-dev-tls/public/privkey.pem` through a read-only mount. The `make dev-certs` command prepares these development certificates without replacing existing files. Set `SKATERS_DEMO_TLS_DIR` to use a separately provisioned certificate directory. The container never generates or modifies certificates. The private key must be readable by the container's node user (UID 1000); when using a different host UID, arrange restricted ownership or read access for that container user rather than making the key publicly readable. Certificates are not copied into the image.

The browser must trust the certificate and the certificate must match the hostname used to open the demo. For an existing self-signed certificate, establish trust through the client operating system or browser before testing GPS. Do not ignore certificate errors. Allow location access in the browser and operating system. If location is denied, unavailable or times out, the demo still uses its existing simulated fallback.

The preview is bound to localhost by default. To test from another device on a trusted local network, set `SKATERS_DEMO_BIND_ADDRESS=0.0.0.0` when starting Compose. The certificate must also cover the hostname or LAN IP used by that device and be trusted on that device.

To use a different local port:

```sh
SKATERS_DEMO_PORT=4174 docker compose --project-directory . -f docker/docker-compose.demo.yml up --build -d --wait
```

Inspect logs or stop the demo:

```sh
docker compose --project-directory . -f docker/docker-compose.demo.yml logs -f demo
docker compose --project-directory . -f docker/docker-compose.demo.yml down
```

This stack is intended for local manual testing of the static demo. The existing `docker/docker-compose.test.yml` remains separate and runs the application browser test suite.

## Public skatepark dataset

The static demo uses `src/demo/datasets/skateparks.json`, exported directly from the Skaters database. The initial snapshot contains 3,327 verified, active skateparks, all with country code FR. Original directory IDs, coordinates, names and official attributes are preserved. No external skatepark websites or backend connection are required for directory browsing.

The local transport supports viewport filtering, country selection, accent-insensitive name search, individual park details and regional clustering. It respects the existing frontend limits of 500 parks, 20 search results and 256 regional clusters. The current snapshot is small enough to bundle as a single dataset; future exports can include additional countries without changing the catalog code.

Accounts, crew relationships, favorites, check-ins, ride recordings and meetup activity remain fictional. Example activity is associated with nearby exported Paris parks rather than reusing obsolete fixture IDs. Community condition reports remain empty. Browsing requires no real account.

### Refresh the dataset

From the repository root, using the running development environment:

```sh
docker compose --project-directory . --env-file .env.compose.dev -p skaters-dev -f docker/docker-compose.yml -f docker/docker-compose.dev.yml exec -T backend python - < scripts/export_demo_parks.py > skateparks-export.json.tmp && mv skateparks-export.json.tmp skateparks-export.json
cp skateparks-export.json frontend/src/demo/datasets/skateparks.json
```

Review the public export, then rebuild the demo and commit the updated snapshot for GitHub Pages deployment. The snapshot is not a live synchronization of the database.

Data ES attribution: Ministère des Sports, [national sports equipment register](https://equipements.sports.gouv.fr/), Licence Ouverte. Original source identifiers and metadata are retained. Verify redistribution rights for any additional imported records before publishing. Current opening hours and access restrictions are not guaranteed.

Supported data changes are kept in memory and reset on reload. Appearance and other existing browser-local preferences may persist. Real accounts, actual live location sharing, email delivery, guardian pairing and unsupported server operations are unavailable. Map tiles and other existing public map services may require internet access. Live weather is available through Open-Meteo in the static build. Weather and air quality retain their existing independent opt-in preferences in Profile and use rounded public skatepark coordinates rather than the user's GPS position.

## GPS and simulated location

Press the existing map geolocation button to request real device coordinates through the browser's normal permission flow. If location is unavailable, denied, invalid or times out, the demo falls back to a stationary fictional Paris position. The initial browser request is limited to eight seconds, with a twelve-second overall deadline. The compact demo notice identifies whether real or simulated GPS is being used. Explicit location requests use the same adapter. A real location watch that subsequently fails stops rather than jumping to Paris during navigation or recording. Retrying geolocation attempts real GPS again. Location is not automatically requested on startup. Production continues using its original device GPS implementation without simulated fallback.

## Notifications

The demo does not automatically open incoming meetup cards or announce fixture meetups. All meetup markers, counts, proposals and directions remain accessible through the existing map and meetup menu. Only one toast is visible at a time; informational, success and error messages automatically disappear within three, four and six seconds respectively, including notices that would otherwise remain open indefinitely. Explicitly opened details, privacy disclosures and confirmation dialogs retain their normal behavior. These changes apply exclusively to the demo build.

## Simulated live location sharing

The existing crew and map sharing controls use an in-memory simulation. Three fictional friends publish stationary sample positions with refreshed timestamps every ten seconds. Visitors can grant or revoke a fictional friend's one-hour viewing permission, start sharing and stop sharing with the existing interface. The demo uses real GPS when available, otherwise its sample position, and a local socket adapter, never a real WebSocket. Coordinates are neither transmitted nor retained by the simulated sharing transport. No outgoing grants are created automatically, sharing is not resumed after a reload, and all permissions reset with the page. The production live location transport and authorization requirements remain unchanged.

## Geocoding and directions

The demo uses public Nominatim-compatible geocoding and Valhalla-compatible routing services directly from the browser. Walking and cycling directions work for sample skateparks and active meetup pins within the existing 50 km radius limit. Requests to the routing service contain departure and destination coordinates, without account identifiers, cookies or session headers. There is no fabricated straight-line fallback.

The GitHub Pages workflow explicitly uses the public Nominatim and Valhalla endpoints below. No GitHub repository variables or secrets are required. The same endpoints can be specified when building locally:

```sh
VITE_GEOCODER_BASE=https://nominatim.openstreetmap.org \
VITE_DEMO_ROUTING_URL=https://valhalla1.openstreetmap.de/route \
npx vite build --config vite.demo.config.ts --base /skaters/
cp dist-demo/demo.html dist-demo/index.html
```

Both endpoints must support HTTPS and browser CORS. The geocoder base must expose `/search` and `/reverse`; the routing URL must accept Valhalla JSON POST requests and return OSRM-format GeoJSON geometry. The Pages workflow defines these endpoints directly. Local builds may override them with compatible public services. Do not put credentials or private API keys in public build variables.

### Demo service identification

The published demo is identified as `https://gni.github.io/skaters/`, independently of the production site. OpenStreetMap tiles and Nominatim geocoding receive the browser's actual origin as their referrer (`https://gni.github.io/` on GitHub Pages, or the local origin during development). The browser does not send the full cross-origin page path under the strict-origin policy. No production application identity is attached to these requests.

The public Valhalla service requests application identification and notification of its maintainers (https://valhalla.github.io/valhalla/start/introduction/). Routing requests therefore use `X-Client-Id: gni.github.io/skaters`, not the production domain. Existing rate limits remain in place. Weather and air quality requests retain their explicit no-referrer privacy policy.

All public service usage remains subject to provider limits and policies, including https://operations.osmfoundation.org/policies/tiles/ and https://operations.osmfoundation.org/policies/nominatim/. Separate identification does not guarantee independent quotas or exemption from provider restrictions.

Demo GPS uses real device location when available and simulated coordinates otherwise. Explicitly requested routes can transmit real departure coordinates to the public routing provider, as disclosed by the existing routing privacy notices. Production endpoint restrictions remain unchanged.

The fixture transport does not forward API requests to the Skaters backend. The static entry point does not register the production service worker. Production builds continue using the original API transport and entry point.

## GitHub Pages

Enable GitHub Actions under Settings > Pages > Build and deployment. The `deploy-demo.yml` workflow builds and publishes `dist-demo/` on pushes to main or manual dispatch. Hash-based routing allows workspace navigation and refreshes without server-side route handling.
