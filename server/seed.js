const bcrypt = require('bcryptjs');
const db = require('./src/db');
const { logAudit, normalizePhone } = require('./src/utils');

const isCleanMode = process.argv.includes('--clean') || process.env.SEED_MODE === 'clean';

const adminExists = db.prepare("SELECT id FROM users WHERE role = 'admin'").get();
if (adminExists) {
  console.log('Admin already exists, nothing to seed.');
  process.exit(0);
}

const adminName = process.env.SEED_ADMIN_NAME || 'Church Admin';
const adminPhone = normalizePhone(process.env.SEED_ADMIN_PHONE || '0000000000');
const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!';

const treasurerName = process.env.SEED_TREASURER_NAME || 'Church Treasurer';
const treasurerPhone = normalizePhone(process.env.SEED_TREASURER_PHONE || '0000000001');
const treasurerPassword = process.env.SEED_TREASURER_PASSWORD || adminPassword;

if (adminPhone === treasurerPhone) {
  console.error('SEED_ADMIN_PHONE and SEED_TREASURER_PHONE must be different.');
  process.exit(1);
}

const mustChange = isCleanMode ? 1 : 0;

db.exec('BEGIN');
try {
  const adminHash = bcrypt.hashSync(adminPassword, 10);
  const admin = db.prepare(
    "INSERT INTO users (name, phone, password_hash, role, must_change_password) VALUES (?, ?, ?, 'admin', ?)"
  ).run(adminName, adminPhone, adminHash, mustChange);

  const treasurerHash = bcrypt.hashSync(treasurerPassword, 10);
  db.prepare(
    "INSERT INTO users (name, phone, password_hash, role, must_change_password) VALUES (?, ?, ?, 'treasurer', ?)"
  ).run(treasurerName, treasurerPhone, treasurerHash, mustChange);

  if (isCleanMode) {
    logAudit(db, admin.lastInsertRowid, 'seed', 'Clean seed: created Admin and Treasurer accounts only');
  } else {
    const zone = db.prepare('INSERT INTO zones (name) VALUES (?)').run('Zone 1');

    const cellNames = ['Joy Cell', 'Peace Cell', 'Faith Cell'];
    for (let i = 0; i < cellNames.length; i++) {
      const cell = db.prepare('INSERT INTO cells (name, zone_id) VALUES (?, ?)')
        .run(cellNames[i], zone.lastInsertRowid);

      const leaderHash = bcrypt.hashSync(adminPassword, 10);
      db.prepare(
        "INSERT INTO users (name, phone, password_hash, role, cell_id, must_change_password) VALUES (?, ?, ?, 'leader', ?, 0)"
      ).run(`${cellNames[i]} Leader`, `020000000${i}`, leaderHash, cell.lastInsertRowid);
    }

    logAudit(db, admin.lastInsertRowid, 'seed', 'Seeded initial admin, treasurer, zone 1 and 3 sample cells');
  }

  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  throw err;
}

if (isCleanMode) {
  console.log('Clean seed complete (no sample zones/cells created).');
  console.log(`  Admin:      ${adminName} (${adminPhone})`);
  console.log(`  Treasurer:  ${treasurerName} (${treasurerPhone})`);
  console.log('  Both accounts are required to change their password on first login.');
} else {
  console.log('Sample seed complete.');
  console.log('Accounts created (all use the same password):');
  console.log(`  Admin:      ${adminPhone}`);
  console.log(`  Treasurer:  ${treasurerPhone}`);
  console.log('  Leaders:    0200000000 - 0200000002');
  console.log(`  Password:   ${adminPassword}`);
  console.log('IMPORTANT: use `node seed.js --clean` for production and change all passwords before going live.');
}
