const state = {
  records: [],
  selectedFile: null,
  details: null,
  intake: null,
  busy: false,
  frontFile: null,
  backFile: null,
  frontDataUrl: '',
  backDataUrl: '',
  cameraStream: null,
  cameraSide: 'front',
  cameraFrameHandle: 0,
  cameraStableAt: 0,
  cameraBusy: false,
  previousFrame: null,
};

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '—')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');

async function request(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const next = `${location.pathname}${location.search}`;
    location.replace(`/login?next=${encodeURIComponent(next)}`);
    throw new Error('Reception login required.');
  }
  if (!response.ok) throw new Error(body.error || 'Something went wrong.');
  return body;
}

async function ensureSession() {
  const response = await fetch('/api/session', { credentials: 'same-origin' });
  const session = await response.json().catch(() => ({}));
  if (!response.ok || !session.authenticated) {
    const next = `${location.pathname}${location.search}`;
    location.replace(`/login?next=${encodeURIComponent(next)}`);
    return false;
  }
  return true;
}

function plateLogo(plate = {}) {
  return `<div class="plate-logo" aria-label="Plate ${esc(plate.code)} ${esc(plate.number)}">
    <div class="plate-side">UAE</div>
    <div class="plate-content">
      <span class="plate-code">${esc(plate.code || 'CODE')}</span>
      <span class="plate-number">${esc(plate.number || '—')}</span>
    </div>
  </div>`;
}

function setMessage(text, type = '') {
  const element = $('#scanMessage');
  element.textContent = text;
  element.className = `message ${type}`.trim();
}

function setBusy(busy, label = 'Read both sides with AI') {
  state.busy = busy;
  $('#scanButton').disabled = busy;
  $('#scanButton').textContent = busy ? 'Reading…' : label;
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read that image.'));
    reader.readAsDataURL(file);
  });
}

function dataUrlToFile(dataUrl, name) {
  const [header, encoded] = dataUrl.split(',');
  const mime = header.match(/data:(.*?);/)?.[1] || 'image/jpeg';
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new File([bytes], name, { type: mime });
}

function setSideImage(side, dataUrl, name) {
  state[`${side}DataUrl`] = dataUrl;
  state[`${side}File`] = dataUrlToFile(dataUrl, name);
}

function renderSidePreview() {
  const sides = [
    ['front', 'Front side', state.frontDataUrl],
    ['back', 'Back side', state.backDataUrl],
  ];
  const visible = sides.filter(([, , dataUrl]) => dataUrl);
  $('#sidePreview').innerHTML = visible.map(([side, label, dataUrl]) => `
    <div class="side-preview-card">
      <img src="${dataUrl}" alt="${label}">
      <span>${label}</span>
      <small>Captured</small>
    </div>
  `).join('');
  $('#previewBox').classList.toggle('hidden', !visible.length);
  $('#previewName').textContent = visible.length === 2 ? 'Both Mulkiya sides captured' : `${visible.length} of 2 sides ready`;
  $('#previewMeta').textContent = visible.length === 2 ? 'Ready for AI reading' : 'Add the missing side before scanning';
  $('#scanButton').disabled = state.busy || visible.length !== 2;
}

async function pickFiles(fileList) {
  const files = [...fileList].filter(Boolean).slice(0, 2);
  if (!files.length) return;
  if (files.length === 1 && state.frontDataUrl && !state.backDataUrl) {
    state.backFile = files[0];
    state.backDataUrl = await readAsDataUrl(files[0]);
    renderSidePreview();
    setMessage('Both sides are ready. Read them together with AI.');
    return;
  }
  state.frontFile = files[0];
  state.frontDataUrl = await readAsDataUrl(files[0]);
  state.backFile = null;
  state.backDataUrl = '';
  if (files[1]) {
    state.backFile = files[1];
    state.backDataUrl = await readAsDataUrl(files[1]);
  }
  renderSidePreview();
  setMessage(files.length === 2
    ? 'Both sides are ready. Read them together with AI.'
    : 'Select the back side too, then read both sides with AI.');
}

async function scanMulkia() {
  if (!state.frontFile || !state.backFile || state.busy) {
    setMessage('Capture or upload both the front and back of the Mulkiya.', 'error');
    return;
  }
  setBusy(true);
  setMessage('AI is reading the front and back together…');
  try {
    const form = new FormData();
    form.append('front', state.frontFile, 'mulkia-front.jpg');
    form.append('back', state.backFile, 'mulkia-back.jpg');
    const result = await request('/api/scan-mulkia', { method: 'POST', body: form });
    state.details = result.details;
    state.intake = null;
    renderDetails();
    renderProcess(null);
    setMessage('Both sides read. Review the reception-only fields before saving.', 'success');
  } catch (error) {
    setMessage(error.message, 'error');
  } finally {
    setBusy(false);
    renderSidePreview();
  }
}

