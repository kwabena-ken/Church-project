const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const {
  signToken,
  authenticate,
  authenticateAllowPasswordChange,
  requireRole
} = require('../auth');
const { generateTempPassword, logAudit } = require('../utils');

const router = express.Router();

const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 10 * 60 * 1000;
const loginAttempts = new Map();

function isLockedOut(phone) {
  const record = loginAttempts.get(phone);
  if (!record) return false;
  if (record.count < MAX_ATTEMPTS) return false;
  if (Date.now() - record.firstAttempt > LOCKOUT_MS) {
    loginAttempts.delete(phone);
    return false;
  }
  return true;
}

function recordFailure(phone) {
  const record = loginAttempts.get(phone) || { count: 0, firstAttempt: Date.now() };
  if (Date.now() - record.firstAttempt > LOCKOUT_MS) {
    record.count = 0;
    record.firstAttempt = Date.now();
  }
  record.count += 1;
  loginAttempts.set(phone, record);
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

router.post('/login', (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  const password = String(req.body?.password || '');
  if (!phone || !password) {
    return res.status(400).json({ error: 'Phone number and password are required' });
  }

  if (isLockedOut(phone)) {
    return res.status(429).json({ error: 'Too many failed attempts. Try again in 10 minutes.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE phone = ? AND is_active = 1').get(phone);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    recordFailure(phone);
    return res.status(401).json({ error: 'Invalid phone number or password' });
  }

  loginAttempts.delete(phone);
  logAudit(db, user.id, 'login', `User ${user.name} logged in`);

  const safeUser = getSafeUserById(user.id);
  res.json({ token: signToken(user), user: safeUser });
});

router.get('/me', authenticateAllowPasswordChange, (req, res) => {
  const user = getSafeUserById(req.user.id);
  if (!user || !user.is_active) {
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
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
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
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?')
    .run(hash, user.id);

  logAudit(db, user.id, 'change_password', `User "${user.name}" changed their password`);

  const safeUser = getSafeUserById(user.id);
  res.json({ ok: true, token: signToken(safeUser), user: safeUser });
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
  const phone = String(req.body?.phone || '').trim();
  const role = String(req.body?.role || '').trim();
  const rawPassword = req.body?.password !== undefined && req.body?.password !== null
    ? String(req.body.password)
    : '';
  const replaceExistingLeader = Boolean(req.body?.replace_existing_leader);
  const cellId = role === 'leader' && req.body?.cell_id ? Number(req.body.cell_id) : null;

  if (!name || !phone || !role) {
    return res.status(400).json({ error: 'Name, phone and role are required' });
  }
  if (!['admin', 'treasurer', 'leader'].includes(role)) {
    return res.status(400).json({ error: 'Role must be admin, treasurer or leader' });
  }
  if (role === 'leader' && !cellId) {
    return res.status(400).json({ error: 'Leaders must be assigned to a cell' });
  }

  let passwordToUse = rawPassword;
  if (passwordToUse) {
    if (passwordToUse.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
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
      db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(existingLeader.id);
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
  const phone = req.body?.phone !== undefined ? String(req.body.phone).trim() : target.phone;
  const replaceExistingLeader = Boolean(req.body?.replace_existing_leader);

  let cellId = target.cell_id;
  if (target.role === 'leader' && req.body?.cell_id !== undefined) {
    cellId = req.body.cell_id ? Number(req.body.cell_id) : null;
  } else if (target.role !== 'leader') {
    cellId = null;
  }

  if (!name) {
    return res.status(400).json({ error: 'Name cannot be empty' });
  }
  if (!phone) {
    return res.status(400).json({ error: 'Phone number cannot be empty' });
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
      db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(existingLeader.id);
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
      loginAttempts.delete(target.phone);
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

  const temporaryPassword = generateTempPassword();
  const hash = bcrypt.hashSync(temporaryPassword, 10);

  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?')
    .run(hash, target.id);

  // Clear any active login lockout for this phone number
  loginAttempts.delete(target.phone);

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

  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(target.id);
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
      db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(existingLeader.id);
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
