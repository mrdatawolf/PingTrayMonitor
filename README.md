# PingTrayMonitor

A lightweight system-tray app for monitoring connection and process health via MQTT. Sits quietly in your taskbar and turns red the moment something goes wrong.

![Status: green / yellow / red](https://img.shields.io/badge/status-tray%20icon-blue)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

## Features

- **Tray icon color** reflects overall health at a glance — green, yellow, red, or grey (connecting)
- **Connection monitoring** — tracks ping agents publishing latency, packet loss, and last-seen timestamps; ages into yellow then red when reports go stale
- **Process monitoring** — displays pipeline/process status from MQTT status topics; sends desktop notifications on state changes
- **MQTT broker support** — connects to any standard MQTT broker with optional username/password auth
- **Multi-source** — configure multiple project/system sources, each independently tracked
- **Trend indicators** — flags a connection that flapped or saw packet loss recently with a small badge, even if it's green right now
- **Issues-only focus mode** — by default, hides green/stable checks (and fully-healthy multi-location subjects or source sections) so degraded or down items aren't buried; one switch reveals everything
- **Multi-location connection checks** — groups checks of the same circuit/host reported from multiple sites into one subject, so a real outage can be told apart from a localized path issue
- **Remove stale entries** — clear ghost monitors that are no longer publishing, individually or via an automatic "stale entries" review-and-bulk-clean prompt for entries with no update in 24h+

## Screenshots

> Add screenshots here.

## Requirements

- Node.js 22.13+
- An MQTT broker (e.g. Mosquitto, EMQX, HiveMQ)
- Ping/process agents publishing JSON payloads to the expected topics

## Installation

```bash
git clone https://github.com/youruser/PingTrayMonitor.git
cd PingTrayMonitor
npm install
```

## Running in Development

```bash
npm start
# or on Windows:
start.bat
```

## Building

```bash
npm run make
```

Output installers are placed in `dist/`.

### Web Build (GitHub Pages)

```bash
npm run build:web
```

Builds a browser-only version of the UI into `/docs`, suitable for GitHub
Pages ("Deploy from a branch"). The `deploy-pages.yml` workflow runs this
automatically on pushes to `main` and commits the updated `docs/` output.

Browsers can't open raw TCP sockets, and an `https://` page can't open an
insecure `ws://` connection, so the web build always connects via **`wss://`**
regardless of the saved Protocol setting. Point it at a broker that exposes a
TLS WebSocket listener — directly or via a reverse proxy / tunnel (e.g.
Cloudflare Tunnel) — using the **WS Port** / **WS Path** settings.

## Configuration

Open the app and click the gear icon to configure:

| Field | Description |
|---|---|
| **MQTT Host** | Broker hostname or IP |
| **Protocol** *(desktop only)* | Connection scheme — `mqtt`, `mqtts`, `ws`, or `wss` (default: `mqtt`) |
| **MQTT Port** | Broker port for `mqtt`/`mqtts` (default: 1883) |
| **WS Port** | Broker WebSocket port for `ws`/`wss` (default: 9001) |
| **WS Path** | WebSocket path for `ws`/`wss` (default: `/ws`) |
| **Username / Password** | Optional broker credentials |
| **Sources** | One or more `projectId/systemId` pairs with a label and type |

Click **Test Connection** to open a short-lived connection with the current
settings and confirm the broker is reachable before saving.

Settings are persisted to the OS user-data directory
(`app.getPath('userData')`) in the desktop app, or to the browser's
`localStorage` in the [web build](#web-build-github-pages).

### Source Types

| Type | Topic pattern | Behavior |
|---|---|---|
| `connection_status` | `{projectId}/{systemId}/checks/+` | Monitors latency/packet-loss; ages yellow → red when stale |
| `process_status` | `{projectId}/{systemId}/status` | Displays pipeline status directly; sends desktop notification on change |

### Expected Payload Schemas

**connection_status**
```json
{
  "id": "host-identifier",
  "label": "My Server",
  "available": true,
  "latencyMs": 12.4,
  "packetLoss": 0,
  "lastReceived": "2024-01-01T00:00:00.000Z",
  "refreshMinutes": 1,
  "transitions1h": 0,
  "rollingPacketLoss10": 0
}
```

`transitions1h` and `rollingPacketLoss10` are optional trend fields — the
number of up/down flips in the last hour, and the rolling packet-loss
percentage over the last 10 checks. When either is non-zero, a small
lightning-bolt badge appears on the row even if the check is currently
green, so a connection that's up right now but was unstable recently
doesn't look silently fine.

**process_status**
```json
{
  "status": "green",
  "detail": "All jobs completed successfully"
}
```

`status` values: `green`, `yellow`, `red`

### Staleness Logic (connection_status)

| Age vs. refresh interval | Tray color |
|---|---|
| < 3× refreshMinutes | Green |
| 3×–5× refreshMinutes | Yellow |
| > 5× refreshMinutes | Red |

### Multi-Location Connection Checks (`connections/#`)

For a circuit or host that's checked from more than one site (e.g. a WAN
link monitored independently from each branch that depends on it), agents
publish to a broker-wide topic tree:

```
connections/<subjectId>/<projectId>/<systemId>/<id>
```

This is subscribed to automatically and isn't tied to any configured
source — every location publishes its own check of the same `subjectId`.

**Payload** — same shape as `connection_status`, plus `subjectId` /
`subjectLabel`:

```json
{
  "subjectId": "circuit-123",
  "subjectLabel": "Branch A <-> HQ Circuit",
  "id": "checked-from-branch-a",
  "label": "From Branch A",
  "available": true,
  "latencyMs": 12.4,
  "packetLoss": 0,
  "lastReceived": "2024-01-01T00:00:00.000Z",
  "refreshMinutes": 1
}
```

The status panel groups items by `subjectId` into their own section at the
top, with a subject-level dot summarizing all locations:

| Down locations | Subject status | Meaning |
|---|---|---|
| 0 | Green | All locations report it up |
| ≤ 50% | Orange | Likely a path issue local to those reporting locations, not the circuit itself |
| > 50% | Red | Majority down — likely the circuit/subject itself is down |

Orange folds into yellow for the overall tray icon and header dot — only a
majority-down subject (red) is treated as a full outage. If every location
is currently up but one or more flapped recently, the subject shows an
"Up now, but N of M locations flapped recently" note instead.

### Server Heartbeats (`+/+/heartbeat`)

Each reporting server publishes `<projectId>/<systemId>/heartbeat` about once
a minute:

```json
{
  "projectId": "…", "systemId": "…",
  "serverStarted": "2026-09-01T21:12:09.565Z",
  "checks": [{ "id": "ibm_icmp", "type": "icmp", "label": "IBM Server (ICMP)" }],
  "connectionTests": [{ "id": "grayson_fiber_from_vance", "type": "icmp", "label": "…", "subjectId": "grayson_fiber_wan", "subjectLabel": "…" }],
  "publishedAt": "2026-10-16T22:55:00.031Z"
}
```

A heartbeat is **stale** when `publishedAt` is more than 3× the interval old
(`intervalSeconds`, default 60s → 3 minutes). Every check, `/status`, and
`connections/…/<projectId>/<systemId>/…` item published by a server with a
stale heartbeat turns **grey**: it doesn't count toward the tray, header, or
hero status, and it's left out of the multi-location majority vote. Servers
that have never sent a heartbeat keep the old behavior.

A **Servers** section in the status panel shows one row per heartbeat:

| Server status | Meaning | Affects tray |
|---|---|---|
| Green — Online | Heartbeat current, every listed check is reporting | — |
| Yellow — Checks missing | Heartbeat current, but a check in `checks`/`connectionTests` has never published (after a 10-minute grace from `serverStarted`) | Yellow |
| Red — Internet down | Heartbeat stale **and** the subjects that ping this site are down from the other locations (majority rule) | Red |
| Brown — Not reporting | Heartbeat stale but the site still answers pings, or no reachability data — the monitoring service has likely stopped | No |

Which subjects "ping this server's site" is set per source in Settings
(**Reached via**), or by the server itself with an optional
`"siteSubjectIds": ["vance_fiber_wan"]` field in the heartbeat. With more
than one (e.g. fiber + backup link), the site counts as reachable if any of
them is up.

### Arduino LCD (desktop app)

**Settings → Show status on an Arduino LCD** mirrors the status on a 480x320
LCD shield on an Arduino Uno running the
[Super13](https://github.com/mrdatawolf/Super13) screen sketch. It uses the
same rules as the tray icon:

- **Something is red, orange or yellow:** only those items, red first, with why
  and for how long. A `+` after the time means it was already like that when
  the app started.
- **All green:** tiles with each check's latest value, then each check's last
  24 hours, six at a time, and around again. **LCD shows** in Settings limits
  this to **Details** or **History**. Checks at 100% uptime are left out of the
  history unless **LCD history: only below 100% uptime** is turned off. Dark
  parts weren't recorded; **Start history where recording starts** hides the one
  at the start, here and in the History window.
- **Broker unreachable or connecting:** says so instead of showing old data.

Turning it on first checks that the Arduino is there and answers with the right
version of the sketch. If not, it stays off and says what to do. Once on, it
reconnects by itself when unplugged, also after a restart of the app.

The Uno is found by its USB ID. Copies with another USB chip aren't: pick or
type their port in **Arduino serial port**. Checking a port restarts the board
on it. On Linux, `/dev/ttyACM0` and the like can change when things are plugged
in again; the names in `/dev/serial/by-id` don't. On Linux your user also needs
access to serial ports (usually the `dialout` group). `npm run lcd:test` draws a test picture;
turn the setting off first, as only one program can use the Uno at a time.

### Stale Entry Cleanup

If an entry's underlying check hasn't reported in over 24 hours, it's
flagged as a "stale" entry — most likely a decommissioned source whose last
report (or retained message) is just sitting around. A banner appears at
the top of the status view:

> ⚠ N stale entries haven't reported in over a day — Review & Clean

Clicking it opens a review list with each stale entry pre-checked. Uncheck
any you want to keep, then click "Remove Selected" to clear them in one
batch — this clears their retained MQTT message (so they won't reappear on
reconnect) and moves them to the **Blocked Items** panel, where they can be
restored at any time.

## Tech Stack

- [Electron](https://www.electronjs.org/) + [Electron Forge](https://www.electronforge.io/)
- [React 18](https://react.dev/) + [Zustand](https://github.com/pmndrs/zustand)
- [Ant Design](https://ant.design/)
- [MQTT.js](https://github.com/mqttjs/MQTT.js)
- [Vite](https://vitejs.dev/)

## License

[MIT](LICENSE)