function stopCamera() {
  if (state.cameraFrameHandle) cancelAnimationFrame(state.cameraFrameHandle);
  state.cameraFrameHandle = 0;
  state.cameraStream?.getTracks().forEach((track) => track.stop());
  state.cameraStream = null;
  const video = $('#cameraVideo');
  if (video) video.srcObject = null;
}

function updateCameraSteps() {
  const front = $('#frontStep');
  const back = $('#backStep');
  const frontDone = Boolean(state.frontDataUrl);
  front.className = `camera-step ${frontDone ? 'done' : state.cameraSide === 'front' ? 'current' : ''}`;
  back.className = `camera-step ${state.cameraSide === 'back' ? 'current' : state.backDataUrl ? 'done' : ''}`;
  $('#cameraTitle').textContent = state.cameraSide === 'front' ? 'Front of Mulkiya' : 'Back of Mulkiya';
  $('#cameraSubtitle').textContent = state.cameraSide === 'front'
    ? 'Show the owner and plate side'
    : 'Flip the card to show vehicle and chassis details';
  $('#cameraGuideLabel').textContent = `MULKIYA ${state.cameraSide.toUpperCase()}`;
  $('#captureSideButton').textContent = `Capture ${state.cameraSide} now`;
}

function frameMetric(video) {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 220;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const luma = (x, y) => {
    const index = (y * canvas.width + x) * 4;
    return (pixels[index] + pixels[index + 1] * 2 + pixels[index + 2]) / 4;
  };
  const difference = (a, b) => Math.abs(a - b);
  let border = 0;
  let borderSamples = 0;
  for (let x = 42; x <= 278; x += 6) {
    border += difference(luma(x, 35), luma(x, 29)) + difference(luma(x, 185), luma(x, 191));
    borderSamples += 2;
  }
  for (let y = 41; y <= 179; y += 6) {
    border += difference(luma(34, y), luma(28, y)) + difference(luma(286, y), luma(292, y));
    borderSamples += 2;
  }
  const values = [];
  for (let y = 70; y <= 150; y += 8) {
    for (let x = 90; x <= 230; x += 8) values.push(luma(x, y));
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length);
  const previous = state.previousFrame;
  let motion = 0;
  if (previous) {
    for (let index = 0; index < pixels.length; index += 32) motion += Math.abs(pixels[index] - previous[index]);
    motion /= pixels.length / 32;
  }
  state.previousFrame = pixels;
  const edgeScore = border / Math.max(1, borderSamples);
  const ready = edgeScore > 7 && variance > 18 && (!previous || motion < 7);
  return { ready, score: Math.min(100, Math.round((edgeScore / 18) * 100)), motion };
}

