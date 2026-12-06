const express = require('express');
const db = require('../db');
const { authenticate, requireRole } = require('../auth');
const { logAudit } = require('../utils');

const router = express.Router();

// List all zones with cell counts
router.get('/', authenticate, requireRole('treasurer', 'admin'), (req, res) => {
  const zones = db.prepare(`
    SELECT z.id, z.name, z.created_at,
      COUNT(c.id) AS cell_count,
      COALESCE(SUM(CASE WHEN c.is_active = 1 THEN 1 ELSE 0 END), 0) AS active_cell_count
    FROM zones z
    LEFT JOIN cells c ON c.zone_id = z.id
    GROUP BY z.id
    ORDER BY z.name ASC
  `).all();
  res.json({ zones });
});

// Create a new zone
router.post('/', authenticate, requireRole('admin'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name || name.length > 100) {
    return res.status(400).json({ error: 'Zone name must be between 1 and 100 characters' });
  }

  const existing = db.prepare('SELECT id FROM zones WHERE LOWER(name) = LOWER(?)').get(name);
  if (existing) {
    return res.status(409).json({ error: `Zone "${name}" already exists` });
  }

  const result = db.prepare('INSERT INTO zones (name) VALUES (?)').run(name);
  logAudit(db, req.user.id, 'create_zone', `Created zone "${name}"`);

  const zone = db.prepare(`
    SELECT z.id, z.name, z.created_at, 0 AS cell_count, 0 AS active_cell_count
    FROM zones z WHERE z.id = ?
  `).get(result.lastInsertRowid);
  res.status(201).json({ zone });
});

// Rename a zone
router.patch('/:id', authenticate, requireRole('admin'), (req, res) => {
  const zone = db.prepare('SELECT * FROM zones WHERE id = ?').get(req.params.id);
  if (!zone) {
    return res.status(404).json({ error: 'Zone not found' });
  }

  const name = String(req.body?.name || '').trim();
  if (!name || name.length > 100) {
    return res.status(400).json({ error: 'Zone name must be between 1 and 100 characters' });
  }

  const duplicate = db.prepare('SELECT id FROM zones WHERE LOWER(name) = LOWER(?) AND id != ?')
    .get(name, zone.id);
  if (duplicate) {
    return res.status(409).json({ error: `Zone "${name}" already exists` });
  }

  db.prepare('UPDATE zones SET name = ? WHERE id = ?').run(name, zone.id);
  logAudit(db, req.user.id, 'update_zone', `Renamed zone #${zone.id} from "${zone.name}" to "${name}"`);

  const updated = db.prepare(`
    SELECT z.id, z.name, z.created_at,
      COUNT(c.id) AS cell_count,
      COALESCE(SUM(CASE WHEN c.is_active = 1 THEN 1 ELSE 0 END), 0) AS active_cell_count
    FROM zones z
    LEFT JOIN cells c ON c.zone_id = z.id
    WHERE z.id = ?
    GROUP BY z.id
  `).get(zone.id);
  res.json({ zone: updated });
});

module.exports = router;
