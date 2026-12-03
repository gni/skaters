# Frontend Engineering & UI Guidelines (`frontend/AGENTS.md`)

Skaters is a cross-platform map, GPS ride-recording, and social utility (`web`, `multiplatform/desktop`, `multiplatform/mobile`). Build for outdoor legibility, one-handed mobile ergonomics, mouse/keyboard desktop efficiency, strict privacy, and zero visual noise.

---

## 1. Architecture & Module Boundaries

- Respect layer boundaries enforced by `node tools/check-boundaries.mjs`:
  - `src/shared/*` never imports from `app`, `features`, or `pages`.
  - `src/features/<name>/*` imports other features only through their root `index.ts`.
  - `src/features/admin/*` and `console/` stay strictly isolated from the public bundle (`vite.config.ts` and `vite.console.config.ts`).
- Reuse existing platform abstractions (`src/shared/platform/*`) for API transport, location, locks, lifecycle, connectivity, offline maps, and native back handling. Never add ad-hoc browser globals or new network hosts that bypass CSP or native bridges.
- Never alter authentication, session-epoch checks, authorization, privacy controls, or native services during UI or CSS changes.
- Lazy-load heavy routes and map subviews; never pull Leaflet or admin modules into the initial entry chunk.

---

## 2. Visual System & Anti-Slop Rules

- **Reuse canonical primitives first** (`src/shared/ui/`): `SettingsSection`/`SettingsRow`, `SegmentedControl`, `ToggleSwitch`, `SearchField`, `InfoHint`, `ToastRegion`, `PlatformDialog`, `ConfirmationDialog`, `HorizontalScroll`. Do not invent parallel UI systems or raw HTML workarounds.
- **Surface ladder & color calibration (`src/shared/styles/theme.css`):**
  - Centralize all colors, surfaces, borders, radii, and shadows in `theme.css`. Zero hardcoded hex/RGB literals or raw Tailwind color utilities (`bg-red-600`, etc.) in components.
  - Keep dark mode deep and quiet (obsidian canvas, subtly lifted surfaces, low-opacity translucent hairline borders). Avoid chalky gray wireframes.
  - Keep solid primary button accents decisive with crisp high-contrast foreground text; reserve lighter accent tints for `--primary-text` (links, active nav, selected state text) and subtle selection backgrounds.
  - Preserve light/dark modes, all 6 accent presets, 7 location colors, and `sm`/`base`/`lg` font-size presets with WCAG AA contrast (`>= 4.5:1` text, `>= 3:1` control boundaries).
  - Keep startup fallbacks (`index.html`, `public/theme-init.js`, `console/public/assets/theme-init.js`, `src/shared/styles/appearance.ts`, `public/manifest.webmanifest`) synced with `--background` so first paint and browser status bars never flash.
- **Strict anti-slop bans:**
  - Use natural punctuation in UI strings, documentation, comments and completion reports. Do not use Unicode U+2013 or U+2014 as prose punctuation, or double hyphens as sentence separators. Use periods, commas, colons or parentheses. Write numeric ranges using words appropriate to the active language.
  - Before completing a task, inspect modified files for these punctuation violations and correct authored prose. Preserve technical syntax, external data, identifiers and compatibility-sensitive values.
  - No gradients, gradient text, glassmorphism, ambient background blobs, neon glow shadows, artificial bento grids, or SaaS marketing hero layouts.
  - No icon-in-a-tinted-box wrappers (e.g., icons inside rounded pastel squares). Keep icons standalone; circular user avatars and framed map markers are the only functional exceptions.
  - No ornamental pill badges, sparkles, pulsing status dots, decorative uppercase eyebrows, or hover-lift/scale effects on static elements.
  - No card-in-a-card nesting. Group settings cleanly inside flat `.ds-settings-group` hairline containers or separate sections with whitespace and `1px` `border-border` dividers. Reserve shadows strictly for dialogs, popovers, toasts, and floating map controls.
- **Navigation & chrome:**
  - One primary navigation per viewport: borderless desktop sidebar with a `1px` edge divider, brand mark and compact theme/language/privacy footer; borderless mobile bottom navigation with a `1px` top divider. No hamburger menu or redundant authenticated topbar.
  - Active navigation uses `--primary-text`, weight contrast, and `aria-current="page"`.
  - Keep secondary mobile destinations and appearance preferences in Profile.
