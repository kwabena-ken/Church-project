# HANDOFF — Cell Offerings Tracker

**Purpose of this document:** to brief any developer or AI agent continuing this project. It records what the project is, what has been built and verified so far, technical decisions made (and why), known issues, and exactly what remains.

**Last updated:** 2026-12-06

---

## 1. Project Context (read this first)

The church operates a **cell system**: the congregation is organized into small groups ("cells", 30+ of them, grouped into zones). Each cell has a leader, and cells meet weekly in homes.

**The Pastor's initiative:** offerings collected from the cells fund the transportation used to bring members to church. The flow is:

1. After a cell meeting, the leader sends the offering to the church's mobile money (momo) number
2. Someone checks the momo messages to confirm receipt
3. On Sunday, the leader is reimbursed the amount in cash

**Why this app exists:** the old process (WhatsApp screenshots → manual Excel entry → Sunday reimbursement) broke down at scale: flooded inboxes, mixed-up momo payments, copy errors, and the biggest pain — **delayed reimbursements** caused by verification lag.

**Critical design principle:** the app **does not move money**. Momo payments go to the church's number exactly as before. The app only **records, verifies and tracks**. This principle should be preserved in any future work.

---

## 2. Current Status: Phases 1–4 COMPLETE and tested

### Phase 4 — Go-Live Readiness & Workflow Improvements (DONE, verified via `server/test.js`)
- **Passwords & first-login security:** `must_change_password` column + forced first-login screen & API enforcement, self-service `POST /api/auth/change-password`, Admin one-click `POST /api/auth/users/:id/reset-password` (auto-generated temp password shown once with Copy button + lockout clearing), optional password on user creation.
- **Role separation:** `PATCH /api/offerings/:id/verify`, `PATCH /api/offerings/:id/reject`, and `POST /api/reimbursements` tightened strictly to `treasurer` only; Admin retains read-only oversight.
- **Admin management:** Full Zone CRUD (`/api/zones`), Cell CRUD + archive/reactivate (`/api/cells`), User edit/deactivate/reactivate + 1-active-leader-per-cell enforcement (with clean leader replacement), tabbed Admin UI (`Offerings | Reimbursements | Zones & Cells | Users`).
- **Clean launch & bulk CSV import:** `node seed.js --clean` (or `SEED_MODE=clean`) for Admin + Treasurer only; `POST /api/cells/import` with `dry_run` preview/validation, atomic transaction commit, and one-time temporary passwords CSV download.
- **Workflow upgrades:** Search/filter on offerings & reimbursements (`q`, `zone_id`, `cell_id`, `status`, `from`, `to`), pure-JS UTF-8 Excel-friendly CSV export endpoints (`/api/offerings/export`, `/api/reimbursements/export`), and Leader **Resubmit** on rejected offerings backed by a partial unique index (`WHERE status != 'rejected'`).
- **Deployment readiness & tests:** Configurable `DB_PATH`, plain-English `DEPLOYMENT.md` (local, Railway, Render), and automated `server/test.js` suite (12 test groups passing).

### Phase 1 — Foundation (DONE, verified)
- Express server (`server/`) with SQLite database (Node.js built-in `node:sqlite`)
- Full schema: `users`, `zones`, `cells`, `offerings`, `reimbursements`, `audit_log` (see `server/src/db.js`)
- Login system: JWT (12h expiry) + bcrypt password hashing
- Role-based access control: `admin`, `treasurer`, `leader`
- Login rate limiting: 5 failed attempts per phone → 10-minute lockout
- General API rate limit: 3000 req/min per server
- Admin user management API: list users, create users (role + cell assignment), deactivate users
- Seed script (`server/seed.js`): 1 admin, 1 treasurer, Zone 1 with 3 sample cells + 3 leaders

### Phase 2 — Core offering flow (DONE, verified)
- **Leader:** submit offering (amount, meeting date, momo transaction ID — unique per payment), view own submissions + live totals, view reimbursement history
- **Treasurer:** pending verification list, verify, reject (reason required, shown to leader), "due for reimbursement" list with total, mark reimbursed
- **Admin:** view all offerings and reimbursements
- **Anti-fraud rules enforced and tested:**
  - Duplicate momo transaction ID → 409 blocked (one payment can only be claimed once)
  - Leader cannot verify/reject/reimburse (403)
  - Submitted offerings are immutable; transitions are pending → verified|rejected; only verified can be reimbursed; only once
  - Rejection without a reason → 400 blocked
  - Every action written to `audit_log`

### Phase 3 — React client (DONE, verified)
- Mobile-first React app (blue/gold theme), built with Vite
- Login page with error handling
- **Leader view:** stats cards (awaiting reimbursement / reimbursed / pending), submit-offering form, tabs for submission history and reimbursement history
- **Treasurer view:** stats cards (pending count / total due), pending verification list with Verify/Reject buttons, reject dialog with reason, due list with "Mark reimbursed", reimbursement history
- **Admin view:** totals and all records
- Production build (`client/dist`) is served automatically by the Express server — single-port deployment

