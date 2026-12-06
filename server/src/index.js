const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

require('./db');
const { isSecureRequest } = require('./auth');
const authRoutes = require('./routes/auth');
const offeringRoutes = require('./routes/offerings');
const reimbursementRoutes = require('./routes/reimbursements');
const zoneRoutes = require('./routes/zones');
const cellRoutes = require('./routes/cells');

const app = express();
const PORT = process.env.PORT || 4000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Hide Express fingerprint and trust reverse proxy (Railway / Render) for req.ip & req.secure
app.disable('x-powered-by');
app.set('trust proxy', 1);

// HTTP security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (isSecureRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Strict CORS configuration (same-origin by default in production; override via ALLOWED_ORIGIN)
const configuredOrigins = String(process.env.ALLOWED_ORIGIN || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const devOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173', `http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
const allowedOrigins = configuredOrigins.length > 0 ? configuredOrigins : (IS_PROD ? [] : devOrigins);

app.use(cors({
  origin(origin, callback) {
    // Allow non-browser requests or same-origin requests without Origin header
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(null, false);
  },
  credentials: true
}));

app.use(express.json({ limit: '1mb' }));

// CSRF origin check on state-changing API requests (protects HttpOnly cookie sessions)
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin) return next();

  const expectedHost = req.headers.host;
  let originHost = null;
  try {
    originHost = new URL(origin).host;
  } catch {
    return res.status(403).json({ error: 'Invalid request origin' });
  }

  if (originHost === expectedHost || allowedOrigins.includes(origin)) {
    return next();
  }
  return res.status(403).json({ error: 'Cross-origin request blocked' });
});

// Per-IP rate limit middleware (prevents one noisy client from affecting the whole church)
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX) || 300;
const MAX_RATE_IPS = 10000;
const ipHits = new Map();

app.use('/api', (req, res, next) => {
  const now = Date.now();
  if (ipHits.size >= MAX_RATE_IPS) {
    for (const [k, v] of ipHits.entries()) {
      if (now - v.windowStart > RATE_WINDOW_MS) ipHits.delete(k);
    }
  }
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
  let entry = ipHits.get(ip);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    entry = { count: 0, windowStart: now };
  }
  entry.count += 1;
  ipHits.set(ip, entry);

  if (entry.count > RATE_LIMIT_MAX) {
    return res.status(429).json({ error: 'Too many requests, slow down' });
  }
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/offerings', offeringRoutes);
app.use('/api/reimbursements', reimbursementRoutes);
app.use('/api/zones', zoneRoutes);
app.use('/api/cells', cellRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// serve the built client in production
const clientDist = path.join(__dirname, '..', '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`Cell Offerings Tracker API running on http://localhost:${PORT}`);
});
