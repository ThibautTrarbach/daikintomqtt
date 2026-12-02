# Workflow: local LAN control (Online Controller)

Prefer the classic Daikin Online Controller HTTP API on the LAN when the gateway model is compatible, and fall back to Onecta cloud when LAN is unreachable. Home Assistant MQTT Discovery and the Jeedom MQTT contract stay unchanged.

## Supported models (whitelist, `LanCompatibility.ts`)

Adapter list of [daikin-controller](https://github.com/Apollon77/daikin-controller) (and the old Jeedom plugin DaikinOnlineCtrl):

| Model | LAN HTTP |
|-------|----------|
| `BRP069A41` / `A42` / `A43` / `A44` (Onecta: `BRP069A4x`) | yes |
| `BRP069B41` / `B42` / `B45` (Onecta: `BRP069B4x`) | yes |
| `BRP084A42` (Stylish, `-1` revision suffix accepted) | yes |
| `BRP069C*` / `A61` / `A62` / `A78` | **no** — cloud only (never probed) |
| `BRP072C*` | **no** — needs HTTPS + registered key (`X-Daikin-uuid`), not implemented |

Protocol: plain HTTP port 80 (`/common/basic_info`, `/aircon/get_control_info`, `/aircon/set_control_info`, `/aircon/get_model_info`, …) — same as the Jeedom plugin **DaikinOnlineCtrl**.

- Requests use `node:http` with the official Daikin app headers (`User-Agent: DaikinOnlineController/…`), one socket per request. **Never `fetch()`**: some modules (BRP069A42 fw 4_0_303) answer `HTTP 403` to its forced `user-agent: node` / `sec-fetch-mode` headers.
- Writes are always `GET /aircon/set_control_info?…` with only `pow, mode, stemp, shum, f_rate, f_dir` (the `useGetToPost` + minimal-parameter behaviour that avoids `ret=PARAM NG` on B4x / firmware 1.x).
- Local-only devices read `s_fdir` from `get_model_info` (1 vertical, 2 horizontal, 3 both) and only expose the swing directions the unit supports.
- `BRP084` adapters on firmware ≥ 2.8 and Onecta-generation adapters (`protocol=DGC` in discovery) speak a JSON API (`/dsiot/multireq`) or none at all: **not supported** over LAN.

## Extra features (beyond `set_control_info`)

| Feature | LAN endpoints | Exposed when | Write |
|---------|---------------|--------------|-------|
| Powerful / Econo / Streamer | `adv` of `get_control_info` (`2` powerful, `12` econo, `13` streamer, `/`-combined) | local-only: `en_spmode` of `get_model_info` (bits 1 powerful, 2 econo, 4 streamer — inferred from field samples; absent → powerful only) | `set_special_mode` (`spmode_kind` + `set_spmode`, streamer `en_streamer`); refused by the module (some Emura, daikin-controller #12) → cloud on hybrid, error on local-only |
| Demand control (power limit) | `get_demand_control` (`en_demand`, `mode` 0 fixed / 1 scheduled / 2 auto, `max_pow`) | `dmnd=1` | `set_demand_control`: `off`, `auto`, `fixed` (40–100 %, step 5). `scheduled` is not written (schedule not mapped) |
| Energy | `get_day_power_ex`, `get_week_power_ex`, `get_year_power_ex` (0.1 kWh) | `elec≠0` and the counters answer | read-only, at most every 10 min, converted to the Onecta `consumptionData/electrical` shape (`d` 2 h slots yesterday+today, `w` last+this week Mon–Sun, `m` last+this year) |

Modules never linked to the Daikin cloud do not know the time and refuse energy counters (`ret=NG`): the daemon reads `/common/get_datetime` once and, if `sta=0`, sets it with `/common/notify_date_time` (host UTC time), as pydaikin does.

Local-only devices use the `BRP069B4x` gateway (the LAN cannot tell the exact adapter; B4x is the superset). Only datapoints the unit reports get a value, hence a Jeedom command.

## Discovery (`daikin.local.discovery`)

UDP broadcast `DAIKIN_UDP/common/basic_info` to port 30050 (from port 30000) on each IPv4 interface, at startup then every `probeIntervalMinutes`. Answers are `basic_info` bodies with `mac`.

- `authMode: local`: unknown modules become local-only devices; a known device (`local-{mac}`) that changed IP follows it. `devices` may then be empty.
- Hybrid: only resolves cloud device IPs by gateway MAC (priority: `overrides` > discovery > Onecta `ipAddress`); never adds local-only devices.
- Broadcast does not cross VLANs nor a Docker bridge network (use `network_mode: host`). A bind failure (port 30000 taken) logs a warning and discovery returns nothing.

## Modes

| `daikin.authMode` | Cloud Onecta | LAN |
|-------------------|--------------|-----|
| `developer_portal` / `mobile_app` | yes | optional via `daikin.local` (hybrid) |
| `local` | **no** — client not started | **required** — `daikin.local.devices` must list IPs, or `discovery: true` |

In `local` mode the daemon skips OAuth/mobile auth entirely and only talks HTTP to Online Controller modules.

## Config (`daikin.local`)

```yaml
daikin:
  authMode: local   # or developer_portal / mobile_app with local.enabled
  local:
    enabled: true
    timeoutMs: 5000
    probeIntervalMinutes: 5
    pollIntervalSeconds: 60   # LAN refresh; independent of cloud quota
    discovery: false          # UDP broadcast discovery
    devices:
      - ip: "192.168.1.50"   # local-only (not on Onecta)
    overrides:
      "<cloud-uuid>": "192.168.1.51"  # force LAN IP for a cloud device (hybrid only)
```

| Key | Default | Meaning |
|-----|---------|---------|
| `enabled` | `false` | Master switch (forced `true` when `authMode: local`) |
| `timeoutMs` | `5000` | HTTP timeout |
| `probeIntervalMinutes` | `5` | Re-probe after hybrid LAN failure |
| `pollIntervalSeconds` | `60` | LAN state refresh interval (5–300); **no** Onecta quota |
| `discovery` | `false` | UDP discovery every `probeIntervalMinutes` (see above) |
| `devices` | `[]` | Local-only modules (manual IP); **required** if `authMode: local` without `discovery` |
| `overrides` | `{}` | Cloud UUID → LAN IP |

## Polling: LAN vs cloud / quota

Two independent timers:

| Poller | Interval | Quota | What it does |
|--------|----------|-------|--------------|
| **Cloud** (`cron.ts`) | day/night 15–30 min | `canRefresh()` / Onecta headers | `getDevices(force)` + MQTT |
| **LAN** (`scheduleLocalPolling`) | `pollIntervalSeconds` (default 60 s) | **none** | `device.updateData()` on `local`/`hybrid` with known IP, then MQTT |

- Targets: devices whose meta `accessMode` is `local` or `hybrid` and that have an IP (`getDeviceLocalMeta`).
- `authMode: local`: only the LAN poller runs (no cloud cron, no energy-stats cloud cron).
- Hybrid with cloud quota exhausted: cloud poller skips; **LAN poller keeps running**.
- The LAN poller is **LAN-only**: an unreachable hybrid device is not polled via Onecta by it, and is skipped until `probeIntervalMinutes` has elapsed since the failed probe.
- Post-action / single-device refresh: LAN-capable devices try LAN first without `canRefresh`; the cloud fallback (hybrid) is only taken if `canRefresh(reason)` allows it.
- Unreachable local-only IPs stay pending and are retried by the LAN poller every `probeIntervalMinutes` (new devices are subscribed and get their Jeedom/HA config on discovery).
- LAN writes run inside `enqueueWriteForDevice` and re-read `get_control_info` before `set_control_info`.

## Behaviour

1. **Cloud-only** (model not whitelisted, no override): never call LAN.
2. **Hybrid** (whitelisted + cloud IP, or override): probe LAN → if OK, read/write via LAN; on failure use Onecta (`controlPath: degraded_cloud`) and re-probe later.
3. **Local-only** (`devices` list): identity `local-{mac}` from `/common/basic_info`; no cloud fallback.

Writes always merge full `pow,mode,stemp,shum,f_rate,f_dir` before `set_control_info` (DOC requirement). Special modes and demand control use their own endpoints (see above). Unmappable cloud datapoints (e.g. demand `scheduled`) fall back to cloud on hybrid devices.

## MQTT metadata

Published under `_device` (additive):

| Field | Values | Use |
|-------|--------|-----|
| `accessMode` | `cloud` \| `local` \| `hybrid` | Jeedom badge (capability) |
| `controlPath` | `local` \| `cloud` \| `degraded_cloud` | Active path / diagnostics |

Enums for climate (`on`/`off`, `heating`/`cooling`, …) remain cloud-style so **Jeedom** and **Home Assistant** Discovery keep working.

## Home Assistant

With `integration.homeassistant.enabled: true`, local and hybrid devices use the same `generateHADiscovery` path as cloud devices. Do not change discovery topic shapes for LAN.
