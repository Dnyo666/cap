# Changelog

All notable changes to this strictly map- and region-compliant fork (`Dnyo666/cap`) are documented in this file.

## [4.3.2] - 2027-01-02

Synced upstream `tiagozip/cap` (`deef89a..e718ca8`, including `capd@4.3.1`, `capjs-core@0.1.31`, `gate@0.1.3`, URL IP/disposable lists, two-factor sign-in, multi-user accounts, and redesigned settings & event drawer) while strictly preserving map/region compliance, backend security hardening, and Docker Hub CI automation.

### Upstream Sync & Compliance Preservation

- **Absorbed Upstream Releases & Features (`deef89a..e718ca8`):**
  - `capjs-core@0.1.31` detection & instrumentation improvements and `gate@0.1.3` multi-site host support.
  - Custom URL sources & refresh cadence for VPN/datacenter/Tor IP lists and temporary email lists (`ipListUpdates`, `ipListHours`, `vpnListUrl`, `datacenterListUrl`, `torListUrl`, `disposableHours`), configurable audit log retention (`auditDays`), multi-user accounts, passkeys / 2FA (`jose`, `nodemailer`, `uqr`), and the redesigned Settings & Event Drawer (`polish/event-detail/*`).
- **Blocked Non-Compliant Upstream Map Additions:**
  - Rejected upstream's newly added **OpenFreeMap** and **VersaTiles** external tile providers (`map-styles.js`, `event-map.svelte.js`, `MapStyle.svelte`, `MapStyleMenu.svelte`, `eventMapOrigins`), keeping `IpMap` **offline-by-default** (`offline` / `off` / `tianditu` / `custom`) with zero external tile origins in default CSP.
  - Strengthened `upstream-sync compliance guardrails` in `capd/test/map-settings.test.js` to block both `openfreemap` and `versatiles` across `capd/src`, `capd/dashboard/src`, `demo-dashboard/src`, and `docs/guide/compliance.md`.
- **Adapted Redesigned UI to Strict Region & Flag Compliance:**
  - Integrated compliant `<RegionFlag>` and `Country / Region` wording into the new `polish/event-detail/Visitor.svelte`, `BlockMenu.svelte`, `blocks.svelte.js`, `views/settings/Sessions.svelte`, `views/history/Detail.svelte`, and `src/policy/signals.js`.
  - Wired `polish/event-detail/EventMap.svelte` and `Visitor.svelte` to reactive `app.settings.map` (`mode`, `styleUrl`, `attribution`, `mapFailed` reset) and added `still` prop & smooth reveal transition support to `IpMap.svelte`.
  - Preserved `dnyo666/cap` Docker Hub workflow (`.github/workflows/docker-publish.yml`), `Dockerfile` source label, and `docker-compose*.yml` defaults.

### Verification

- **Unit / TDD / Regression Tests:** 212 passed / 0 failed (25,181 assertions) across 19 offline + Workers D1 suites, plus `core` & `gate` suites.
- **Builds & Lint:** Cloudflare Workers (`workerd`) bundle clean; Vite production build passing all 3 gzip budgets with 0 compliance violations across compiled dist assets; Biome lint clean.

## [4.3.1] - 2026-12-30

Compliance hardening, security audit remediation, UI/UX responsive polish, and full regression/E2E verification built on top of upstream `capd@4.3.0` (`deef89a`).

### Territory, Map & Region Compliance

- **Compliant Offline World Basemap (`capd/public/assets/countries-110m.json`):**
  - Reproducible Public Domain Natural Earth build pipeline (`scripts/build-world-map.mjs`, Apache-2.0 / Public Domain provenance) with atomic downloads, 60 s fetch timeout, private cache directory (`0o700`), and in-memory buffer inputs to `mapshaper`.
  - Complete territorial integrity for China (`id: "156"`): mainland, Hainan, Taiwan Island, Zangnan (South Tibet), Aksai Chin, western Heixiazi Island, Diaoyu/Chiwei Islands, Dongsha/Xisha/Zhongsha/Nansha Islands, plus China's Ten-Dash Line in `objects.lines`.
  - Global borders aligned with UN & official China MOFA positions: Crimea → Ukraine (`804`), Kosovo → Serbia (`688`), Northern Cyprus → Cyprus (`196`), Somaliland → Somalia (`706`), Golan Heights → Syria (`760`), Palestine West Bank + Gaza (`275`), full Western Sahara (`732`), Falkland Islands (Malvinas) (`238`), Abkhazia & South Ossetia → Georgia (`268`).
