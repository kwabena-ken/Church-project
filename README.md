# Cell Offerings Tracker

A simple, secure web app that helps a church track the offerings collected from its various cells and manage the reimbursements used for member transportation.

## The Problem

The church's cell system funds transportation for members through cell offerings. The old process had major weaknesses:

- Cell leaders sent payment screenshots via WhatsApp to one person, whose inbox became flooded and messy
- The church's mobile money number receives all kinds of payments, making verification overwhelming
- Offerings were manually copied into an Excel sheet, leading to errors, duplicates and missing entries
- Any delay in verification delayed Sunday reimbursements

## The Solution

The app replaces the WhatsApp + Excel workflow with one structured system. It does **not** move money — momo payments still go to the church's number as before. The app only **tracks and verifies**.

- **Cell leaders** log in and submit each offering with the amount, meeting date, and the unique **momo transaction ID** from their payment SMS. Duplicate active transaction IDs are blocked automatically. If the treasurer rejects a submission (e.g. wrong amount), leaders can click **Resubmit** to fix and resubmit it cleanly. Leaders see their live status and reimbursement history.
- **Treasurer** verifies or rejects pending submissions (with a reason the leader can see), marks verified offerings as reimbursed on Sunday, and can search, filter, and download CSV reports. **Only the Treasurer** can verify, reject, or reimburse offerings.
- **Admin** has read-only oversight of totals, offerings, and reimbursements (with search, filters, and CSV export), and manages **Zones, Cells, Users, Bulk CSV Import, and Password Resets**.

## Features

- **Strict role separation:** Leader, Treasurer, and Admin — only the Treasurer can verify, reject, or reimburse offerings
- **Password & first-login security:** Every user can change their own password; Admins can reset forgotten passwords (auto-generating a one-time temporary password with Copy button and clearing login lockouts); newly created or reset accounts must set a personal password before using the app
- **Full Zone, Cell & User lifecycle:** Create/rename zones, create/rename/move/archive cells, create/edit/deactivate/reactivate users, enforce 1 active leader per cell with clean leader replacement, and preserve all historical records
- **Bulk CSV Import:** Download a CSV template, preview/validate rows before committing, create zones/cells/leaders in one transaction, and download a one-time CSV of temporary passwords
- **Search, Filters & CSV Reports:** Filter offerings and reimbursements by text, zone, cell, status, and date range, then download Excel-friendly UTF-8 CSV reports
- **Resubmit rejected offerings:** Leaders can one-click pre-fill and resubmit rejected submissions (reusing the same transaction ID after rejection while still blocking duplicate active claims)
- **Mobile-first design** with JWT auth, bcrypt hashing, login lockout protection, and full audit logging

## Tech Stack

- **Frontend:** React + Vite (mobile-first)
- **Backend:** Node.js + Express
- **Database:** SQLite (Node.js built-in `node:sqlite`, zero native dependencies)
- **Auth:** JWT + bcryptjs

## Getting Started

### Prerequisites

- Node.js v22.5+ (built-in `node:sqlite` module required)

### Local Quick Start (Sample Data)

```bash
# 1. Build the client
cd client
npm install
npm run build

# 2. Install server dependencies
cd ../server
npm install

# 3. Seed sample accounts (admin, treasurer, 1 sample zone + 3 sample cells)
node seed.js

# 4. Start the server
npm start
```

The app runs at `http://localhost:4000`.

### Clean Launch (No Sample Data)

For real church setup without sample zones/cells:

```bash
cd server
SEED_ADMIN_PHONE=0244000001 \
SEED_TREASURER_PHONE=0244000002 \
SEED_ADMIN_PASSWORD=TempStartPassword1! \
node seed.js --clean
```

Both accounts are flagged to set a personal password on first login. From there, sign in as Admin and use **Zones & Cells → Bulk CSV Import** to import your real church structure.

### Client Development (Optional)

To work on the React UI with hot reload:

```bash
cd client
npm install
npm run dev
```

### Automated Tests

Run the full API and database migration test suite:

```bash
cd server
npm test
```

## Sample Seed Accounts (`node seed.js`)

All sample accounts use `ChangeMe123!` by default (override with `SEED_ADMIN_PASSWORD`). Use `node seed.js --clean` before going live.

| Role | Phone |
|---|---|
| Admin | 0000000000 |
| Treasurer | 0000000001 |
| Leaders | 0200000000 - 0200000002 |

## Project Structure

```
├── server/
│   ├── src/
│   │   ├── index.js                # Express entry point, serves client/dist in production
│   │   ├── db.js                   # SQLite schema, DB_PATH config, idempotent migrations
│   │   ├── auth.js                 # JWT signing, live user/must_change_password checks, role middleware
│   │   ├── utils.js                # Temp password generator, audit logger, pure-JS CSV parser/builder
│   │   └── routes/
│   │       ├── auth.js             # Login, change-password, reset-password, user CRUD/reactivate
│   │       ├── zones.js            # Zone list, create, rename
│   │       ├── cells.js            # Cell CRUD/archive & bulk CSV import
│   │       ├── offerings.js        # Submit, resubmit, search/filter, CSV export, verify/reject
│   │       └── reimbursements.js   # Due list, mark reimbursed, search/filter, CSV export
│   ├── seed.js                     # Sample seed or --clean production seed
│   └── test.js                     # Automated Phase 4 API & migration test suite
├── client/
│   └── src/
│       ├── App.jsx                 # Login, Leader, Treasurer & Admin dashboards
│       ├── api.js                  # Fetch & CSV download helpers
│       ├── utils.js                # Formatting, CSV & clipboard helpers
│       ├── styles.css              # Mobile-first theme
│       └── components/
│           ├── PasswordModals.jsx  # Force change password, change password & one-time temp password modals
│           ├── OfferingsFilterBar.jsx # Search, zone/cell/status/date filters & CSV export
│           ├── AdminZonesCells.jsx # Zone/cell management & bulk CSV import UI
│           └── AdminUsers.jsx      # User management, leader replacement & password reset UI
├── DEPLOYMENT.md                   # Step-by-step local, Railway & Render deployment guide
└── HANDOFF.md                      # Developer handoff & architecture notes
```

## Deployment Guide

When you are ready to host the app online (e.g. on **Railway** or **Render**), see **[DEPLOYMENT.md](./DEPLOYMENT.md)** for a complete step-by-step guide covering:

1. Setting `JWT_SECRET` and `DB_PATH` (on a persistent volume)
2. Running `node seed.js --clean`
3. Building the client (`cd client && npm run build`)
4. Deploying on Railway or Render with automatic HTTPS