### Testing performed (all manual, via PowerShell `Invoke-WebRequest`)
~30 assertions, ALL PASS:
- Health check; app served at `/` (title check); SPA fallback route works
- Logins for all roles; wrong password → 401
- Rate limiting → 429 on 6th failed attempt
- No token → 401; leader blocked from 6 treasurer/admin endpoints → 403
- Input validation: negative/zero amount, bad date format, short txn ID → 400
- Full happy path: submit → pending → verify → due (correct total) → reimburse → leader sees totals
- Fraud paths: duplicate txn ID (409), self-verify (403), double-verify (400), double-reimburse (409), reimburse rejected offering (400)

---

## 3. Tech Stack & Rationale

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js v24 | Already on the dev machine; single language for server; `node:sqlite` built in |
| Backend | Express 4 | Simple, minimal, widely documented — easy for future maintainers |
| Database | SQLite via `node:sqlite` (built-in module) | **Important decision:** `better-sqlite3` was tried first but fails to build on this machine (no supported Python for node-gyp; no prebuilt binaries for Node 24/win32). `node:sqlite` has zero dependencies and no compilation. It's synchronous like better-sqlite3. NOTE: `node:sqlite` has no `.transaction()` helper — use `db.exec('BEGIN')/COMMIT/ROLLBACK` manually (seed.js does this) |
| Auth | JWT (`jsonwebtoken`) + bcrypt (`bcryptjs` — pure JS, no native build) | Stateless auth, simple; 12h tokens |
| Frontend | React 18 + Vite 5 | Fast build; SPA with role-based views; no router lib — state-based tabs |
| Serving | Express serves `client/dist` in production | One port, one process — simple deployment for a church |
| Client API calls | Thin `fetch` wrapper (`client/src/api.js`) | No axios dependency; token auto-attached; 401 clears session |

**Environment caveats discovered (Windows machine):**
- PowerShell 5.1's `Set-Content -Encoding UTF8` writes a **BOM**, which breaks JSON parsing (Vite failed on package.json). Write JSON files BOM-free (e.g. `[System.IO.File]::WriteAllText` with `UTF8Encoding($false)`).
- `npm install` of native modules (node-gyp) fails: no supported Python on the machine. Avoid native addons (this is why `bcryptjs`, not `bcrypt`).

---

## 4. How to Run

```bash
# Server (from repo root)
cd server
npm install
node seed.js   # only needed once; skips if admin already exists
npm start      # serves app + API at http://localhost:4000

# Client dev mode (optional, hot reload, proxies /api to :4000)
cd client
npm install
npm run dev
```

Seed accounts (password `ChangeMe123!` unless `SEED_ADMIN_PASSWORD` env was set): admin `0000000000`, treasurer `0000000001`, leaders `0200000000`–`0200000002`. **These are test credentials — must be changed before live use (see TODO).**

Test database currently contains sample data (2 offerings, 2 reimbursements, some rejects) from the verification run. For a clean start, delete `server/data.db*` and re-run `node seed.js`.

---

## 5. API Reference (all under `/api`)