- **Iconography & controls:**
  - Use `size-4` (`16px`) for all button, inline, toast, and map-toolbar icons; reserve `size-5` (`20px`) for primary sidebar/bottom-nav icons and `size-3.5` (`14px`) for compact `InfoHint` triggers.
  - Never use raw OS emojis or Unicode glyphs (`★`, `✓`, `🟢`, `🏁`) as map UI chrome; use pure inline SVG paths or framed high-contrast markers.
  - Replace binary and 3-state `<select>` dropdowns (`Skate`/`Vélo`, sort order, `Inconnu`/`Oui`/`Non`) with `<SegmentedControl>`.
  - Limit each panel or dialog to **one** solid `.ds-btn-primary` CTA. Keep disabled `.ds-btn-ghost` buttons transparent and quiet (never turning them into gray boxes), and never underline `.ds-btn-danger` on hover.

---

## 3. Typography, Geometry & Responsive Sizing

- **Radius scale:** `6px` (`--ds-radius-md`) for compact chips/segments/tooltips, `8px` (`--ds-radius-lg`) for buttons/inputs/menu items, `12px` (`--ds-radius-xl`) for dialogs/floating panels/sheets/toasts. Never set `--radius: 0px`.
- **Control sizing (never leak mobile heights onto desktop):**
  - Desktop (`>= 48rem` and fine pointer): `34px` standard height for `.ds-btn`, `.ds-btn-icon`, `.ds-input`, `.ds-select` (32 to 36 px range); `24px` optical size for inline `InfoHint`.
  - Mobile / coarse pointer (`< 48rem` or `pointer: coarse`): `44px` (42 to 48 px) hit targets for primary controls, map tools, and dismiss buttons; expand compact triggers (`InfoHint`, chips) via invisible touch hit areas without breaking visual alignment.
  - Never hardcode `min-h-11`, `min-h-12`, or `min-h-14` on shared desktop controls. Use `--ds-button-size`.
- **Typography discipline:**
  - Left-align multi-line copy; apply `text-wrap: pretty` to helper descriptions and empty states.
  - Keep heading weights ordered (`page-title`/`h2`/`h3` at `600`, never making `h3` heavier than `h2`).
  - Use `font-variant-numeric: tabular-nums` on all timers, distances, coordinates, counts, and expiry times.
  - Use `overflow-wrap: break-word` for headings and labels; reserve `overflow-wrap: anywhere` strictly for emails, URLs, codes, and raw coordinates.
  - Keep mobile input font-size `>= 16px` (`max(1rem, 16px)`) to prevent unwanted iOS Safari auto-zoom.

---

## 4. Layout, CSS Engineering & Browser Hygiene

- **Layout primitives:**
  - Use `100dvh` (with `100vh` fallback) for mobile workspace shells and `viewport-fit=cover` in `index.html`.
  - Adapt active inputs and dialogs to software keyboards via `window.visualViewport` (`--ds-visual-keyboard-*`), and never double-apply `env(safe-area-inset-*)` inside a shell that already consumes it.
  - Apply `min-inline-size: 0` and `min-block-size: 0` on shrinking flex/grid children.
  - Use `overflow: clip` (not `overflow: hidden`) whenever a container holds `position: sticky` elements.
  - Apply `overscroll-behavior: contain` on every independently scrolling panel, sheet, and dialog.
  - Use `scrollbar-gutter: stable` on desktop primary scroll containers to prevent scrollbar layout shift.
- **Gestures & motion:**
  - Drive bottom-sheet dragging strictly with `transform: translateY()` (never animate `height`, `top`, or `bottom`). Disable transitions during active dragging, apply `will-change: transform` only while `[data-dragging]`, use velocity-aware snapping on release, and coordinate scroll-to-drag handoff cleanly at `scrollTop === 0`.
  - Use `touch-action: none` deliberately on drag handles only; never disable native scrolling globally.
  - Whitelist explicit `transition` properties. Never use `transition: all`. Keep transitions `<= 180ms` and honor `@media (prefers-reduced-motion: reduce)`.
  - Scope `:hover` styles to `@media (hover: hover) and (pointer: fine)` and provide `:active` feedback for touch.
