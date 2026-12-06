const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { authenticate, requireRole } = require('../auth');
const { generateTempPassword, logAudit, parseCsv } = require('../utils');

const router = express.Router();

function getCellById(id) {
  return db.prepare(`
    SELECT c.id, c.name, c.zone_id, c.is_active, c.created_at,
      z.name AS zone_name,
      u.id AS leader_id, u.name AS leader_name, u.phone AS leader_phone
    FROM cells c
    JOIN zones z ON z.id = c.zone_id
    LEFT JOIN users u ON u.cell_id = c.id AND u.role = 'leader' AND u.is_active = 1
    WHERE c.id = ?
  `).get(id);
}

// List all cells with zone name and active leader info
router.get('/', authenticate, requireRole('treasurer', 'admin'), (req, res) => {
  const cells = db.prepare(`
    SELECT c.id, c.name, c.zone_id, c.is_active, c.created_at,
      z.name AS zone_name,
      u.id AS leader_id, u.name AS leader_name, u.phone AS leader_phone
    FROM cells c
    JOIN zones z ON z.id = c.zone_id
    LEFT JOIN users u ON u.cell_id = c.id AND u.role = 'leader' AND u.is_active = 1
    ORDER BY c.is_active DESC, z.name ASC, c.name ASC
  `).all();
  res.json({ cells });
});

// Create a new cell under a zone
router.post('/', authenticate, requireRole('admin'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const zoneId = Number(req.body?.zone_id);

  if (!name || !zoneId) {
    return res.status(400).json({ error: 'Cell name and zone are required' });
  }

  const zone = db.prepare('SELECT id, name FROM zones WHERE id = ?').get(zoneId);
  if (!zone) {
    return res.status(400).json({ error: 'Selected zone does not exist' });
  }

  const existing = db.prepare('SELECT id FROM cells WHERE LOWER(name) = LOWER(?)').get(name);
  if (existing) {
    return res.status(409).json({ error: `Cell "${name}" already exists` });
  }

  const result = db.prepare('INSERT INTO cells (name, zone_id) VALUES (?, ?)').run(name, zoneId);
  logAudit(db, req.user.id, 'create_cell', `Created cell "${name}" in zone "${zone.name}"`);

  res.status(201).json({ cell: getCellById(result.lastInsertRowid) });
});

