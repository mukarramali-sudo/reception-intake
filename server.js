const cors = require('cors');
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { extractMulkia, verifyMulkia, inspectVehicle, locateMulkiyaFields } = require('./extractor');
const { PHOTO_SLOTS, inspectionMatchesDetails, photoEvidence, workflowFor } = require('./workflow');
const { enrichVehicleIdentity } = require('./vehicle-identity');

const app = express();
const PORT = Number(process.env.PORT || 3030);
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'intakes.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || '';
const SUPABASE_TABLE = 'reception_production_intakes';
const RECEPTION_USER = process.env.RECEPTION_USER || 'reception';
const RECEPTION_PASSWORD = process.env.RECEPTION_PASSWORD || '';
const DRIVER_USER = process.env.DRIVER_USER || 'driver';
const DRIVER_PASSWORD = process.env.DRIVER_PASSWORD || '1234';
const COOKIE_NAME = 'reception_session';
const DRIVER_COOKIE_NAME = 'driver_session';
const SESSION_TTL = 8 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET
  || crypto.createHash('sha256').update(`${RECEPTION_PASSWORD}|${__dirname}`).digest('hex');

function loadRecords() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return [];
  }
}

const database = Boolean(SUPABASE_URL && SUPABASE_SECRET_KEY);
let records = database ? [] : loadRecords().map(record => ({
  ...record, crmSavedAt: null, localSavedAt: record.createdAt || now(),
}));
let storageReady = false;
const saving = new Set();

async function loadPersistentRecords() {
  if (!database) {
    if (process.env.NODE_ENV === 'production' || process.env.RENDER || SUPABASE_URL || SUPABASE_SECRET_KEY) {
      throw new Error('Database configuration missing.');
    }
    return;
  }
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?select=id,rev,created_at,record,files&order=created_at.desc&limit=1000`,
    {
      headers: {
        apikey: SUPABASE_SECRET_KEY,
        Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
      },
    },
  );
  if (!response.ok) {
    throw new Error(`Supabase load failed (${response.status}).`);
  }
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error('Supabase returned an invalid intake list.');
  records = rows
    .map((row) => ({
      ...(row.record && typeof row.record === 'object' ? row.record : {}),
      files: row.files && typeof row.files === 'object'
        ? row.files
        : row.record?.files && typeof row.record.files === 'object'
          ? row.record.files
          : {},
      id: row.record?.id || row.id,
      rev: row.rev,
      crmSavedAt: row.record?.crmSavedAt || row.created_at || now(),
      createdAt: row.record?.createdAt || row.created_at || now(),
    }))
    .filter((record) => record.id);
}

const recordsReady = loadPersistentRecords().then(() => { storageReady = true; }).catch((error) => {
  console.error('[storage-load]', error.message);
});

function writeLocal(list) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(list));
}

// Publish a draft only once storage acknowledges this exact intake and revision.
async function saveRecord(record, previous) {
  const { id } = record;
  if (saving.has(id) || records.find(item => item.id === id) !== previous) {
    throw Object.assign(new Error('Intake changed. Refresh and try again.'), { status: 409 });
  }
  saving.add(id);
  try {
    record.rev = Number(previous?.rev || 0) + 1;
    if (database) {
      record.crmSavedAt ||= now();
      const { files, ...metadata } = record;
      const filter = previous ? `&id=eq.${encodeURIComponent(id)}&rev=eq.${previous.rev}` : '';
      const response = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?select=id,rev${filter}`, {
        method: previous ? 'PATCH' : 'POST',
        headers: {
          apikey: SUPABASE_SECRET_KEY, Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
          'Content-Type': 'application/json', Prefer: 'return=representation',
        },
        body: JSON.stringify({ id, rev: record.rev, created_at: record.createdAt, record: metadata, files }),
      });
      const rows = response.ok && await response.json();
      if (rows?.length !== 1 || rows[0].id !== id || Number(rows[0].rev) !== record.rev) {
        throw new Error('Database did not confirm the save. Refresh before retrying.');
      }
    } else {
      record.crmSavedAt = null;
      record.localSavedAt ||= now();
    }
    const next = previous ? records.map(item => item === previous ? record : item) : [record, ...records];
    if (!database) writeLocal(next);
    records = next;
  } finally {
    saving.delete(id);
  }
}

