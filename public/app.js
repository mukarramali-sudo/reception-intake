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
  cameraLastAttemptAt: 0,
  cameraRejectUntil: 0,
  cameraVerificationInFlight: false,
  cameraProbe: null,
  cameraLastSteadyAt: 0,
  queueFilter: 'in-progress',
};

const WORKFLOW_STAGE_LABELS = [
  'Mulkiya scanned',
  'Moved to CRM',
  'Moved to driver for photos',
  'Job created',
];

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
  $('#previewMeta').textContent = busy ? 'AI is reading both sides…' : label;
}

function renderWorkflowTop(record = state.intake || state.records[0]) {
  const currentIndex = record?.customer?.stageIndex ?? -1;
  const topTitle = $('#workflowTopTitle');
  const topCurrent = $('#workflowTopCurrent');
  const topSteps = $('#workflowTopSteps');
  if (!topSteps) return;
  const currentLabel = currentIndex >= 0
    ? record?.customer?.stageLabel || WORKFLOW_STAGE_LABELS[currentIndex] || 'Processing'
    : 'Waiting for intake';
  if (topTitle) topTitle.textContent = record ? `${record.id} · ${currentLabel}` : 'Waiting for intake';
  if (topCurrent) topCurrent.textContent = currentLabel;
  topSteps.innerHTML = WORKFLOW_STAGE_LABELS.map((label, index) => {
    const stepState = !record
      ? 'upcoming'
      : index < currentIndex
        ? 'complete'
        : index === currentIndex
          ? 'current'
          : 'upcoming';
    return `<div class="workflow-top-step ${stepState}">
      <span class="workflow-top-node">${stepState === 'complete' ? '✓' : index + 1}</span>
      <strong>${esc(label)}</strong>
    </div>`;
  }).join('');
}

function renderTopStage(record = state.intake || state.records[0]) {
  const label = record
    ? record.customer.stageLabel || WORKFLOW_STAGE_LABELS[record.customer.stageIndex] || 'Processing'
    : 'Waiting for intake';
  const badge = $('#topStageBadge');
  const text = $('#topStageLabel');
  if (text) text.textContent = label;
  if (badge) badge.className = `top-stage ${record?.stage ? `stage-${record.stage}` : ''}`.trim();
  renderWorkflowTop(record);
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
  $('#previewMeta').textContent = visible.length === 2
    ? (state.busy ? 'AI is reading both sides…' : 'AI reading starts automatically')
    : 'Add the missing side to start automatic reading';
}

