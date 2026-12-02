# Changelog

All notable changes to Daikin2MQTT will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [2.3.0] - 2026-12-02

### Fixed

- LAN: requests no longer use `fetch()`, whose forced `user-agent: node` / `sec-fetch-mode` headers got `HTTP 403` from some modules (BRP069A42, local mode never started); `node:http` with the official Daikin app headers and one socket per request, as daikin-controller and DaikinOnlineCtrl do
- LAN: hybrid mode now recognises the family names reported by Onecta (`BRP069A4x`, `BRP069B4x`); before, LAN was only used with a manual `overrides` entry

### Added

- LAN: compatible adapters extended to the daikin-controller list: `BRP069A41`, `A44`, `BRP069B42`, `B45`, `BRP084A42` (in addition to `A42`/`A43`/`B41`)
- LAN: Powerful / Econo / Streamer read from `adv` and written with `/aircon/set_special_mode` (before: cloud only); a module that refuses it falls back to cloud on hybrid devices
- LAN: demand control (power limit, `off` / `auto` / `fixed` 40–100 %) via `get/set_demand_control` when the unit advertises it (`dmnd=1`)
- LAN: energy consumption from `get_day/week/year_power_ex`, converted to the Onecta `consumptionData` shape (same `_heating/coolingConsumption*` keys); the clock of modules not linked to the cloud is set from the host when needed (`notify_date_time`)
- LAN: optional UDP discovery `daikin.local.discovery` (port 30050): local mode adds found modules and follows their IP changes (`devices` may then be empty); hybrid resolves cloud device IPs by MAC
- Local-only devices now use the `BRP069B4x` gateway (superset) and only expose what the unit reports (`en_spmode`, `dmnd`, `s_fdir`); the always-`off` warning/caution states of the former A4x mapping are gone
- Local-only: swing commands follow the unit capabilities (`s_fdir` from `/aircon/get_model_info`); a unit without horizontal swing no longer exposes it

### Security

- LAN: responses larger than 64 KB are cut off (a real module answers < 1 KB), so a rogue host at the module IP cannot fill the daemon memory
- LAN (hybrid): the `ipAddress` reported by Onecta must be a plain IPv4 (same rule as `devices` / `overrides`); otherwise the device stays on cloud and a warning is logged

## [2.2.1] - 2026-11-29

### Fixed

- BRP069A78: map the read-only instantaneous power datapoints (W, 4-minute average) `domesticHotWaterTank/powerInputHeating{HeatPump,Backup,Booster}Avg4m` (`_…Tank`) and `indoorUnitHydro/powerInput{HeatingHeatPump,HeatingBackup,CoolingHeatPump}Avg4m` (`_…Hydro`) (complete static coverage)

## [2.2.0] - 2026-11-29

### Fixed

