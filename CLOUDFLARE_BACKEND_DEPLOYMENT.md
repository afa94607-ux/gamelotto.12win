# Lottery12KH — Cloudflare Workers + D1 + Durable Objects Architecture & Deployment Guide

## 1. Architecture Report: Local Node.js vs Cloudflare Workers

| Component | Legacy Local (`server.ts`) | Cloudflare Worker (`cloudflare-worker/`) | Compatibility / Adaptation |
|---|---|---|---|
| HTTP Server | `express` + `http.createServer` | Native Workers `fetch()` router (`src/index.ts`) | Adapted to standard Web Request/Response; all `/api/*` routes, payloads, status codes, and headers preserved. |
| Persistence | `fs.writeFileSync` to `data/lottery_server_state.json` | Cloudflare D1 (`lottery12kh-platform`, binding `DB`) | Migrated to relational SQLite tables with integer Riel balances, foreign keys, `UNIQUE` constraints, and atomic `UPDATE ... RETURNING` / `DB.batch()`. |
| Password Hashing | `node:crypto` `scryptSync` + `timingSafeEqual` (`salt:hash`) | `node:crypto` `scryptSync` + `timingSafeEqual` via `nodejs_compat` | **Unchanged** — existing `scrypt` password hashes work identically without resetting any passwords. |
| Sessions & Auth | In-memory + JSON `sessions` map, `HttpOnly` cookies + `X-Admin-Token` / `X-Player-Token` / `Bearer` | D1 `sessions` table + same cookies (`SameSite=None; Secure` on HTTPS) & headers | Preserved identically; `/api/auth/admin/session` always returns JSON (`401` when unauthenticated, never HTML). |
| Real-Time & Clock | `ws.WebSocketServer` + `setInterval(..., 200)` | Durable Object `LotteryRoom` with SQLite storage, WebSocket Hibernation, and `alarm()` | Adapted so countdown, 12-step draw reveal, and round resets run reliably even when no clients are connected or isolates recycle. |
| Round Settlement | In-memory `settledRoundIds` Set | D1 `settled_rounds` table (`INSERT OR IGNORE`) + atomic `WHERE status = 'pending'` | Prevents duplicate settlement or double payouts across concurrent requests or restarts. |
| Frontends | Vite + React (`1-lottery12kh-game-page`, `2-lottery12kh-admin-panel`) | Static builds with `VITE_API_BASE_URL` pointing to `lottery12kh-api` | **Unchanged UI/design**; `src/utils/apiConfig.ts` and `realtimeSync.ts` already support `VITE_API_BASE_URL` and `VITE_WS_URL`. |

---

## 2. Cloudflare Free-Tier Limits & Capacity Notes

- **Cloudflare Workers (Free)**: 100,000 requests/day, 10 ms CPU time per HTTP invocation.
  - Note: `scryptSync` password verification is CPU-intensive; monitor CPU time in `wrangler tail` under concurrent logins.
- **Cloudflare D1 (Free)**: 5 GB storage, 5,000,000 rows read/day, 100,000 rows written/day.
- **Durable Objects with SQLite Storage (Free)**: Supported on Free plan (`new_sqlite_classes`); subject to daily request and SQLite row read/write quotas. To conserve free-tier requests, `LotteryRoom` only schedules 1-second `alarm()` ticks while at least 1 WebSocket client is connected; when 0 clients are connected, it schedules a single alarm at `roundEndTimestamp + 1100ms`.
- **No paid services** are enabled or required for local/staging testing.

---

## 3. Local Development Commands (VS Code)

1. **Legacy Local Backend + Game Page (`http://127.0.0.1:3001/`)** — preserved unchanged:
   ```powershell
   cd C:\Users\Admin\Desktop\1-lottery12kh-game-page
   npm.cmd run dev
   ```
