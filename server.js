const cors = require('cors');
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { extractMulkia, verifyMulkia } = require('./extractor');

const app = express();
const PORT = Number(process.env.PORT || 3030);
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'intakes.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const RECEPTION_USER = process.env.RECEPTION_USER || 'reception';
const RECEPTION_PASSWORD = process.env.RECEPTION_PASSWORD || '';
const COOKIE_NAME = 'reception_session';
const SESSION_TTL = 8 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET
  || crypto.createHash('sha256').update(`${RECEPTION_PASSWORD}|${__dirname}`).digest('hex');

const STAGES = [
  { key: 'mulkiya', label: 'Mulkiya scanned', shortLabel: 'Mulkiya' },
  { key: 'crm', label: 'Saved to CRM', shortLabel: 'CRM' },
  { key: 'driver', label: 'With driver for photos', shortLabel: 'Driver photos' },
  { key: 'job', label: 'Job created', shortLabel: 'Job created' },
];

function loadRecords() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return [];
  }
}

let records = loadRecords();

function persistRecords() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(records, null, 2));
}

function now() {
  return new Date().toISOString();
}

function stageIndex(stage) {
  return Math.max(0, STAGES.findIndex((item) => item.key === stage));
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(request) {
  return String(request.headers.cookie || '').split(';').reduce((cookies, part) => {
    const separator = part.indexOf('=');
    if (separator < 0) return cookies;
    const key = part.slice(0, separator).trim();
    cookies[key] = decodeURIComponent(part.slice(separator + 1).trim());
    return cookies;
  }, {});
}

function signature(payload) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
}

function makeSession(user) {
  const expiresAt = Date.now() + SESSION_TTL;
  const payload = `${user}.${expiresAt}`;
  return `${payload}.${signature(payload)}`;
}

function hasReceptionSession(request) {
  const token = parseCookies(request)[COOKIE_NAME];
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const payload = `${parts[0]}.${parts[1]}`;
  const expiresAt = Number(parts[1]);
  return parts[0] === RECEPTION_USER
    && Number.isFinite(expiresAt)
    && expiresAt > Date.now()
    && safeEqual(parts[2], signature(payload));
}

function requireReception(request, response, next) {
  if (hasReceptionSession(request)) return next();
  response.status(401).json({ error: 'Reception login required.' });
}

function setSessionCookie(response, value, maxAge = SESSION_TTL) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(value)}; Max-Age=${Math.floor(maxAge / 1000)}; Path=/; HttpOnly; SameSite=Lax${secure}`,
  );
}

function customerProjection(record) {
  const details = record.details || {};
  const plate = details.plate || {};
  const vehicle = details.vehicle || {};
  const city = cleanText(plate.emirate) || 'UAE';
  const make = cleanText(vehicle.make);
  const model = cleanText(vehicle.model);

  return {
    id: record.id,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    stage: record.stage,
    stageIndex: stageIndex(record.stage),
    city,
    plate: {
      code: cleanText(plate.code) || '—',
      number: cleanText(plate.number) || '—',
      category: cleanText(plate.category) || '',
    },
    vehicle: {
      make: make || 'Vehicle',
      model: model || 'Model pending',
      label: [make, model].filter(Boolean).join(' ') || 'Vehicle details pending',
    },
    stages: STAGES.map((item, index) => ({
      ...item,
      state: index < stageIndex(record.stage)
        ? 'complete'
        : index === stageIndex(record.stage)
          ? 'current'
          : 'upcoming',
    })),
  };
}

function receptionProjection(record) {
  return {
    // Queue and status responses intentionally contain no owner, VIN, dates,
    // traffic file number, or OCR transcript. The full record stays server-side.
    ...customerProjection(record),
    customer: customerProjection(record),
  };
}

function validDetails(details) {
  return details && typeof details === 'object' && details.plate && details.vehicle;
}

app.use(cors());
app.use(express.json({ limit: '2mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (_request, file, callback) => {
    if (/^image\/(jpeg|png|webp|heic|heif)$/.test(file.mimetype)) {
      callback(null, true);
    } else {
      callback(new Error('Please use a JPEG, PNG, WebP, or HEIC image.'));
    }
  },
});

app.get('/api/health', (_request, response) => {
  response.json({
    ok: true,
    visionConfigured: Boolean(process.env.VISION_API_KEY || process.env.GEMINI_API_KEY),
    provider: process.env.VISION_PROVIDER || (process.env.GEMINI_API_KEY ? 'gemini' : 'openrouter'),
    model: process.env.VISION_MODEL
      || (process.env.GEMINI_API_KEY ? 'gemini-2.5-flash' : 'gpt-4o-mini'),
    loginConfigured: Boolean(RECEPTION_PASSWORD),
  });
});

app.get('/api/session', (request, response) => {
  response.json({
    authenticated: hasReceptionSession(request),
    user: hasReceptionSession(request) ? RECEPTION_USER : null,
  });
});

app.post('/api/login', (request, response) => {
  if (!RECEPTION_PASSWORD) {
    return response.status(503).json({
      error: 'Reception login is not configured. Set RECEPTION_PASSWORD on the server.',
    });
  }

  const username = cleanText(request.body?.username);
  const password = String(request.body?.password || '');
  if (!safeEqual(username, RECEPTION_USER) || !safeEqual(password, RECEPTION_PASSWORD)) {
    return response.status(401).json({ error: 'Incorrect username or password.' });
  }

  setSessionCookie(response, makeSession(username));
  response.json({ ok: true, user: username });
});

app.post('/api/logout', (_request, response) => {
  setSessionCookie(response, '', 0);
  response.json({ ok: true });
});

app.post('/api/scan-mulkia', requireReception, upload.fields([
  { name: 'front', maxCount: 1 },
  { name: 'back', maxCount: 1 },
]), async (request, response) => {
  try {
    const front = request.files?.front?.[0];
    const back = request.files?.back?.[0];
    if (!front || !back) {
      return response.status(400).json({
        error: 'Capture both the front and back of the Mulkiya before scanning.',
      });
    }

    const toDataUrl = (file) => `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
    const details = await extractMulkia(toDataUrl(front), toDataUrl(back));
    response.json({ details });
  } catch (error) {
    console.error('[scan-mulkia]', error);
    response.status(error.status || 500).json({
      error: error.message || 'Unable to read the Mulkiya.',
      details: error.details,
    });
  }
});

