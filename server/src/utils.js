const crypto = require('crypto');

const TEMP_WORDS = [
  'Grace', 'Faith', 'Peace', 'Hope', 'Light', 'Mercy', 'Glory', 'Praise',
  'Unity', 'Truth', 'Bless', 'Crown', 'Haven', 'Trust', 'Cedar', 'Olive'
];

function generateTempPassword() {
  const word = TEMP_WORDS[crypto.randomInt(0, TEMP_WORDS.length)];
  const digits = crypto.randomInt(1000, 10000);
  return `${word}-${digits}`;
}

function logAudit(db, userId, action, details) {
  db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)')
    .run(userId, action, details || null);
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  // UTF-8 BOM makes Excel open UTF-8 characters cleanly
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function parseCsv(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        records.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) {
      records.push(row);
    }
  }

  return records;
}

module.exports = {
  generateTempPassword,
  logAudit,
  escapeCsvCell,
  toCsv,
  parseCsv
};
