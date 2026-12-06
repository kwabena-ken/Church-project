const jwt = require('jsonwebtoken');
const db = require('./db');
const { parseCookies } = require('./utils');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET must be set in production');
  }
  console.warn('WARNING: JWT_SECRET not set, using insecure dev secret');
}

const DEV_SECRET = 'dev-only-secret-do-not-use-in-production';
const TOKEN_TTL = '12h';
const SESSION_COOKIE_NAME = 'cot_session';
const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function setSessionCookie(req, res, token) {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    maxAge: SESSION_MAX_AGE_MS,
    path: '/api'
  });
}

function clearSessionCookie(req, res) {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    path: '/api'
  });
}

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      role: user.role,
      cell_id: user.cell_id,
      name: user.name,
      tv: Number(user.token_version || 0)
    },
    JWT_SECRET || DEV_SECRET,
    { expiresIn: TOKEN_TTL, algorithm: 'HS256' }
  );
}

function extractToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    const bearer = header.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

function makeAuthenticate({ allowPasswordChange = false } = {}) {
  return (req, res, next) => {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET || DEV_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const user = db.prepare(`
      SELECT id, name, phone, role, cell_id, is_active, must_change_password, token_version
      FROM users WHERE id = ?
    `).get(decoded.id);

    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'Account no longer active' });
    }

    if (Number(decoded.tv) !== Number(user.token_version)) {
      return res.status(401).json({ error: 'Session invalidated. Please sign in again.' });
    }

    if (!allowPasswordChange && user.must_change_password) {
      return res.status(403).json({
        error: 'You must change your password before accessing the app',
        code: 'MUST_CHANGE_PASSWORD'
      });
    }

    req.user = user;
    next();
  };
}

const authenticate = makeAuthenticate({ allowPasswordChange: false });
const authenticateAllowPasswordChange = makeAuthenticate({ allowPasswordChange: true });

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

module.exports = {
  SESSION_COOKIE_NAME,
  isSecureRequest,
  setSessionCookie,
  clearSessionCookie,
  signToken,
  authenticate,
  authenticateAllowPasswordChange,
  requireRole
};