function captureVideoFrame() {
  const video = $('#cameraVideo');
  const width = video.videoWidth;
  const height = video.videoHeight;
  const ratio = 1.55;
  let cropWidth = Math.min(width, height * ratio);
  let cropHeight = cropWidth / ratio;
  if (cropHeight > height) {
    cropHeight = height;
    cropWidth = cropHeight * ratio;
  }
  const scale = Math.min(1, 1900 / cropWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cropWidth * scale);
  canvas.height = Math.round(cropHeight * scale);
  canvas.getContext('2d').drawImage(
    video,
    (width - cropWidth) / 2,
    (height - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return canvas.toDataURL('image/jpeg', .94);
}

async function captureCurrentSide(force = false) {
  if (state.cameraBusy) return;
  const video = $('#cameraVideo');
  if (!video?.videoWidth) return;
  const metric = frameMetric(video);
  if (!force && !metric.ready) {
    $('#cameraHint').textContent = 'Keep all four corners inside the guide and hold still.';
    return;
  }
  state.cameraBusy = true;
  const side = state.cameraSide;
  setSideImage(side, captureVideoFrame(), `mulkia-${side}.jpg`);
  state.cameraStableAt = 0;
  state.previousFrame = null;
  if (side === 'front') {
    state.cameraSide = 'back';
    updateCameraSteps();
    $('#cameraHint').textContent = 'Front captured. Flip the Mulkiya to its back side.';
    setMessage('Front captured. Turn the Mulkiya over for automatic back capture.', 'success');
    state.cameraBusy = false;
    renderSidePreview();
    return;
  }
  stopCamera();
  $('#cameraPanel').classList.add('hidden');
  $('#dropzone').classList.remove('hidden');
  state.cameraBusy = false;
  renderSidePreview();
  setMessage('Both sides captured. Starting AI reading…', 'success');
  await scanMulkia();
}

function watchCamera() {
  if (!state.cameraStream) return;
  const metric = frameMetric($('#cameraVideo'));
  $('#cameraQuality').style.width = `${metric.score}%`;
  const now = performance.now();
  if (metric.ready) {
    if (!state.cameraStableAt) state.cameraStableAt = now;
    const progress = Math.min(100, ((now - state.cameraStableAt) / 1200) * 100);
    $('#cameraQuality').style.width = `${Math.max(metric.score, progress)}%`;
    $('#cameraHint').textContent = progress >= 100
      ? 'Capturing…'
      : 'Card detected. Hold still for automatic capture.';
    if (now - state.cameraStableAt >= 1200) captureCurrentSide();
  } else {
    state.cameraStableAt = 0;
    $('#cameraHint').textContent = 'Fit all four corners inside the guide.';
  }
  state.cameraFrameHandle = requestAnimationFrame(watchCamera);
}

async function startCamera() {
  stopCamera();
  state.cameraSide = state.frontDataUrl && !state.backDataUrl ? 'back' : 'front';
  if (state.cameraSide === 'front') {
    state.frontDataUrl = '';
    state.frontFile = null;
    state.backDataUrl = '';
    state.backFile = null;
    renderSidePreview();
  }
  updateCameraSteps();
  $('#dropzone').classList.add('hidden');
  $('#cameraPanel').classList.remove('hidden');
  $('#cameraHint').textContent = 'Opening rear camera…';
  try {
    state.cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    const video = $('#cameraVideo');
    video.srcObject = state.cameraStream;
    await video.play();
    state.previousFrame = null;
    state.cameraStableAt = 0;
    $('#cameraHint').textContent = 'Fit all four corners inside the guide.';
    watchCamera();
  } catch {
    stopCamera();
    $('#cameraHint').textContent = 'Camera access was blocked. Use Upload both sides instead.';
    setMessage('Allow camera access or upload the front and back images manually.', 'error');
  }
}

function closeCamera() {
  stopCamera();
  $('#cameraPanel').classList.add('hidden');
  $('#dropzone').classList.remove('hidden');
}

function detailValue(value) {
  return value === null || value === undefined || value === '' ? 'Not read' : value;
}

function renderDetails() {
  if (!state.details) {
    $('#detailsPanel').classList.add('hidden');
    return;
  }
  const details = state.details;
  const plate = details.plate || {};
  const vehicle = details.vehicle || {};
  const owner = details.owner || {};
  const registration = details.registration || {};
  const items = [
    ['Plate city', plate.emirate, false],
    ['Plate code', plate.code, false],
    ['Plate number', plate.number, false],
    ['Make', vehicle.make, false],
    ['Model', vehicle.model, false],
    ['Year', vehicle.year, false],
    ['Colour', vehicle.color, false],
    ['Owner name', owner.nameEn || owner.nameAr, true],
    ['VIN / chassis', vehicle.vin || vehicle.chassisNo, true],
    ['Traffic file', owner.trafficFileNo, true],
    ['Registration expiry', registration.expiryDate, true],
    ['Registration number', registration.registrationNo, true],
  ];
  $('#detailsGrid').innerHTML = items.map(([label, value, privateField]) => `
    <div class="detail-item ${privateField ? 'private' : ''}">
      <span>${esc(label)}</span>
      <strong title="${esc(detailValue(value))}">${esc(detailValue(value))}</strong>
    </div>
  `).join('');

  const confidence = Number(details.confidence);
  const badge = $('#confidenceBadge');
  if (Number.isFinite(confidence)) {
    const percent = Math.round(confidence * 100);
    badge.textContent = `${percent}% reading confidence`;
    badge.className = `confidence-badge ${percent >= 80 ? 'good' : 'warn'}`;
  } else {
    badge.textContent = 'Confidence unavailable';
    badge.className = 'confidence-badge';
  }
  $('#detailsPanel').classList.remove('hidden');
  $('#saveButton').disabled = false;
}

function renderProcess(record) {
  const content = $('#processContent');
  if (!record) {
    $('#emptyProcess').classList.remove('hidden');
    content.classList.add('hidden');
    return;
  }

  $('#emptyProcess').classList.add('hidden');
  content.classList.remove('hidden');
  const customer = record.customer;
  $('#customerVehicle').innerHTML = `
    ${plateLogo(customer.plate)}
    <div><strong>${esc(customer.vehicle.label)}</strong><small>${esc(customer.city)} · customer-safe details</small></div>
  `;
  $('#timeline').innerHTML = customer.stages.map((stage) => `
    <div class="timeline-row ${stage.state}">
      <span class="timeline-dot"></span>
      <span class="timeline-label">${esc(stage.label)}</span>
      <span class="timeline-state">${stage.state === 'complete' ? 'Done' : stage.state === 'current' ? 'Current' : 'Next'}</span>
    </div>
  `).join('');
  $('#customerScreenButton').onclick = () => {
    window.open(`/customer.html?id=${encodeURIComponent(record.id)}`, '_blank', 'noopener,noreferrer');
  };
}

async function saveToCrm() {
  if (!state.details || state.busy) return;
  state.busy = true;
  $('#saveButton').disabled = true;
  $('#saveButton').textContent = 'Saving…';
  try {
    state.intake = await request('/api/intakes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ details: state.details }),
    });
    renderProcess(state.intake);
    setMessage('Saved to CRM. The customer display is ready.', 'success');
    await loadRecords();
  } catch (error) {
    setMessage(error.message, 'error');
    $('#saveButton').disabled = false;
  } finally {
    state.busy = false;
    $('#saveButton').textContent = 'Save to CRM';
  }
}

async function advanceStage(id, nextStage) {
  try {
    const record = await request(`/api/intakes/${encodeURIComponent(id)}/stage`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage: nextStage }),
    });
    if (state.intake?.id === id) {
      state.intake = record;
      renderProcess(record);
    }
    await loadRecords();
  } catch (error) {
    setMessage(error.message, 'error');
  }
}