2. **Admin Panel (`http://127.0.0.1:5174/`)** — preserved unchanged (proxies `/api` and `/ws` to `VITE_BACKEND_URL`, default `http://127.0.0.1:3001`, or set `VITE_BACKEND_URL=http://127.0.0.1:8787` to test against the Worker):
   ```powershell
   cd C:\Users\Admin\Desktop\2-lottery12kh-admin-panel
   npm.cmd run dev
   ```
3. **New Cloudflare Worker Backend (`http://127.0.0.1:8787/`)** — isolated local D1:
   ```powershell
   cd C:\Users\Admin\Desktop\1-lottery12kh-game-page\cloudflare-worker
   npm.cmd run d1:migrate:local
   npm.cmd run dev
   ```
4. **Run Automated Tests**:
   - Legacy backend E2E: `cd C:\Users\Admin\Desktop\1-lottery12kh-game-page; npm.cmd test`
   - Cloudflare Worker + D1 + DO E2E: `cd C:\Users\Admin\Desktop\1-lottery12kh-game-page\cloudflare-worker; npm.cmd test`

---

## 4. Staging & Production Deployment Steps (Requires Explicit Approval)

> **DO NOT run remote migrations, deploy Workers, or import data without explicit user authorization.**

### Step 1: Apply D1 Migrations Remotely (after approval)
```powershell
cd C:\Users\Admin\Desktop\1-lottery12kh-game-page\cloudflare-worker
npx.cmd wrangler d1 migrations apply lottery12kh-platform --remote
```

### Step 2: Deploy `lottery12kh-api` Worker (after approval)
```powershell
cd C:\Users\Admin\Desktop\1-lottery12kh-game-page\cloudflare-worker
npx.cmd wrangler deploy
```
Note the deployed Worker URL (e.g., `https://lottery12kh-api.<subdomain>.workers.dev`).

### Step 3: Configure Frontend Environment Variables & Redeploy Frontends (after approval)
Set `VITE_API_BASE_URL` (and optionally `VITE_WS_URL`) to the deployed `lottery12kh-api` URL when building:
- Game Page (`1-lottery12kh-game-page`): `VITE_API_BASE_URL=https://lottery12kh-api.<subdomain>.workers.dev`
- Admin Panel (`2-lottery12kh-admin-panel`): `VITE_API_BASE_URL=https://lottery12kh-api.<subdomain>.workers.dev`

Ensure `ALLOWED_ORIGINS` in `cloudflare-worker/wrangler.jsonc` includes both deployed frontend origins (e.g., `https://gamelotto-12win.afa94607.workers.dev` and the deployed Admin Panel URL).

---

## 5. Safe Data Migration & Rollback Plan

1. **Source Backup**: `C:\Users\Admin\Documents\Lottery12KH-Backup\` (kept strictly private, never committed to GitHub).
2. **Pre-Import Validation**:
   - Export/verify record counts for `players`, `admins`, `bet_records`, `transactions`, `lottery_history`, `audit_logs`, and `platform_settings`.
   - Verify no duplicate `username` (case-insensitive), `id`, or `reference_id` values.
   - Verify total player balances and settled bet payouts reconcile with transaction history.
3. **Migration Rules**:
   - Preserve original `id`, `passwordHash` (`salt:hash`), integer `balance`, `bet_records`, `transactions`, and `lottery_history`.
   - **Do NOT migrate active `sessions`** — require fresh login for all admins and players after production cutover.
   - Execute import inside batched SQL transactions (`wrangler d1 execute lottery12kh-platform --remote --file=...`) after taking a D1 export snapshot (`wrangler d1 export lottery12kh-platform --remote`).
4. **Rollback Plan**:
   - If any issue occurs after cutover:
     1. Point `VITE_API_BASE_URL` back or restore previous Worker deployment (`wrangler rollback`).
     2. Restore D1 from the pre-cutover `wrangler d1 export` snapshot or fall back to the local/tunneled `server.ts` using the untouched JSON backup.
