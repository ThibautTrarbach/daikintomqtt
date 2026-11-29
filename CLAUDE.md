# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

The imported `AGENTS.md` above is the canonical guide (stack, conventions, don'ts, where to change what). This file only adds what is needed on top of it.

## What this is

**daikin2mqtt**: a Node.js daemon that bridges Daikin devices (Onecta cloud API and/or LAN Online Controller HTTP) to MQTT, for the Jeedom plugin **daikinRCCloud** and Home Assistant MQTT Discovery. Users install it from the CI-built `release-*` branches, never from source branches.

## Commands

```bash
npm run build                                   # tsc --build + copy src/daikin-cloud/cert → dist/ (noEmitOnError)
npm run run                                     # dev: ts-node src/main.ts (reads ./config/settings.yml or $STORE_DIR)
npm start                                       # node dist/main.js

npm test                                        # build + all unit tests + OAuth smoke + schema check (what CI runs)
npm run lint                                    # ESLint 10 flat config; src/daikin-cloud excluded
npm run test:unit -- localTransport             # unit tests whose file name contains the filter
npx ts-node test/unit/modelResolver.test.ts     # one unit test directly (each file is a standalone script, no framework)
npm run build && node test/unit/apiCoverageAudit.test.js   # loads dist/, must report `configCoverage: complete`
```

`scripts/run-unit-tests.mjs` auto-discovers `test/unit/*.test.{ts,js}`. Tests touching modules that use globals (`config`, `logger`, `cache`) need `/// <reference path="../../src/global.d.ts" />` and stub those globals before importing. CI (`.github/workflows/build-*.yml`) runs `yarn lint` + `yarn test` before publishing `release-*`. With RTK installed, `npx eslint` may be rewritten to `yarn exec` and fail: use `npm run lint` or `./node_modules/.bin/eslint`.

## Big-picture architecture

Read `docs/architecture.md` for the full layer map. The flows that span many files:

- **Startup** (`src/main.ts`): globals (`cache`, `datadir`, `logger`) → `loadGlobalConfig` + `validateConfig` → MQTT connect → clean stale retained topics → `loadDaikinAPI` → `startDaikinAPI` (auth, devices, gateways, `/set` subscriptions, discovery) → `loadCron`. Many modules rely on these **globals** (`global.config`, `global.logger`, `global.mqttClient`, `global.daikinClient`; see `src/global.d.ts`) instead of imports.
- **Device → MQTT**: `gatewayFactory.ts` (`getModels`, cached per device) detects the gateway model (`modelInfo`) → `modelResolver.ts` (exact match, then family pattern) → static `BRP069*` gateway, else `DynamicGateway` (if `system.dynamicFallback`) or `UnsupportedGateway`. Gateways declare `CharacteristicDefinition[]` (reusable packs in `characteristics/catalog.ts`); `BaseModules.convertDaikinDevice()` fills `_`-prefixed keys; `publishToMQTT()` + `converter/logics.ts` emit state and Jeedom/HA definitions.
- **MQTT → device (write path)**: `{topic}/{deviceId}/set` → coalesce (`commandCoalesceMs`) → `applyGatewayEvents` → `CharacteristicWriter` → `enqueueWriteForDevice` (per-device serialization) → `rateLimiter` → PATCH (or LAN `set_control_info`) → optimistic publish → `actionRefresh` post-action GET (gated by `requestBudget.canRefresh()`).
- **Reads**: cloud cron (day/night interval, quota-aware) + WebSocket pushes (`wsUpdateMapper`, mobile_app mode) + independent LAN poller (`src/modules/local/`, no quota).
- **Auth modes** (`daikin.authMode`): `developer_portal` (200 req/day), `mobile_app` (3000 req/day + WebSocket), `local` (no cloud client at all, LAN only; requires `daikin.local.devices`). Hybrid LAN applies only to whitelisted models (`LanCompatibility.ts`) and exposes `accessMode` / `controlPath` under `_device`.

## Gotchas

- `apiCoverageAudit.test.js` imports from `dist/`: always rebuild before running it, otherwise it tests stale code.
- Adding a gateway datapoint usually means touching three places together: the catalog/gateway mapping, the mock device + gateway mock in `apiCoverageAudit.test.js`, and possibly `EXTRA_DEVICE_DATAPOINTS` / `SETTABLE_MISMATCH_EXCEPTIONS` in `apiCoverageAudit.ts` (only for deliberate product decisions).
- Jeedom action logicalIDs follow suffix conventions (`_X_ON`/`_X_OFF`, `_X_Slider`, `_X_Select`) that daikinRCCloud depends on. Renaming keys or changing topic shapes is a breaking contract change (see `docs/workflows/mqtt-contract.md`).
- SystemBridge quota fields and the fixed bridge UUID (`instanceId.ts`) are consumed by daikinRCCloud: do not rename them.
- A new config key needs `config/settings-default.yml`, `types/Daikin2MQTT.d.ts`, `configValidator.ts` **and** both `VALIDATION_ERRORS_DOCUMENTATION_{EN,FR}.md`.
- Version lives in `package.json` (read at runtime as `APP_VERSION`); keep it in sync with both changelogs. Branches `dev`/`alpha`/`beta`/`stable` publish to `release-<branch>`; daikinRCCloud defaults to `release-beta`.