function now() {
  return new Date().toISOString();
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

function hasSession(request, expectedUser, cookieName) {
  const token = parseCookies(request)[cookieName];
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const payload = `${parts[0]}.${parts[1]}`;
  const expiresAt = Number(parts[1]);
  return parts[0] === expectedUser
    && Number.isFinite(expiresAt)
    && expiresAt > Date.now()
    && safeEqual(parts[2], signature(payload));
}

function hasReceptionSession(request) {
  return hasSession(request, RECEPTION_USER, COOKIE_NAME);
}

function hasDriverSession(request) {
  return hasSession(request, DRIVER_USER, DRIVER_COOKIE_NAME);
}

function requireReception(request, response, next) {
  if (hasReceptionSession(request)) return next();
  response.status(401).json({ error: 'Reception login required.' });
}

function requireDriver(request, response, next) {
  if (hasDriverSession(request)) return next();
  response.status(401).json({ error: 'Driver login required.' });
}

function setSessionCookie(response, value, maxAge = SESSION_TTL, cookieName = COOKIE_NAME) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.setHeader(
    'Set-Cookie',
    `${cookieName}=${encodeURIComponent(value)}; Max-Age=${Math.floor(maxAge / 1000)}; Path=/; HttpOnly; SameSite=Lax${secure}`,
  );
}

function customerProjection(record) {
  const details = record.details || {};
  const plate = details.plate || {};
  const vehicle = details.vehicle || {};
  const city = cleanText(plate.emirate) || 'UAE';
  const make = cleanText(vehicle.make);
  const model = cleanText(vehicle.model);
  const workflow = workflowFor(record);

  return {
    id: record.id,
    stage: workflow.stage,
    stageIndex: workflow.stageIndex,
    needsMulkiya: workflow.needsMulkiya,
    stageLabel: workflow.stageLabel,
    progressPercent: workflow.progressPercent,
    photoCount: workflow.photoCount,
    photosComplete: workflow.photosComplete,
    jobComplete: workflow.jobComplete,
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
      year: vehicle.year || null,
      color: cleanText(vehicle.color) || null,
      bodyType: cleanText(vehicle.bodyType) || null,
      powertrain: cleanText(vehicle.powertrain || vehicle.fuelType) || null,
      variant: vehicle.vinLookup?.status === 'confirmed' && vehicle.variantSource !== 'Auto.dev'
        ? cleanText(vehicle.variant) : null,
    },
    stages: workflow.stages,
  };
}

