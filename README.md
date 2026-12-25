<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ali-haider-logo-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/ali-haider-logo-light.png" />
  <img src="docs/assets/ali-haider-logo-light.png" alt="Ali Haider Industries Logo" width="240" />
</picture>

# WeaveSync SCADA

**Real-Time IIoT Telemetry, OEE Analytics & Hardware Data Logger for Picanol Air-Jet Weaving Looms**  
*Ali Haider Industries · SITE Area, Karachi*

[![Live Production](https://img.shields.io/badge/Production-ali--haider--industries.vercel.app-0f172a?style=flat-square&logo=vercel)](https://ali-haider-industries.vercel.app/)
[![Next.js 16](https://img.shields.io/badge/Next.js-16.3-black?style=flat-square&logo=next.js)](https://nextjs.org/)
[![React 19](https://img.shields.io/badge/React-19.2-149eca?style=flat-square&logo=react)](https://react.dev/)
[![Supabase](https://img.shields.io/badge/Database-Supabase%20PostgreSQL-3ecf8e?style=flat-square&logo=supabase)](https://supabase.com/)
[![ESP-IDF v5.3](https://img.shields.io/badge/Firmware-ESP--IDF%20v5.3%20(WT32--ETH01)-e7352c?style=flat-square&logo=espressif)](firmware/ldl-wt32/README.md)

</div>

---

## Overview

**WeaveSync SCADA** is an industrial monitoring and production analytics platform built for textile weaving floors. It replaces clipboard rounds and end-of-shift manual logs with **live, optically isolated hardware telemetry** directly from Picanol looms (`PIC-427708` OmniPlus-i pilot and scalable fleet), streaming machine speed, pick counts, stop causes, and shift OEE to supervisors in real time.

### What It Solves
* **Zero Blind Spots on the Loom Floor:** Immediately flags stopped machines, classifies cause (`FILLING`, `WARP`, `SELVEDGE`, `OTHER`), tracks live stoppage duration, and prompts floor supervisors for root-cause codes (`ART`, `KNT`, `ELE`, `MEC`, `BST`, `DOF`, `OLS`) once a stop exceeds 5 minutes.
* **Strict Zero-Mock Reliability:** No phantom looms or invented averages. Unmeasured shift efficiency displays `—`, and machines silent for >60s automatically switch to `OFFLINE` with `0` RPM based strictly on server receive time.
* **Industrial Electrical & Network Safety:** Reads 24V–26V Picanol `XP_CBMP_P9` signals through galvanic PC817 optocouplers over wired Ethernet (`WT32-ETH01`), backed by NOR-flash buffering on the node and an optional Local LAN persistence fallback (`data/local_store.json`) on the server.

---

## System Architecture

```mermaid
flowchart LR
    Loom["Picanol Loom<br/>XP_CBMP_P9 (24–26V)"] -->|"2.2kΩ Series Resistors<br/>PC817 Optocouplers (3.3V)"| MCU["WT32-ETH01 Logger<br/>ESP-IDF v5.3 (ldl-wt32)"]
    MCU -->|"Flash Ring Outbox +<br/>1s CRC Journal"| MCU
    MCU -->|"HTTPS POST /api/ingest/v1/batch<br/>Authorization: Bearer &lt;token&gt;"| API["Next.js 16 API<br/>(Vercel / Local Server)"]
    API -->|"Zod + SHA-256 Auth +<br/>ingest_message() RPC"| DB[("Supabase PostgreSQL<br/>Strict RLS")]
    API -.->|"Offline LAN Pilot<br/>Fallback"| Local[("local_store.json<br/>Atomic Disk Store")]
    DB -->|"Realtime + Paginated<br/>Shift Counters"| UI["WeaveSync Dashboard<br/>(/ &amp; /analytics)"]
```

---

## Key Features

* **Weaving Shed Floor Matrix (`/`):** Live grid of connected looms sorted by loom number, status filter chips (`All`, `Running`, `Stopped`, `Long stop >5m`), instant search, in-card **Configure Loom** modal (`409` conflict checks on duplicate loom numbers), and **Assign Reason** modal for >5m stoppages.
* **Loom Inspection & Pin Diagnostics:** Per-machine operational overview, live `XP_CBMP_P9` optocoupler pin inspector (`PI_STRT`, `PI_PP`, `PI_WD`, `PI_FD`), and shift stoppage history.
* **Shift Production Analytics (`/analytics`):** Real-time Shift A (`08:00–20:00 PKT`) and Shift B (`20:00–08:00 PKT`) KPIs, Equipment Effectiveness (OEE), Downtime Pareto breakdown (`Recharts`), `CMPX` (stops per $10^5$ picks), `MTBF`, and `MTTR`.
* **Production ESP-IDF Firmware (`firmware/ldl-wt32`):**
  * Dedicated ESP32 `PCNT` hardware pick pulse counter + 20ms debounce + stop classifier (`FILLING > WARP > SELVEDGE > OTHER`).
  * 256 KB NOR-flash counter journal (max ~1s pick loss on power cut) + 640 KB flash outbox with automatic `replayed: true` recovery and UUIDv7 deduplication.
  * SNTP clock sync, serial console (`ldl>`), built-in device web status page (`http://<device-ip>/`), LED diagnostics, and HTTPS OTA with bootloader rollback.
* **Security & Hardening:** Per-device SHA-256 hashed Bearer tokens (`devices`), strict Supabase Row-Level Security (`007_rls_security_hardening.sql`), `ADMIN_API_KEY` gating for `DELETE`, cross-site CSRF protection (`sec-fetch-site`) + bounded request bodies (`413`) + rate limiting on `/api/operator/*`, and tight Content-Security-Policy headers.

---

## Repository Structure

| Path | Description |
| :--- | :--- |
| [`src/app/`](src/app/) | Next.js 16 App Router pages (`/`, `/analytics`, `/maintenance`), metadata routes (`robots.ts`, `manifest.ts`), error boundaries, and API handlers (`/api/ingest/v1/batch`, `/api/live/state`, `/api/operator/*`). |
| [`src/contexts/TelemetryContext.tsx`](src/contexts/TelemetryContext.tsx) | Dual-mode telemetry state provider (`CLOUD_LIVE` Supabase Realtime + paginated counters, and `LOCAL_LAN` polling fallback). |
| [`src/views/`](src/views/) & [`src/components/`](src/components/) | Industrial SCADA dashboard views, `MachineMatrixGrid`, `KpiCard`, `Header`, and `HardwarePinInspector`. |
| [`src/lib/contract/`](src/lib/contract/) | Data Contract v1 Zod schemas, UUIDv7 validator/generator, and 5-minute clock-skew guard. |
| [`src/lib/ingest/`](src/lib/ingest/) | Framework-agnostic ingest pipeline (`auth.ts`, `validate.ts`, `rateLimit.ts`, `supabaseStore.ts`, `legacy.ts`). |
| [`src/lib/localStore.ts`](src/lib/localStore.ts) | Atomic disk-persisted local store (`data/local_store.json`) for offline LAN pilot mode. |
| [`firmware/ldl-wt32/`](firmware/ldl-wt32/README.md) | Production ESP-IDF v5.3 C firmware for WT32-ETH01 + Unity host unit test suite. |
| [`contract/v1/`](contract/v1/README.md) | Shared Data Contract v1 specification and golden JSON fixtures tested by both backend and firmware. |
| [`supabase/migrations/`](supabase/migrations/) | PostgreSQL schemas, `ingest_message` / `provision_device` RPCs, and RLS hardening migrations (`001`, `006`, `007`). |
| [`scripts/`](scripts/) | CLI tools for device token provisioning (`provision-device.mjs`), HTTP batch simulation (`sim-http.mjs`), and pilot checks. |
| [`tests/`](tests/) | Vitest test suites covering contract schemas, ingest auth/dedup/skew, operator routes, shift windows, and firmware events. |

---

## Setup & Deployment

### 1. Database Setup (Supabase)
Apply these migrations in order in the Supabase **SQL Editor** (all are idempotent once `001` is applied):
1. [`supabase/migrations/001_initial_schema.sql`](supabase/migrations/001_initial_schema.sql) — core tables (`looms`, `loom_live_state`, `loom_minute_counters`, `loom_events`, `downtime_logs`, `long_stop_declarations`, `gateway_health`).
2. [`supabase/migrations/006_contract_v1.sql`](supabase/migrations/006_contract_v1.sql) — `devices` (token hash registry), `device_health`, monotonic ordering columns, `ingest_message(jsonb, timestamptz)`, and `provision_device(...)`.
3. [`supabase/migrations/007_rls_security_hardening.sql`](supabase/migrations/007_rls_security_hardening.sql) — enforces `service_role`-only write RLS policies across all 7 tables, adds shift/downtime indexes, and ensures `supabase_realtime` publication membership.
4. `008_enterprise_scada_hardening.sql`, then `009_security_lockdown.sql` — weavers, audit log, replay ledger, and sign-in required for reads.
5. [`supabase/migrations/010_trends_maintenance_lines.sql`](supabase/migrations/010_trends_maintenance_lines.sql) — shed line per loom, hourly rollup for trend graphs and running hours, maintenance plans and service records. Apply it **before** deploying the matching app version.
6. [`supabase/migrations/011_loom_rename.sql`](supabase/migrations/011_loom_rename.sql) — lets a loom's serial number be changed after it has data; loggers still sending the old serial stay accepted.

> **Note:** `002_downtime_trigger.sql` and `005_factory_state_rpc.sql` reference older table shapes and should **not** be applied.

### 2. Environment Variables
Copy [`.env.example`](.env.example) to `.env.local` for local runs, or set these in **Vercel → Project Settings → Environment Variables**:

| Variable | Scope | Purpose |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_ENABLE_SUPABASE` | Client + Server | `"true"` for Cloud Live Supabase mode; `"false"` for Local LAN mode. |
| `NEXT_PUBLIC_SUPABASE_URL` | Client + Server | Your Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Client + Server | Supabase public `anon` key (read-only via RLS). |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server only** | Required for `POST /api/ingest/v1/batch` and `/api/operator/*` DB writes. Never prefix with `NEXT_PUBLIC_`. |
| `ADMIN_API_KEY` | **Server only** | Required header `x-admin-key` for `DELETE /api/ingest/v1/batch`. |
| `OPERATOR_API_KEY` | **Server only** | Optional `x-operator-key` / Supabase user JWT enforcement on `/api/operator/*`. |
| `LEGACY_INGEST_KEY` | **Server only** | Optional opt-in key (`x-weavesync-key`) for pre-contract LAN pilot frames (local store only). |
| `DEMO_MODE` | **Server only** | Set `"true"` only to seed a labelled `DEMO-0001` demo machine locally; keep `"false"` in production. |

### 3. Run Locally
```bash
npm install
npm run dev      # http://localhost:3000
# or production build:
npm run build && npm start
```

---

## Device Ingest (`Data Contract v1`)

Loggers (`firmware/ldl-wt32`) POST up to **50 envelopes** (max 256 KB) to `POST /api/ingest/v1/batch` with `Authorization: Bearer <device token>` and `{ deviceId, envelopes }`. Supported envelope schemas: `ahi.loom.state/1.0`, `ahi.loom.event/1.0`, `ahi.loom.counters/1.0`, `ahi.device.health/1.0`.

| Status | Meaning | Device Behavior |
| :--- | :--- | :--- |
| `200` | `{ serverTime, results: [{ msgId, status, reason? }] }` (`stored` \| `duplicate` \| `rejected`) | Delete `stored` / `duplicate`; log & delete `rejected` |
| `400` | Malformed JSON or invalid batch shell | Fix firmware payload |
| `401` | Missing/invalid/disabled token or mismatched `deviceId` | Back off 5 min |
| `413` | >50 envelopes or body >256 KB | Split batch |
| `429` | >120 requests/min per device | Back off |
| `503` | Database unavailable / unconfigured | Keep buffered in flash, retry 2s–5min |

**Server Guarantees:** Deduplicates globally on UUIDv7 `msgId`, enforces `machineId` binding per device token, marks timestamps >5 min in the future as `ESTIMATED` using server `receivedAt`, computes machine liveness strictly from `looms.last_heartbeat_at`, and advances `loom_live_state` monotonically on `(hw_ts, bootId, seq)` with `replayed=false`.

### Provisioning a Hardware Logger
1. Run [`scripts/provision-device.mjs`](scripts/provision-device.mjs) once per WT32-ETH01 board (using its 12-char lowercase hex Ethernet MAC):
   ```bash
   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
     node scripts/provision-device.mjs --device e0e2e6aabbcc --machine PIC-427708 --loom-number 1
   ```
2. Flash [`firmware/ldl-wt32`](firmware/ldl-wt32/README.md) and configure over serial (`115200 8N1`):
   ```text
   ldl> set url https://ali-haider-industries.vercel.app
   ldl> set token <printed-device-token>
   ldl> set machine PIC-427708
   ldl> reboot
   ```
3. **WT32-ETH01 Pin Mapping (`board_wt32_eth01.h`, active-low PC817 @ 3.3V):**  
   `PI_STRT` → `GPIO 36` · `PI_PP` (`PCNT`) → `GPIO 4` · `PI_WD` → `GPIO 32` · `PI_FD` → `GPIO 33` · `PI_LD` → `GPIO 35` · `Status LED` → `GPIO 2` *(use 1.5kΩ–2.2kΩ 0.5W resistors on the 26V opto inputs; keep RS-422 pins 1–5 disconnected)*.

---

## Testing & Simulation

```bash
# Web / API / Contract tests (Vitest — 80 tests)
npm test

# Lint, TypeScript & Production Build
npm run lint
npx tsc --noEmit
npm run build

# Simulate a live provisioned logger (supports --dup, --replay, --skew)
SIM_DEVICE_TOKEN=<token> node scripts/sim-http.mjs \
  --url https://ali-haider-industries.vercel.app \
  --device e0e2e6aabbcc --machine PIC-427708 --ticks 20
```

To run the pure-C firmware unit tests (`34` Unity tests validating CRC32, UUIDv7, NOR-flash rings, stop classifier, and golden contract files), see [`firmware/ldl-wt32/README.md`](firmware/ldl-wt32/README.md).
