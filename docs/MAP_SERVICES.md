# Self-hosted map services

Skaters supports an optional local map deployment through `docker/docker-compose.maps.yml`. The existing Nginx frontend remains the only public reverse proxy.

## Required local services

Provision the following trusted services on a dedicated internal Docker network named `skaters-maps`.

| Network alias | Internal port | Interface |
| --- | --- | --- |
| maps-tiles | 8080 | GET /{z}/{x}/{y}.png, raster PNG tiles |
| maps-geocoder | 8080 | Nominatim-compatible GET /search and /reverse, JSON responses |
| maps-routing | 8002 | Valhalla-compatible POST /route, pedestrian and bicycle routing |

Use locally imported OpenStreetMap datasets covering the supported geographic area. Maintain persistent service data, pin service image versions, and plan dataset updates and backups. These services must not forward private requests to public map providers.

Map attribution must remain visible. Review additional attribution and licensing requirements of the chosen tile styles and datasets.

## Application integration

The optional Compose overlay supplies same-origin frontend paths and the internal Valhalla route URL. Include it alongside the existing production Compose configuration only after the network and all three services are provisioned.

The frontend build must receive `/maps/tiles/{z}/{x}/{y}.png` and `/maps/geocoder` as its public build arguments. Nginx forwards those paths to fixed local service aliases. Cookie and authorization headers are not forwarded. Geocoding responses are marked no-store. Proxy request rates and upstream timeouts are bounded.

The backend enables `REQUIRE_LOCAL_ROUTING`, which rejects any routing URL other than the configured internal endpoint. Routing failure does not fall back to a public service.

Do not expose map-service ports publicly. Do not attach these services to the application's database or jobs networks. Disable request logs containing private addresses or coordinates in the upstream services. Restrict resource usage and verify response content types.

## Acceptance checks before deployment

- Validate the merged Compose configuration and Nginx syntax.
- Confirm tile rendering at representative supported zoom levels.
- Confirm address search and reverse geocoding return compatible responses.
- Confirm pedestrian and bicycle routing using synthetic coordinates.
- Confirm browser requests use only same-origin map endpoints.
- Confirm missing services produce controlled errors without public fallback.
- Confirm map attribution, credential isolation and geocoding no-store behavior.
- Review response limits, service capacity, retention and geographic coverage.

## Built-in skatepark name search

Global skatepark name search uses the instance's own database through `GET /skateparks/search`. It does not require a separate search service, geocoding API key, subscription or maintainer-hosted endpoint.

Migration `d8f31a62c907` creates a PostgreSQL normalization function and a partial GIN trigram index covering verified parks. PostgreSQL must use UTF-8 and have its bundled `pg_trgm` extension available in the `public` schema. The migration role must be allowed to install that extension, or the database operator must install it beforehand. The downgrade removes the application index and function but retains the shared extension. SQLite uses a compatibility function without the trigram index.

Search supports case-insensitive matching and common Latin accents, ranks exact matches before prefixes and substrings, and returns at most 20 verified parks. Two-character searches and some punctuation-heavy searches may require scanning verified rows. Check query plans and latency against the actual deployed dataset before opening a large public instance.

The map search dialog queries the instance after a short debounce. Address search remains separate and follows the configured geocoder policy; public Nominatim is not used for automatic skatepark suggestions. Locally available park matches remain accessible offline. Search responses are marked no-store. Operators should avoid retaining raw search terms in reverse-proxy access logs because a user may enter a personal address instead of a park name.

## Current limitations

This repository supplies the application integration and optional deployment overlay, not the map-service images, imported datasets or data-update processes. Those remain deployment prerequisites. Existing deployments without the overlay retain their public map defaults and existing content security policy compatibility allowances. A fully self-hosted production deployment should remove those public CSP allowances after verifying its local map configuration.