function receptionProjection(record) {
  const details = record.details || {};
  const customer = customerProjection(record);
  const owner = details.owner || {};
  const registration = details.registration || {};
  const vehicle = details.vehicle || {};
  const evidence = photoEvidence(record);
  const inspection = evidence.unrelatedLink ? null : record.inspection || null;
  const photoSlots = PHOTO_SLOTS;
  const mulkiyaSides = [['front', 'mulkiyaFront'], ['back', 'mulkiyaBack']];
  const driverPhotos = Array.isArray(record.driverPhotos) ? record.driverPhotos : [];

  return {
    // Reception can see the operational vehicle details, while raw OCR text and
    // the original card payload remain server-side.
    ...customer,
    customer,
    owner: {
      name: cleanText(owner.nameEn || owner.nameAr) || 'Owner not read',
      nameEn: cleanText(owner.nameEn) || null,
      nameAr: cleanText(owner.nameAr) || null,
      trafficFileNo: cleanText(owner.trafficFileNo) || null,
    },
    vehicle: {
      ...customer.vehicle,
      variant: cleanText(vehicle.variant) || null,
      vin: cleanText(vehicle.vin) || null,
      chassisNo: cleanText(vehicle.chassisNo) || null,
      engineNo: cleanText(vehicle.engineNo) || null,
      variantSource: cleanText(vehicle.variantSource) || null,
      vinLookup: vehicle.vinLookup || null,
      powertrain: cleanText(
        inspection?.powertrain || vehicle.powertrain || vehicle.fuelType,
      ) || null,
    },
    registration: {
      issueDate: cleanText(registration.issueDate) || null,
      expiryDate: cleanText(registration.expiryDate) || null,
      registrationNo: cleanText(registration.registrationNo) || null,
    },
    assignedDriver: record.driverUser || DRIVER_USER,
    needsMulkiya: record.needsMulkiya === true,
    source: record.source || 'reception-mulkia',
    jobNumber: customer.jobComplete ? record.jobNumber : null,
    createdAt: record.createdAt || null,
    updatedAt: record.updatedAt || null,
    crmSavedAt: record.crmSavedAt || null,
    driverAssignedAt: record.driverAssignedAt || null,
    jobCreatedAt: customer.jobComplete ? record.jobCreatedAt : null,
    inspection: inspection
      ? {
        plateMatch: inspection.plateMatch === true,
        odometerKm: inspection.odometerKm || null,
        fuelLevel: inspection.fuelLevel || null,
        powertrain: inspection.powertrain || vehicle.powertrain || vehicle.fuelType || null,
        vehicleMake: inspection.vehicleMake || null,
        vehicleModel: inspection.vehicleModel || null,
        vehicleYear: inspection.vehicleYear || null,
        vehicleColor: inspection.vehicleColor || null,
        exteriorCondition: inspection.exteriorCondition || null,
        warningLights: inspection.warningLights || [],
        confidence: inspection.confidence ?? null,
      }
      : null,
    driverPhotos: photoSlots.map((slot) => {
      const captured = driverPhotos.find((photo) => photo.slot === slot);
      return {
        slot,
        capturedAt: captured?.capturedAt || null,
        available: evidence.slots.includes(slot),
        url: evidence.slots.includes(slot)
          ? `/api/intakes/${encodeURIComponent(record.id)}/photos/${slot}`
          : null,
      };
    }),
    mulkiyaPhotos: mulkiyaSides.map(([side, key]) => ({
      side,
      scan: scanInfo(record, side),
      corners: details.cardCorners?.[side] || null,
      available: Boolean(record.files?.[key]?.data),
      url: record.files?.[key]?.data
        ? `/api/intakes/${encodeURIComponent(record.id)}/mulkiya/${side}`
        : null,
    })),
  };
}

function driverProjection(record) {
  const details = record.details || {};
  const customer = customerProjection(record);
  return {
    id: record.id,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    stage: customer.stage,
    assignedDriver: record.driverUser || DRIVER_USER,
    jobNumber: customer.jobComplete ? record.jobNumber : null,
    plate: details.plate || {},
    vehicle: details.vehicle || {},
    inspection: record.inspection || null,
    customer,
  };
}

function validDetails(details) {
  return details && typeof details === 'object' && details.plate && details.vehicle;
}

function findMulkiyaMatch(inspection) {
  const candidates = records.filter((record) => (
    workflowFor(record).stage === 'driver'
    && record.needsMulkiya !== true
    && inspectionMatchesDetails(inspection, record.details, true)
  ));
  return candidates.length === 1 ? candidates[0] : null;
}

function findPendingDriverIntake(details) {
  const candidates = records.filter((record) => (
    record.needsMulkiya === true
    && photoEvidence(record).count === PHOTO_SLOTS.length
    && inspectionMatchesDetails(record.inspection, details, true)
  ));
  return candidates.length === 1 ? candidates[0] : null;
}

