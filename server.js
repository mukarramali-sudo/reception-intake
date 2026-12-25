const cors = require('cors');
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { extractMulkia } = require('./extractor');

const app = express();
const PORT = Number(process.env.PORT || 3030);
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'intakes.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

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
    visionConfigured: Boolean(process.env.VISION_API_KEY),
    model: process.env.VISION_MODEL || 'gpt-4o-mini',
  });
});

app.post('/api/scan-mulkia', upload.single('image'), async (request, response) => {
  try {
    if (!request.file) {
      return response.status(400).json({ error: 'Please capture or upload a Mulkiya image.' });
    }

    const dataUrl = `data:${request.file.mimetype};base64,${request.file.buffer.toString('base64')}`;
    const details = await extractMulkia(dataUrl);
    response.json({ details });
  } catch (error) {
    console.error('[scan-mulkia]', error);
    response.status(error.status || 500).json({
      error: error.message || 'Unable to read the Mulkiya.',
      details: error.details,
    });
  }
});

app.get('/api/intakes', (_request, response) => {
  response.json(records.map(receptionProjection));
});

app.get('/api/intakes/:id', (request, response) => {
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

app.post('/api/intakes', (request, response) => {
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

app.patch('/api/intakes/:id/stage', (request, response) => {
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
