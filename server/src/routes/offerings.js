const express = require('express');
const db = require('../db');
const { authenticate, requireRole } = require('../auth');
const {
  logAudit,
  toCsv,
  normalizeTxnId,
  isValidTxnId,
  isValidCalendarDate,
  parseAndValidateAmount,
  escapeLike
} = require('../utils');

const router = express.Router();

function queryOfferings(query = {}) {
  const conditions = [];
  const params = [];

  const q = String(query.q || '').trim();
  if (q) {
    const like = `%${escapeLike(q)}%`;
    conditions.push(
      "(o.momo_transaction_id LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')"
    );
    params.push(like, like, like);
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

  const status = String(query.status || 'all').trim().toLowerCase();
  if (status === 'pending') {
    conditions.push("o.status = 'pending'");
  } else if (status === 'verified') {
    conditions.push("o.status = 'verified' AND r.id IS NULL");
  } else if (status === 'rejected') {
    conditions.push("o.status = 'rejected'");
  } else if (status === 'reimbursed') {
    conditions.push('r.id IS NOT NULL');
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
    SELECT o.*, c.name AS cell_name, c.zone_id, z.name AS zone_name,
      u.name AS leader_name, u.phone AS leader_phone,
      r.id AS reimbursement_id, r.paid_at AS reimbursed_at
    FROM offerings o
    JOIN cells c ON c.id = o.cell_id
    JOIN zones z ON z.id = c.zone_id
    JOIN users u ON u.id = o.submitted_by
    LEFT JOIN reimbursements r ON r.offering_id = o.id
    ${whereClause}
    ORDER BY o.created_at DESC, o.id DESC
  `).all(...params);
}

// Leader submits an offering for their cell
router.post('/', authenticate, requireRole('leader'), (req, res) => {
  const { amount, meeting_date, momo_transaction_id } = req.body || {};

  if (amount === undefined || amount === null || amount === '' || !meeting_date || !momo_transaction_id) {
    return res.status(400).json({ error: 'Amount, meeting date and momo transaction ID are required' });
  }
  const amountCheck = parseAndValidateAmount(amount);
  if (!amountCheck.ok) {
    return res.status(400).json({ error: amountCheck.error });
  }
  const parsedAmount = amountCheck.value;

  const txnId = normalizeTxnId(momo_transaction_id);
  if (!isValidTxnId(txnId)) {
    return res.status(400).json({
      error: 'Momo transaction ID must be 6–40 letters, numbers, dots, underscores, or hyphens'
    });
  }
  if (!isValidCalendarDate(meeting_date)) {
    return res.status(400).json({ error: 'Meeting date must be a valid calendar date (YYYY-MM-DD)' });
  }

  if (!req.user.cell_id) {
    return res.status(400).json({ error: 'Your account is not assigned to a cell. Please contact the admin.' });
  }
  const cell = db.prepare('SELECT id, name, is_active FROM cells WHERE id = ?').get(req.user.cell_id);
  if (!cell || !cell.is_active) {
    return res.status(400).json({ error: 'Your assigned cell is archived. Please contact the admin.' });
  }

  // Only block duplicate transaction IDs on active (pending or verified) submissions;
  // normalized & case-insensitive so casing/spacing variations cannot bypass duplicate detection.
  const duplicate = db.prepare(
    "SELECT id FROM offerings WHERE momo_transaction_id = ? COLLATE NOCASE AND status != 'rejected'"
  ).get(txnId);
  if (duplicate) {
    logAudit(db, req.user.id, 'duplicate_submission', `Blocked duplicate transaction ID "${txnId}"`);
    return res.status(409).json({
      error: 'This momo transaction ID has already been submitted. One payment can only be claimed once.'
    });
  }

  let result;
  try {
    result = db.prepare(`
      INSERT INTO offerings (cell_id, submitted_by, amount, meeting_date, momo_transaction_id)
      VALUES (?, ?, ?, ?, ?)
    `).run(req.user.cell_id, req.user.id, parsedAmount, meeting_date, txnId);
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE constraint failed')) {
      logAudit(db, req.user.id, 'duplicate_submission', `Blocked duplicate transaction ID "${txnId}"`);
      return res.status(409).json({
        error: 'This momo transaction ID has already been submitted. One payment can only be claimed once.'
      });
    }
    throw err;
  }

  logAudit(
    db,
    req.user.id,
    'submit_offering',
    `Submitted GHS ${parsedAmount} for meeting ${meeting_date}, txn ${txnId}`
  );

  const offering = db.prepare('SELECT * FROM offerings WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ offering });
});

// Leader sees their own submissions and statuses
router.get('/mine', authenticate, requireRole('leader'), (req, res) => {
  const offerings = db.prepare(`
    SELECT o.*, c.name AS cell_name, z.name AS zone_name,
      r.id AS reimbursement_id, r.paid_at AS reimbursed_at
    FROM offerings o
    JOIN cells c ON c.id = o.cell_id
    JOIN zones z ON z.id = c.zone_id
    LEFT JOIN reimbursements r ON r.offering_id = o.id
    WHERE o.submitted_by = ?
    ORDER BY o.created_at DESC, o.id DESC
  `).all(req.user.id);

  const totals = {
    verified: offerings.filter((o) => o.status === 'verified' && !o.reimbursement_id)
      .reduce((sum, o) => sum + o.amount, 0),
    reimbursed: offerings.filter((o) => o.reimbursement_id)
      .reduce((sum, o) => sum + o.amount, 0),
    pending: offerings.filter((o) => o.status === 'pending')
      .reduce((sum, o) => sum + o.amount, 0)
  };

  res.json({ offerings, totals });
});

// Treasurer/admin sees pending verifications
router.get('/pending', authenticate, requireRole('treasurer', 'admin'), (req, res) => {
  const offerings = db.prepare(`
    SELECT o.*, c.name AS cell_name, z.name AS zone_name, u.name AS leader_name, u.phone AS leader_phone
    FROM offerings o
    JOIN cells c ON c.id = o.cell_id
    JOIN zones z ON z.id = c.zone_id
    JOIN users u ON u.id = o.submitted_by
    WHERE o.status = 'pending'
    ORDER BY o.created_at ASC, o.id ASC
  `).all();
  res.json({ offerings });
});

// Treasurer/admin exports filtered offerings as CSV
router.get('/export', authenticate, requireRole('treasurer', 'admin'), (req, res) => {
  const offerings = queryOfferings(req.query);
  const headers = [
    'ID', 'Meeting Date', 'Zone', 'Cell', 'Leader', 'Phone',
    'Amount (GHS)', 'Momo Txn ID', 'Status', 'Rejection Reason', 'Verified At', 'Reimbursed At'
  ];
  const rows = offerings.map((o) => [
    o.id,
    o.meeting_date,
    o.zone_name,
    o.cell_name,
    o.leader_name,
    o.leader_phone,
    Number(o.amount).toFixed(2),
    o.momo_transaction_id,
    o.reimbursed_at ? 'reimbursed' : o.status,
    o.rejection_reason || '',
    o.verified_at || '',
    o.reimbursed_at || ''
  ]);

  const csv = toCsv(headers, rows);
  const today = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="offerings-${today}.csv"`);
  res.send(csv);
});