- **Browser & third-party chrome:**
  - Theme `.leaflet-tooltip`, `.leaflet-popup`, and `.ds-input:-webkit-autofill` explicitly for both dark and light modes.
  - Style `.ds-select` with `appearance: none` and a themed chevron; never leave unstyled native `<meter>` bars.
  - Use `isolation: isolate`, portals for overlays, and a small semantic z-index ladder. Avoid `z-index: 99999` escalation and `!important` specificity hacks.
  - Support Windows High Contrast (`@media (forced-colors: active)`) with transparent `1px` control borders and explicit focus outlines.
  - Standardize every modal dialog (`PlatformDialog`) as a bottom-docked sheet on mobile (`rounded-t-xl rounded-b-none`) and centered modal on desktop (`md:rounded-xl`) with a top-right `×` close button.
  - Delete obsolete CSS rules and unused classes whenever replacing a visual pattern.

---

## 5. UI States, Forms, Concurrency & Resilience

- **Handle all 8 UI states explicitly:** initial loading (geometry-matched skeletons delayed by 200 to 300 ms), background refresh (non-blocking progress preserving existing content/scroll), populated, first-run empty (`.ds-empty-state` with concrete next action), zero-results filtered (with 1-click reset), partial/degraded failure, offline/rate-limited (`429`), and permission-denied/unavailable.
- **Async & concurrency safety:**
  - Cancel stale reads with `AbortController` and guard async completions against stale session epochs (`captureSessionGeneration()`).
  - Prevent double-submissions using a synchronous `ref` lock in addition to React pending state.
  - Keep optimistic updates reversible on failure and reconcile with authoritative server payloads.
  - Re-check connectivity, stale relative times, and WebGL/socket state on `visibilitychange`, `pageshow` (`bfcache`), and `online`.
  - Handle multi-tab account/session switches by clearing all account-scoped query caches, refs, and drafts.
  - Handle stale lazy-chunk errors after deployments gracefully without infinite reload loops, and isolate independent panes with error boundaries.
- **Forms, storage & real-world data:**
  - Guard Enter-key handlers with `if (event.isComposing || event.keyCode === 229) return`.
  - Provide standard `autoComplete`, `inputMode`, and `enterKeyHint` attributes on every form field.
  - Wrap all `localStorage`, `sessionStorage`, and `IndexedDB` reads/writes in `try/catch`, version keys (`:v1`), cap sizes/TTLs, and validate persisted data as untrusted input.
  - Never assume `navigator.clipboard.writeText` or `navigator.share` will succeed; always provide a selectable read-only fallback.
  - Format all numbers, dates, units, and sorting through `Intl.NumberFormat`, `Intl.DateTimeFormat`, and `Intl.Collator`.

---

## 6. Accessibility & Keyboard Discipline

- Use real `<Link>` / `<a>` elements for navigation (preserving middle-click and open-in-new-tab) and `<button type="button">` for actions. Never use clickable `<div>`s.
- Make full list rows (e.g., saved rides, logbook entries) interactive edge-to-edge rather than leaving metrics outside the hit target.
- Ensure every gesture or hover-only feature (bottom sheets, map markers, tooltips) has an accessible tap/click and keyboard equivalent.
- Restore keyboard focus to the originating control when closing dialogs, drawers, or park details; mark hidden overlays with `hidden` or `inert` so invisible controls never trap focus or taps.
- Support desktop keyboard shortcuts on the map (`/` focuses search, `Esc` closes details/placement/popovers) with quiet `<kbd>` hints, and keep `aria-live="polite"` announcements concise and non-spammy.

---

## 7. Map, Meetups, Offline & Privacy-by-Design (RGPD)