async function pickFiles(fileList) {
  const files = [...fileList].filter(Boolean).slice(0, 2);
  if (!files.length) return;
  // Allow the same picker to be opened again for the missing side.
  $('#manualInput').value = '';
  if (files.length === 1 && state.frontDataUrl && !state.backDataUrl) {
    state.backFile = files[0];
    state.backDataUrl = await readAsDataUrl(files[0]);
    renderSidePreview();
    setMessage('Both sides are ready. Starting automatic AI reading…', 'success');
    await scanMulkia();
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
  if (files.length === 2) {
    setMessage('Both sides are ready. Starting automatic AI reading…', 'success');
    await scanMulkia();
  } else {
    setMessage('Select the back side too. AI will start automatically after that.');
  }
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
    state.intake = result.intake;
    renderDetails();
    renderProcess(state.intake);
    setMessage('Mulkiya saved to CRM and assigned to the driver automatically. Driver photos will advance this intake to a job.', 'success');
    await loadRecords();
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
    : frontDone
      ? 'Front captured ✓ — flip the card over now'
      : 'Flip the card to show vehicle and chassis details';
  $('#cameraGuideLabel').textContent = `MULKIYA ${state.cameraSide.toUpperCase()}`;
  $('#captureSideButton').textContent = `Check & capture ${state.cameraSide}`;
}

function captureVideoFrame() {
  const video = $('#cameraVideo');
  const width = video.videoWidth;
  const height = video.videoHeight;
  // Send the complete camera frame. The old centre crop could cut off a card
  // when a phone was held slightly off-centre, which made valid cards fail
  // before Gemini ever saw them.
  const scale = Math.min(1, 1600 / width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(
    video,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return canvas.toDataURL('image/jpeg', .94);
}

function cameraFrameProbe(video) {
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 27;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  return Uint8Array.from({ length: canvas.width * canvas.height }, (_, index) => {
    const offset = index * 4;
    return Math.round((pixels[offset] + pixels[offset + 1] * 2 + pixels[offset + 2]) / 4);
  });
}

function cameraFrameMotion(current, previous) {
  if (!previous) return 0;
  let total = 0;
  for (let index = 0; index < current.length; index += 1) {
    total += Math.abs(current[index] - previous[index]);
  }
  return total / current.length;
}

async function captureCurrentSide(force = false) {
  if (state.cameraVerificationInFlight) return;
  const video = $('#cameraVideo');
  if (!video?.videoWidth || video.readyState < 2) return;
  const now = performance.now();
  if (!force && now < state.cameraRejectUntil) return;
  if (!force && now - state.cameraLastAttemptAt < 1800) return;
  if (!force && (!state.cameraLastSteadyAt || now - state.cameraLastSteadyAt < 650)) return;

  const side = state.cameraSide;
  state.cameraLastAttemptAt = now;
  const imageDataUrl = captureVideoFrame();
  state.cameraVerificationInFlight = true;
  $('#captureSideButton').classList.add('hidden');
  $('#cameraHint').textContent = `Checking whether this is the Mulkiya ${side}…`;
  try {
    const form = new FormData();
    form.append('image', dataUrlToFile(imageDataUrl, `mulkia-${side}.jpg`));
    form.append('side', side);
    const result = await request('/api/verify-mulkia', { method: 'POST', body: form });
    if (!state.cameraStream) return;
    const verification = result.verification || {};
    if (!verification.isMulkia) {
      state.cameraRejectUntil = performance.now() + 900;
      const detectedSide = verification.side;
      if (side === 'back' && detectedSide === 'front') {
        $('#cameraHint').textContent = 'Front side is still showing. Flip the card over to show the BACK.';
        $('#cameraHint').classList.add('flip-required');
        setMessage('Front was already captured. Flip the Mulkiya to its back side.', 'error');
      } else {
        $('#cameraHint').textContent = detectedSide && detectedSide !== 'other'
          ? `That is the Mulkiya ${detectedSide}. Show the ${side} side now.`
          : `Not a Mulkiya. Show the UAE vehicle registration ${side}.`;
        $('#cameraHint').classList.remove('flip-required');
        setMessage(`Please show the Mulkiya ${side}, not another card or photo.`, 'error');
      }
      return;
    }
    if (!verification.allCornersVisible) {
      state.cameraRejectUntil = performance.now() + 900;
      $('#cameraHint').textContent = 'Mulkiya found, but a corner is cut off. Fit all 4 corners inside the guide.';
      $('#cameraHint').classList.remove('flip-required');
      setMessage('Move the card slightly back until all four corners are visible.', 'error');
      return;
    }
    if (verification.side !== side) {
      state.cameraRejectUntil = performance.now() + 900;
      if (side === 'back' && verification.side === 'front') {
        $('#cameraHint').textContent = 'Front side is still showing. Flip the card over to show the BACK.';
        $('#cameraHint').classList.add('flip-required');
        setMessage('Front was already captured. Flip the Mulkiya to its back side.', 'error');
      } else {
        $('#cameraHint').textContent = `Show the Mulkiya ${side} side inside the guide.`;
        $('#cameraHint').classList.remove('flip-required');
        setMessage(`Please show the Mulkiya ${side} side.`, 'error');
      }
      return;
    }

    setSideImage(side, imageDataUrl, `mulkia-${side}.jpg`);
    state.cameraProbe = null;
    state.cameraLastSteadyAt = 0;
    if (side === 'front') {
      state.cameraSide = 'back';
      // Give the receptionist time to turn the card before the first back-side
      // check. The next request is still automatic, but never another instant
      // read of the front image.
      state.cameraLastAttemptAt = performance.now();
      state.cameraRejectUntil = performance.now() + 2200;
      updateCameraSteps();
      $('#cameraHint').textContent = '✓ FRONT CAPTURED — flip the card over and show the BACK side now.';
      $('#cameraHint').classList.add('flip-required');
      setMessage('Front side captured. Flip the Mulkiya to its back side. The reading will start only after the back is captured.', 'success');
      renderSidePreview();
      return;
    }

    stopCamera();
    $('#cameraPanel').classList.add('hidden');
    $('#dropzone').classList.remove('hidden');
    renderSidePreview();
    setMessage('Both Mulkiya sides captured. Starting AI reading…', 'success');
    await scanMulkia();
  } catch (error) {
    if (state.cameraStream) {
      state.cameraRejectUntil = performance.now() + 1200;
      $('#cameraHint').textContent = 'Could not check the image. Keep the Mulkiya visible and try again.';
      setMessage(error.message, 'error');
    }
  } finally {
    state.cameraVerificationInFlight = false;
  }
}

function watchCamera() {
  if (!state.cameraStream) return;
  const video = $('#cameraVideo');
  const now = performance.now();
  if (video.readyState < 2) {
    $('#cameraQuality').style.width = '0%';
    $('#cameraHint').textContent = 'Opening camera…';
  } else {
    const probe = cameraFrameProbe(video);
    const motion = cameraFrameMotion(probe, state.cameraProbe);
    state.cameraProbe = probe;
    if (motion <= 8) {
      if (!state.cameraLastSteadyAt) state.cameraLastSteadyAt = now;
    } else {
      state.cameraLastSteadyAt = 0;
    }
    $('#cameraQuality').style.width = state.cameraVerificationInFlight ? '75%' : '100%';
    $('#captureSideButton').classList.toggle('hidden', state.cameraVerificationInFlight);
    if (state.cameraVerificationInFlight) {
      $('#cameraHint').textContent = `Checking whether this is the Mulkiya ${state.cameraSide}…`;
      $('#cameraHint').classList.remove('flip-required');
    } else if (now < state.cameraRejectUntil) {
      // Keep the rejection visible briefly instead of immediately replacing it
      // with a generic camera hint.
    } else if (!state.cameraLastSteadyAt || now - state.cameraLastSteadyAt < 650) {
      $('#cameraHint').textContent = `Keep the Mulkiya ${state.cameraSide} still with all 4 corners inside the guide.`;
      $('#cameraHint').classList.toggle('flip-required', state.cameraSide === 'back' && Boolean(state.frontDataUrl));
    } else {
      $('#cameraHint').textContent = `Mulkiya is steady. Checking the ${state.cameraSide} side and all 4 corners…`;
      $('#cameraHint').classList.toggle('flip-required', state.cameraSide === 'back' && Boolean(state.frontDataUrl));
    }
    if (!state.cameraVerificationInFlight) captureCurrentSide();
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
  $('#manualButton').classList.add('hidden');
  $('#captureSideButton').classList.add('hidden');
  $('#cameraHint').textContent = 'Opening rear camera…';
  try {
    state.cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    const video = $('#cameraVideo');
    video.srcObject = state.cameraStream;
    await video.play();
    state.cameraLastAttemptAt = 0;
    state.cameraRejectUntil = 0;
    state.cameraVerificationInFlight = false;
    state.cameraProbe = null;
    state.cameraLastSteadyAt = 0;
    $('#captureSideButton').classList.remove('hidden');
    $('#cameraHint').textContent = 'Show the Mulkiya front with all 4 corners inside the guide.';
    watchCamera();
  } catch {
    stopCamera();
    closeCamera();
    $('#manualButton').classList.remove('hidden');
    setMessage('Camera access was blocked. Manual upload is available as a fallback.', 'error');
  }
}

function closeCamera() {
  stopCamera();
  $('#cameraPanel').classList.add('hidden');
  $('#dropzone').classList.remove('hidden');
  $('#manualButton').classList.remove('hidden');
  $('#captureSideButton').classList.add('hidden');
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
}

function renderProcess(record) {
  const content = $('#processContent');
  if (!record) {
    $('#emptyProcess').classList.remove('hidden');
    content.classList.add('hidden');
    renderTopStage();
    return;
  }

  $('#emptyProcess').classList.add('hidden');
  content.classList.remove('hidden');
  renderTopStage(record);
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
  const progress = Math.round(((customer.stageIndex + 1) / Math.max(1, customer.stages.length)) * 100);
  const progressFill = $('#workflowProgressFill');
  const progressLabel = $('#workflowProgressLabel');
  if (progressFill) progressFill.style.width = `${progress}%`;
  if (progressLabel) {
    progressLabel.textContent = customer.needsMulkiya
      ? 'Waiting for Mulkiya scan'
      : customer.stage === 'job'
      ? 'Job created automatically'
      : customer.stage === 'driver'
        ? 'Assigned to driver · waiting for vehicle photos'
        : WORKFLOW_STAGE_LABELS[customer.stageIndex] || customer.stages[customer.stageIndex].label;
  }
  $('#customerScreenButton').onclick = () => {
    window.open(`/customer.html?id=${encodeURIComponent(record.id)}`, '_blank', 'noopener,noreferrer');
  };
}

function setQueueFilter(filter) {
  state.queueFilter = filter === 'completed' ? 'completed' : 'in-progress';
  document.querySelectorAll('[data-queue-filter]').forEach((link) => {
    link.classList.toggle('active', link.dataset.queueFilter === state.queueFilter);
  });
  document.querySelector('.nav-link[href="#new-intake"]')?.classList.remove('active');
  renderQueue();
}

function renderQueue() {
  renderTopStage();
  const inProgress = state.records.filter((record) => record.stage !== 'job');
  const completed = state.records.filter((record) => record.stage === 'job');
  const visible = state.queueFilter === 'completed' ? completed : inProgress;
  $('#queueInProgressCount').textContent = inProgress.length;
  $('#queueCompletedCount').textContent = completed.length;
  $('#statOpen').textContent = inProgress.length;
  $('#statDriver').textContent = state.records.filter((record) => record.stage === 'driver').length;
  $('#statJobs').textContent = completed.length;
  $('#queueHeading').textContent = state.queueFilter === 'completed' ? 'Completed' : 'In progress';
  $('#queueSubheading').textContent = state.queueFilter === 'completed'
    ? 'Jobs created automatically and ready for workshop handoff.'
    : 'Vehicles still moving through the intake workflow.';

  if (!visible.length) {
    $('#queueList').innerHTML = state.queueFilter === 'completed'
      ? '<div class="queue-empty">No completed jobs yet.</div>'
      : '<div class="queue-empty">No vehicles are currently in progress.</div>';
    return;
  }
  $('#queueList').innerHTML = visible.map((record) => {
    const customer = record.customer;
    const currentStage = customer.stages[customer.stageIndex] || customer.stages[0];
    const stageCount = Math.max(1, customer.stages.length);
    const progress = Math.round(((customer.stageIndex + 1) / stageCount) * 100);
    const stageClass = record.needsMulkiya
      ? 'pending'
      : record.stage === 'driver'
        ? 'driver'
        : record.stage === 'job'
          ? 'job'
          : '';
    const stageLabel = record.needsMulkiya ? 'Mulkiya needed' : currentStage.shortLabel;
    const autoLabel = record.needsMulkiya
      ? 'Scan card next'
      : record.stage === 'driver'
        ? 'Driver assigned'
        : record.stage === 'job'
          ? 'Complete'
          : 'Processing';
    return `<div class="queue-row">
      <div><span class="queue-id">${esc(record.id)}</span></div>
      <div class="queue-vehicle">${esc(customer.vehicle.label)}<small>${esc(customer.city)}</small></div>
      <div class="queue-plate">${esc(customer.plate.code)} · ${esc(customer.plate.number)}</div>
      <div class="queue-stage-cell">
        <div class="queue-stage-line">
          <span class="queue-stage ${stageClass}">${esc(stageLabel)}</span>
        </div>
        <div class="queue-progress-track"><span style="width:${progress}%"></span></div>
      </div>
      <span class="queue-auto">${esc(autoLabel)}</span>
    </div>`;
  }).join('');
}

async function loadRecords() {
  try {
    state.records = await request('/api/intakes');
    if (state.intake?.id) {
      const refreshed = state.records.find((record) => record.id === state.intake.id);
      if (refreshed) {
        state.intake = refreshed;
        renderProcess(refreshed);
      }
    }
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
  state.cameraLastAttemptAt = 0;
  state.cameraRejectUntil = 0;
  state.cameraVerificationInFlight = false;
  state.cameraProbe = null;
  state.cameraLastSteadyAt = 0;
  $('#manualInput').value = '';
  $('#manualButton').classList.remove('hidden');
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
$('#rescanButton').addEventListener('click', resetIntake);
$('#newIntakeTop').addEventListener('click', resetIntake);
$('#refreshButton').addEventListener('click', loadRecords);
document.querySelectorAll('[data-queue-filter]').forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    setQueueFilter(link.dataset.queueFilter);
    $('#queue').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});
document.querySelector('.nav-link[href="#new-intake"]')?.addEventListener('click', () => {
  document.querySelectorAll('[data-queue-filter]').forEach((link) => link.classList.remove('active'));
});
$('#logoutButton').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
  location.replace('/login');
});

(async () => {
  if (await ensureSession()) {
    await loadRecords();
    setInterval(loadRecords, 5000);
  }
})();