function nextAction(record) {
  const actions = {
    mulkiya: ['Save to CRM', 'crm'],
    crm: ['Send to driver', 'driver'],
    driver: ['Create job', 'job'],
    job: [null, null],
  };
  return actions[record.stage] || actions.mulkiya;
}

function renderQueue() {
  $('#queueCount').textContent = state.records.length;
  const open = state.records.filter((record) => record.stage !== 'job').length;
  const driver = state.records.filter((record) => record.stage === 'driver').length;
  const jobs = state.records.filter((record) => record.stage === 'job').length;
  $('#statOpen').textContent = open;
  $('#statDriver').textContent = driver;
  $('#statJobs').textContent = jobs;

  if (!state.records.length) {
    $('#queueList').innerHTML = '<div class="queue-empty">No intake records yet.</div>';
    return;
  }
  $('#queueList').innerHTML = state.records.map((record) => {
    const [label, next] = nextAction(record);
    const customer = record.customer;
    const stageClass = record.stage === 'driver' ? 'driver' : record.stage === 'job' ? 'job' : '';
    return `<div class="queue-row">
      <div><span class="queue-id">${esc(record.id)}</span></div>
      <div class="queue-vehicle">${esc(customer.vehicle.label)}<small>${esc(customer.city)}</small></div>
      <div class="queue-plate">${esc(customer.plate.code)} · ${esc(customer.plate.number)}</div>
      <div><span class="queue-stage ${stageClass}">${esc(customer.stages[customer.stageIndex].shortLabel)}</span></div>
      ${label ? `<button class="button button-soft queue-action" data-id="${esc(record.id)}" data-next="${esc(next)}">${esc(label)}</button>` : '<span></span>'}
    </div>`;
  }).join('');
  document.querySelectorAll('.queue-action').forEach((button) => {
    button.onclick = () => advanceStage(button.dataset.id, button.dataset.next);
  });
}

async function loadRecords() {
  try {
    state.records = await request('/api/intakes');
    renderQueue();
  } catch (error) {
    $('#queueList').innerHTML = `<div class="queue-empty">${esc(error.message)}</div>`;
  }
}

function resetIntake() {
  stopCamera();
  state.selectedFile = null;
  state.details = null;
  state.intake = null;
  state.frontFile = null;
  state.backFile = null;
  state.frontDataUrl = '';
  state.backDataUrl = '';
  state.cameraSide = 'front';
  state.cameraStableAt = 0;
  state.previousFrame = null;
  $('#manualInput').value = '';
  $('#sidePreview').innerHTML = '';
  $('#previewBox').classList.add('hidden');
  $('#cameraPanel').classList.add('hidden');
  $('#dropzone').classList.remove('hidden');
  $('#detailsPanel').classList.add('hidden');
  renderProcess(null);
  setMessage('');
  document.querySelector('#new-intake').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('#manualInput').addEventListener('change', (event) => pickFiles(event.target.files));
$('#manualButton').addEventListener('click', () => $('#manualInput').click());
$('#startCamera').addEventListener('click', startCamera);
$('#closeCamera').addEventListener('click', closeCamera);
$('#captureSideButton').addEventListener('click', () => captureCurrentSide(true));
$('#scanButton').addEventListener('click', scanMulkia);
$('#saveButton').addEventListener('click', saveToCrm);
$('#rescanButton').addEventListener('click', resetIntake);
$('#newIntakeTop').addEventListener('click', resetIntake);
$('#refreshButton').addEventListener('click', loadRecords);
$('#logoutButton').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
  location.replace('/login');
});

(async () => {
  if (await ensureSession()) await loadRecords();
})();