function detailsFromInspection(inspection) {
  return {
    mode: 'driver-inspection',
    plate: {
      number: inspection.carPlateNumber || inspection.carPlate || null,
      code: inspection.carPlateCode || null,
      emirate: inspection.carPlateEmirate || null,
      category: null,
    },
    owner: {
      nameEn: null,
      nameAr: null,
      trafficFileNo: null,
    },
    vehicle: {
      make: inspection.vehicleMake || null,
      model: inspection.vehicleModel || null,
      year: inspection.vehicleYear || null,
      color: inspection.vehicleColor || null,
      bodyType: null,
      powertrain: inspection.powertrain || null,
      vin: null,
      engineNo: null,
      chassisNo: null,
    },
    registration: {
      issueDate: null,
      expiryDate: null,
      registrationNo: null,
    },
    confidence: inspection.confidence ?? null,
    rawText: inspection.rawText || '',
    meta: {
      ...(inspection.meta || {}),
      source: 'driver-inspection',
    },
  };
}

function attachDriverInspection(record, inspection, slots, files = {}) {
  record.inspection = inspection;
  record.driverUser = DRIVER_USER;
  record.driverPhotos = slots.map((slot) => ({ slot, capturedAt: now() }));
  record.files = record.files || {};
  slots.forEach((slot) => {
    const file = files?.[slot]?.[0];
    if (!file) return;
    record.files[slot] = {
      mime: file.mimetype,
      data: file.buffer.toString('base64'),
    };
  });
  record.updatedAt = now();
}

function createJob(record) {
  if (!photoEvidence(record).verified) {
    const error = new Error('Upload and verify all five vehicle photos before creating a job.');
    error.status = 422;
    throw error;
  }
  record.stage = 'job';
  record.needsMulkiya = false;
  record.jobNumber = record.jobNumber || `JOB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  record.jobCreatedAt = record.jobCreatedAt || now();
}

async function createIntakeRecord(details, options = {}) {
  const timestamp = now();
  const record = {
    id: `INT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    createdAt: timestamp,
    updatedAt: timestamp,
    stage: options.stage || 'driver',
    details,
    crmSavedAt: null,
    driverUser: DRIVER_USER,
    driverAssignedAt: timestamp,
    driverPhotos: [],
    files: options.files && typeof options.files === 'object' ? options.files : {},
    inspection: null,
    jobNumber: null,
    source: options.source || 'reception-mulkia',
    needsMulkiya: options.needsMulkiya === true,
  };
  if (options.inspection) attachDriverInspection(record, options.inspection, PHOTO_SLOTS, options.uploads);
  await saveRecord(record);
  return record;
}

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use('/api', async (_request, _response, next) => {
  await recordsReady;
  if (!storageReady) return _response.status(503).json({ error: 'Intake storage unavailable. No changes saved.' });
  next();
});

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
      || (process.env.GEMINI_API_KEY ? 'gemini-3.1-flash-lite' : 'gpt-4o-mini'),
    loginConfigured: Boolean(RECEPTION_PASSWORD),
    driverConfigured: Boolean(DRIVER_PASSWORD),
    storageConfigured: Boolean(SUPABASE_URL && SUPABASE_SECRET_KEY),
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

app.get('/api/driver/session', (request, response) => {
  response.json({
    authenticated: hasDriverSession(request),
    user: hasDriverSession(request) ? DRIVER_USER : null,
  });
});

app.post('/api/driver/login', (request, response) => {
  const username = cleanText(request.body?.username);
  const password = String(request.body?.password || '');
  if (!safeEqual(username, DRIVER_USER) || !safeEqual(password, DRIVER_PASSWORD)) {
    return response.status(401).json({ error: 'Incorrect driver username or password.' });
  }
  setSessionCookie(response, makeSession(username), SESSION_TTL, DRIVER_COOKIE_NAME);
  response.json({ ok: true, user: username });
});

