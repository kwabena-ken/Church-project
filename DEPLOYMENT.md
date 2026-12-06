# Deployment Guide — Cell Offerings Tracker

This guide explains, in plain English, how to run the **Cell Offerings Tracker** locally for free today and how to put it online on **Railway** or **Render** whenever you are ready.

> **Core rule preserved:** The app never moves money. Mobile money payments stay external to the church's number — the app only records, verifies, and tracks them.

---

## Before Going Live (Checklist)

You only need four things to launch cleanly:

1. **Choose a secret key (`JWT_SECRET`)** — a long random string (e.g., 32+ random characters) used to sign login sessions. The server refuses to start in production mode without it.
   - Tip: generate one with:
     ```bash
     node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
     ```
2. **Choose where the database file is stored (`DB_PATH`)** — by default it saves to `server/data.db`. On cloud hosts like Railway or Render, point `DB_PATH` to a **persistent disk/volume** (e.g. `/data/data.db`) so your records are never wiped on redeploy.
3. **Build the frontend** (`cd client && npm install && npm run build`) so Express serves the production UI automatically from `client/dist`.
4. **Run a clean seed** (`node seed.js --clean`) to create **only** your real Admin and Treasurer accounts (no sample zones or cells). Both accounts will be forced to set a personal password on first login.

---

## Option A: Run Locally (Zero Monthly Cost)

Great for testing or running on a church office computer:

```bash
# 1. Build the client
cd client
npm install
npm run build

# 2. Install server dependencies
cd ../server
npm install

# 3. Clean seed (Admin + Treasurer only, no sample cells)
SEED_ADMIN_PHONE=0244000001 \
SEED_TREASURER_PHONE=0244000002 \
SEED_ADMIN_PASSWORD=TempStartPassword1! \
node seed.js --clean

# 4. Start the server
JWT_SECRET=replace-with-a-long-random-secret npm start
```

Open `http://localhost:4000`, log in as Admin, set your personal password, then go to **Zones & Cells → Bulk CSV Import** to import all your church's zones, cells, and leaders in one upload!

---

## Option B: Deploy on Railway (Recommended — Easiest)

1. Push your repository to GitHub (if not already pushed).
2. Sign in to [railway.app](https://railway.app) and click **New Project → Deploy from GitHub Repo**.
3. Select this repository.
4. **Attach a Persistent Volume** (very important so SQLite data persists):
   - In your Railway service → **Volumes → Add Volume**.
   - Set the **Mount Path** to `/data`.
5. **Configure Build & Start Commands** (Service Settings):
   - **Build Command:** `npm --prefix client install && npm --prefix client run build && npm --prefix server install`
   - **Start Command:** `npm --prefix server start`
6. **Set Environment Variables** (Variables tab):
   - `NODE_ENV` = `production`
   - `JWT_SECRET` = *(paste a 32+ character random secret)*
   - `DB_PATH` = `/data/data.db`
   - *(Optional for first-time seeding)* `SEED_ADMIN_PHONE`, `SEED_TREASURER_PHONE`, `SEED_ADMIN_PASSWORD`
7. **Seed your Admin & Treasurer once** using Railway's Shell / CLI:
   ```bash
   cd server && node seed.js --clean
   ```
8. Generate a public domain in Railway (**Settings → Networking → Generate Domain**) — Railway gives you HTTPS automatically.
9. Log in as Admin, set your personal password, and bulk-import your real zones, cells, and leaders via CSV.

---

## Option C: Deploy on Render

1. Sign in to [render.com](https://render.com) and click **New → Web Service**.
2. Connect your GitHub repository.
3. Choose **Node** as the Runtime (Node 22.5+ is required for built-in `node:sqlite`; set `NODE_VERSION=22` in Environment Variables if needed).
4. **Configure Commands:**
   - **Build Command:** `npm --prefix client install && npm --prefix client run build && npm --prefix server install`
   - **Start Command:** `npm --prefix server start`
5. **Add a Persistent Disk** (in Render Dashboard → **Disks → Add Disk**):
   - **Mount Path:** `/var/data`
   - **Size:** `1 GB` (more than enough for years of church offering records)
6. **Add Environment Variables:**
   - `NODE_ENV` = `production`
   - `NODE_VERSION` = `22`
   - `JWT_SECRET` = *(paste a 32+ character random secret)*
   - `DB_PATH` = `/var/data/data.db`
   - *(Optional for first-time seeding)* `SEED_ADMIN_PHONE`, `SEED_TREASURER_PHONE`, `SEED_ADMIN_PASSWORD`
7. After the first deploy completes, open Render's **Shell** tab and run once:
   ```bash
   cd server && node seed.js --clean
   ```
8. Visit your Render `https://...onrender.com` URL, sign in as Admin, set your personal password, and upload your CSV of zones, cells, and leaders!

---

## Backups

Because all data lives in a single SQLite database file (`DB_PATH`, default `server/data.db`), backing up your entire church record is as simple as copying that file (and exporting CSV reports from the **Offerings** and **Reimbursements** tabs anytime).
