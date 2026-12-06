const express = require('express');
const db = require('../db');
const { authenticate, requireRole } = require('../auth');
const { logAudit, toCsv, isValidCalendarDate, escapeLike } = require('../utils');

const router = express.Router();

function queryReimbursements(query = {}) {
  const conditions = [];
  const params = [];

  const q = String(query.q || '').trim();
  if (q) {
    const like = `%${escapeLike(q)}%`;
    conditions.push(
      "(o.momo_transaction_id LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR payee.name LIKE ? ESCAPE '\\' OR payer.name LIKE ? ESCAPE '\\')"
    );
    params.push(like, like, like, like);
  }

  if (query.zone_id && query.zone_id !== 'all') {
    const zoneId = Number(query.zone_id);
    if (Number.isFinite(zoneId)) {
      conditions.push('c.zone_id = ?');
      params.push(zoneId);
    }
  }

  if (query.cell_id && query.cell_id !== 'all') {
    const cellId = Number(query.cell_id);
    if (Number.isFinite(cellId)) {
      conditions.push('o.cell_id = ?');
      params.push(cellId);
    }
  }

  const from = String(query.from || '').trim();
  if (from && isValidCalendarDate(from)) {
    conditions.push('o.meeting_date >= ?');
    params.push(from);
  }

  const to = String(query.to || '').trim();
  if (to && isValidCalendarDate(to)) {
    conditions.push('o.meeting_date <= ?');
    params.push(to);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  return db.prepare(`
    SELECT r.*, o.momo_transaction_id, o.meeting_date,
      c.name AS cell_name, c.zone_id, z.name AS zone_name,
      payer.name AS paid_by_name, payee.name AS paid_to_name
    FROM reimbursements r
    JOIN offerings o ON o.id = r.offering_id
    JOIN cells c ON c.id = o.cell_id
    JOIN zones z ON z.id = c.zone_id
    JOIN users payer ON payer.id = r.paid_by
    JOIN users payee ON payee.id = r.paid_to
    ${whereClause}
    ORDER BY r.paid_at DESC, r.id DESC
  `).all(...params);
}

// Treasurer/admin sees verified offerings awaiting reimbursement
router.get('/due', authenticate, requireRole('treasurer', 'admin'), (req, res) => {
  const due = db.prepare(`
    SELECT o.id AS offering_id, o.amount, o.momo_transaction_id, o.verified_at, o.meeting_date,
      c.name AS cell_name, z.name AS zone_name, u.name AS leader_name, u.phone AS leader_phone
    FROM offerings o
    JOIN cells c ON c.id = o.cell_id
    JOIN zones z ON z.id = c.zone_id
    JOIN users u ON u.id = o.submitted_by
    LEFT JOIN reimbursements r ON r.offering_id = o.id
    WHERE o.status = 'verified' AND r.id IS NULL
    ORDER BY o.verified_at ASC, o.id ASC
  `).all();

  const totalDue = due.reduce((sum, o) => sum + o.amount, 0);
  res.json({ due, total_due: totalDue });
});

// Treasurer ONLY marks a verified offering as reimbursed
router.post('/', authenticate, requireRole('treasurer'), (req, res) => {
  const { offering_id } = req.body || {};
  if (!offering_id) {
    return res.status(400).json({ error: 'Offering ID is required' });
  }

  const offering = db.prepare('SELECT * FROM offerings WHERE id = ?').get(offering_id);
  if (!offering) return res.status(404).json({ error: 'Offering not found' });
  if (offering.status !== 'verified') {
    return res.status(400).json({ error: 'Only verified offerings can be reimbursed' });
  }

  const existing = db.prepare('SELECT id FROM reimbursements WHERE offering_id = ?').get(offering.id);
  if (existing) {
    return res.status(409).json({ error: 'This offering has already been reimbursed' });
  }

  const cell = db.prepare('SELECT * FROM cells WHERE id = ?').get(offering.cell_id);
  const paidTo = db.prepare("SELECT id FROM users WHERE cell_id = ? AND role = 'leader' AND is_active = 1")
    .get(offering.cell_id);

  try {
    db.prepare('INSERT INTO reimbursements (offering_id, paid_to, amount, paid_by) VALUES (?, ?, ?, ?)')
      .run(offering.id, paidTo ? paidTo.id : offering.submitted_by, offering.amount, req.user.id);
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: 'This offering has already been reimbursed' });
    }
    throw err;
  }

  logAudit(
    db,
    req.user.id,
    'reimburse',
    `Reimbursed GHS ${offering.amount} to "${cell ? cell.name : 'unknown cell'}" for offering #${offering.id}`
  );

  res.status(201).json({
    reimbursement: db.prepare('SELECT * FROM reimbursements WHERE offering_id = ?').get(offering.id)
  });
});

// Leader sees their reimbursement history
router.get('/mine', authenticate, requireRole('leader'), (req, res) => {
  const reimbursements = db.prepare(`
    SELECT r.id, r.amount, r.paid_at, o.meeting_date, o.momo_transaction_id,
      c.name AS cell_name, z.name AS zone_name
    FROM reimbursements r
    JOIN offerings o ON o.id = r.offering_id
    JOIN cells c ON c.id = o.cell_id
    JOIN zones z ON z.id = c.zone_id
    WHERE r.paid_to = ?
    ORDER BY r.paid_at DESC, r.id DESC
  `).all(req.user.id);
  res.json({ reimbursements });
});

// Treasurer/admin exports filtered reimbursements as CSV
router.get('/export', authenticate, requireRole('treasurer', 'admin'), (req, res) => {
  const reimbursements = queryReimbursements(req.query);
  const headers = [
    'ID', 'Paid At', 'Meeting Date', 'Zone', 'Cell',
    'Paid To', 'Paid By', 'Amount (GHS)', 'Momo Txn ID'
  ];
  const rows = reimbursements.map((r) => [
    r.id,
    r.paid_at,
    r.meeting_date,
    r.zone_name,
    r.cell_name,
    r.paid_to_name,
    r.paid_by_name,
    Number(r.amount).toFixed(2),
    r.momo_transaction_id
  ]);

  const csv = toCsv(headers, rows);
  const today = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="reimbursements-${today}.csv"`);
  res.send(csv);
});

// Treasurer/admin sees all reimbursements (with optional filters)
router.get('/', authenticate, requireRole('treasurer', 'admin'), (req, res) => {
  const reimbursements = queryReimbursements(req.query);
  res.json({ reimbursements });
});

module.exports = router;
