# Skaters landing page

Standalone French landing page for skaters.fr. The page uses HTML, CSS and an inline SVG skateboard illustration. The illustration contains only two skate sneakers and a skateboard, without a human figure or body parts. One sneaker stays on the deck while the other performs two progressively faster pushes over 2.2 seconds, followed by 5.3 seconds of free rolling. The next push begins before the skateboard stops. The 7.5-second cycle preserves forward velocity across its boundary. Wheel rotation, pavement displacement and shoe contact use synchronized motion curves, while wind passes gradually lengthen and fade. The animation uses ordinary CSS transforms without generated keyframes or path morphing. Visitors can pause and resume it, and the operating system's reduced-motion preference disables it automatically.

## Appearance

The landing page starts in light mode, regardless of the operating system theme. An accessible CSS-only switch enables dark mode on demand. The selection is not persisted; no JavaScript or browser storage is required. The switch uses a sibling selector without root-level theme changes or transition delays. The animated illustration retains a consistent palette in both themes.

## Local preview

From the repository root:

```sh
docker compose --project-directory . -f docker/docker-compose.landing.yml up -d
```

Open http://localhost:4175/. To stop the preview:

```sh
docker compose --project-directory . -f docker/docker-compose.landing.yml down
```

Set `SKATERS_LANDING_PORT` to override the local port.

## Deployment

Publish `index.html`, `style.css` and `favicon.svg` to the document root of a static HTTPS host serving skaters.fr. The page links to https://gni.github.io/skaters/ for the interactive demo.

No build step, backend, database, JavaScript, cookies, external fonts, analytics or map services are required. The local Docker preview serves HTTP only. Configure HTTPS at the public static host.

The production application and GitHub Pages demo retain their existing files and deployment configuration. Switching the public domain to this landing page is a separate deployment operation.