- An invalid_grant at startup now also sets `authorizationRequest` on the system bridge (Jeedom offers re-authorization); invalid_grant / authorization timeout detection unified
- Cloud polling: intervals that do not divide 60 min (e.g. 45) now give regular gaps instead of alternating 45/15 min, which cancelled the quota saving
- Commands are no longer silently ignored when polling was suspended for more than 3 h (device cache now has no expiry)
- MQTT: after a reconnection `system/bridge/availability` goes back to `online` and the state of all devices is republished; a failed publish is no longer treated as sent
- The API budget is no longer frozen: the daily counter is re-read at most once an hour and the minute window expires after 60 s; polling resumes and writes are no longer blocked after an exhausted quota
- BRP069B4x: map `indoorUnit/name` (`_indoorUnitName`) and cover `indoorUnit/iconId` via audit-only EXTRA (complete static coverage)
- LAN: the LAN poller no longer falls back to Onecta for unreachable hybrid devices; other cloud fallbacks are gated by the API budget and skipped until the next reprobe (`probeIntervalMinutes`)
- LAN: transport attached once per device (no stacked wrappers / repeated timeouts and probes on cache hits)
- LAN: writes go through the per-device write queue and are built from fresh `get_control_info` (no lost concurrent writes, no revert of IR-remote changes)
- LAN: switching from fan/dry to heat/cool restores per-mode setpoints (`dt{mode}`/`dh{mode}`) instead of sending `--`/`M` (`PARAM NG`)
- LAN: fan mode `fixed` from auto/quiet now applies a real speed (`dfr{mode}` memory, default 3)
- LAN: a setpoint write for another operation mode no longer overwrites the active mode setpoint (falls back to cloud)
- LAN: missing sensors (`-`) are no longer published as 0 °C / 0 %
- Local-only: unreachable modules at startup are retried every `probeIntervalMinutes` instead of being dropped until restart
- Local-only: devices kept in memory (no longer disappear after the 3 h cache TTL) and MQTT `/set` routing finds them right after a cloud poll
- Local-only: gateways no longer rebuilt on every cloud poll (gateway cache kept for persistent local devices)
- Fatal errors (`invalid_grant`, authentication failure, authorization timeout, missing credentials, startup error) now stop the daemon through the same graceful shutdown as SIGINT/SIGTERM (timers, cron, WebSocket, MQTT) instead of an abrupt `process.exit`
- Startup: an asynchronous error while waiting for OAuth authorization no longer crashes the daemon (the `unhandledRejection` handler is registered before startup)

### Security

- Unknown keys in an MQTT `/set` message are ignored instead of being written onto the cached gateway
- Removed the abandoned `ip` package (unpatched SSRF advisory); OIDC callback host detection reimplemented with `os.networkInterfaces()` (same result: first private LAN IPv4, else 127.0.0.1)
- Lockfile refresh: `socks` 2.8.11 / `ip-address` 10.7.6 (via `mqtt`) and `diff` 4.0.4 (via `ts-node`) — `yarn audit` reports 0 vulnerabilities

### Changed

- `cache-manager` dependency removed (internal in-memory cache)
- Internal: `validateData` and `validateDataPath` merged into a single `validateAndSend` (no behavior change)
- Configuration validation rewritten with zod (messages unchanged); NaN values and unexpected types that crashed the old validator are now rejected with the field's message
- **Node.js ≥ 22.13 required** (Node 20 is end-of-life; 22.13 is the minimum supported by the ESLint 10 dev toolchain)
- Dependencies: removed unused `ts-morph`, `uuid`, `@types/ip`, `@types/validator`, `@types/node-cron` (node-cron 4 ships its own types); `reflect-metadata` moved to `dependencies` (required at runtime by gateways); bumped `js-yaml` 5.5.0, `mqtt` 5.16.1, `ws` 8.23.0, `playwright` 1.65.1
- Stop publishing Onecta `iconId` leaves over MQTT / Jeedom commands; cover them via `EXTRA_DEVICE_DATAPOINTS` + `SETTABLE_MISMATCH_EXCEPTIONS` (removed `_iconId`, `_iconIdMain`, `_iconIdTank`, `_gatewayIconId`, `_outdoorUnitIconId`, hydro/UI icon cmds)

### Added

- Local LAN control for Online Controller modules (`BRP069A42` / `A43` / `B41`): prefer HTTP LAN when reachable, fall back to Onecta cloud
- `authMode: local` — run without Onecta (MQTT + LAN devices only; no cloud client)
- Config `daikin.local` (`enabled`, `timeoutMs`, `probeIntervalMinutes`, `pollIntervalSeconds`, `devices`, `overrides`)
- Dedicated LAN poller (`pollIntervalSeconds`, default 60 s) independent of cloud cron / Onecta quota; `authMode: local` skips cloud polling
- MQTT `_device.accessMode` (`cloud` | `local` | `hybrid`) and `_device.controlPath` (`local` | `cloud` | `degraded_cloud`)
- Guide `docs/workflows/local-control.md`
- `npm test` (build + all unit tests auto-discovered by `scripts/run-unit-tests.mjs` + OAuth smoke tests + schema check) and `npm run test:unit [-- filter]`; CI now runs `yarn lint` and `yarn test` before publishing `release-*`
- ESLint 10 + typescript-eslint (`npm run lint` / `lint:fix`, flat config `eslint.config.mjs`; vendored `src/daikin-cloud` excluded, `no-explicit-any` as warning); existing findings fixed (unused code, `prefer-const`, `@ts-ignore` → `@ts-expect-error`, error `cause`)