- **Single Source of Truth (`capd/src/geo-names.js` & `capd/dashboard/src/lib/geo.js`):**
  - Unified region naming (`Taiwan, China`, `Hong Kong, China`, `Macao, China`, `Kosovo (Serbia)`, `Falkland Islands (Malvinas)`, `Tor network`) with zero `Intl.DisplayNames(..., { type: "region" })` bypasses and `Countries / Regions` terminology across UI, rules, signals, and docs.
  - Strict SVG flag allowlist (`APPROVED_FLAG_CODES`): `tw.svg` and `xk.svg` deleted, Unicode flag emojis removed, PRC / Hong Kong SAR / Macao SAR flags retained, and non-flag codes rendered as accessible neutral badges via `RegionFlag.svelte`.
  - Exported `regionGroup(code)` and normalized `parentRegion(code)` so clicking China (`CN`) or Serbia (`RS`) rolls up and filters all constituent sub-regions (`CN/TW/HK/MO`, `RS/XK`).
- **Offline-by-Default IP Location Map & Tier-2 Basemap Override:**
  - Removed all third-party `tiles.openfreemap.org` dependencies; `IpMap` renders locally on Canvas by default (`offline`), with optional `off`, `tianditu`, and `custom` modes.
  - Added Tier-2 runtime override via `$DATA_DIR/world-map.json` and configurable corner attribution (`CAP_WORLD_MAP_ATTRIBUTION`, e.g., map review numbers).

### Backend Security & High Availability Hardening

- **CSP Injection Prevention (`capd/src/server-settings.js`, `capd/src/settings-schemas.js`):** Restored strict DNS hostname / IPv6 / port (`1..65535`) validation on `ipMapStyleUrl` plus defense-in-depth `SAFE_ORIGIN` enforcement in `customMapConnectOrigin()`.
- **Tianditu Tile Proxy Hardening (`capd/src/ipmap-proxy.js`):**
  - Enforced dashboard-session-only authentication (blocking scoped `Bot` API keys and `Bearer capo_` OAuth MCP tokens while respecting `proxyAuth.mode === "require"`).
  - Prevented same-origin XSS, SSRF redirects, socket leaks, and unbounded buffer DoS: `redirect: "error"`, streaming 1 MiB byte cap, `res.body?.cancel()`, strict `image/png|jpeg|webp` MIME allowlist + magic-byte sniffing, `Content-Security-Policy: default-src 'none'; sandbox`, and `Cache-Control: no-store` on errors.
  - Improved availability and quota efficiency with deterministic `t0`–`t7.tianditu.gov.cn` sharding (`(x + y) % 8`), `120 / 10s` per-IP rate limiting, and bounded LRU tile caching (256 tiles / 16 MiB, 10 min TTL).
- **Secret Protection at Rest & Rollback Isolation (`capd/src/server-settings.js`, `capd/src/reseal.js`, `capd/src/server.js`, `capd/src/audit.js`):**
  - Encrypted `ipMapTiandituTk` at rest with AES-256-GCM (`sealSecret`/`openSecret` under `@instance:ipmap-tianditu`) with automatic legacy migration and `ADMIN_KEY_PREVIOUS` resealing.
  - Snapshot DB-only `getStoredServerSettings()` on `disposableUrl` rollback so `CAP_IP_MAP_TIANDITU_TK` environment secrets are never persisted to Valkey/D1.
  - Redacted `tianditu`/`tk` fields in audit diffs and added `"changed the map settings"` audit copy.