- **Map ergonomics & layout:**
  - Desktop (`>= 48rem`): one unified collapsible left panel (`360px`) switching between directory list and park detail. Do not add a competing right drawer. List-to-map hover highlights pins; panel scroll/clicks never bleed into Leaflet.
  - Mobile (`< 48rem`): draggable bottom sheet with grabber handle, `rounded-t-xl` top edge, and sheet-aware camera centering. Hide `+`/`-` zoom buttons on coarse pointers.
  - Keep route summary HUDs minimal (destination, concise ETA/distance, Start/Stop, external Maps handoff). Never duplicate weather or air quality blocks inside active navigation HUDs.
  - Keep route polylines legible with a contrasting casing stroke underneath. Keep overlapping markers individually discoverable via spiderfying at max zoom.
  - Preserve map viewport, active filters, and list scroll position across park detail open/close; keep selected park ID synced to URL state without falsely claiming universal deep-link retrieval when data is viewport-scoped.
- **Buffered automatic discovery:**
  - Auto-load on `moveend` after a `300ms` debounce using a `1.6×` padded viewport buffer within API limits. Skip fetches while visible bounds remain inside the last fetched buffer; cancel in-flight requests on `movestart`/`zoomstart`.
  - Pause discovery below zoom `9`, preserve mounted pins while refreshing, reconcile by park ID, delay the top progress bar by `300ms`, and show interactive retry only on network failures (never cancellations).
- **Geolocation & live sharing:**
  - Distinguish idle, locating, active, following, and permission-denied states with actionable recovery and honest accuracy circles.
  - Show a visible active live-location broadcast notice with a Stop action on all non-map views on both mobile and desktop. Use `SignalIcon` (not `WifiIcon`) for live GPS broadcast.
- **Meetups:**
  - Render meetup panels via workspace portals (never clipped inside `.leaflet-control`).
  - Keep active meetups person-first (`@username`, compact avatar, short expiry, clear labeled action + icon utilities) and never duplicate active meetup friends in the "propose" list below.
  - Maintain strict cache hygiene (`updateSuccessfulQuery`) so failed authorization reads never resurrect stale pins.
- **Weather, air quality, offline & privacy (RGPD):**
  - Keep weather and air quality strictly opt-in and disabled by default. Never pass live user GPS fixes or GPS-derived map centers to external weather or air quality providers. Query only verified public skatepark coordinates rounded to 2 decimal places with `credentials: 'omit'` and `referrerPolicy: 'no-referrer'`.
  - Cache weather/air quality per rounded cell for 30 minutes, deduplicate in-flight calls, display Open-Meteo / CAMS / CC BY 4.0 attribution wherever data is shown, and fail silently when offline or unavailable.
  - Compute solar events, push estimates, and session distances 100% client-side; clearly distinguish approximate push estimates from routed journeys.
  - External directions must be explicit user-activated destination-only links (Apple Maps / Google Maps). Never embed navigation SDKs or include the user's origin.
  - Store personal `Saved`, `Skated`, `Session`, and `SpotDNA` marks in bounded, validated, account-scoped local storage; never silently sync to server favorites, logbooks, or analytics.
  - Persistent recent-area caches hold only validated, verified public skateparks, clearly labeled as cached, and remain independent of downloaded native offline map packages.
  - Keep park creation and details metadata-only (no image uploads or media storage), with crosshair placement, nearby duplicate checks, account-scoped draft autosave, and double-submit protection.

---

## 8. Localization & UX Writing

- Centralize 100% of user-facing strings in `src/shared/i18n/messages.ts` (and `src/features/admin/messages.ts` for the isolated console). Zero inline `language === 'fr' ? ... : ...` UI strings.
- Write idiomatic, concise French for native speakers (short action verbs, correct grammar/accents/singular-plural, natural skate terms like *skatepark, street, bowl, session, curb, rail*).
- Keep `document.documentElement.lang` synced dynamically with the active locale.
- Preserve exact meaning on privacy, consent, safety, and permission notices while keeping copy scannable (use `InfoHint` for secondary legal/technical details rather than cluttering primary flows).

---

## 9. Required Verification Before Finishing

Run all applicable checks after frontend changes:

```sh
npm run typecheck
npm run build
npm run build:console
node tools/check-boundaries.mjs
node --test tools/test-meetup-cache.mjs
node --test tools/test-meetup-dismissals.mjs
node --test tools/test-recording-time.mjs
node --test tools/test-theme-contrast.mjs