const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const {
  signToken,
  setSessionCookie,
  clearSessionCookie,
  authenticate,
  authenticateAllowPasswordChange,
  requireRole
} = require('../auth');
const {
  generateTempPassword,
  logAudit,
  normalizePhone,
  isValidPhone,
  validatePassword
} = require('../utils');

const router = express.Router();

const MAX_ATTEMPTS_PER_ACCOUNT = 5;
const MAX_ATTEMPTS_PER_IP = 20;
const LOCKOUT_MS = 10 * 60 * 1000;
const MAX_TRACKED_KEYS = 10000;

const ipPhoneAttempts = new Map();
const ipAttempts = new Map();

// Precomputed valid hash for constant-time comparison when a phone number does not exist
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('timing-guard-not-a-real-password', 10);

function getClientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

function pruneMap(map) {
  if (map.size < MAX_TRACKED_KEYS) return;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now - v.firstAttempt > LOCKOUT_MS) {
      map.delete(k);
    }
  }
  if (map.size >= MAX_TRACKED_KEYS) {
    // Evict oldest entries if still full
    const toDelete = Math.floor(MAX_TRACKED_KEYS / 2);
    let count = 0;
    for (const k of map.keys()) {
      map.delete(k);
      if (++count >= toDelete) break;
    }
  }
}

function isMapLocked(map, key, limit) {
  const record = map.get(key);
  if (!record) return false;
  if (Date.now() - record.firstAttempt > LOCKOUT_MS) {
    map.delete(key);
    return false;
  }
  return record.count >= limit;
}

function recordMapFailure(map, key) {
  pruneMap(map);
  const now = Date.now();
  const record = map.get(key) || { count: 0, firstAttempt: now };
  if (now - record.firstAttempt > LOCKOUT_MS) {
    record.count = 0;
    record.firstAttempt = now;
  }
  record.count += 1;
  map.set(key, record);
}

function clearLockoutsForPhone(phone) {
  const suffix = `|${phone}`;
  for (const key of ipPhoneAttempts.keys()) {
    if (key.endsWith(suffix)) {
      ipPhoneAttempts.delete(key);
    }
  }
}

function getSafeUserById(id) {
  return db.prepare(`
    SELECT u.id, u.name, u.phone, u.role, u.cell_id, u.is_active,
      u.must_change_password, u.created_at,
      c.name AS cell_name, z.id AS zone_id, z.name AS zone_name
    FROM users u
    LEFT JOIN cells c ON c.id = u.cell_id
    LEFT JOIN zones z ON z.id = c.zone_id
    WHERE u.id = ?
  `).get(id);
}

function getTokenUserById(id) {
  return db.prepare(`
    SELECT id, name, role, cell_id, token_version
    FROM users WHERE id = ?
  `).get(id);
}