app.post('/api/logout', (_request, response) => {
  setSessionCookie(response, '', 0);
  response.json({ ok: true });
});

app.post('/api/driver/logout', (_request, response) => {
  setSessionCookie(response, '', 0, DRIVER_COOKIE_NAME);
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

    const frontData = front.buffer.toString('base64');
    const backData = back.buffer.toString('base64');
    const toDataUrl = (file, data) => `data:${file.mimetype};base64,${data}`;
    const extracted = await extractMulkia(toDataUrl(front, frontData), toDataUrl(back, backData));
    const details = await enrichVehicleIdentity(extracted);
    if (!validDetails(details)) {
      const error = new Error('The Mulkiya details could not be read.');
      error.status = 502;
      throw error;
    }
    // Keep the private card images on the intake record. They are separate from
    // the driver's vehicle-inspection photo slots and never enter customerProjection.
    const mulkiyaFiles = {
      mulkiyaFront: { mime: front.mimetype, data: frontData },
      mulkiyaBack: { mime: back.mimetype, data: backData },
    };
    let record = findPendingDriverIntake(details);
    let linkedDriverPhotos = false;
    if (record) {
      const previous = record;
      record = { ...previous, inspection: { ...previous.inspection } };
      record.details = details;
      record.files = { ...(record.files || {}), ...mulkiyaFiles };
      record.needsMulkiya = false;
      record.source = 'driver-inspection-linked';
      if (record.inspection) {
        record.inspection.plateMatch = true;
        record.inspection.matchedMulkiya = true;
      }
      record.stage = 'driver';
      if (photoEvidence(record).verified) {
        createJob(record);
        linkedDriverPhotos = true;
      }
      record.updatedAt = now();
      await saveRecord(record, previous);
    } else {
      record = await createIntakeRecord(details, { files: mulkiyaFiles });
    }
    response.status(201).json({
      details,
      linkedDriverPhotos,
      intake: receptionProjection(record),
    });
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

app.get('/api/driver/intakes', requireDriver, (_request, response) => {
  response.json({
    intakes: records
      .filter((record) => workflowFor(record).stage === 'driver' && (record.driverUser || DRIVER_USER) === DRIVER_USER)
      .map(driverProjection),
  });
});

app.post('/api/driver/inspection', requireDriver, upload.fields([
  { name: 'front', maxCount: 1 },
  { name: 'back', maxCount: 1 },
  { name: 'left', maxCount: 1 },
  { name: 'right', maxCount: 1 },
  { name: 'odometer', maxCount: 1 },
]), async (request, response) => {
  const slots = ['front', 'back', 'left', 'right', 'odometer'];
  const missing = slots.filter((slot) => !request.files?.[slot]?.[0]);
  if (missing.length) {
    return response.status(400).json({
      error: `Capture all five photos before submitting: ${missing.join(', ')}.`,
    });
  }

  try {
    const dataUrls = slots.map((slot) => {
      const file = request.files[slot][0];
      return `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
    });
    const inspection = await inspectVehicle(null, dataUrls);
    const odometerReady = Boolean(inspection.odometerKm);
    if (!odometerReady) {
      return response.status(422).json({
        error: 'The odometer could not be read. Retake the odometer photo so the job can be created automatically.',
        inspection,
      });
    }

    const previous = findMulkiyaMatch(inspection);
    if (previous) {
      const matched = { ...previous, files: { ...previous.files } };
      inspection.plateMatch = true;
      inspection.matchedMulkiyaId = matched.id;
      inspection.matchType = 'active-mulkiya';
       attachDriverInspection(matched, inspection, slots, request.files);
      createJob(matched);
      await saveRecord(matched, previous);
      return response.json({
        ok: true,
        matched: true,
        createdNewIntake: false,
        jobCreated: true,
        jobNumber: matched.jobNumber,
        intake: driverProjection(matched),
      });
    }

    const details = detailsFromInspection(inspection);
    inspection.plateMatch = false;
    inspection.matchType = 'no-active-mulkiya';
    const record = await createIntakeRecord(details, {
      inspection, uploads: request.files,
      stage: 'mulkiya',
      source: 'driver-no-mulkia',
      needsMulkiya: true,
    });
    return response.status(201).json({
      ok: true,
      matched: false,
      createdNewIntake: true,
      jobCreated: false,
      intake: driverProjection(record),
    });
  } catch (error) {
    console.error('[driver-camera-inspection]', error);
    response.status(error.status || 502).json({
      error: error.message || 'The AI could not read the vehicle photos.',
    });
  }
});

app.post('/api/driver/intakes/:id/inspection', requireDriver, upload.fields([
  { name: 'front', maxCount: 1 },
  { name: 'back', maxCount: 1 },
  { name: 'left', maxCount: 1 },
  { name: 'right', maxCount: 1 },
  { name: 'odometer', maxCount: 1 },
]), async (request, response) => {
  const previous = records.find((item) => item.id === request.params.id);
  const record = previous && { ...previous, files: { ...previous.files } };
  if (!record) return response.status(404).json({ error: 'Intake not found.' });
  if (workflowFor(record).stage !== 'driver') {
    return response.status(409).json({ error: 'This intake has already completed the driver inspection.' });
  }
  if ((record.driverUser || DRIVER_USER) !== DRIVER_USER) {
    return response.status(403).json({ error: 'This intake is assigned to another driver.' });
  }

  const slots = ['front', 'back', 'left', 'right', 'odometer'];
  const missing = slots.filter((slot) => !request.files?.[slot]?.[0]);
  if (missing.length) {
    return response.status(400).json({
      error: `Capture all five photos before submitting: ${missing.join(', ')}.`,
    });
  }

  try {
    const dataUrls = slots.map((slot) => {
      const file = request.files[slot][0];
      return `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
    });
    const inspection = await inspectVehicle(record.details, dataUrls);
    inspection.plateMatch = inspection.plateMatch === true
      && inspectionMatchesDetails(inspection, record.details);
     attachDriverInspection(record, inspection, slots, request.files);

    const odometerReady = Boolean(inspection.odometerKm);
    if (!inspection.plateMatch || !odometerReady) {
      const problems = [];
      if (!inspection.plateMatch) problems.push('the exterior plate does not match the Mulkiya');
      if (!odometerReady) problems.push('the odometer could not be read');
      return response.status(422).json({
        error: `Inspection needs a retake: ${problems.join(' and ')}.`,
        inspection,
        intake: driverProjection(previous),
      });
    }

    createJob(record);
    await saveRecord(record, previous);
    response.json({
      ok: true,
      jobCreated: true,
      jobNumber: record.jobNumber,
      intake: driverProjection(record),
    });
  } catch (error) {
    console.error('[driver-inspection]', error);
    response.status(error.status || 502).json({
      error: error.message || 'The AI could not verify the vehicle inspection.',
    });
  }
});

app.get('/api/intakes', requireReception, (_request, response) => {
  response.json(records.map(receptionProjection));
});

app.delete('/api/intakes/:id', requireReception, async (request, response) => {
  const index = records.findIndex((item) => item.id === request.params.id);
  if (index < 0) return response.status(404).json({ error: 'Intake not found.' });
  const target = records[index];
  if (saving.has(target.id)) return response.status(409).json({ error: 'Save in progress. Try again.' });
  saving.add(target.id);

  try {
    if (SUPABASE_URL && SUPABASE_SECRET_KEY) {
      const deleteResponse = await fetch(
        `${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?id=eq.${encodeURIComponent(request.params.id)}`,
        {
          method: 'DELETE',
          headers: {
            apikey: SUPABASE_SECRET_KEY,
            Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
          },
        },
      );
      if (!deleteResponse.ok) {
        throw new Error(`Supabase delete failed (${deleteResponse.status}).`);
      }
    }

    const next = records.filter(item => item !== target);
    if (!database) writeLocal(next);
    records = next;
    response.json({ ok: true, id: request.params.id });
  } catch (error) {
    console.error('[intake-delete]', error);
    response.status(500).json({ error: error.message || 'Unable to delete the intake.' });
  } finally {
    saving.delete(target.id);
  }
});

app.get('/api/intakes/:id', requireReception, (request, response) => {
  const record = records.find((item) => item.id === request.params.id);
  if (!record) return response.status(404).json({ error: 'Intake not found.' });
  response.json(receptionProjection(record));
});

const vinLookups = new Map();
app.post('/api/intakes/:id/decode-vin', requireReception, async (request, response) => {
  const record = records.find((item) => item.id === request.params.id);
  if (!record) return response.status(404).json({ error: 'Intake not found.' });
  try {
    if (!vinLookups.has(record.id)) {
      const job = (async () => {
        const details = await enrichVehicleIdentity(record.details || {});
        const draft = { ...record, details };
        await saveRecord(draft, record);
        return draft;
      })().finally(() => vinLookups.delete(record.id));
      vinLookups.set(record.id, job);
    }
    const saved = await vinLookups.get(record.id);
    response.json({ intake: receptionProjection(saved) });
  } catch (error) {
    response.status(502).json({ error: 'Unable to save the chassis lookup. Please try again.' });
  }
});

app.get('/api/intakes/:id/photos/:slot', requireReception, (request, response) => {
  const record = records.find((item) => item.id === request.params.id);
  const slot = ['front', 'back', 'left', 'right', 'odometer'].includes(request.params.slot)
    ? request.params.slot
    : null;
  const file = slot && record?.files?.[slot];
  if (!record || !file?.data || photoEvidence(record).unrelatedLink) return response.status(404).end();
  response.setHeader('Cache-Control', 'private, max-age=300');
  response.type(file.mime || 'image/jpeg');
  response.send(Buffer.from(file.data, 'base64'));
});

// Keep positions private and tied to the exact stored image, including for older scans.
const fieldMaps = new WeakMap();
function cardKey(side) {
  return side === 'front' ? 'mulkiyaFront' : side === 'back' ? 'mulkiyaBack' : null;
}
function scanInfo(record, side) {
  const scan = record.files?.[`${cardKey(side)}Scan`];
  if (!scan) return null;
  return {
    version: scan.version, corners: scan.corners, positions: scan.positions,
    url: scan.data ? `/api/intakes/${encodeURIComponent(record.id)}/mulkiya/${side}/crop?v=${scan.version}` : null,
  };
}
app.post('/api/intakes/:id/mulkiya/:side/fields', requireReception, async (request, response) => {
  const record = records.find(item => item.id === request.params.id);
  const { side } = request.params;
  const file = side === 'front' ? record?.files?.mulkiyaFront
    : side === 'back' ? record?.files?.mulkiyaBack : null;
  if (!file?.data) return response.status(404).json({ error: 'Card side unavailable.' });
  response.setHeader('Cache-Control', 'private, no-store');
  const saved = scanInfo(record, side);
  if (saved) return response.json(saved);
  try {
    if (!fieldMaps.has(file)) fieldMaps.set(file, locateMulkiyaFields(file, side, record.details));
    response.json(await fieldMaps.get(file));
  } catch {
    fieldMaps.delete(file);
    response.status(502).json({ error: 'Unable to locate the printed fields.' });
  }
});

// Serialize the two side saves against the latest intake revision. A delayed
// automatic save must never overwrite a receptionist's manual crop.
const cropWrites = new Map();
app.post('/api/intakes/:id/mulkiya/:side/crop', requireReception, upload.single('crop'), async (request, response) => {
  const { id, side } = request.params;
  const key = cardKey(side);
  const source = key && records.find(item => item.id === id)?.files?.[key];
  if (!source?.data) return response.status(404).end();
  let corners;
  try { corners = JSON.parse(request.body?.corners); } catch { return response.status(400).end(); }
  const bytes = request.file?.buffer;
  if (corners !== null || bytes) {
    if (!Array.isArray(corners) || corners.length !== 4 ||
        !corners.every(p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && n >= 0 && n <= 1)) ||
        request.file?.mimetype !== 'image/png' || bytes?.length < 24 ||
        bytes?.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
      return response.status(400).json({ error: 'Invalid card crop.' });
    }
  }
  const write = (cropWrites.get(id) || Promise.resolve()).catch(() => {}).then(async () => {
    const record = records.find(item => item.id === id);
    if (record?.files?.[key] !== source) throw Object.assign(new Error('Card changed.'), { status: 409 });
    const current = scanInfo(record, side);
    if (current && !request.body.replace) return current;
    if (current && request.body.replace !== current.version) throw Object.assign(new Error('Crop changed.'), { status: 409 });
    let fields = current;
    if (!fields) {
      try {
        if (!fieldMaps.has(source)) fieldMaps.set(source, locateMulkiyaFields(source, side, record.details));
        fields = await fieldMaps.get(source);
      } catch {
        fieldMaps.delete(source);
        fields = { positions: {} };
      }
    }
    const scan = {
      version: crypto.randomBytes(10).toString('hex'), corners,
      positions: fields?.positions || {}, data: bytes?.toString('base64') || null,
    };
    const draft = { ...record, files: { ...record.files, [`${key}Scan`]: scan } };
    await saveRecord(draft, record);
    return scanInfo(draft, side);
  });
  cropWrites.set(id, write);
  try {
    response.json(await write);
  } catch (error) {
    response.status(error.status || 503).json({ error: 'Could not save the crop. Please retry.' });
  } finally {
    if (cropWrites.get(id) === write) cropWrites.delete(id);
  }
});

app.get('/api/intakes/:id/mulkiya/:side/crop', requireReception, (request, response) => {
  const { id, side } = request.params;
  const key = cardKey(side);
  const scan = key && records.find(item => item.id === id)?.files?.[`${key}Scan`];
  if (!scan?.data || scan.version !== request.query.v) return response.status(404).end();
  response.setHeader('Cache-Control', 'private, max-age=300');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.type('image/png').send(Buffer.from(scan.data, 'base64'));
});

app.get('/api/intakes/:id/mulkiya/:side', requireReception, (request, response) => {
  const keys = { front: 'mulkiyaFront', back: 'mulkiyaBack' };
  const key = keys[request.params.side];
  const record = records.find((item) => item.id === request.params.id);
  const file = key && record?.files?.[key];
  if (!record || !file?.data) return response.status(404).end();
  response.setHeader('Cache-Control', 'private, max-age=300');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.type(file.mime || 'image/jpeg');
  response.send(Buffer.from(file.data, 'base64'));
});

app.get('/api/intakes/:id/customer', (request, response) => {
  const record = records.find((item) => item.id === request.params.id);
  if (!record) return response.status(404).json({ error: 'Intake not found.' });

  // Deliberately return only customerProjection. No owner, VIN, dates, or raw OCR text.
  response.json(customerProjection(record));
});

app.get('/login', (_request, response) => {
  response.sendFile(path.join(PUBLIC_DIR, 'login.html'));
});

app.get('/driver/login', (_request, response) => {
  response.sendFile(path.join(PUBLIC_DIR, 'driver-login.html'));
});

app.get('/driver', (request, response) => {
  if (!hasDriverSession(request)) return response.redirect('/driver/login');
  response.sendFile(path.join(PUBLIC_DIR, 'driver.html'));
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