---

## [2.1.10] - 2026-10-12

### Changed

- Bump runtime/dev dependencies within Node >= 20 constraints (`js-yaml` 5, `uuid` 14, `ts-morph` 28, plus mqtt/zod/winston/cache-manager and related patch/minor updates); keep `openid-client` 5 and TypeScript 5.9

### Fixed

- BRP069A62 / BRP069A61: complete API coverage for numeric management points (gateway `0` diagnostics, zone/tank identity, `leavingWaterOffset` setpoint, `isPowerfulModeActive`, auxiliary unit info on MPs `3`–`5`)

---

## [2.1.9] - 2026-09-07

### Added

- BRP069A78: complete API coverage for hydro/UI/outdoor identity and diagnostics (`demandOperationMode`, `emergencyMode`, `eepromVersion`, `dateTime`, `miconId`, names, iconIds)

### Changed

- `iconId` mappings are read-only everywhere (including C4x); API-settable identity `name`/`iconId` leaves use `SETTABLE_MISMATCH_EXCEPTIONS`

### Fixed

- `APP_VERSION` / debug `daemonVersion`: resolve `package.json` correctly on release-* layout (was reading a parent file → `1.0.0`)

---

## [2.1.8] - 2026-09-07

### Fixed

- Debug report: report real `daemonVersion` from `package.json` instead of `unknown` (wrong relative path from `dist/modules/gateway`)
- Coverage audit: add intentional read-only exceptions for `climateControlMainZone/name`, `domesticHotWaterTank/name`, `gateway/timeZone`

---

## [2.1.7] - 2026-09-04

### Changed

- Gateway IP/MAC/SSID and indoor unit software version: publish in `_device` for Jeedom equipment info panel only (no longer as MQTT commands)
- Support MQTT: publish diagnostic fields (`_debugReport`, inventaire API, unmapped, …) only when support is incomplete; healthy devices stay silent on MQTT
- Jeedom: hide all support/debug commands by default (still available in equipment configuration)

### Fixed

- BRP069A78: mark main/tank `operationMode` and DHW setpoint (`temperatureControlDhw` fixed path) as settable to match API
- Coverage audit: treat `climateControl/name` as intentional read-only (`SETTABLE_MISMATCH_EXCEPTIONS`) — device identity via `_device`, no MQTT CMD

### Added

- Support MQTT: `_unmappedDatapointsDetail` with leaf metadata (`settable`, `valueType`, `values`, `minValue`/`maxValue`, `stepValue`, `unit`) in debug report
- Support MQTT: `_apiDatapointsDetail` inventory + `_settableMismatches(Detail)` when API-settable leaves are mapped read-only
- BRP069C4x: map `climateControl/intelligentEyeMode`, `indoorUnit/frontPanelSetting`, `indoorUnit/installationPosition`

### Removed

- MQTT commands `_gatewayIpAddress`, `_gatewayMacAddress`, `_gatewaySsid`, `_indoorUnitSoftwareVersion` (moved to `_device` metadata)
- Anonymized dump export to `config/newConfig/` (replaced by MQTT debug report); legacy folder is deleted on daemon startup

---

## [2.1.6] - 2026-09-02

### Added

- BRP069C4x: complete mapping for gateway datapoints (LED, daylight saving, region), demandControl, iconId, lock function, indoor/outdoor units (dry keep, EEPROM, thermo on, defrost)
- `demandControlPack` catalog helper for power demand control (mode + fixed value)

---

## [2.1.5] - 2026-09-01

### Fixed