Auth: `Bearer <token>` header required except `/auth/login`. Roles: A=admin, T=treasurer, L=leader.

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/auth/login` | — | Login → `{token, user}`; rate limited |
| GET | `/auth/me` | any | Current user |
| GET | `/auth/users` | A | List users |
| POST | `/auth/users` | A | Create user `{name, phone, password(min 8), role, cell_id?}` |
| PATCH | `/auth/users/:id/deactivate` | A | Soft-delete user |
| POST | `/offerings` | L | Submit `{amount, meeting_date (YYYY-MM-DD), momo_transaction_id (6-40 chars, unique)}` |
| GET | `/offerings/mine` | L | Own submissions + totals `{verified, reimbursed, pending}` |
| GET | `/offerings/pending` | T,A | Pending verification queue |
| GET | `/offerings` | T,A | All offerings |
| PATCH | `/offerings/:id/verify` | T,A | pending → verified |
| PATCH | `/offerings/:id/reject` | T,A | pending → rejected `{reason}` |
| GET | `/reimbursements/due` | T,A | Verified, not yet reimbursed + `total_due` |
| POST | `/reimbursements` | T,A | `{offering_id}` → creates payout record |
| GET | `/reimbursements/mine` | L | Own payout history |
| GET | `/reimbursements` | T,A | All payouts |
| GET | `/health` | — | Status check |

## 6. Database Schema (server/src/db.js)

- `users(id, name, phone UNIQUE, password_hash, role CHECK admin|treasurer|leader, cell_id →cells, is_active, created_at)`
- `cells(id, name UNIQUE, zone_id →zones, created_at)`
- `zones(id, name UNIQUE, created_at)`
- `offerings(id, cell_id →cells, submitted_by →users, amount >0, meeting_date, momo_transaction_id UNIQUE, status CHECK pending|verified|rejected, rejection_reason, verified_by →users, verified_at, created_at)`
- `reimbursements(id, offering_id UNIQUE →offerings, paid_to →users, amount >0, paid_by →users, paid_at)`
- `audit_log(id, user_id, action, details, created_at)` — records login, submit, duplicate blocks, verify, reject, reimburse, user management, seed

---

## 7. What's LEFT (suggested order)

### Must-do before live use
1. **Deployment** — host the app so leaders reach it from anywhere (render.com / Railway / a VPS). Notes:
   - Build the client (`cd client && npm run build`), deploy server; it serves `client/dist` automatically (path resolution already verified)
   - Set `JWT_SECRET` env var — the server **refuses to start in production without it**
   - SQLite caution on PaaS: use a persistent volume for `data.db`, or migrate to PostgreSQL (schema is simple; `node:sqlite` calls are basic SQL, portable)
   - HTTPS is handled by most PaaS automatically
2. **Change-password endpoints + UI** — none exist yet. Admins can create users with initial passwords, but users cannot change their own passwords, and admin has no password-reset. **The seeded passwords are the security hole right now.**
3. **Cell/zone management endpoints + UI** — cells/zones can only be created via seed.js right now. Admin needs: create/edit zones, create/edit cells, assign leaders (the user API exists, but no cell/zone CRUD API). The README slightly overstates this — it says admin manages cells; until this TODO is done, only users can be managed via API.
4. **Real data setup** — delete sample cells, create real zones/cells/leaders (via seed or the TODO-3 UI)

### Should-do (soon)
5. **Excel export** — treasurer/admin report export (CSV is trivial; xlsx via a pure-JS lib like exceljs if needed)
6. **Automated tests** — the manual verification checklist in §2 should become a repeatable test script (a single Node script hitting the API, or vitest + supertest)
7. **Audit log viewer UI** — data is recorded but no screen shows it
8. **Weekly report view for admin** — totals per zone/cell per week (SQL aggregation over offerings)
9. **Notification hooks (optional)** — e.g. WhatsApp/Twilio/SMS "your submission was verified" — deliberately deferred; verify with the church's budget first

### Nice-to-have (later)
10. Leader can resubmit from a rejected offering (pre-fill form) — UX only
11. Offline-tolerant submissions (PWA) for areas with poor connectivity
12. Multi-currency support (currently GHS hardcoded in UI strings)

---

## 8. Known Non-Issues / Design Decisions to Preserve

- The app never handles money — momo stays external (deliberate)
- Leader phone number doubles as username (church-friendly; leaders already know phone login patterns from WhatsApp)
- One leader account belongs to exactly one cell (`users.cell_id`); `reimbursements.paid_to` falls back to `offerings.submitted_by` if no active leader is linked to the cell
- Amounts are `REAL` in SQLite and `Number` in JS — fine for GHS at church scale; if precision ever matters, switch to integer pesewas
- The dev-mode JWT fallback secret prints a loud warning; production start is blocked without `JWT_SECRET`

---

## 9. File Map (what lives where)

```
server/
  package.json          — deps: express, cors, bcryptjs, jsonwebtoken (NO native modules)
  seed.js               — seeds admin/treasurer/zone/cells/leaders (idempotent)
  src/
    index.js            — express app; serves ../client/dist if built; SPA fallback
    db.js               — node:sqlite connection + schema creation
    auth.js             — signToken, authenticate, requireRole
    routes/auth.js      — login (rate-limited), me, user CRUD
    routes/offerings.js — submit/mine/pending/all/verify/reject
    routes/reimbursements.js — due/create/mine/all
client/
  package.json          — react, react-dom, vite, @vitejs/plugin-react
  vite.config.js        — dev proxy /api → :4000
  index.html
  src/App.jsx           — ALL views (Login, LeaderHome, TreasurerHome, AdminHome, SubmitOffering, RejectDialog)
  src/api.js            — fetch wrapper, token storage (localStorage)
  src/styles.css        — mobile-first theme
  dist/                 — production build (generated; gitignored)
.gitignore              — node_modules, data.db*, .env, dist
HANDOFF.md              — this file
README.md               — user-facing summary
```

## 10. Suggested First Steps for the Next Agent

1. Read this file fully; then run the app (`cd server && npm start`) and click through as leader → treasurer to see the flow
2. Check whether deployment has been started; if not, deploy (TODO §7.1) with a persistent volume for the DB
3. Build change-password + cell/zone management (TODO §7.2–7.3) — these are the blockers to real usage
4. When touching files on this Windows machine, remember the BOM pitfall (§3) and avoid native npm modules (§3)