- **Static & Workers Safety (`capd/src/static.js`, `capd/src/workers/static.js`, `capd/src/share-page.js`, `capd/src/app.js`):**
  - Eliminated `String.prototype.replace` `$'`/`$$` injection and escaped `<`, `\u2028`, `\u2029` when injecting `CAP_PAGE` / `#share-data`.
  - Hardened `DATA_DIR/world-map.json` resolution with CWD-independent `PUBLIC_ROOT`, canonical path comparison (blocking `/./` traversal bypasses), regular-file & 20 MiB checks, JSON validation, stale gzip cache eviction, and weak `ETag` / `304` revalidation.
  - Added `dashboardMapPage()` injection into `index.html` when map settings are non-default (zero-flash `worldMapMode: "off"` boot while keeping default HTML clean), exposed `mapLockedByEnv`, and made `saveServerSettings()` / `readSettingsFile()` atomic.

### Frontend UI/UX, Accessibility & Mobile Responsive Fixes

- **Flag & Badge Parity (`RegionFlag.svelte`, `ListEditor.svelte`):** Restored `object-cover` + `loading="lazy"` + `onerror` fallback on flag `<img>`, added accessible `role="img"` / `aria-label` + compact sizing + `bg-background/80 ring-1 ring-inset ring-border` contrast on neutral code badges, and suppressed duplicate badges in `ListEditor` preview chips.
- **Zero-Flash Off Mode & Full-Width Collapse (`state.svelte.js`, `Activity.svelte`, `Events.svelte`, `Share.svelte`, `ShareBreakdown.svelte`):** Synchronously seeded `CAP_PAGE.map` on boot, guarded `loadWorld()` prefetch, hid the map card/view when `worldMapMode === "off"`, and collapsed Overview and public Share breakdowns to full-width single columns.
- **Choropleth & Tooltip Accuracy (`WorldMap.svelte`, `CountryCard.svelte`, `SharedClients.svelte`):** Expanded parent clicks (`CN`/`RS`) via `regionGroup(code)`, added explicit `share` prop (fixing 100% block-rate classification) and unrounded Share percentages, fixed tooltip viewport clamping & sub-region screen-reader announcements, widened `"Countries / Regions"` column track, and repositioned map attribution with WCAG AA contrast and zero overlap on desktop & 375 px mobile.
- **Offline & Custom `IpMap` Polish (`IpMap.svelte`, `EventDrawer.svelte`):** Added explicit `mode === "off"`, antimeridian clip bounds, single non-overlapping flex bottom bar (attribution + coordinates), container-query ellipsis truncation on long pin labels, dark-mode MapLibre attribution styling, non-fatal single-tile error tolerance, and `mapFailed` state reset on mode/URL changes.
- **Settings UX & Search (`Location.svelte`, `Settings.svelte`, `Transfer.svelte`, `phrase.js`, `IpDatabase.svelte`, `Accounts.svelte`):** Scoped `ipMapStyleUrl` validation to `custom` mode, added `folded` SaveBar targets, `"Keep saved"` undo & outside-Tianditu clear actions, `mapLockedByEnv` read-only indicators, CSP reload toast, `SettingsSearch` entries, and `demo-dashboard` mock parity.

### Verification

- **Unit, TDD & Regression Tests:** 211 passed / 0 failed (24,951 assertions) across 19 offline + D1 test suites, including 60 geographic compliance tests (`world-map.test.js`), 24 backend security tests (`map-settings.test.js`), 12 naming/flag tests (`geo-names.test.js`), and 22 frontend regression tests (`frontend-map-ui.test.js`).
- **Lint & Builds:** Biome lint checked 878 files with 0 errors and 0 warnings; Cloudflare Workers (`workerd`) bundle built cleanly (`0` logs); Vite production build passed all 3 gzip budgets (`index: 203.8 / 205 kB`, `login: 94.8 / 95 kB`, `share: 159.6 / 160 kB`) with 0 compliance violations across 320 dist files.
- **Live Browser E2E:** Verified across desktop (`1440×900`) and mobile (`375×812`), light and dark themes, Overview, Events + China click expansion, EventDrawer offline `IpMap`, Settings `worldMapMode: "off"` zero-flash reload, and public Share `/view/demo` & `/view/demo-off`, with 0 external tile requests and 0 forbidden flag requests.

## [4.3.0-sync] - 2026-12-29

- Initial compliance fork (`8bdd946`) and merge sync (`c190535`) with upstream `tiagozip/cap` `deef89a` (`capd@4.3.0`, `capjs-core@0.1.30`).