// Treasurer/admin sees all offerings (with optional search/filter query params)
router.get('/', authenticate, requireRole('treasurer', 'admin'), (req, res) => {
  const offerings = queryOfferings(req.query);
  res.json({ offerings });
});

// Treasurer ONLY verifies a pending offering
router.patch('/:id/verify', authenticate, requireRole('treasurer'), (req, res) => {
  const offering = db.prepare('SELECT * FROM offerings WHERE id = ?').get(req.params.id);
  if (!offering) return res.status(404).json({ error: 'Offering not found' });
  if (offering.status !== 'pending') {
    return res.status(400).json({ error: `Offering is already ${offering.status}` });
  }

  const update = db.prepare(`
    UPDATE offerings SET status = 'verified', verified_by = ?, verified_at = datetime('now')
    WHERE id = ? AND status = 'pending'
  `).run(req.user.id, offering.id);

  if (update.changes !== 1) {
    return res.status(409).json({ error: 'Offering status changed concurrently' });
  }

  logAudit(
    db,
    req.user.id,
    'verify_offering',
    `Verified offering #${offering.id} (GHS ${offering.amount}, txn ${offering.momo_transaction_id})`
  );

  res.json({ offering: db.prepare('SELECT * FROM offerings WHERE id = ?').get(offering.id) });
});

// Treasurer ONLY rejects a pending offering with a reason
router.patch('/:id/reject', authenticate, requireRole('treasurer'), (req, res) => {
  const reason = String(req.body?.reason || '').trim();
  if (!reason) {
    return res.status(400).json({ error: 'A rejection reason is required' });
  }
  if (reason.length > 500) {
    return res.status(400).json({ error: 'Rejection reason must be 500 characters or fewer' });
  }

  const offering = db.prepare('SELECT * FROM offerings WHERE id = ?').get(req.params.id);
  if (!offering) return res.status(404).json({ error: 'Offering not found' });
  if (offering.status !== 'pending') {
    return res.status(400).json({ error: `Offering is already ${offering.status}` });
  }

  const update = db.prepare(
    "UPDATE offerings SET status = 'rejected', rejection_reason = ?, verified_by = ?, verified_at = datetime('now') WHERE id = ? AND status = 'pending'"
  ).run(reason, req.user.id, offering.id);

  if (update.changes !== 1) {
    return res.status(409).json({ error: 'Offering status changed concurrently' });
  }

  logAudit(db, req.user.id, 'reject_offering', `Rejected offering #${offering.id}: ${reason}`);

  res.json({ offering: db.prepare('SELECT * FROM offerings WHERE id = ?').get(offering.id) });
});

module.exports = router;
