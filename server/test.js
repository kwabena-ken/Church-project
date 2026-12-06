const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SERVER_DIR = __dirname;
const PORT = 4567;
const BASE = `http://127.0.0.1:${PORT}/api`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'church-offerings-test-'));
const testDbPath = path.join(tmpDir, 'test.db');

let passed = 0;
let serverProc = null;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

async function req(method, endpoint, { token, body, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders || {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${endpoint}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON e.g. CSV */ }
  return { status: res.status, headers: res.headers, buf, text, json };
}

async function waitForHealth(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server did not become healthy in time');
}

async function run() {
  console.log('\nRunning Phase 4 Automated Test Suite...\n');

  // 1. Test legacy DB migration first (in a separate temp DB file)
  await test('Legacy database migrates cleanly (adds columns & relaxes offerings UNIQUE)', () => {
    const legacyDbPath = path.join(tmpDir, 'legacy.db');
    const legacy = new DatabaseSync(legacyDbPath);
    legacy.exec(`
      CREATE TABLE zones (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE cells (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, zone_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), FOREIGN KEY (zone_id) REFERENCES zones(id));
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin','treasurer','leader')), cell_id INTEGER, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE offerings (id INTEGER PRIMARY KEY AUTOINCREMENT, cell_id INTEGER NOT NULL, submitted_by INTEGER NOT NULL, amount REAL NOT NULL CHECK (amount > 0), meeting_date TEXT NOT NULL, momo_transaction_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')), rejection_reason TEXT, verified_by INTEGER, verified_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE reimbursements (id INTEGER PRIMARY KEY AUTOINCREMENT, offering_id INTEGER NOT NULL UNIQUE, paid_to INTEGER NOT NULL, amount REAL NOT NULL CHECK (amount > 0), paid_by INTEGER NOT NULL, paid_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT NOT NULL, details TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO zones (name) VALUES ('Legacy Zone');
      INSERT INTO cells (name, zone_id) VALUES ('Legacy Cell', 1);
      INSERT INTO users (name, phone, password_hash, role, cell_id) VALUES ('Old Leader', '0299999999', 'hash', 'leader', 1);
      INSERT INTO offerings (cell_id, submitted_by, amount, meeting_date, momo_transaction_id, status, rejection_reason)
        VALUES (1, 1, 50, '2026-01-01', 'LEGACY-TXN-1', 'rejected', 'Wrong amount');
    `);
    legacy.close();

    // Run db.js against the legacy DB in a child process
    execFileSync(process.execPath, ['-e', "require('./src/db')"], {
      cwd: SERVER_DIR,
      env: { ...process.env, DB_PATH: legacyDbPath },
      stdio: 'pipe'
    });

    const migrated = new DatabaseSync(legacyDbPath);
    const userCols = migrated.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    const cellCols = migrated.prepare('PRAGMA table_info(cells)').all().map((c) => c.name);
    assert(userCols.includes('must_change_password'), 'users.must_change_password missing');
    assert(cellCols.includes('is_active'), 'cells.is_active missing');

    // Resubmitting same txn ID after rejection must now succeed
    migrated.prepare(
      "INSERT INTO offerings (cell_id, submitted_by, amount, meeting_date, momo_transaction_id, status) VALUES (1, 1, 75, '2026-01-01', 'LEGACY-TXN-1', 'pending')"
    ).run();
    const count = migrated.prepare("SELECT COUNT(*) AS n FROM offerings WHERE momo_transaction_id = 'LEGACY-TXN-1'").get().n;
    assert.equal(count, 2);

    // Duplicate non-rejected txn ID must still throw
    assert.throws(() => {
      migrated.prepare(
        "INSERT INTO offerings (cell_id, submitted_by, amount, meeting_date, momo_transaction_id, status) VALUES (1, 1, 75, '2026-01-01', 'LEGACY-TXN-1', 'pending')"
      ).run();
    });
    migrated.close();
  });

  // 2. Clean seed into testDbPath
  await test('Clean seed (--clean) creates only Admin and Treasurer with must_change_password = 1', () => {
    execFileSync(process.execPath, ['seed.js', '--clean'], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        DB_PATH: testDbPath,
        SEED_ADMIN_PHONE: '0500000001',
        SEED_TREASURER_PHONE: '0500000002',
        SEED_ADMIN_PASSWORD: 'InitPassword1!'
      },
      stdio: 'pipe'
    });

    const db = new DatabaseSync(testDbPath);
    const users = db.prepare('SELECT role, phone, must_change_password FROM users ORDER BY id').all();
    assert.equal(users.length, 2);
    assert.equal(users[0].role, 'admin');
    assert.equal(users[0].must_change_password, 1);
    assert.equal(users[1].role, 'treasurer');
    assert.equal(users[1].must_change_password, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM zones').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cells').get().n, 0);
    db.close();
  });

  // Start server against testDbPath
  serverProc = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_PATH: testDbPath,
      JWT_SECRET: 'test-jwt-secret-phase4'
    },
    stdio: 'pipe'
  });
  await waitForHealth();

  let adminToken;
  let treasurerToken;
  let zoneAId;
  let zoneBId;
  let cell1Id;
  let cell2Id;
  let leader1Id;
  let leader1Phone = '0244000001';
  let leader1TempPw;
  let leader1Token;

  // 3. Forced first-login password change & password rules
  await test('First login returns must_change_password=1 and blocks API access until password is changed', async () => {
    const login = await req('POST', '/auth/login', {
      body: { phone: '0500000001', password: 'InitPassword1!' }
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.must_change_password, 1);
    adminToken = login.json.token;

    // Blocked from regular endpoint until password changed
    const blocked = await req('GET', '/zones', { token: adminToken });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, 'MUST_CHANGE_PASSWORD');

    // Rejects wrong current password, short password, and same password
    const badCurr = await req('POST', '/auth/change-password', {
      token: adminToken,
      body: { current_password: 'WrongPassword!', new_password: 'NewAdminPassword1!' }
    });
    assert.equal(badCurr.status, 400);

    const shortPw = await req('POST', '/auth/change-password', {
      token: adminToken,
      body: { current_password: 'InitPassword1!', new_password: 'short' }
    });
    assert.equal(shortPw.status, 400);

    const samePw = await req('POST', '/auth/change-password', {
      token: adminToken,
      body: { current_password: 'InitPassword1!', new_password: 'InitPassword1!' }
    });
    assert.equal(samePw.status, 400);

    // Valid password change unlocks access
    const changed = await req('POST', '/auth/change-password', {
      token: adminToken,
      body: { current_password: 'InitPassword1!', new_password: 'NewAdminPassword1!' }
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.user.must_change_password, 0);
    adminToken = changed.json.token;

    const zonesRes = await req('GET', '/zones', { token: adminToken });
    assert.equal(zonesRes.status, 200);
  });

  await test('Treasurer logs in and changes forced initial password', async () => {
    const login = await req('POST', '/auth/login', {
      body: { phone: '0500000002', password: 'InitPassword1!' }
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.must_change_password, 1);

    const changed = await req('POST', '/auth/change-password', {
      token: login.json.token,
      body: { current_password: 'InitPassword1!', new_password: 'TreasurerPass1!' }
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.user.must_change_password, 0);
    treasurerToken = changed.json.token;
  });

  // 4. Zones & Cells CRUD
  await test('Admin creates, renames, and lists zones; blocks duplicate zone names', async () => {
    const z1 = await req('POST', '/zones', { token: adminToken, body: { name: 'North Zone' } });
    assert.equal(z1.status, 201);
    zoneAId = z1.json.zone.id;

    const dup = await req('POST', '/zones', { token: adminToken, body: { name: 'north zone' } });
    assert.equal(dup.status, 409);

    const z2 = await req('POST', '/zones', { token: adminToken, body: { name: 'South Zone' } });
    assert.equal(z2.status, 201);
    zoneBId = z2.json.zone.id;

    const renamed = await req('PATCH', `/zones/${zoneAId}`, {
      token: adminToken,
      body: { name: 'Central Zone' }
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.zone.name, 'Central Zone');

    // Treasurer can read zones but cannot create them
    const tList = await req('GET', '/zones', { token: treasurerToken });
    assert.equal(tList.status, 200);
    assert.equal(tList.json.zones.length, 2);

    const tCreate = await req('POST', '/zones', { token: treasurerToken, body: { name: 'Nope' } });
    assert.equal(tCreate.status, 403);
  });

  await test('Admin creates, edits, moves, archives, and reactivates cells', async () => {
    const c1 = await req('POST', '/cells', {
      token: adminToken,
      body: { name: 'Joy Cell', zone_id: zoneAId }
    });
    assert.equal(c1.status, 201);
    cell1Id = c1.json.cell.id;

    const c2 = await req('POST', '/cells', {
      token: adminToken,
      body: { name: 'Peace Cell', zone_id: zoneBId }
    });
    assert.equal(c2.status, 201);
    cell2Id = c2.json.cell.id;

    // Move cell2 to zoneA and rename, then move back
    const moved = await req('PATCH', `/cells/${cell2Id}`, {
      token: adminToken,
      body: { name: 'Peace Cell Renamed', zone_id: zoneAId }
    });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.cell.zone_id, zoneAId);

    const movedBack = await req('PATCH', `/cells/${cell2Id}`, {
      token: adminToken,
      body: { name: 'Peace Cell', zone_id: zoneBId }
    });
    assert.equal(movedBack.status, 200);

    // Archive and reactivate cell2
    const archived = await req('PATCH', `/cells/${cell2Id}`, {
      token: adminToken,
      body: { is_active: false }
    });
    assert.equal(archived.status, 200);
    assert.equal(archived.json.cell.is_active, 0);

    const reactivated = await req('PATCH', `/cells/${cell2Id}`, {
      token: adminToken,
      body: { is_active: true }
    });
    assert.equal(reactivated.status, 200);
    assert.equal(reactivated.json.cell.is_active, 1);
  });

  // 5. User creation with auto-temp password, 1-active-leader-per-cell, edit, reset+lockout clear, deactivate/reactivate
  await test('Admin creates leader with auto-generated temp password and enforces 1 active leader per cell', async () => {
    const u1 = await req('POST', '/auth/users', {
      token: adminToken,
      body: { name: 'Ama Mensah', phone: leader1Phone, role: 'leader', cell_id: cell1Id }
    });
    assert.equal(u1.status, 201);
    assert(u1.json.temporary_password && u1.json.temporary_password.length >= 8);
    assert.equal(u1.json.user.must_change_password, 1);
    leader1Id = u1.json.user.id;
    leader1TempPw = u1.json.temporary_password;

    // Second active leader in same cell blocked with 409
    const conflict = await req('POST', '/auth/users', {
      token: adminToken,
      body: { name: 'Duplicate Cell Leader', phone: '0244000099', role: 'leader', cell_id: cell1Id }
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'CELL_HAS_LEADER');

    // Create a second leader for cell2, then test replacing leader in cell1
    const u2 = await req('POST', '/auth/users', {
      token: adminToken,
      body: { name: 'Kofi Boateng', phone: '0244000002', role: 'leader', cell_id: cell2Id }
    });
    assert.equal(u2.status, 201);

    // Edit u2 to move into cell1 without replace -> 409
    const moveConflict = await req('PATCH', `/auth/users/${u2.json.user.id}`, {
      token: adminToken,
      body: { cell_id: cell1Id }
    });
    assert.equal(moveConflict.status, 409);

    // Edit u2 name only -> 200
    const renameUser = await req('PATCH', `/auth/users/${u2.json.user.id}`, {
      token: adminToken,
      body: { name: 'Kofi Boateng Jr.' }
    });
    assert.equal(renameUser.status, 200);
    assert.equal(renameUser.json.user.name, 'Kofi Boateng Jr.');

    // Replace leader1 in cell1 using replace_existing_leader: true, then swap back via reactivate
    const tempReplacement = await req('POST', '/auth/users', {
      token: adminToken,
      body: {
        name: 'Temp Leader',
        phone: '0244000088',
        role: 'leader',
        cell_id: cell1Id,
        replace_existing_leader: true
      }
    });
    assert.equal(tempReplacement.status, 201);

    // Trying to reactivate leader1 while Temp Leader is active -> 409
    const reactivateBlocked = await req('PATCH', `/auth/users/${leader1Id}/reactivate`, {
      token: adminToken,
      body: {}
    });
    assert.equal(reactivateBlocked.status, 409);

    // Deactivate Temp Leader, then reactivate leader1 -> 200
    const deact = await req('PATCH', `/auth/users/${tempReplacement.json.user.id}/deactivate`, {
      token: adminToken
    });
    assert.equal(deact.status, 200);

    const reactivated = await req('PATCH', `/auth/users/${leader1Id}/reactivate`, {
      token: adminToken,
      body: {}
    });
    assert.equal(reactivated.status, 200);
    assert.equal(reactivated.json.user.is_active, 1);
  });

  await test('Admin password reset clears active login lockout and enforces password change on next login', async () => {
    // Trigger 5 failed login attempts to lock out leader1
    for (let i = 0; i < 5; i++) {
      const fail = await req('POST', '/auth/login', {
        body: { phone: leader1Phone, password: 'WrongPassword!' }
      });
      assert.equal(fail.status, 401);
    }
    const locked = await req('POST', '/auth/login', {
      body: { phone: leader1Phone, password: leader1TempPw }
    });
    assert.equal(locked.status, 429);

    // Admin resets leader1's password -> clears lockout
    const reset = await req('POST', `/auth/users/${leader1Id}/reset-password`, { token: adminToken });
    assert.equal(reset.status, 200);
    assert(reset.json.temporary_password && reset.json.temporary_password.length >= 8);

    // Leader1 can immediately log in with the new temporary password
    const loginAfterReset = await req('POST', '/auth/login', {
      body: { phone: leader1Phone, password: reset.json.temporary_password }
    });
    assert.equal(loginAfterReset.status, 200);
    assert.equal(loginAfterReset.json.user.must_change_password, 1);

    // Change password to personal password
    const changed = await req('POST', '/auth/change-password', {
      token: loginAfterReset.json.token,
      body: {
        current_password: reset.json.temporary_password,
        new_password: 'LeaderPersonalPass1!'
      }
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.user.must_change_password, 0);
    leader1Token = changed.json.token;
  });

  // 6. Bulk CSV import (dry-run validation + commit + duplicate handling)
  await test('Bulk CSV import validates duplicates/missing fields on dry-run and commits cleanly', async () => {
    const badCsv = [
      'zone_name,cell_name,leader_name,leader_phone',
      'East Zone,Grace Cell,Yaw Owusu,0244100001',
      'East Zone,Grace Cell,Dup Cell,0244100002',
      'East Zone,Hope Cell,Existing Phone,' + leader1Phone,
      ',Missing Zone,No Zone,0244100004'
    ].join('\n');

    const badPreview = await req('POST', '/cells/import', {
      token: adminToken,
      body: { csv: badCsv, dry_run: true }
    });
    assert.equal(badPreview.status, 200);
    assert.equal(badPreview.json.valid, false);
    assert.equal(badPreview.json.summary.error_count, 3);

    // Attempting to commit invalid CSV fails with 400 and leaves DB untouched
    const badCommit = await req('POST', '/cells/import', {
      token: adminToken,
      body: { csv: badCsv, dry_run: false }
    });
    assert.equal(badCommit.status, 400);

    const goodCsv = [
      'zone_name,cell_name,leader_name,leader_phone',
      'Central Zone,Grace Cell,Yaw Owusu,0244100001',
      'East Zone,Mercy Cell,Abena Darko,0244100002'
    ].join('\n');

    const goodPreview = await req('POST', '/cells/import', {
      token: adminToken,
      body: { csv: goodCsv, dry_run: true }
    });
    assert.equal(goodPreview.status, 200);
    assert.equal(goodPreview.json.valid, true);
    assert.equal(goodPreview.json.summary.new_zones, 1);
    assert.equal(goodPreview.json.summary.existing_zones, 1);
    assert.equal(goodPreview.json.summary.new_cells, 2);

    const committed = await req('POST', '/cells/import', {
      token: adminToken,
      body: { csv: goodCsv, dry_run: false }
    });
    assert.equal(committed.status, 201);
    assert.equal(committed.json.created.length, 2);
    assert(committed.json.created[0].temporary_password.length >= 8);

    // Imported leader can log in with temp password and is flagged must_change_password=1
    const importedLogin = await req('POST', '/auth/login', {
      body: {
        phone: '0244100001',
        password: committed.json.created[0].temporary_password
      }
    });
    assert.equal(importedLogin.status, 200);
    assert.equal(importedLogin.json.user.must_change_password, 1);
  });

  // 7. Role separation (Admin blocked from verify/reject/reimburse -> 403) & full offering flow
  let offering1Id;
  await test('Role separation: Admin is blocked (403) from verify, reject, and reimburse; Treasurer succeeds', async () => {
    const sub = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 250, meeting_date: '2026-12-01', momo_transaction_id: 'MOMO-FLOW-1001' }
    });
    assert.equal(sub.status, 201);
    offering1Id = sub.json.offering.id;

    // Admin blocked from verify and reject
    const adminVerify = await req('PATCH', `/offerings/${offering1Id}/verify`, { token: adminToken });
    assert.equal(adminVerify.status, 403);

    const adminReject = await req('PATCH', `/offerings/${offering1Id}/reject`, {
      token: adminToken,
      body: { reason: 'Admin should not reject' }
    });
    assert.equal(adminReject.status, 403);

    // Treasurer verifies
    const treasVerify = await req('PATCH', `/offerings/${offering1Id}/verify`, { token: treasurerToken });
    assert.equal(treasVerify.status, 200);

    // Admin blocked from reimburse
    const adminReimb = await req('POST', '/reimbursements', {
      token: adminToken,
      body: { offering_id: offering1Id }
    });
    assert.equal(adminReimb.status, 403);

    // Treasurer reimburses
    const treasReimb = await req('POST', '/reimbursements', {
      token: treasurerToken,
      body: { offering_id: offering1Id }
    });
    assert.equal(treasReimb.status, 201);

    // Admin CAN still view read-only endpoints
    assert.equal((await req('GET', '/offerings', { token: adminToken })).status, 200);
    assert.equal((await req('GET', '/offerings/pending', { token: adminToken })).status, 200);
    assert.equal((await req('GET', '/reimbursements', { token: adminToken })).status, 200);
    assert.equal((await req('GET', '/reimbursements/due', { token: adminToken })).status, 200);
  });

  // 8. Rejected offering resubmission (same txn ID allowed after rejection; blocked if pending/verified)
  await test('Rejected offering can be resubmitted with same momo_transaction_id, while active duplicates stay blocked (409)', async () => {
    const first = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 100, meeting_date: '2026-12-03', momo_transaction_id: 'MOMO-RESUB-2002' }
    });
    assert.equal(first.status, 201);

    // Duplicate while pending -> 409
    const dupPending = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 100, meeting_date: '2026-12-03', momo_transaction_id: 'MOMO-RESUB-2002' }
    });
    assert.equal(dupPending.status, 409);

    // Treasurer rejects with reason
    const rej = await req('PATCH', `/offerings/${first.json.offering.id}/reject`, {
      token: treasurerToken,
      body: { reason: 'Wrong amount entered (received 150)' }
    });
    assert.equal(rej.status, 200);

    // Leader resubmits with SAME momo_transaction_id and corrected amount -> 201!
    const resub = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 150, meeting_date: '2026-12-03', momo_transaction_id: 'MOMO-RESUB-2002' }
    });
    assert.equal(resub.status, 201);

    // Duplicate while resubmitted row is pending -> 409
    const dupAfterResub = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 150, meeting_date: '2026-12-03', momo_transaction_id: 'MOMO-RESUB-2002' }
    });
    assert.equal(dupAfterResub.status, 409);

    // Verify resubmitted offering -> duplicate while verified still 409
    const ver = await req('PATCH', `/offerings/${resub.json.offering.id}/verify`, {
      token: treasurerToken
    });
    assert.equal(ver.status, 200);

    const dupVerified = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 150, meeting_date: '2026-12-03', momo_transaction_id: 'MOMO-RESUB-2002' }
    });
    assert.equal(dupVerified.status, 409);
  });

  // 9. Search/Filter query params & CSV export format
  await test('Offerings search/filter query params and CSV exports return exact expected results & headers', async () => {
    // Submit one more pending offering to have all 4 states (reimbursed, rejected, verified, pending)
    const pendingSub = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 80, meeting_date: '2026-12-05', momo_transaction_id: 'MOMO-PEND-3003' }
    });
    assert.equal(pendingSub.status, 201);

    // Filter by status
    assert.equal((await req('GET', '/offerings?status=reimbursed', { token: adminToken })).json.offerings.length, 1);
    assert.equal((await req('GET', '/offerings?status=verified', { token: adminToken })).json.offerings.length, 1);
    assert.equal((await req('GET', '/offerings?status=rejected', { token: adminToken })).json.offerings.length, 1);
    assert.equal((await req('GET', '/offerings?status=pending', { token: adminToken })).json.offerings.length, 1);

    // Filter by search q
    const qRes = await req('GET', '/offerings?q=PEND-3003', { token: treasurerToken });
    assert.equal(qRes.json.offerings.length, 1);
    assert.equal(qRes.json.offerings[0].momo_transaction_id, 'MOMO-PEND-3003');

    // Filter by date range
    const dateRes = await req('GET', '/offerings?from=2026-12-04&to=2026-12-06', { token: adminToken });
    assert.equal(dateRes.json.offerings.length, 1);
    assert.equal(dateRes.json.offerings[0].meeting_date, '2026-12-05');

    // Filter by zone & cell
    const zoneRes = await req('GET', `/offerings?zone_id=${zoneAId}&cell_id=${cell1Id}`, { token: adminToken });
    assert.equal(zoneRes.json.offerings.length, 4);

    // Offerings CSV export (filtered to status=rejected)
    const offCsv = await req('GET', '/offerings/export?status=rejected', { token: adminToken });
    assert.equal(offCsv.status, 200);
    assert(offCsv.headers.get('content-type').includes('text/csv'));
    assert(offCsv.text.startsWith('\uFEFF'), 'Offerings CSV should start with UTF-8 BOM for Excel');
    const offLines = offCsv.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    assert.equal(
      offLines[0],
      'ID,Meeting Date,Zone,Cell,Leader,Phone,Amount (GHS),Momo Txn ID,Status,Rejection Reason,Verified At,Reimbursed At'
    );
    assert.equal(offLines.length, 2);
    assert(offLines[1].includes('MOMO-RESUB-2002'));
    assert(offLines[1].includes('rejected'));

    // Reimbursements CSV export
    const reimbCsv = await req('GET', '/reimbursements/export', { token: treasurerToken });
    assert.equal(reimbCsv.status, 200);
    assert(reimbCsv.headers.get('content-type').includes('text/csv'));
    const reimbLines = reimbCsv.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    assert.equal(
      reimbLines[0],
      'ID,Paid At,Meeting Date,Zone,Cell,Paid To,Paid By,Amount (GHS),Momo Txn ID'
    );
    assert.equal(reimbLines.length, 2);
    assert(reimbLines[1].includes('MOMO-FLOW-1001'));
    assert(reimbLines[1].includes('250.00'));
  });

  // 10. Security hardening regression tests
  await test('Security: case/whitespace duplicate MoMo transaction ID variations are blocked (409)', async () => {
    const lowerDup = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 80, meeting_date: '2026-12-05', momo_transaction_id: 'momo-pend-3003' }
    });
    assert.equal(lowerDup.status, 409);

    const spacedDup = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 80, meeting_date: '2026-12-05', momo_transaction_id: '  momo - pend-3003  ' }
    });
    assert.equal(spacedDup.status, 409);

    // Invalid formula characters in txn ID are rejected
    const formulaTxn = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 80, meeting_date: '2026-12-05', momo_transaction_id: '=CMD|123456' }
    });
    assert.equal(formulaTxn.status, 400);
  });

  await test('Security: CSV formula injection is neutralized in exported CSV files', async () => {
    const sub = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 55, meeting_date: '2026-12-06', momo_transaction_id: 'MOMO-CSV-4004' }
    });
    assert.equal(sub.status, 201);

    const rej = await req('PATCH', `/offerings/${sub.json.offering.id}/reject`, {
      token: treasurerToken,
      body: { reason: '=HYPERLINK("http://evil.example","click")' }
    });
    assert.equal(rej.status, 200);

    const csvRes = await req('GET', '/offerings/export?q=MOMO-CSV-4004', { token: adminToken });
    assert.equal(csvRes.status, 200);
    const lines = csvRes.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    assert.equal(lines.length, 2);
    // Formula cell must be prefixed with single quote inside CSV quotes
    assert(lines[1].includes(`"'=HYPERLINK(`), `Expected formula to be neutralized, got: ${lines[1]}`);
  });

  await test('Security: token_version invalidates previous JWTs immediately on password change', async () => {
    const oldToken = leader1Token;
    const changed = await req('POST', '/auth/change-password', {
      token: oldToken,
      body: {
        current_password: 'LeaderPersonalPass1!',
        new_password: 'LeaderPersonalPass2!'
      }
    });
    assert.equal(changed.status, 200);
    leader1Token = changed.json.token;

    // Old token must be rejected with 401 immediately
    const oldCheck = await req('GET', '/auth/me', { token: oldToken });
    assert.equal(oldCheck.status, 401);

    // New token works
    const newCheck = await req('GET', '/auth/me', { token: leader1Token });
    assert.equal(newCheck.status, 200);
  });

  await test('Security: HttpOnly cookie login, cookie auth, CSRF origin block, and logout work cleanly', async () => {
    const login = await req('POST', '/auth/login', {
      body: { phone: leader1Phone, password: 'LeaderPersonalPass2!' }
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get('set-cookie') || '';
    assert(setCookie.includes('cot_session='), 'Expected cot_session cookie');
    assert(/HttpOnly/i.test(setCookie), 'Expected HttpOnly flag');
    assert(/SameSite=Lax/i.test(setCookie), 'Expected SameSite=Lax flag');

    const cookiePair = setCookie.split(';')[0];

    // Authenticate using ONLY the HttpOnly cookie (no Bearer header)
    const me = await req('GET', '/auth/me', { headers: { Cookie: cookiePair } });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.phone, leader1Phone);

    // Cross-origin POST with untrusted Origin is blocked (403)
    const csrfBlocked = await req('POST', '/offerings', {
      headers: { Cookie: cookiePair, Origin: 'https://evil.example' },
      body: { amount: 10, meeting_date: '2026-12-06', momo_transaction_id: 'MOMO-CSRF-9999' }
    });
    assert.equal(csrfBlocked.status, 403);

    // Logout clears the session cookie
    const logout = await req('POST', '/auth/logout', { headers: { Cookie: cookiePair } });
    assert.equal(logout.status, 200);
    const clearedCookie = logout.headers.get('set-cookie') || '';
    assert(clearedCookie.includes('cot_session=;'), 'Expected cleared cot_session cookie');
  });

  await test('Security: HTTP headers, strict CORS, input bounds, self-reset guard & bulk import row cap', async () => {
    const health = await req('GET', '/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-powered-by'), null);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert(health.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
    assert.equal(health.headers.get('access-control-allow-origin'), null);

    // Invalid calendar date (Feb 30) & excessive amount & >2 decimals -> 400
    const badDate = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 50, meeting_date: '2026-02-30', momo_transaction_id: 'MOMO-DATE-1111' }
    });
    assert.equal(badDate.status, 400);

    const hugeAmt = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 5000000, meeting_date: '2026-12-06', momo_transaction_id: 'MOMO-AMT-1111' }
    });
    assert.equal(hugeAmt.status, 400);

    const extraDec = await req('POST', '/offerings', {
      token: leader1Token,
      body: { amount: 10.123, meeting_date: '2026-12-06', momo_transaction_id: 'MOMO-DEC-1111' }
    });
    assert.equal(extraDec.status, 400);

    // Password > 72 bytes -> 400
    const longPw = await req('POST', '/auth/change-password', {
      token: leader1Token,
      body: { current_password: 'LeaderPersonalPass2!', new_password: 'A'.repeat(73) }
    });
    assert.equal(longPw.status, 400);

    // Admin cannot reset own password via reset-password endpoint -> 400
    const meAdmin = await req('GET', '/auth/me', { token: adminToken });
    const selfReset = await req('POST', `/auth/users/${meAdmin.json.user.id}/reset-password`, {
      token: adminToken
    });
    assert.equal(selfReset.status, 400);

    // Bulk CSV import > 250 rows -> 400
    const tooManyRows = Array.from({ length: 251 }, (_, i) => ({
      zone_name: 'Batch Zone',
      cell_name: `Batch Cell ${i}`,
      leader_name: `Leader ${i}`,
      leader_phone: `025500${String(i).padStart(4, '0')}`
    }));
    const overCap = await req('POST', '/cells/import', {
      token: adminToken,
      body: { rows: tooManyRows, dry_run: true }
    });
    assert.equal(overCap.status, 400);
  });

  console.log(`\nAll ${passed} Phase 4 + Security test groups passed!\n`);
}

run()
  .catch((err) => {
    console.error('\nTEST FAILED:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    if (serverProc) serverProc.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