// Bulk CSV import of zones, cells, and leaders (supports dry_run preview)
router.post('/import', authenticate, requireRole('admin'), (req, res) => {
  const dryRun = Boolean(req.body?.dry_run);
  let inputRows = [];

  if (typeof req.body?.csv === 'string') {
    const records = parseCsv(req.body.csv);
    if (records.length < 2) {
      return res.status(400).json({
        error: 'CSV must include a header row (zone_name,cell_name,leader_name,leader_phone) and at least one data row'
      });
    }

    const headerMap = {};
    records[0].forEach((col, idx) => {
      headerMap[col.trim().toLowerCase().replace(/\s+/g, '_')] = idx;
    });

    const requiredCols = ['zone_name', 'cell_name', 'leader_name', 'leader_phone'];
    const missingCols = requiredCols.filter((c) => headerMap[c] === undefined);
    if (missingCols.length > 0) {
      return res.status(400).json({
        error: `Missing required CSV column(s): ${missingCols.join(', ')}. Expected: zone_name,cell_name,leader_name,leader_phone`
      });
    }

    for (let i = 1; i < records.length; i++) {
      const rec = records[i];
      inputRows.push({
        row_number: i + 1,
        zone_name: String(rec[headerMap.zone_name] ?? '').trim(),
        cell_name: String(rec[headerMap.cell_name] ?? '').trim(),
        leader_name: String(rec[headerMap.leader_name] ?? '').trim(),
        leader_phone: String(rec[headerMap.leader_phone] ?? '').trim()
      });
    }
  } else if (Array.isArray(req.body?.rows)) {
    inputRows = req.body.rows.map((r, idx) => ({
      row_number: idx + 1,
      zone_name: String(r?.zone_name ?? '').trim(),
      cell_name: String(r?.cell_name ?? '').trim(),
      leader_name: String(r?.leader_name ?? '').trim(),
      leader_phone: String(r?.leader_phone ?? '').trim()
    }));
  } else {
    return res.status(400).json({ error: 'Provide either a "csv" string or a "rows" array' });
  }

  if (inputRows.length === 0) {
    return res.status(400).json({ error: 'No data rows found to import' });
  }

  // Load current DB state for validation
  const existingZones = new Map();
  for (const z of db.prepare('SELECT id, name FROM zones').all()) {
    existingZones.set(z.name.toLowerCase(), z);
  }
  const existingCells = new Set(
    db.prepare('SELECT name FROM cells').all().map((c) => c.name.toLowerCase())
  );
  const existingPhones = new Set(
    db.prepare('SELECT phone FROM users').all().map((u) => u.phone)
  );

  const seenCells = new Set();
  const seenPhones = new Set();
  const newZonesSet = new Set();
  const existingZonesUsedSet = new Set();

  const validatedRows = inputRows.map((row) => {
    const errors = [];
    if (!row.zone_name) errors.push('Missing zone_name');
    if (!row.cell_name) errors.push('Missing cell_name');
    if (!row.leader_name) errors.push('Missing leader_name');
    if (!row.leader_phone) errors.push('Missing leader_phone');

    const cellKey = row.cell_name.toLowerCase();
    if (row.cell_name) {
      if (seenCells.has(cellKey)) {
        errors.push('Duplicate cell_name in CSV');
      } else if (existingCells.has(cellKey)) {
        errors.push(`Cell "${row.cell_name}" already exists`);
      }
      seenCells.add(cellKey);
    }

    if (row.leader_phone) {
      if (seenPhones.has(row.leader_phone)) {
        errors.push('Duplicate leader_phone in CSV');
      } else if (existingPhones.has(row.leader_phone)) {
        errors.push(`Phone "${row.leader_phone}" is already registered`);
      }
      seenPhones.add(row.leader_phone);
    }

    let zoneStatus = null;
    if (row.zone_name) {
      const zKey = row.zone_name.toLowerCase();
      if (existingZones.has(zKey)) {
        zoneStatus = 'existing';
        existingZonesUsedSet.add(zKey);
      } else {
        zoneStatus = 'new';
        newZonesSet.add(zKey);
      }
    }

    return {
      ...row,
      zone_status: zoneStatus,
      valid: errors.length === 0,
      errors
    };
  });

  const errorCount = validatedRows.filter((r) => !r.valid).length;
  const summary = {
    total: validatedRows.length,
    valid_count: validatedRows.length - errorCount,
    error_count: errorCount,
    new_zones: newZonesSet.size,
    existing_zones: existingZonesUsedSet.size,
    new_cells: validatedRows.length - errorCount,
    new_leaders: validatedRows.length - errorCount
  };

  if (dryRun) {
    return res.json({
      dry_run: true,
      valid: errorCount === 0,
      summary,
      rows: validatedRows
    });
  }

  if (errorCount > 0) {
    return res.status(400).json({
      error: `Cannot import: ${errorCount} row(s) have validation errors`,
      valid: false,
      summary,
      rows: validatedRows
    });
  }

  // Execute import atomically
  const created = [];
  const zoneIdByLower = new Map();
  for (const [k, z] of existingZones.entries()) {
    zoneIdByLower.set(k, z.id);
  }

  db.exec('BEGIN');
  try {
    let zonesCreated = 0;
    for (const row of validatedRows) {
      const zKey = row.zone_name.toLowerCase();
      let zoneId = zoneIdByLower.get(zKey);
      if (!zoneId) {
        const zRes = db.prepare('INSERT INTO zones (name) VALUES (?)').run(row.zone_name);
        zoneId = zRes.lastInsertRowid;
        zoneIdByLower.set(zKey, zoneId);
        zonesCreated += 1;
      }

      const cRes = db.prepare('INSERT INTO cells (name, zone_id) VALUES (?, ?)')
        .run(row.cell_name, zoneId);
      const cellId = cRes.lastInsertRowid;

      const tempPassword = generateTempPassword();
      const hash = bcrypt.hashSync(tempPassword, 10);
      const uRes = db.prepare(
        "INSERT INTO users (name, phone, password_hash, role, cell_id, must_change_password) VALUES (?, ?, ?, 'leader', ?, 1)"
      ).run(row.leader_name, row.leader_phone, hash, cellId);

      created.push({
        zone_id: zoneId,
        zone_name: row.zone_name,
        cell_id: cellId,
        cell_name: row.cell_name,
        user_id: uRes.lastInsertRowid,
        leader_name: row.leader_name,
        leader_phone: row.leader_phone,
        temporary_password: tempPassword
      });
    }

    logAudit(
      db,
      req.user.id,
      'bulk_import',
      `Bulk imported ${zonesCreated} new zone(s), ${created.length} cell(s), and ${created.length} leader(s)`
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.status(201).json({
    ok: true,
    summary,
    created
  });
});

// Edit cell: rename, move to another zone, or archive/reactivate
router.patch('/:id', authenticate, requireRole('admin'), (req, res) => {
  const cell = db.prepare('SELECT * FROM cells WHERE id = ?').get(req.params.id);
  if (!cell) {
    return res.status(404).json({ error: 'Cell not found' });
  }

  const name = req.body?.name !== undefined ? String(req.body.name).trim() : cell.name;
  const zoneId = req.body?.zone_id !== undefined ? Number(req.body.zone_id) : cell.zone_id;
  const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : cell.is_active;

  if (!name) {
    return res.status(400).json({ error: 'Cell name cannot be empty' });
  }

  const zone = db.prepare('SELECT id, name FROM zones WHERE id = ?').get(zoneId);
  if (!zone) {
    return res.status(400).json({ error: 'Selected zone does not exist' });
  }

  const duplicate = db.prepare('SELECT id FROM cells WHERE LOWER(name) = LOWER(?) AND id != ?')
    .get(name, cell.id);
  if (duplicate) {
    return res.status(409).json({ error: `Cell "${name}" already exists` });
  }

  db.prepare('UPDATE cells SET name = ?, zone_id = ?, is_active = ? WHERE id = ?')
    .run(name, zoneId, isActive, cell.id);

  let action = 'update_cell';
  if (isActive !== cell.is_active) {
    action = isActive ? 'reactivate_cell' : 'archive_cell';
  }
  logAudit(
    db,
    req.user.id,
    action,
    `Updated cell #${cell.id} ("${name}", zone "${zone.name}", active=${isActive})`
  );

  res.json({ cell: getCellById(cell.id) });
});

module.exports = router;