router.post('/login', (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  const password = String(req.body?.password || '');
  if (!phone || !password) {
    return res.status(400).json({ error: 'Phone number and password are required' });
  }

  const ip = getClientIp(req);
  const ipPhoneKey = `${ip}|${phone}`;

  if (
    isMapLocked(ipPhoneAttempts, ipPhoneKey, MAX_ATTEMPTS_PER_ACCOUNT) ||
    isMapLocked(ipAttempts, ip, MAX_ATTEMPTS_PER_IP)
  ) {
    return res.status(429).json({ error: 'Too many failed attempts. Try again in 10 minutes.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE phone = ? AND is_active = 1').get(phone);
  const hashToCheck = user ? user.password_hash : DUMMY_PASSWORD_HASH;
  const passwordOk = bcrypt.compareSync(password, hashToCheck);

  if (!user || !passwordOk) {
    recordMapFailure(ipPhoneAttempts, ipPhoneKey);
    recordMapFailure(ipAttempts, ip);
    return res.status(401).json({ error: 'Invalid phone number or password' });
  }

  ipPhoneAttempts.delete(ipPhoneKey);
  logAudit(db, user.id, 'login', `User ${user.name} logged in`);

  const token = signToken(user);
  setSessionCookie(req, res, token);

  const safeUser = getSafeUserById(user.id);
  res.json({ token, user: safeUser });
});

router.post('/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

router.get('/me', authenticateAllowPasswordChange, (req, res) => {
  const user = getSafeUserById(req.user.id);
  if (!user || !user.is_active) {
    clearSessionCookie(req, res);
    return res.status(401).json({ error: 'Account no longer active' });
  }
  res.json({ user });
});

router.post('/change-password', authenticateAllowPasswordChange, (req, res) => {
  const currentPassword = String(req.body?.current_password || '');
  const newPassword = String(req.body?.new_password || '');

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }
  const pwErr = validatePassword(newPassword, 'New password');
  if (pwErr) {
    return res.status(400).json({ error: pwErr });
  }
  if (newPassword === currentPassword) {
    return res.status(400).json({ error: 'New password must be different from your current password' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(req.user.id);
  if (!user) {
    return res.status(401).json({ error: 'Account no longer active' });
  }
  if (!bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }

  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare(
    'UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ?'
  ).run(hash, user.id);

  logAudit(db, user.id, 'change_password', `User "${user.name}" changed their password`);

  const token = signToken(getTokenUserById(user.id));
  setSessionCookie(req, res, token);

  const safeUser = getSafeUserById(user.id);
  res.json({ ok: true, token, user: safeUser });
});

router.get('/users', authenticate, requireRole('admin'), (req, res) => {
  const users = db.prepare(`
    SELECT u.id, u.name, u.phone, u.role, u.cell_id, u.is_active,
      u.must_change_password, u.created_at,
      c.name AS cell_name, z.id AS zone_id, z.name AS zone_name
    FROM users u
    LEFT JOIN cells c ON c.id = u.cell_id
    LEFT JOIN zones z ON z.id = c.zone_id
    ORDER BY u.is_active DESC, u.created_at DESC
  `).all();
  res.json({ users });
});

router.post('/users', authenticate, requireRole('admin'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const phone = normalizePhone(req.body?.phone);
  const role = String(req.body?.role || '').trim();
  const rawPassword = req.body?.password !== undefined && req.body?.password !== null
    ? String(req.body.password)
    : '';
  const replaceExistingLeader = Boolean(req.body?.replace_existing_leader);
  const cellId = role === 'leader' && req.body?.cell_id ? Number(req.body.cell_id) : null;

  if (!name || !phone || !role) {
    return res.status(400).json({ error: 'Name, phone and role are required' });
  }
  if (name.length > 100) {
    return res.status(400).json({ error: 'Name must be 100 characters or fewer' });
  }
  if (!isValidPhone(phone)) {
    return res.status(400).json({ error: 'Phone number must be 7 to 15 digits (optional leading +)' });
  }
  if (!['admin', 'treasurer', 'leader'].includes(role)) {
    return res.status(400).json({ error: 'Role must be admin, treasurer or leader' });
  }
  if (role === 'leader' && !cellId) {
    return res.status(400).json({ error: 'Leaders must be assigned to a cell' });
  }

  let passwordToUse = rawPassword;
  if (passwordToUse) {
    const pwErr = validatePassword(passwordToUse, 'Password');
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }
  } else {
    passwordToUse = generateTempPassword();
  }

  const exists = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
  if (exists) {
    return res.status(409).json({ error: 'A user with this phone number already exists' });
  }

  let existingLeader = null;
  if (role === 'leader') {
    const cell = db.prepare('SELECT id, name, is_active FROM cells WHERE id = ?').get(cellId);
    if (!cell) {
      return res.status(400).json({ error: 'Selected cell does not exist' });
    }
    if (!cell.is_active) {
      return res.status(400).json({ error: 'Cannot assign a leader to an archived cell' });
    }

    existingLeader = db.prepare(
      "SELECT id, name, phone FROM users WHERE cell_id = ? AND role = 'leader' AND is_active = 1"
    ).get(cellId);

    if (existingLeader && !replaceExistingLeader) {
      return res.status(409).json({
        error: `Cell "${cell.name}" already has an active leader (${existingLeader.name}). Choose "Replace existing leader" to swap them.`,
        code: 'CELL_HAS_LEADER',
        existing_leader: existingLeader
      });
    }
  }

  const hash = bcrypt.hashSync(passwordToUse, 10);

  db.exec('BEGIN');
  let newUserId;
  try {
    if (existingLeader && replaceExistingLeader) {
      db.prepare('UPDATE users SET is_active = 0, token_version = token_version + 1 WHERE id = ?')
        .run(existingLeader.id);
      logAudit(
        db,
        req.user.id,
        'deactivate_user',
        `Deactivated previous leader "${existingLeader.name}" when assigning "${name}" to cell #${cellId}`
      );
    }

    const result = db.prepare(
      'INSERT INTO users (name, phone, password_hash, role, cell_id, must_change_password) VALUES (?, ?, ?, ?, ?, 1)'
    ).run(name, phone, hash, role, cellId);
    newUserId = result.lastInsertRowid;

    logAudit(db, req.user.id, 'create_user', `Created ${role} "${name}" (${phone})`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.status(201).json({
    user: getSafeUserById(newUserId),
    temporary_password: passwordToUse
  });
});

router.patch('/users/:id', authenticate, requireRole('admin'), (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!target) {
    return res.status(404).json({ error: 'User not found' });
  }

  const name = req.body?.name !== undefined ? String(req.body.name).trim() : target.name;
  const phone = req.body?.phone !== undefined ? normalizePhone(req.body.phone) : target.phone;
  const replaceExistingLeader = Boolean(req.body?.replace_existing_leader);

  let cellId = target.cell_id;
  if (target.role === 'leader' && req.body?.cell_id !== undefined) {
    cellId = req.body.cell_id ? Number(req.body.cell_id) : null;
  } else if (target.role !== 'leader') {
    cellId = null;
  }

  if (!name || name.length > 100) {
    return res.status(400).json({ error: 'Name must be between 1 and 100 characters' });
  }
  if (!isValidPhone(phone)) {
    return res.status(400).json({ error: 'Phone number must be 7 to 15 digits (optional leading +)' });
  }
  if (target.role === 'leader' && !cellId) {
    return res.status(400).json({ error: 'Leaders must be assigned to a cell' });
  }

  if (phone !== target.phone) {
    const duplicate = db.prepare('SELECT id FROM users WHERE phone = ? AND id != ?').get(phone, target.id);
    if (duplicate) {
      return res.status(409).json({ error: 'Another user already has this phone number' });
    }
  }

  let existingLeader = null;
  if (target.role === 'leader' && cellId !== target.cell_id) {
    const cell = db.prepare('SELECT id, name, is_active FROM cells WHERE id = ?').get(cellId);
    if (!cell) {
      return res.status(400).json({ error: 'Selected cell does not exist' });
    }
    if (!cell.is_active) {
      return res.status(400).json({ error: 'Cannot assign a leader to an archived cell' });
    }

    if (target.is_active) {
      existingLeader = db.prepare(
        "SELECT id, name, phone FROM users WHERE cell_id = ? AND role = 'leader' AND is_active = 1 AND id != ?"
      ).get(cellId, target.id);

      if (existingLeader && !replaceExistingLeader) {
        return res.status(409).json({
          error: `Cell "${cell.name}" already has an active leader (${existingLeader.name}). Choose "Replace existing leader" to swap them.`,
          code: 'CELL_HAS_LEADER',
          existing_leader: existingLeader
        });
      }
    }
  }

  db.exec('BEGIN');
  try {
    if (existingLeader && replaceExistingLeader) {
      db.prepare('UPDATE users SET is_active = 0, token_version = token_version + 1 WHERE id = ?')
        .run(existingLeader.id);
      logAudit(
        db,
        req.user.id,
        'deactivate_user',
        `Deactivated previous leader "${existingLeader.name}" when reassigning "${name}" to cell #${cellId}`
      );
    }

    db.prepare('UPDATE users SET name = ?, phone = ?, cell_id = ? WHERE id = ?')
      .run(name, phone, cellId, target.id);

    if (phone !== target.phone) {
      clearLockoutsForPhone(target.phone);
    }

    logAudit(
      db,
      req.user.id,
      'update_user',
      `Updated user #${target.id} ("${name}", phone ${phone}${target.role === 'leader' ? `, cell #${cellId}` : ''})`
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.json({ user: getSafeUserById(target.id) });
});

router.post('/users/:id/reset-password', authenticate, requireRole('admin'), (req, res) => {
  const target = db.prepare('SELECT id, name, phone, role FROM users WHERE id = ?').get(req.params.id);
  if (!target) {
    return res.status(404).json({ error: 'User not found' });
  }
  if (target.id === req.user.id) {
    return res.status(400).json({ error: 'Use Change Password in the header to update your own password' });
  }

  const temporaryPassword = generateTempPassword();
  const hash = bcrypt.hashSync(temporaryPassword, 10);

  db.prepare(
    'UPDATE users SET password_hash = ?, must_change_password = 1, token_version = token_version + 1 WHERE id = ?'
  ).run(hash, target.id);

  // Clear any active per-account login lockouts for this phone number
  clearLockoutsForPhone(target.phone);

  logAudit(db, req.user.id, 'reset_password', `Reset password for "${target.name}" (${target.phone})`);

  res.json({
    ok: true,
    temporary_password: temporaryPassword,
    user: getSafeUserById(target.id)
  });
});

router.patch('/users/:id/deactivate', authenticate, requireRole('admin'), (req, res) => {
  const target = db.prepare('SELECT id, name FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'You cannot deactivate yourself' });

  db.prepare('UPDATE users SET is_active = 0, token_version = token_version + 1 WHERE id = ?')
    .run(target.id);
  logAudit(db, req.user.id, 'deactivate_user', `Deactivated user "${target.name}"`);
  res.json({ ok: true, user: getSafeUserById(target.id) });
});

router.patch('/users/:id/reactivate', authenticate, requireRole('admin'), (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  const replaceExistingLeader = Boolean(req.body?.replace_existing_leader);
  const cellId = target.role === 'leader'
    ? (req.body?.cell_id !== undefined ? Number(req.body.cell_id) : target.cell_id)
    : null;

  let existingLeader = null;
  if (target.role === 'leader') {
    if (!cellId) {
      return res.status(400).json({ error: 'Leader must be assigned to a cell to reactivate' });
    }
    const cell = db.prepare('SELECT id, name, is_active FROM cells WHERE id = ?').get(cellId);
    if (!cell) {
      return res.status(400).json({ error: 'Assigned cell does not exist' });
    }
    if (!cell.is_active) {
      return res.status(400).json({ error: `Cannot reactivate leader because cell "${cell.name}" is archived` });
    }

    existingLeader = db.prepare(
      "SELECT id, name, phone FROM users WHERE cell_id = ? AND role = 'leader' AND is_active = 1 AND id != ?"
    ).get(cellId, target.id);

    if (existingLeader && !replaceExistingLeader) {
      return res.status(409).json({
        error: `Cell "${cell.name}" already has an active leader (${existingLeader.name}). Choose "Replace existing leader" or assign another cell.`,
        code: 'CELL_HAS_LEADER',
        existing_leader: existingLeader
      });
    }
  }

  db.exec('BEGIN');
  try {
    if (existingLeader && replaceExistingLeader) {
      db.prepare('UPDATE users SET is_active = 0, token_version = token_version + 1 WHERE id = ?')
        .run(existingLeader.id);
      logAudit(
        db,
        req.user.id,
        'deactivate_user',
        `Deactivated previous leader "${existingLeader.name}" when reactivating "${target.name}"`
      );
    }

    db.prepare('UPDATE users SET is_active = 1, cell_id = ? WHERE id = ?').run(cellId, target.id);
    logAudit(db, req.user.id, 'reactivate_user', `Reactivated user "${target.name}"`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.json({ ok: true, user: getSafeUserById(target.id) });
});

module.exports = router;