- BRP069B4x / BRP069A4x: propagate `gatewayDiagnosticsPack` and `auxiliaryUnitPack` (complete static coverage, fixes daikinRCCloud #42)
- BRP069A78: add gateway diagnostics, temperatureControl leavingWaterOffset, DHW tank name/isPowerfulModeActive, auxiliary unit packs for hydro/outdoor/UI (fixes daikinRCCloud #41)
- Debug report: redact `serialNumber` alongside other sensitive fields
- Debug report: point `githubIssueUrl` to `daikintomqtt` repository

### Added

- `temperatureControlLeavingWaterOffset` and `auxiliaryUnitInfoPack` catalog helpers
- API coverage tests for BRP069B4x and BRP069A78

---

## [2.1.4] - 2026-09-01

### Fixed

- `auxiliaryUnitPack`: add modelInfo, serialNumber (indoor/outdoor) and softwareVersion (outdoor) — complete BRP069C4x coverage

---

## [2.1.3] - 2026-09-01

### Added

- `gatewayDiagnosticsPack`: gateway network/diagnostic sensors (IP, MAC, SSID, firmware update support, error state)
- `auxiliaryUnitPack`: indoor/outdoor unit sensors (software version, error/warning/caution states) for BRP069C4x
- `isPowerfulModeActive` read-only mapping alongside `powerfulMode` (firmware 2.6.x API)
- Support metadata module: debug report generation, GitHub issue URL, support command synchronization with redaction
- Unit tests for API coverage audit and support metadata (`test/unit/apiCoverageAudit.test.js`, `test/unit/supportMetadata.test.ts`)

### Fixed

- API coverage audit: normalize datapoint paths (fix `//` segments), count `_device` metadata, match `#value#` placeholders
- Home Assistant preset mode: fallback to `_isPowerfulModeActive` when `_powerfulMode` is absent

### Changed

- `_device` enrichment: `ipAddress`, `macAddress`, and `ssid` alias for `wifiConnectionSSID`
- Debug report: include support message, indicate truncation when unmapped datapoints exceed display limit (`totalUnmappedCount`)

---

## [2.1.2] - 2026-09-01

### Added

- `authorizationTimeoutSeconds`: configurable browser OAuth authorization wait time (60–3600 s, validated at startup)

### Changed

- npm package renamed: `daikin-deamon` → `daikin2mqtt`

---

## [2.1.1] - 2026-08-31

### Added

- Cleanup of stale retained MQTT topics on startup (`cleanStaleRetainedTopics`)
- WebSocket: support for nested characteristics and references in `applyWebSocketUpdate`
- `shutdown.ts` module: centralized graceful shutdown management (skip poll/publish during shutdown)

### Changed

- Device metadata: dynamic keys in `AbstractGateway`, automatic registration in `DynamicGateway`
- `RateLimiter`: merge partial updates, retain previous values when absent
- Refined mobile OAuth error handling and HTTP transport
- `main.ts` entry point (DaikinToMQTT): improved handling of unhandled promise rejections

---

## [2.1.0] - 2026-08-30

### Added

- `authMode: mobile_app` — Gigya/PKCE OAuth (ported from [homebridge-daikin-cloud](https://github.com/mp-consulting/homebridge-daikin-cloud)), tokens stored in `daikin-mobile-tokenset`
- Automatic completion of pending Onecta registration (Gigya error 206001) via `completePendingRegistration`
- Onecta WebSocket client (`src/daikin-cloud/onecta/websocket.ts`): heartbeat, exponential reconnect, real-time updates (0 GET)
- `wsUpdateMapper`: WS → device cache → MQTT, skip post-action refresh when change is confirmed by WebSocket
- `DynamicGateway`: automatic fallback for unknown device models (`system.dynamicFallback`, `system.exposeReadOnly`)
- `requestBudget` module: quota thresholds per authentication mode, adaptive polling (×1.5 low / ×2 critical)
- `actionRefresh` module: modes 1/2/3, strategies `timer` / `merge_with_poll` / `disabled`
- `writeQueue`: sequential PATCH queue per device with configurable coalescing (`commandCoalesceMs`, default 400 ms)
- Optimistic MQTT publish after commands (`publishOptimisticUpdate`) — modes 2 and 3
- `httpTransport: node | curl` with mobile Daikin User-Agent (WAF/TLS bypass)
- Graceful shutdown on `SIGINT`/`SIGTERM`: stop cron, close WebSocket, flush pending commands, clear gateway cache, disconnect MQTT
- System MQTT bridge sensors: `API Budget Status`, `Auth Mode`, `WebSocket Connected`, `Next Polling At`, `Daily Quota Limit`, `Skipped Refresh Count`
- Zod TokenSet validation, `schema:check` script, OAuth integration tests (`oauth-developer-portal`, `oauth-mobile-app`)
- Gateway refactor: `AbstractGateway`, `metadataRegistry`, characteristic catalogs
- `CharacteristicWriter`, `ScheduleManager`, specialized gateways (`MonoZoneClimateGateway`, `MultiZoneClimateGateway`, `DualZoneHeatPumpGateway`, `ExtendedMonoZoneClimateGateway`)
- `publishOnDelta`: skip MQTT publish when payload is unchanged
- Daily energy stats refresh at configurable time (`energyStatsRefreshTime`, default `23:58`)
- Mock API mode (`useMock` / `mockId`) for testing without production cloud
- Node.js ≥ 20 required

### Changed

- `RateLimiter`: merge partial HTTP rate-limit headers (WebSocket compatibility), separate refresh/connectivity retry modes
- Enhanced TypeScript strictness, compilation scoped to `src/` for CI
- Restructured entry point: `src/main.ts` (DaikinToMQTT)
- Polling intervals reduced when WebSocket is active (minimum 30 min day / 60 min night in `mobile_app` mode)
- Post-action polling pause during debounce to avoid duplicate GET requests

### Fixed

- Auth handling: `AuthenticationError` class, centralized `isAuthFailure` detection, automatic token removal on `invalid_grant`
- Automatic retry on 502/503/504 gateway errors and network errors with exponential backoff and jitter
- OAuth token refresh deduplication (`refreshPromise`) in mobile OAuth flow

---

## [2.0.4] - 2025

### Changed

- Improved energy consumption data handling in `BaseModules`
- Adjusted cron polling intervals for better performance

---

## [2.0.3] - 2025

### Changed

- Synchronized version numbers between `package.json` and `SystemBridge.ts`

---

## [2.0.2] - 2025

### Changed

- Improved logging and property assignment in `BaseModules`

---

## [2.0.1] - 2025

### Added

- Enhanced Daikin logging and error handling, including OIDC authorization timeout

### Fixed

- `updateDaikinDevice` returns a detailed result object instead of a boolean
- `dataPointPath`: `null` → `undefined` for API compatibility
- `getTimeUntilNextInterval` fixed to avoid immediate or misaligned polls
- `RateLimiter`: retry on connectivity errors (`ECONNRESET`, timeout, DNS) with exponential backoff

---

## [2.0.0] - 2025

### Added

- Daikin Cloud OIDC integration (Developer Portal authentication)
- TypeScript architecture with static gateways (BRP069A4x, BRP069A61, BRP069A62, BRP069A78, BRP069B4x, BRP069C4x, BRP069C41, BRP069C8x)
- Configurable day/night polling intervals via `node-cron`
- MQTT integrations: Jeedom message format and Home Assistant Discovery
- Post-action refresh modes (1/2/3) and post-action refresh delay
- YAML configuration with strict validation (`configValidator`)
- Validation error documentation (`VALIDATION_ERRORS_DOCUMENTATION_EN.md`, `VALIDATION_ERRORS_DOCUMENTATION_FR.md`)
- Energy consumption metrics and Home Assistant sensor discovery
- Rate limiting with daily quota tracking and cache persistence
- Error handler with retry on transient failures
