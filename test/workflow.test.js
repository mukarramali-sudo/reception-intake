const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { PHOTO_SLOTS, workflowFor, photoEvidence, inspectionMatchesDetails } = require('../workflow');

const details = () => ({
  plate: { number: '12345', code: 'B', emirate: 'Ajman' },
  vehicle: { make: 'HONDA', model: 'Accord', vin: '1HGCM82633A004352' },
  owner: { nameEn: 'Test owner' },
});
const images = () => Object.fromEntries(PHOTO_SLOTS.map((slot) => [slot, { mime: 'image/jpeg', data: 'photo-bytes' }]));
const inspection = () => ({
  carPlateNumber: '12345', carPlateCode: 'B', carPlateEmirate: 'Ajman',
  plateMatch: true, odometerKm: '123000',
});
const scanned = () => ({
  id: 'INT-TEST', stage: 'driver', details: details(), crmSavedAt: '2026-12-30T10:00:00Z',
  files: { mulkiyaFront: { data: 'card-front' }, mulkiyaBack: { data: 'card-back' } },
  needsMulkiya: false, driverPhotos: [], inspection: null,
});
function serverHarness(initialRecords = [], fetch) {
  const routes = new Map();
  const app = {
    use() {}, get(route, ...handlers) { routes.set(`GET ${route}`, handlers.at(-1)); },
    post(route, ...handlers) { routes.set(`POST ${route}`, handlers.at(-1)); }, delete() {},
  };
  const express = () => app;
  express.json = express.static = () => () => {};
  const multer = () => ({ fields: () => () => {}, single: () => () => {} });
  multer.memoryStorage = () => ({});
  const extractor = {
    extractMulkia: async () => details(), inspectVehicle: async () => inspection(),
    locateCalls: 0,
    locateMulkiyaFields: async () => {
      extractor.locateCalls++;
      return { positions: { chassisNo: [410, 90, 450, 610] }, corners: [[.1, .1], [.9, .1], [.9, .9], [.1, .9]] };
    },
  };
  const module = { exports: {} };
  const code = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const context = {
    module, Buffer, console, fetch, __dirname: '/test-intakes',
    process: { env: fetch ? { SUPABASE_URL: 'https://example.invalid', SUPABASE_SECRET_KEY: 'test' } : {} },
    require(name) {
      if (name === 'express') return express;
      if (name === 'cors') return () => () => {};
      if (name === 'multer') return multer;
      if (name === 'fs') return { readFileSync: () => JSON.stringify(initialRecords), mkdirSync() {}, writeFileSync() {} };
      if (name === 'path') return path;
      if (name === 'crypto') return crypto;
      if (name === './workflow') return require('../workflow');
      if (name === './vehicle-identity') return { enrichVehicleIdentity: async (value) => value };
      if (name === './extractor') return extractor;
      throw new Error(`Unexpected dependency: ${name}`);
    },
  };
  vm.runInNewContext(code + '\nmodule.exports.test = { recordsReady, saveRecord, receptionProjection, customerProjection, createJob, findPendingDriverIntake, getRecords: () => records };', context);
  return { routes, extractor, ...module.exports.test };
}
function response() {
  return {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    type(value) { this.headers['content-type'] = value; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
    end() { return this; },
  };
}
function scanRequest() {
  return { files: Object.fromEntries(['front', 'back'].map((side) => [side, [{ mimetype: 'image/jpeg', buffer: Buffer.from(side) }]])) };
}
function pending(overrides = {}) {
  return { ...scanned(), source: 'driver-no-mulkia', stage: 'mulkiya', needsMulkiya: true, files: images(), inspection: inspection(), ...overrides };
}

test('card scan alone has 0/5 vehicle photos and exactly two completed stages', () => {
  const record = scanned();
  const flow = workflowFor(record);
  assert.equal(flow.photoCount, 0);
  assert.equal(flow.progressPercent, 50);
  assert.equal(flow.stageLabel, 'Awaiting vehicle photos');
  assert.deepEqual(flow.stages.map((step) => step.state), ['complete', 'complete', 'upcoming', 'upcoming']);
});
test('metadata and stale job stage cannot substitute for uploaded images', () => {
  const record = { ...scanned(), stage: 'job', jobNumber: 'JOB-OLD', jobCreatedAt: 'yesterday', inspection: inspection(), driverPhotos: PHOTO_SLOTS.map((slot) => ({ slot })) };
  assert.equal(workflowFor(record).jobComplete, false);
  assert.equal(workflowFor(record).stage, 'driver');
  assert.equal(photoEvidence(record).count, 0);
});
test('full verified photo set and saved job complete all four stages', () => {
  const record = { ...scanned(), files: images(), inspection: inspection(), stage: 'job', jobNumber: 'JOB-TEST', jobCreatedAt: 'now' };
  assert.equal(workflowFor(record).progressPercent, 100);
  assert.ok(workflowFor(record).stages.every((step) => step.state === 'complete'));
});
test('incomplete images, wrong plate and unread odometer never complete inspection', () => {
  for (const record of [
    { ...scanned(), files: { front: images().front }, inspection: inspection() },
    { ...scanned(), files: images(), inspection: { ...inspection(), carPlateCode: 'A' } },
    { ...scanned(), files: images(), inspection: { ...inspection(), odometerKm: null } },
  ]) assert.equal(photoEvidence(record).verified, false);
});
test('exact plate identity rejects substring and emirate collisions', () => {
  assert.equal(inspectionMatchesDetails({ carPlate: 'B123456' }, details()), false);
  assert.equal(inspectionMatchesDetails({ ...inspection(), carPlateEmirate: 'Dubai' }, details()), false);
  assert.equal(inspectionMatchesDetails({ ...inspection(), carPlateEmirate: null }, details(), true), false);
  assert.equal(inspectionMatchesDetails({ ...inspection(), carPlateEmirate: 'عجمان' }, details(), true), true);
});
test('Mulkiya scan cannot attach unrelated pending driver images (self-match regression)', async () => {
  const old = pending({ inspection: { ...inspection(), carPlateNumber: '99999' } });
  const server = serverHarness([old]);
  const res = response();
  await server.routes.get('POST /api/scan-mulkia')(scanRequest(), res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.linkedDriverPhotos, false);
  assert.equal(res.body.intake.photoCount, 0);
  assert.equal(res.body.intake.jobNumber, null);
  assert.equal(res.body.intake.inspection, null);
  assert.equal(server.getRecords().length, 2);
  assert.equal(server.getRecords()[1].inspection.carPlateNumber, '99999');
  assert.equal(res.body.intake.mulkiyaPhotos.filter((p) => p.available).length, 2);
});
test('matching existing driver photos still link and create the job', async () => {
  const server = serverHarness([pending()]);
  const res = response();
  await server.routes.get('POST /api/scan-mulkia')(scanRequest(), res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.linkedDriverPhotos, true);
  assert.equal(res.body.intake.photosComplete, true);
  assert.equal(res.body.intake.jobComplete, true);
  assert.equal(server.getRecords().length, 1);
});
test('ambiguous and incomplete pending records are not auto-linked', () => {
  assert.equal(serverHarness([pending(), pending({ id: 'INT-OTHER' })]).findPendingDriverIntake(details()), null);
  assert.equal(serverHarness([pending({ files: {} })]).findPendingDriverIntake(details()), null);
});
test('historically mismatched links are shown as pending without deleting source photos', () => {
  const record = { ...pending(), source: 'driver-inspection-linked', needsMulkiya: false, stage: 'job', jobNumber: 'JOB-OLD', jobCreatedAt: 'now', inspection: { ...inspection(), carPlateNumber: '99999' } };
  const server = serverHarness();
  const projected = server.receptionProjection(record);
  assert.equal(projected.stage, 'driver');
  assert.equal(projected.photoCount, 0);
  assert.equal(projected.inspection, null);
  assert.equal(projected.jobNumber, null);
  assert.ok(projected.driverPhotos.every((p) => !p.available && !p.url));
  assert.equal(Object.keys(record.files).length, 5);
  const customer = JSON.stringify(server.customerProjection(record));
  for (const privateValue of ['1HGCM82633A004352', 'Test owner', 'photo-bytes', 'vinLookup', 'mulkiyaPhotos']) {
    assert.equal(customer.includes(privateValue), false);
  }
});
test('job creation gate rejects scan-only records', () => {
  assert.throws(() => serverHarness().createJob(scanned()), /all five vehicle photos/);
});

test('OCR arrows use the requested image and reject conflicting or invalid field locations', async t => {
  const oldKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-only';
  t.after(() => {
    if (oldKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldKey;
    delete require.cache[require.resolve('../extractor')];
  });
  const { locateMulkiyaFields } = require('../extractor');
  const box = [410, 90, 450, 610];
  const fields = [
    { key: 'chassisNo', text: '1HGCM82633A004352', box_2d: box },
    { key: 'plateNumber', text: '99999', box_2d: box },
    { key: 'plateCode', text: 'B', box_2d: [-1, 10, 60, 100] },
    { key: 'owner', text: 'Test owner', box_2d: [450, 10, 410, 110] },
    { key: 'model', text: 'Accord', box_2d: [0, 0, 1000, 1000] },
    { key: 'unknown', text: 'ignored', box_2d: box },
  ];
  t.mock.method(global, 'fetch', async (url, options) => {
    const content = JSON.parse(options.body).messages[1].content;
    assert.equal(content[1].text, 'Mulkiya back');
    assert.equal(content[2].image_url.url, 'data:image/jpeg;base64,YmFjaw==');
    const corners = [[100,200],[900,200],[900,800],[100,800]];
    return Response.json({ choices: [{ message: { content: JSON.stringify({ fields, corners }) } }] });
  });
  const result = await locateMulkiyaFields({ mime: 'image/jpeg', data: 'YmFjaw==' }, 'back', details());
  assert.deepEqual(result.positions, { chassisNo: box });
  assert.deepEqual(result.corners, [[.1,.2],[.9,.2],[.9,.8],[.1,.8]]);
});

test('database must acknowledge the correct row before the intake becomes visible', async () => {
  let result;
  const server = serverHarness([], async (url, options) => {
    if (!options.method) return { ok: true, json: async () => [] };
    assert.equal(server.getRecords().length, 0);
    const row = JSON.parse(options.body);
    assert.ok(row.files.mulkiyaFront.data);
    assert.equal(row.record.files, undefined);
    return { ok: !!result, json: async () => result };
  });
  await server.recordsReady;
  for (result of [null, [], [{ id: 'other', rev: 1 }], [{ id: 'INT-TEST', rev: 2 }]]) {
    await assert.rejects(server.saveRecord(scanned()), /did not confirm/);
    assert.equal(server.getRecords().length, 0);
  }
  result = [{ id: 'INT-TEST', rev: 1 }];
  await server.saveRecord(scanned());
  assert.equal(workflowFor(server.getRecords()[0]).stages[1].label, 'Saved to database');
});

test('failed update keeps the previous version and its photo status', async () => {
  const server = serverHarness([], async (url, options) => {
    if (!options.method) return { ok: true, json: async () => [{ record: scanned(), rev: 7 }] };
    assert.equal(options.method, 'PATCH');
    assert.match(url, /rev=eq.7/);
    return { ok: false };
  });
  await server.recordsReady;
  const old = server.getRecords()[0];
  await assert.rejects(server.saveRecord({ ...old, files: images() }, old), /did not confirm/);
  assert.equal(server.getRecords()[0], old);
  assert.equal(photoEvidence(old).count, 0);
});

test('saved card crop is computed once, reused on refresh and kept out of the customer API', async () => {
  const server = serverHarness([scanned()]);
  await server.recordsReady;
  const fieldsRoute = server.routes.get('POST /api/intakes/:id/mulkiya/:side/fields');
  const cropRoute = server.routes.get('POST /api/intakes/:id/mulkiya/:side/crop');
  const imageRoute = server.routes.get('GET /api/intakes/:id/mulkiya/:side/crop');
  const id = 'INT-TEST';
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32, 7)]);
  const quad = [[.08, .12], [.92, .1], [.9, .88], [.1, .9]];
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const firstFields = response();
  await fieldsRoute({ params: { id, side: 'front' } }, firstFields);
  assert.equal(firstFields.statusCode, 200);
  assert.deepEqual(plain(firstFields.body.positions), { chassisNo: [410, 90, 450, 610] });
  assert.equal(firstFields.body.version, undefined);
  assert.equal(server.extractor.locateCalls, 1);

  const invalid = response();
  await cropRoute({ params: { id, side: 'front' }, body: { corners: JSON.stringify([[0, 0]]) }, file: { mimetype: 'image/png', buffer: png } }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(server.getRecords()[0].files.mulkiyaFrontScan, undefined);

  const saved = response();
  await cropRoute({ params: { id, side: 'front' }, body: { corners: JSON.stringify(quad) }, file: { mimetype: 'image/png', buffer: png } }, saved);
  assert.equal(saved.statusCode, 200);
  assert.ok(saved.body.version);
  assert.deepEqual(plain(saved.body.corners), quad);
  assert.deepEqual(plain(saved.body.positions), { chassisNo: [410, 90, 450, 610] });
  assert.equal(saved.body.url, `/api/intakes/${id}/mulkiya/front/crop?v=${saved.body.version}`);

  const refreshedFields = response();
  await fieldsRoute({ params: { id, side: 'front' } }, refreshedFields);
  assert.equal(refreshedFields.body.version, saved.body.version);
  assert.equal(refreshedFields.body.url, saved.body.url);
  assert.equal(server.extractor.locateCalls, 1, 'saved scan must not call OCR again');

  const duplicate = response();
  await cropRoute({ params: { id, side: 'front' }, body: { corners: JSON.stringify(quad) }, file: { mimetype: 'image/png', buffer: png } }, duplicate);
  assert.equal(duplicate.body.version, saved.body.version, 'automatic retry must not replace the saved crop');

  const image = response();
  await imageRoute({ params: { id, side: 'front' }, query: { v: saved.body.version } }, image);
  assert.ok(Buffer.isBuffer(image.body));
  assert.deepEqual(image.body, png);
  assert.match(image.headers['cache-control'], /private/);

  const stale = response();
  await imageRoute({ params: { id, side: 'front' }, query: { v: 'old-version' } }, stale);
  assert.equal(stale.statusCode, 404);

  const projection = server.receptionProjection(server.getRecords()[0]);
  const front = projection.mulkiyaPhotos.find((photo) => photo.side === 'front');
  assert.equal(front.scan.version, saved.body.version);
  assert.deepEqual(plain(front.scan.positions), { chassisNo: [410, 90, 450, 610] });
  assert.equal(projection.mulkiyaPhotos.find((photo) => photo.side === 'back').scan, null);

  const customer = JSON.stringify(server.customerProjection(server.getRecords()[0]));
  for (const privateValue of [saved.body.version, 'mulkiyaFrontScan', '/crop', 'corners', 'positions']) {
    assert.equal(customer.includes(privateValue), false);
  }

  const replaced = response();
  const manual = [[.05, .05], [.95, .05], [.95, .95], [.05, .95]];
  await cropRoute({ params: { id, side: 'front' }, body: { corners: JSON.stringify(manual), replace: saved.body.version }, file: { mimetype: 'image/png', buffer: png } }, replaced);
  assert.equal(replaced.statusCode, 200);
  assert.notEqual(replaced.body.version, saved.body.version);
  assert.deepEqual(plain(replaced.body.corners), manual);
  const staleAfterReplace = response();
  await imageRoute({ params: { id, side: 'front' }, query: { v: saved.body.version } }, staleAfterReplace);
  assert.equal(staleAfterReplace.statusCode, 404);

  const conflict = response();
  await cropRoute({ params: { id, side: 'front' }, body: { corners: JSON.stringify(quad), replace: saved.body.version }, file: { mimetype: 'image/png', buffer: png } }, conflict);
  assert.equal(conflict.statusCode, 409);
});
