const crypto = require('crypto');

const TEMP_WORDS = [
  'Grace', 'Faith', 'Peace', 'Hope', 'Light', 'Mercy', 'Glory', 'Praise',
  'Unity', 'Truth', 'Bless', 'Crown', 'Haven', 'Trust', 'Cedar', 'Olive',
  'Joyful', 'Shield', 'Anchor', 'Beacon', 'Bridge', 'Bright', 'Caring', 'Chosen',
  'Corner', 'Dawn', 'Devote', 'Elder', 'Ember', 'Favour', 'Firm', 'Flame',
  'Garden', 'Gentle', 'Giver', 'Harbor', 'Harvest', 'Healer', 'Heart', 'Honor',
  'Humble', 'Impact', 'Keeper', 'Kindle', 'Kingdom', 'Lantern', 'Laurel', 'Meadow',
  'Mighty', 'Morning', 'Noble', 'Orchard', 'Pillar', 'Promise', 'Refuge', 'Renew',
  'River', 'Shepherd', 'Shining', 'Spring', 'Steady', 'Strength', 'Summit', 'Wisdom'
];

function generateTempPassword() {
  const word = TEMP_WORDS[crypto.randomInt(0, TEMP_WORDS.length)];
  const digits = crypto.randomInt(100000, 1000000);
  return `${word}-${digits}`;
}

function logAudit(db, userId, action, details) {
  db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)')
    .run(userId, action, details || null);
}

// Neutralize spreadsheet formula triggers (=, +, -, @, tab, CR) to prevent CSV formula injection
function neutralizeFormula(str) {
  if (/^[\t\r\n ]*[=+\-@]|^[\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const safe = neutralizeFormula(String(value));
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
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

function normalizeTxnId(raw) {
  return String(raw || '').trim().replace(/\s+/g, '').toUpperCase();
}

function isValidTxnId(normalized) {
  return /^[A-Z0-9._-]{6,40}$/.test(normalized);
}

function normalizePhone(raw) {
  return String(raw || '').trim().replace(/[\s()-]+/g, '');
}

function isValidPhone(normalized) {
  return /^\+?\d{7,15}$/.test(normalized);
}

function isValidCalendarDate(str) {
  const s = String(str || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseAndValidateAmount(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return { ok: false, error: 'Amount must be a positive number' };
  }
  if (n > 1000000) {
    return { ok: false, error: 'Amount exceeds maximum allowed value (GHS 1,000,000)' };
  }
  const rounded = Math.round(n * 100) / 100;
  if (Math.abs(rounded * 100 - n * 100) > 1e-6) {
    return { ok: false, error: 'Amount can have at most 2 decimal places' };
  }
  return { ok: true, value: rounded };
}

function validatePassword(pw, label = 'Password') {
  const s = String(pw || '');
  if (s.length < 8) {
    return `${label} must be at least 8 characters`;
  }
  if (Buffer.byteLength(s, 'utf8') > 72) {
    return `${label} must be 72 bytes or fewer`;
  }
  return null;
}

function escapeLike(str) {
  return String(str || '').replace(/[\\%_]/g, '\\$&');
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

module.exports = {
  generateTempPassword,
  logAudit,
  neutralizeFormula,
  escapeCsvCell,
  toCsv,
  parseCsv,
  normalizeTxnId,
  isValidTxnId,
  normalizePhone,
  isValidPhone,
  isValidCalendarDate,
  parseAndValidateAmount,
  validatePassword,
  escapeLike,
  parseCookies
};