app.post('/api/verify-mulkia', requireReception, upload.single('image'), async (request, response) => {
  try {
    if (!request.file) {
      return response.status(400).json({ error: 'A camera image is required.' });
    }
    const side = request.body?.side === 'back' ? 'back' : 'front';
    const dataUrl = `data:${request.file.mimetype};base64,${request.file.buffer.toString('base64')}`;
    response.json({ verification: await verifyMulkia(dataUrl, side) });
  } catch (error) {
    console.error('[verify-mulkia]', error);
    response.status(error.status || 500).json({
      error: error.message || 'Unable to verify the Mulkiya image.',
    });
  }
});

app.get('/api/intakes', requireReception, (_request, response) => {
  response.json(records.map(receptionProjection));
});

app.get('/api/intakes/:id', requireReception, (request, response) => {
  const record = records.find((item) => item.id === request.params.id);
  if (!record) return response.status(404).json({ error: 'Intake not found.' });
  response.json(receptionProjection(record));
});

app.get('/api/intakes/:id/customer', (request, response) => {
  const record = records.find((item) => item.id === request.params.id);
  if (!record) return response.status(404).json({ error: 'Intake not found.' });

  // Deliberately return only customerProjection. No owner, VIN, dates, or raw OCR text.
  response.json(customerProjection(record));
});

app.post('/api/intakes', requireReception, (request, response) => {
  if (!validDetails(request.body?.details)) {
    return response.status(400).json({ error: 'Mulkiya details are required.' });
  }

  const record = {
    id: `INT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    createdAt: now(),
    updatedAt: now(),
    stage: 'mulkiya',
    details: request.body.details,
  };

  records = [record, ...records];
  persistRecords();
  response.status(201).json(receptionProjection(record));
});

app.patch('/api/intakes/:id/stage', requireReception, (request, response) => {
  const record = records.find((item) => item.id === request.params.id);
  const nextStage = request.body?.stage;

  if (!record) return response.status(404).json({ error: 'Intake not found.' });
  if (!STAGES.some((item) => item.key === nextStage)) {
    return response.status(400).json({ error: 'Unknown workflow stage.' });
  }
  if (stageIndex(nextStage) < stageIndex(record.stage)) {
    return response.status(400).json({ error: 'The workflow cannot move backwards.' });
  }

  record.stage = nextStage;
  record.updatedAt = now();
  persistRecords();
  response.json(receptionProjection(record));
});

app.get('/login', (_request, response) => {
  response.sendFile(path.join(PUBLIC_DIR, 'login.html'));
});

app.use(express.static(PUBLIC_DIR));
app.get('*', (_request, response) => {
  response.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((error, _request, response, _next) => {
  console.error('[server]', error);
  response.status(400).json({ error: error.message || 'Bad request.' });
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Reception Intake listening on http://localhost:${PORT}`);
  });
}

module.exports = app;
