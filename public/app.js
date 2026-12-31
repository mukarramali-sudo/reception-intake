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
  queueFilterChosen: false,
  selectedRecordId: '',
  variantChecks: new Set(),
  variantInFlight: new Set(),
};

const WORKFLOW_STAGE_LABELS = [
  'Card scanned',
  'Database save',
  'Vehicle photos',
  'Job request',
];

const WORKFLOW_STAGE_ICONS = ['card', 'crm', 'car', 'job'];
const PHOTO_SLOTS = [
  ['front', 'Front'],
  ['back', 'Rear'],
  ['left', 'Left side'],
  ['right', 'Right side'],
  ['odometer', 'Odometer'],
];

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '—')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');

function workflowIcon(name, size = 18) {
  const paths = {
    check: '<path d="m5 12 4 4L19 6"></path>',
    card: '<rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M3 9h18M7 14h4"></path>',
    crm: '<path d="M5 4h14v16H5z"></path><path d="m8 12 2.2 2.2L16 8.5"></path>',
    car: '<path d="m4 15 1.5-5h13L20 15v4h-2v-2H6v2H4z"></path><path d="m7 10 1.5-3h7L17 10M7 15h.01M17 15h.01"></path>',
    job: '<path d="M6 3h9l3 3v15H6z"></path><path d="M14 3v4h4M9 12h6M9 16h6"></path>',
    owner: '<circle cx="12" cy="8" r="3"></circle><path d="M5 20c.5-3.3 2.8-5 7-5s6.5 1.7 7 5"></path>',
    location: '<path d="M19 10c0 4.5-7 10-7 10S5 14.5 5 10a7 7 0 1 1 14 0Z"></path><circle cx="12" cy="10" r="2"></circle>',
    gauge: '<path d="M4 17a8 8 0 1 1 16 0"></path><path d="m12 13 3-4M5 18h14"></path>',
    photo: '<rect x="3" y="5" width="18" height="14" rx="2"></rect><circle cx="8.5" cy="10" r="1.5"></circle><path d="m5 17 4.5-4 3 2 2-2 4.5 4"></path>',
    power: '<path d="m13 2-8 11h6l-1 9 8-12h-6z"></path>',
  };
  return `<svg class="workflow-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.card}</svg>`;
}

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

const POWERTRAIN_ENGLISH = {
  petrol: 'Petrol',
  gasoline: 'Petrol',
  diesel: 'Diesel',
  hybrid: 'Hybrid',
  ev: 'Electric',
  electric: 'Electric',
  unknown: 'Unknown',
  بنزين: 'Petrol',
  بترول: 'Petrol',
  ديزل: 'Diesel',
  هجين: 'Hybrid',
  كهربائي: 'Electric',
  كهربائية: 'Electric',
  كهرباء: 'Electric',
};

const BODY_TYPE_ARABIC = {
  suv: 'دفع رباعي',
  sedan: 'سيدان',
  saloon: 'سيدان',
  pickup: 'بيك أب',
  truck: 'شاحنة',
  van: 'فان',
  coupe: 'كوبيه',
  convertible: 'قابلة للتحويل',
  hatchback: 'هاتشباك',
  wagon: 'ستيشن',
};

const BODY_TYPE_ENGLISH = {
  suv: 'SUV',
  sedan: 'Sedan',
  saloon: 'Sedan',
  pickup: 'Pickup',
  truck: 'Truck',
  van: 'Van',
  coupe: 'Coupe',
  convertible: 'Convertible',
  hatchback: 'Hatchback',
  wagon: 'Station wagon',
  'شحن حامله مركبات': 'Vehicle carrier',
  'شحن حاملة مركبات': 'Vehicle carrier',
  'مركبة شحن': 'Truck',
  'مركبة نقل': 'Truck',
  'سيارة دفع رباعي': 'SUV',
  'دفع رباعي': 'SUV',
  'صالون': 'Sedan',
  'سيدان': 'Sedan',
  'بيك اب': 'Pickup',
  'بيك أب': 'Pickup',
  'شاحنة': 'Truck',
  'حافلة': 'Bus',
  'باص': 'Bus',
  'دراجة نارية': 'Motorcycle',
  'دراجة': 'Motorcycle',
  'مركبة خفيفة': 'Light vehicle',
  'مركبة ثقيلة': 'Heavy vehicle',
  'مقطورة': 'Trailer',
  'فان': 'Van',
};

function englishPowertrain(value) {
  const key = String(value || '').trim().toLowerCase();
  if (POWERTRAIN_ENGLISH[key]) return POWERTRAIN_ENGLISH[key];
  if (/(بنزين|بترول|petrol|gasoline)/i.test(key)) return 'Petrol';
  if (/(ديزل|diesel)/i.test(key)) return 'Diesel';
  if (/(هجين|hybrid)/i.test(key)) return 'Hybrid';
  if (/(كهرب|electric)/i.test(key) || /^(ev|bev)$/i.test(key)) return 'Electric';
  return /[\u0600-\u06ff]/.test(key) ? 'Not read' : value || 'Not read';
}

function englishBodyType(value) {
  const key = String(value || '').trim().toLowerCase();
  if (BODY_TYPE_ENGLISH[key]) return BODY_TYPE_ENGLISH[key];
  if (/(شحن|حامل[ةه]?|ناقلة).*(مركب|سيار)|مركب.*(شحن|نقل)/.test(key)) return 'Vehicle carrier';
  if (/(دفع.*رباعي|رباعي.*الدفع|4\s*wd|4x4|suv)/i.test(key)) return 'SUV';
  if (/(بيك\s*اب|بيكاب|pickup)/i.test(key)) return 'Pickup';
  if (/(شاحن|نقل ثقيل|truck)/i.test(key)) return 'Truck';
  if (/(صالون|سيدان|sedan|saloon)/i.test(key)) return 'Sedan';
  if (/(كوبيه|coupe)/i.test(key)) return 'Coupe';
  if (/(قابلة.*تحويل|convertible)/i.test(key)) return 'Convertible';
  if (/(هاتشباك|hatchback)/i.test(key)) return 'Hatchback';
  if (/(ستيشن|wagon|station)/i.test(key)) return 'Station wagon';
  if (/(حافل|باص|bus)/i.test(key)) return 'Bus';
  if (/(دراج|motorcycle|motorbike)/i.test(key)) return 'Motorcycle';
  if (/(مقطورة|trailer)/i.test(key)) return 'Trailer';
  if (/(فان|van)/i.test(key)) return 'Van';
  if (/مركبة\s*خفيفة/.test(key)) return 'Light vehicle';
  if (/مركبة\s*ثقيلة/.test(key)) return 'Heavy vehicle';
  return /[\u0600-\u06ff]/.test(key) ? 'Not read' : value || 'Not read';
}

function englishVehicleLabel(value, fallback = 'Vehicle details pending') {
  const text = String(value || '').trim();
  if (!text) return fallback;
  const translated = englishBodyType(text);
  if (translated !== 'Not read') return translated;
  return /[\u0600-\u06ff]/.test(text) ? fallback : text;
}

function plateLogo(plate = {}, city = '') {
  return window.SaroPlates.plateLogo(plate, city);
}

function workflowStepNode(stage, state, size = 18) {
  return `<span class="workflow-top-node">
    <span class="workflow-stage-glyph">${workflowIcon(stage, size)}</span>
    ${state === 'complete' ? `<span class="workflow-check-badge">${workflowIcon('check', 11)}</span>` : ''}
  </span>`;
}

function workflowStatusIcon(stage, state, size = 18) {
  return `<span class="workflow-status-icon">
    <span class="workflow-stage-glyph">${workflowIcon(stage, size)}</span>
    ${state === 'complete' ? `<span class="workflow-check-badge">${workflowIcon('check', 10)}</span>` : ''}
  </span>`;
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
  const currentLabel = record?.stage === 'job'
    ? 'Complete'
    : currentIndex >= 0
    ? record?.customer?.stageLabel || WORKFLOW_STAGE_LABELS[currentIndex] || 'Processing'
    : 'Waiting for intake';
  if (topTitle) topTitle.textContent = record ? record.id : 'Waiting for intake';
  if (topCurrent) {
    topCurrent.textContent = currentLabel;
    topCurrent.className = `workflow-top-current ${record?.stage === 'job' ? 'complete' : ''}`.trim();
  }
  const progressKey = `${record?.id || ''}:${record?.stage || ''}:${currentIndex}:${JSON.stringify(record?.customer?.stages || [])}`;
  if (topSteps.dataset.progressKey === progressKey) return;
  topSteps.dataset.progressKey = progressKey;
  topSteps.innerHTML = WORKFLOW_STAGE_LABELS.map((label, index) => {
    const stepState = index === 2 && !record?.driverPhotos?.some(photo => photo.available)
      ? 'upcoming' : record?.customer?.stages?.[index]?.state || (!record
      ? 'upcoming'
      : index < currentIndex
        ? 'complete'
        : index === currentIndex
          ? 'current'
          : 'upcoming');
    return `<div class="workflow-top-step ${stepState}" style="--step-index:${index}">
      ${workflowStepNode(WORKFLOW_STAGE_ICONS[index], stepState, 18)}
      <strong>${esc(record?.customer?.stages?.[index]?.label || label)}</strong>
    </div>`;
  }).join('');
}

function renderTopStage(record = state.intake || state.records[0]) {
  const label = record
    ? record.stage === 'job'
      ? 'Complete'
      : record.customer.stageLabel || WORKFLOW_STAGE_LABELS[record.customer.stageIndex] || 'Processing'
    : 'Waiting for intake';
  const badge = $('#topStageBadge');
  const text = $('#topStageLabel');
  if (text) text.textContent = label;
  if (badge) badge.className = `top-stage ${record?.stage ? `stage-${record.stage}` : ''}`.trim();
  renderWorkflowTop(record);
}

function selectedRecord() {
  return state.records.find((record) => record.id === state.selectedRecordId)
    || state.intake
    || state.records[0]
    || null;
}

function valueOr(value, fallback = 'Not available') {
  return value === 0 || value ? String(value) : fallback;
}

function formatDate(value) {
  if (!value) return 'Not available';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Not available'
    : date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function recordPhoto(record, slot) {
  return record?.driverPhotos?.find((photo) => photo.slot === slot) || null;
}

function workflowStatus(record, index) {
  const step = record?.customer?.stages?.[index];
  if (step) {
    if (step.state === 'complete') return 'Done';
    if (step.state === 'upcoming') return 'Pending';
    if (index === 2) return record.customer.photoCount === 5 ? 'Needs verification' : 'Awaiting uploads';
    return 'Waiting';
  }
  const stageIndex = record?.customer?.stageIndex ?? -1;
  if (record?.stage === 'job' && index <= stageIndex) return 'Complete';
  if (index < stageIndex) return 'Done';
  if (index > stageIndex) return index === 3 ? 'Pending' : 'Next';
  if (record?.needsMulkiya && index === 0) return 'Waiting';
  if (index === 0) return 'Scanned';
  if (index === 1) return 'Saved';
  if (index === 2) return 'Waiting';
  return 'In progress';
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
      <div class="mulkiya-thumb capture-thumb"><img src="${dataUrl}" data-side="${side}" alt="${label}"></div>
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
    state.selectedRecordId = result.intake.id;
    $('#newIntakeDialog')?.close();
    renderDetails();
    renderProcess(state.intake);
    setMessage(`${result.intake.stages[1].label}. ${result.intake.stageLabel}.`, 'success');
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
  const scale = Math.min(1, 2560 / Math.max(width, height));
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
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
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
    ['Variant / trim', vehicle.variant || 'Not confirmed by VIN', false],
    ['Year', vehicle.year, false],
    ['Colour', vehicle.color, false],
    ['Engine type', englishPowertrain(vehicle.powertrain), false],
    ['Vehicle type', englishBodyType(vehicle.bodyType), false],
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
  if (record?.id) {
    state.selectedRecordId = record.id;
    state.intake = record;
  }
  renderSelectedIntake(record || selectedRecord());
}

function renderSelectedIntake(record = selectedRecord()) {
  const empty = $('#selectedIntakeEmpty');
  const content = $('#selectedIntakeContent');
  if (!empty || !content) return;
  $('#mobileProgressLink').href = record ? '#intakeProgress' : '#selectedIntake';
  if (!record) {
    empty.classList.remove('hidden');
    content.classList.add('hidden');
    renderTopStage(null);
    return;
  }

  empty.classList.add('hidden');
  content.classList.remove('hidden');
  const customer = record.customer || record;
  const owner = record.owner || {};
  const vehicle = record.vehicle || customer.vehicle || {};
  const inspection = record.inspection || {};
  const plate = customer.plate || {};
  const stageLabel = record.needsMulkiya
    ? 'Card needed'
    : record.stage === 'job'
      ? 'Complete'
    : customer.stageLabel || WORKFLOW_STAGE_LABELS[customer.stageIndex] || 'Processing';
  const photos = PHOTO_SLOTS.map(([slot, label]) => ({
    slot,
    label,
    photo: recordPhoto(record, slot),
  }));
  const capturedPhotos = photos.filter(({ photo }) => photo?.available).length;
  const powertrain = englishPowertrain(inspection.powertrain || vehicle.powertrain);
  const bodyType = englishBodyType(vehicle.bodyType);
  const lookup = vehicle.vinLookup;
  const variantLabel = vehicle.variant || 'Not confirmed by VIN';
  const variantHint = state.variantInFlight.has(record.id) ? 'Checking chassis…'
    : lookup?.status === 'confirmed' ? `Trim confirmed · ${lookup.source === 'Auto.dev' ? 'Powered by Auto.dev' : 'NHTSA vPIC'}`
      : lookup?.status === 'series' ? 'Series identified · exact trim not supplied'
        : lookup?.status === 'missing' ? 'Chassis number not read'
          : lookup?.status === 'invalid' ? 'A complete 17-character VIN is needed'
            : lookup?.status === 'conflict' ? 'VIN and registration details need checking'
              : lookup?.status === 'unavailable' ? 'Lookup unavailable · try again'
                : lookup ? 'No confirmed trim returned for this VIN' : 'Checking chassis identifies the variant';
  const vehicleLabel = englishVehicleLabel(
    customer.vehicle?.label || vehicle.label,
    bodyType !== 'Not read' ? bodyType : 'Vehicle details pending',
  );
  const odometer = inspection.odometerKm
    ? `${inspection.odometerKm} km`
    : 'Not read';
  const ownerName = owner.name || owner.nameEn || owner.nameAr || 'Owner not read';

  $('#selectedIntakeTitle').innerHTML = `
    <span class="selected-title-model">${esc(vehicleLabel)}</span>
    <span class="selected-title-owner">${esc(`Owner: ${ownerName}`)}</span>
  `;
  $('#selectedIntakeSubtitle').textContent = `${record.id} · ${stageLabel}`;
  $('#selectedStageBadge').textContent = stageLabel;
  $('#selectedStageBadge').className = `selected-stage-badge ${record.stage === 'job' ? 'complete' : record.stage || ''}`;
  $('#deleteIntakeButton').onclick = () => deleteSelectedRecord(record.id);
  renderTopStage(record);

  $('#selectedIdentity').innerHTML = `
    <div class="selected-vehicle">
      ${plateLogo(plate, customer.city)}
      <div class="selected-vehicle-copy">
        <span class="selected-kicker">VEHICLE</span>
        <small class="selected-registration-line">${esc(`Registered in ${customer.city || 'UAE'}`)}</small>
      </div>
    </div>
    <div class="selected-identifiers">
      <div class="identity-field">
        ${workflowIcon('car', 16)}
        <span><small>Vehicle type</small><strong>${esc(bodyType)}</strong></span>
      </div>
      <div class="identity-field vehicle-variant-field">
        ${workflowIcon('car', 16)}
        <span><small>Vehicle variant / trim</small><strong>${esc(variantLabel)}</strong><small>${esc(variantHint)}</small></span>
        <button class="vin-check-button" type="button" data-check-vin="${esc(record.id)}" ${state.variantInFlight.has(record.id) ? 'disabled' : ''}>Check chassis</button>
      </div>
    </div>
  `;

  $('#selectedFacts').innerHTML = [
    ['Odometer', odometer, 'gauge'],
    ['Engine type', powertrain, 'power'],
    ['Vehicle type', bodyType, 'car'],
    ['City', customer.city || 'UAE', 'location'],
    ['Photos', `${capturedPhotos} / ${PHOTO_SLOTS.length}`, 'photo'],
    ['Stage', stageLabel, 'card'],
  ].map(([label, value, icon]) => `
    <div class="selected-fact">
      <span class="selected-fact-icon">${workflowIcon(icon, 16)}</span>
       <span><small>${esc(label)}</small><strong>${esc(valueOr(value))}</strong></span>
    </div>
  `).join('');

  const uploadedMulkiya = (record.mulkiyaPhotos || [])
    .filter((photo) => photo?.available && photo.url)
    .map((photo) => ({
      ...photo,
      label: photo.side === 'back' ? 'Back side' : 'Front side',
      tag: photo.side === 'back' ? 'BACK' : 'FRONT',
      hint: photo.side === 'back' ? 'Vehicle & chassis' : 'Owner & plate',
      title: photo.side === 'back' ? 'Mulkiya back side' : 'Mulkiya front side',
    }));
  const gallery = $('#selectedMulkiya');
  const galleryKey = JSON.stringify(uploadedMulkiya.map(photo => [photo.url, photo.scan?.version]));
  if (gallery.dataset.scans !== galleryKey) {
    gallery.dataset.scans = galleryKey;
    gallery.innerHTML = uploadedMulkiya.length ? `
    <div class="selected-section-heading">
      <div>
        <p class="eyebrow">REGISTRATION CARD</p>
        <h3>Scanned Mulkiya</h3>
      </div>
      <span class="photo-count mulkiya-count">${uploadedMulkiya.length} / 2 sides · private</span>
    </div>
    <div class="mulkiya-gallery">
      ${uploadedMulkiya.map((photo) => `
        <button type="button" class="mulkiya-card" data-mulkiya-url="${esc(photo.url)}" data-mulkiya-title="${esc(photo.title)}" aria-label="Enlarge ${esc(photo.title)}">
          <span class="mulkiya-thumb preparing">
            <img data-side="${photo.side}" alt="${esc(photo.title)}">
          </span>
          <span class="mulkiya-caption"><strong>${esc(photo.label)}</strong><span aria-hidden="true">↗</span></span>
        </button>
      `).join('')}
    </div>
    ` : '';
    gallery.querySelectorAll('.mulkiya-thumb img').forEach((img, i) => {
      const photo = uploadedMulkiya[i];
      prepareScan(photo).then(scan => {
        if (!img.isConnected) return;
        img.parentElement.classList.remove('preparing');
        img.parentElement.classList.toggle('needs-crop', !scan.url);
        img.src = scan.url || photo.url;
        if (scan.unsaved) img.closest('button').querySelector('strong').textContent += ' · Not saved';
      });
    });
  }

  const uploadedPhotos = photos.filter(({ photo }) => photo?.available);
  $('#selectedPhotos').innerHTML = uploadedPhotos.length ? `
    <div class="selected-section-heading">
      <div>
        <p class="eyebrow">VEHICLE INSPECTION</p>
        <h3>Vehicle photos</h3>
      </div>
      <span class="photo-count">${uploadedPhotos.length} / ${PHOTO_SLOTS.length} uploaded</span>
    </div>
    <div class="photo-gallery">
      ${uploadedPhotos.map(({ slot, label, photo }) => {
        const image = `<img src="${esc(photo.url)}" alt="${esc(label)} photo">`;
        const sublabel = slot === 'odometer' && inspection.odometerKm
          ? `${esc(inspection.odometerKm)} km read`
          : 'Photo uploaded';
        return `<button type="button" class="photo-card captured" data-photo-url="${esc(photo.url)}" data-photo-title="${esc(label)}" aria-haspopup="dialog" aria-controls="photoViewerDialog" aria-label="Enlarge ${esc(label)} photo">
          <span class="photo-thumb">${image}<span class="photo-state">✓</span></span>
          <strong>${esc(label)}</strong>
          <small>${sublabel}</small>
        </button>`;
      }).join('')}
    </div>
  ` : `<div class="vehicle-photo-empty"><strong>Awaiting vehicle photos · 0 / 5 uploaded</strong><span>${record.needsMulkiya ? 'Upload the registration card and vehicle photos to continue.' : 'The Mulkiya scan is saved. The driver still needs to upload the front, rear, left, right and odometer photos.'}</span></div>`;

  $('#selectedWorkflow').innerHTML = `
    <div class="selected-section-heading">
      <div>
        <p class="eyebrow">WORKFLOW STATUS</p>
        <h3>Every handoff, clearly tracked</h3>
      </div>
    </div>
    <div class="workflow-status-list">
      ${WORKFLOW_STAGE_LABELS.map((label, index) => {
        const customerStage = customer.stages?.[index];
        const stepState = index === 2 && !capturedPhotos ? 'upcoming' : customerStage?.state || (
           index < (customer.stageIndex ?? -1) ? 'complete'
            : index === (customer.stageIndex ?? -1) ? 'current'
              : 'upcoming'
        );
        return `<div class="workflow-status-row ${stepState}">
            ${workflowStatusIcon(WORKFLOW_STAGE_ICONS[index], stepState, 18)}
          <span class="workflow-status-copy"><strong>${esc(customerStage?.label || label)}</strong><small>${index === 0 ? 'Registration card' : index === 1 ? 'Intake record' : index === 2 ? `${capturedPhotos} of ${PHOTO_SLOTS.length} vehicle photos` : 'Workshop request'}</small></span>
          <b>${esc(workflowStatus(record, index))}</b>
        </div>`;
      }).join('')}
    </div>
  `;

}

function setQueueFilter(filter) {
  state.queueFilter = filter === 'completed' ? 'completed' : 'in-progress';
  state.queueFilterChosen = true;
  syncQueueFilter();
}

function syncQueueFilter() {
  $('#queue').dataset.filter = state.queueFilter;
  document.querySelectorAll('[data-queue-filter]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.queueFilter === state.queueFilter));
  });
}

function renderQueue() {
  const inProgress = state.records.filter((record) => record.stage !== 'job');
  const completed = state.records.filter((record) => record.stage === 'job');
  $('#queuePanelInProgressCount').textContent = inProgress.length;
  $('#queuePanelCompletedCount').textContent = completed.length;
  $('#mobileInProgressCount').textContent = inProgress.length;
  $('#mobileCompletedCount').textContent = completed.length;
  if (!state.queueFilterChosen) {
    state.queueFilter = inProgress.length || !completed.length ? 'in-progress' : 'completed';
  }
  syncQueueFilter();
  $('#statOpen').textContent = inProgress.length;
  $('#statDriver').textContent = state.records.filter((record) => record.stage === 'driver').length;
  $('#statJobs').textContent = completed.length;
  const queueItem = (record) => {
    const customer = record.customer || record;
    const currentStage = customer.stages?.[customer.stageIndex] || customer.stages?.[0];
    const stageLabel = record.needsMulkiya
      ? 'Card needed'
      : record.stage === 'job'
        ? 'Complete'
        : customer.stageLabel || currentStage?.shortLabel || 'Processing';
    const stageClass = record.needsMulkiya ? 'pending' : record.stage === 'driver' ? 'driver' : record.stage === 'job' ? 'complete' : '';
    const selected = selectedRecord()?.id === record.id;
    const photos = (record.driverPhotos || []).filter((photo) => photo.available).length;
    const secondary = record.stage === 'job'
      ? record.jobNumber || 'Job request created'
      : `${photos} / ${PHOTO_SLOTS.length} photos · ${customer.city || 'UAE'}`;
    return `<button type="button" class="queue-record ${selected ? 'active' : ''}" data-record-id="${esc(record.id)}" aria-pressed="${selected}">
      <span class="queue-record-icon">${workflowIcon(WORKFLOW_STAGE_ICONS[customer.stageIndex] || 'card', 19)}</span>
      <span class="queue-record-body">
        <strong>${esc(englishVehicleLabel(customer.vehicle?.label))}</strong>
        <small>${esc(record.id)} · ${esc(customer.plate?.code || '—')} · ${esc(customer.plate?.number || '—')}</small>
        <span class="queue-stage ${stageClass}">${esc(stageLabel)}</span>
        <em>${esc(secondary)}</em>
      </span>
      <span class="queue-record-time">${formatTime(record.updatedAt || record.createdAt)}</span>
    </button>`;
  };
  const progressHTML = inProgress.map(queueItem).join('') || '<div class="queue-empty">No active intakes.</div>';
  const completedHTML = completed.map(queueItem).join('') || '<div class="queue-empty">No completed jobs yet.</div>';
  if ($('#queueInProgressList').innerHTML !== progressHTML) $('#queueInProgressList').innerHTML = progressHTML;
  if ($('#queueCompletedList').innerHTML !== completedHTML) $('#queueCompletedList').innerHTML = completedHTML;
  renderSelectedIntake(selectedRecord());
}

async function loadRecords() {
  try {
    state.records = await request('/api/intakes');
    if (state.intake?.id) {
      const refreshed = state.records.find((record) => record.id === state.intake.id);
      if (refreshed) {
        state.intake = refreshed;
      }
    }
    if (!state.records.some((record) => record.id === state.selectedRecordId)) {
      state.selectedRecordId = state.intake?.id
        || state.records.find((record) => record.stage !== 'job')?.id
        || state.records[0]?.id
        || '';
    }
    renderQueue();
    const selected = selectedRecord();
    if (selected && !selected.vehicle?.vinLookup
      && (selected.vehicle?.vin || selected.vehicle?.chassisNo)
      && !state.variantChecks.has(selected.id)) {
      checkVehicleVariant(selected.id);
    }
  } catch (error) {
    $('#queueInProgressList').innerHTML = `<div class="queue-empty">${esc(error.message)}</div>`;
    $('#queueCompletedList').innerHTML = '';
  }
}

function selectRecord(id) {
  const record = state.records.find((item) => item.id === id);
  if (!record) return;
  state.selectedRecordId = id;
  state.intake = record;
  renderQueue();
  if (!record.vehicle?.vinLookup && (record.vehicle?.vin || record.vehicle?.chassisNo)
    && !state.variantChecks.has(record.id)) checkVehicleVariant(record.id);
  if (window.matchMedia('(width < 760px)').matches) {
    $('#selectedIntakeTitle')?.focus({ preventScroll: true });
    $('#selectedIntake')?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    });
  }
}

async function checkVehicleVariant(id) {
  if (state.variantInFlight.has(id)) return;
  state.variantChecks.add(id);
  state.variantInFlight.add(id);
  if (selectedRecord()?.id === id) renderSelectedIntake(selectedRecord());
  try {
    const { intake } = await request(`/api/intakes/${encodeURIComponent(id)}/decode-vin`, { method: 'POST' });
    state.records = state.records.map((record) => record.id === id ? intake : record);
    if (state.intake?.id === id) state.intake = intake;
  } catch {
    const record = state.records.find((item) => item.id === id);
    if (record?.vehicle) record.vehicle.vinLookup = { status: 'unavailable' };
  } finally {
    state.variantInFlight.delete(id);
    if (selectedRecord()?.id === id) renderSelectedIntake(selectedRecord());
  }
}

async function refreshQueue() {
  const button = $('#refreshButton');
  if (!button || button.classList.contains('is-refreshing')) return;
  button.classList.add('is-refreshing');
  button.setAttribute('aria-busy', 'true');
  button.disabled = true;
  try {
    await Promise.all([
      loadRecords(),
      new Promise((resolve) => window.setTimeout(resolve, 550)),
    ]);
  } finally {
    button.classList.remove('is-refreshing');
    button.removeAttribute('aria-busy');
    button.disabled = false;
  }
}

async function deleteSelectedRecord(id) {
  const record = state.records.find((item) => item.id === id);
  if (!record) return;
  const label = record.customer?.vehicle?.label || record.vehicle?.label || record.id;
  if (!window.confirm(`Delete ${label} (${id}) permanently?`)) return;
  try {
    await request(`/api/intakes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.records = state.records.filter((item) => item.id !== id);
    state.intake = null;
    state.selectedRecordId = '';
    renderQueue();
    openNewIntake();
    setMessage('Intake deleted. Add the card and vehicle again.', 'success');
  } catch (error) {
    setMessage(error.message, 'error');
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
  renderSelectedIntake(selectedRecord());
  setMessage('');
}

function openNewIntake() {
  setNavigationOpen(false);
  resetIntake();
  const dialog = $('#newIntakeDialog');
  if (dialog && !dialog.open) dialog.showModal();
}

$('#manualInput').addEventListener('change', (event) => pickFiles(event.target.files));
$('#manualButton').addEventListener('click', () => $('#manualInput').click());
$('#dropzone').addEventListener('dragover', (event) => {
  event.preventDefault();
  $('#dropzone').classList.add('dragging');
});
$('#dropzone').addEventListener('dragleave', () => $('#dropzone').classList.remove('dragging'));
$('#dropzone').addEventListener('drop', (event) => {
  event.preventDefault();
  $('#dropzone').classList.remove('dragging');
  pickFiles(event.dataTransfer?.files || []);
});
$('#startCamera').addEventListener('click', startCamera);
$('#closeCamera').addEventListener('click', closeCamera);
$('#captureSideButton').addEventListener('click', () => captureCurrentSide(true));
$('#rescanButton').addEventListener('click', openNewIntake);
$('#newIntakeTop').addEventListener('click', openNewIntake);
$('#newIntakeHero')?.addEventListener('click', openNewIntake);
$('#newIntakeMobile')?.addEventListener('click', openNewIntake);
$('#closeIntakeDialog').addEventListener('click', () => $('#newIntakeDialog').close());
$('#newIntakeDialog').addEventListener('close', stopCamera);
$('#refreshButton').addEventListener('click', refreshQueue);
function closeMulkiyaViewer() {
  const dialog = $('#mulkiyaViewerDialog');
  if (!dialog?.open || dialog.classList.contains('closing')) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dialog.close();
    return;
  }
  dialog.classList.add('closing');
  window.setTimeout(() => {
    dialog.classList.remove('closing');
    if (dialog.open) dialog.close();
  }, 190);
}

let photoCloseTimer;
function openPhotoViewer(title, url) {
  const dialog = $('#photoViewerDialog');
  if (!dialog || !url) return;
  clearTimeout(photoCloseTimer);
  dialog.classList.remove('closing');
  $('#photoViewerTitle').textContent = title || 'Vehicle photo';
  const image = $('#photoViewerImage');
  image.alt = title ? `${title} photo` : 'Vehicle photo';
  if (image.getAttribute('src') !== url) image.src = url;
  if (!dialog.open) dialog.showModal();
}
function closePhotoViewer() {
  const dialog = $('#photoViewerDialog');
  if (!dialog?.open || dialog.classList.contains('closing')) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dialog.close();
    return;
  }
  dialog.classList.add('closing');
  photoCloseTimer = window.setTimeout(() => {
    dialog.classList.remove('closing');
    if (dialog.open) dialog.close();
  }, 190);
}
$('#closePhotoViewer')?.addEventListener('click', closePhotoViewer);
$('#photoViewerDialog')?.addEventListener('cancel', (event) => {
  event.preventDefault();
  closePhotoViewer();
});
$('#photoViewerDialog')?.addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closePhotoViewer();
});
$('#photoViewerDialog')?.addEventListener('close', () => {
  clearTimeout(photoCloseTimer);
  $('#photoViewerDialog').classList.remove('closing');
  $('#photoViewerImage').removeAttribute('src');
});

function openMulkiyaViewer() {
  const dialog = $('#mulkiyaViewerDialog');
  dialog.classList.remove('closing');
  if (!dialog.open) dialog.showModal();
}

const scanJobs = new Map();
function attachScan(url, scan) {
  for (const record of [...state.records, state.intake]) {
    const side = record?.mulkiyaPhotos?.find(p => p.url === url);
    if (side) side.scan = scan;
  }
}
async function storeScan(photo, image, corners, previous) {
  const form = new FormData();
  form.append('corners', JSON.stringify(corners || null));
  if (previous?.version) form.append('replace', previous.version);
  if (corners) {
    const canvas = CardScan.render(image, corners, false);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Unable to encode the scan.');
    form.append('crop', blob, 'card.png');
  }
  const scan = await request(`${photo.url}/crop`, { method: 'POST', body: form });
  if (!scan.version) throw new Error('Save unconfirmed.');
  attachScan(photo.url, scan);
  photo.scan = scan;
  return scan;
}

function prepareScan(photo) {
  if (photo.scan) return Promise.resolve(photo.scan);
  if (!scanJobs.has(photo.url)) {
    const job = (async () => {
      const image = new Image();
      image.src = photo.url;
      await image.decode();
      let fields = { positions: {} };
      try { fields = await request(`${photo.url}/fields`, { method: 'POST' }); } catch {}
      if (fields.version) {
        attachScan(photo.url, fields);
        photo.scan = fields;
        return fields;
      }
      const front = photo.side === 'front';
      const hint = fields.corners || photo.corners;
      let manual;
      try {
        manual = JSON.parse(localStorage.getItem(`cardCrop:${image.src}:${image.naturalWidth}x${image.naturalHeight}`));
      } catch {}
      const local = CardScan.valid(manual) ? manual : CardScan.detect(image, front);
      const corners = CardScan.valid(manual) ? manual : front
        ? CardScan.frontCrop(image, local, hint, fields.positions) : local || CardScan.refine(image, hint);
      try {
        return await storeScan(photo, image, corners);
      } catch {
        // Keep the finished card readable this session; the next load retries the save.
        const canvas = corners && CardScan.render(image, corners, false);
        const preview = {
          unsaved: true, version: null, positions: fields.positions || {},
          corners, url: canvas ? canvas.toDataURL('image/png') : null,
        };
        photo.scan = preview;
        return preview;
      }
    })().catch(() => ({ unsaved: true, version: null, positions: {}, url: null, corners: null }));
    scanJobs.set(photo.url, job);
  }
  return scanJobs.get(photo.url);
}

document.addEventListener('load', event => {
  const image = event.target;
  if (image.id === 'mulkiyaViewerImage') requestAnimationFrame(drawCardArrows);
  if (!image.matches?.('.capture-thumb img')) return;
  const preview = CardScan.render(image, CardScan.detect(image, image.dataset.side === 'front'), true);
  if (preview) image.parentElement.append(preview);
  else image.parentElement.classList.add('needs-crop');
}, true);

const editor = $('#cropEditor');
const surface = $('#cropSurface');
let handles = [];
function paintCorners() {
  surface.querySelector('polygon').setAttribute('points', handles.map(([x,y]) => `${x*1000},${y*1000}`).join(' '));
  surface.querySelectorAll('button').forEach((button,i) => {
    button.style.left = `${handles[i][0]*100}%`;
    button.style.top = `${handles[i][1]*100}%`;
  });
  const valid = CardScan.valid(handles);
  $('#cropApply').disabled = !valid;
  $('#cropHint').textContent = valid ? 'Drag the dots to the four outer corners. Apply to save this crop for reception.'
    : 'The corners overlap or are too close. Spread them around the card.';
}
function endCrop() {
  editor.hidden = true;
  surface.querySelector('img').removeAttribute('src');
  handles = [];
  requestAnimationFrame(drawCardArrows);
}
function initialCorners(quad) {
  handles = (quad || [[.06,.06],[.94,.06],[.94,.94],[.06,.94]]).map(p => [...p]);
  paintCorners();
}
['Top left','Top right','Bottom right','Bottom left'].forEach((name,i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-label', `${name} corner, use arrow keys to move`);
  const move = (x,y) => {
    handles[i] = [x,y].map(v => Math.max(0, Math.min(1,v)));
    paintCorners();
  };
  button.onpointerdown = event => button.setPointerCapture(event.pointerId);
  button.onpointermove = event => {
    if (!button.hasPointerCapture(event.pointerId)) return;
    const rect = surface.getBoundingClientRect();
    move((event.clientX-rect.left)/rect.width, (event.clientY-rect.top)/rect.height);
  };
  button.onkeydown = event => {
    const delta = {ArrowUp:[0,-1], ArrowDown:[0,1], ArrowLeft:[-1,0], ArrowRight:[1,0]}[event.key];
    if (!delta) return;
    event.preventDefault();
    move(handles[i][0]+delta[0]*.003, handles[i][1]+delta[1]*.003);
  };
  surface.append(button);
});
$('#scanAdjust').onclick = async () => {
  const card = activeCard;
  if (!card?.scan) return;
  const image = surface.querySelector('img');
  image.src = card.photo.url;
  try { await image.decode(); } catch { return; }
  if (activeCard !== card) return;
  setReading(false);
  setMulkiyaFilter(true);
  surface.style.aspectRatio = `${image.naturalWidth}/${image.naturalHeight}`;
  surface.style.width = `min(100%, ${53*image.naturalWidth/image.naturalHeight}dvh)`;
  editor.hidden = false;
  initialCorners(card.scan.corners);
  $('.mulkiya-viewer-body').scrollTop = 0;
};
$('#cropCancel').onclick = endCrop;
$('#cropReset').onclick = () => {
  const image = surface.querySelector('img');
  const card = activeCard;
  const front = card.photo.side === 'front';
  const local = CardScan.detect(image, front);
  const hint = card.photo.corners || card.scan?.corners || card.corners;
  initialCorners(front ? CardScan.frontCrop(image, local, hint, card.positions)
    : local || CardScan.refine(image, hint));
};
$('#cropApply').onclick = async () => {
  if (!CardScan.valid(handles)) return;
  const card = activeCard;
  $('#cropApply').disabled = true;
  $('#cropHint').textContent = 'Saving crop…';
  try {
    const scan = await storeScan(card.photo, surface.querySelector('img'), handles, card.scan);
    scanJobs.set(card.photo.url, Promise.resolve(scan));
    renderQueue();
    if (activeCard !== card) return;
    card.scan = scan;
    card.corners = scan.corners;
    card.status = '';
    endCrop();
    setMulkiyaFilter(true);
    renderCardLabels(card);
  } catch {
    if (activeCard === card) {
      $('#cropHint').textContent = 'Crop not saved. Try again.';
      $('#cropApply').disabled = false;
    }
  }
};

let activeCard;
const arrowColors = ['#0767d7', '#008579', '#b87500', '#d13e36'];
function drawCardArrows() {
  const svg = $('#ocrLines');
  svg.replaceChildren();
  const image = $('#mulkiyaViewerImage');
  if (!activeCard || !image.naturalWidth || !image.complete || $('#mulkiyaViewerStage').matches('.show-original,.reading')) return;
  if (!activeCard.scan?.url || !CardScan.valid(activeCard.scan.corners)) return;
  const [width, height] = [image.naturalWidth, image.naturalHeight];
  const { map } = CardScan.projection(activeCard.scan.corners);
  const frame = image.getBoundingClientRect();
  const origin = svg.getBoundingClientRect();
  const scale = Math.min(frame.width / width, frame.height / height);
  const x0 = frame.left - origin.left + (frame.width - width * scale) / 2;
  const y0 = frame.top - origin.top + (frame.height - height * scale) / 2;
  const paths = [];
  for (const label of document.querySelectorAll('#cardDiagram [data-ocr]')) {
    const [y1, x1, y2, x2] = activeCard.positions[label.dataset.ocr];
    const rect = label.getBoundingClientRect();
    const above = label.parentElement.id === 'ocrAbove';
    const sign = above ? -1 : 1;
    const ex = rect.left + rect.width / 2 - origin.left;
    const ey = (above ? rect.bottom : rect.top) - origin.top;
    const bend = ey - sign * 17;
    // Start just beside the printed text so the dot never hides a VIN digit.
    const direction = ex < origin.width / 2 ? -1 : 1;
    const [x,y] = map((direction < 0 ? x1 : x2)/1000, (y1+y2)/2000);
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) continue;
    const edge = x * width * scale;
    const sx = x0 + Math.max(3, Math.min(width * scale - 3, edge + direction * 6));
    const sy = y0 + y * height * scale;
    const lane = direction < 0 ? Math.max(5, x0 - 10) : Math.min(origin.width - 5, x0 + width * scale + 10);
    const color = label.style.getPropertyValue('--ink');
    paths.push(`<g stroke="${color}" fill="${color}">
      <path d="M${sx} ${sy} H${lane} V${bend} H${ex} V${ey - sign * 5}" stroke-width="2" fill="none" stroke-dasharray="2 5" stroke-linecap="round"/>
      <circle cx="${sx}" cy="${sy}" r="4" stroke="white" stroke-width="1.5"/>
      <path d="M${ex} ${ey} l-4 ${-sign * 6} h8 Z"/></g>`);
  }
  svg.innerHTML = paths.join('');
}
new ResizeObserver(drawCardArrows).observe($('#cardDiagram'));

let labelArrowTimer;
function renderCardLabels(card, focusKey) {
  const located = card.fields.filter(([key]) => card.positions[key]);
  const visible = located.slice(0, 4);
  const focus = located.find(([key]) => key === focusKey);
  if (focus && !visible.includes(focus)) visible[3] = focus;
  const middle = (field, axis) => {
    const box = card.positions[field[0]];
    return (box[axis] + box[axis + 2]) / 2;
  };
  visible.sort((a, b) => middle(a, 0) - middle(b, 0));
  const split = visible.length === 1 && middle(visible[0], 0) > 500 ? 0 : Math.ceil(visible.length / 2);
  let i = 0;
  for (const [selector, group] of [['#ocrAbove', visible.slice(0, split)], ['#ocrBelow', visible.slice(split)]]) {
    group.sort((a, b) => middle(a, 1) - middle(b, 1));
    $(selector).innerHTML = group.map(([key, label, value]) => `
      <div class="ocr-label" data-ocr="${key}" style="--ink:${arrowColors[i]}">
        <b>${++i}</b><span>${esc(label)}<strong dir="auto">${esc(value)}</strong></span>
      </div>`).join('');
  }
  $('#ocrStatus').textContent = card.status || (located.length
    ? `OCR · ${located.length} fields located on this side${located.length > 4 ? ' · Select a marked field below to trace it' : ''}`
    : 'No matching field positions found on this side. Saved OCR details are below.');
  $('#mulkiyaDetails').innerHTML = `<strong>Mulkiya details · OCR</strong><dl>${card.fields.map(([key, label, value]) => {
    const trigger = card.positions[key] ? `<button type="button" data-trace="${key}">${esc(label)} ↗</button>` : esc(label);
    return `<div><dt>${trigger}</dt><dd dir="auto">${esc(value)}</dd></div>`;
  }).join('')}</dl>`;
  requestAnimationFrame(drawCardArrows);
  clearTimeout(labelArrowTimer);
  labelArrowTimer = window.setTimeout(drawCardArrows, 620);
}
$('#mulkiyaDetails').addEventListener('click', event => {
  const trigger = event.target.closest('[data-trace]');
  if (!trigger || !activeCard) return;
  setReading(false);
  setMulkiyaFilter(true);
  renderCardLabels(activeCard, trigger.dataset.trace);
  $('.mulkiya-viewer-body').scrollTop = 0;
});

function showMulkiya(record, url) {
  const customer = record.customer || record;
  const plate = customer.plate || {};
  const owner = record.owner || {};
  const vehicle = record.vehicle || {};
  const registration = record.registration || {};
  const photos = record.mulkiyaPhotos.filter(photo => photo.available && photo.url);
  const fields = [
    ['plateNumber', 'Plate no.', plate.number], ['chassisNo', 'Chassis no.', vehicle.chassisNo || vehicle.vin],
    ['owner', 'Owner', owner.nameEn || owner.nameAr || owner.name],
    ['engineNo', 'Engine no.', vehicle.engineNo], ['expiryDate', 'Expiry date', registration.expiryDate],
    ['trafficFileNo', 'Traffic file no.', owner.trafficFileNo], ['model', 'Model', vehicle.model],
    ['year', 'Model year', vehicle.year], ['issueDate', 'Issue date', registration.issueDate],
    ['registrationNo', 'Registration no.', registration.registrationNo], ['plateCode', 'Plate code', plate.code],
    ['make', 'Make', vehicle.make], ['color', 'Colour', vehicle.color], ['city', 'Emirate', customer.city],
    ['category', 'Plate category', plate.category], ['bodyType', 'Vehicle type', vehicle.bodyType],
  ].filter(([, , value]) => value && value !== '—');
  const sides = $('#mulkiyaSides');
  sides.replaceChildren();
  const image = $('#mulkiyaViewerImage');
  const stage = $('#mulkiyaViewerStage');
  async function choose(photo) {
    endCrop();
    setReading(false);
    const initial = photo.scan || null;
    const card = {
      fields, photo, scan: initial, positions: initial?.positions || {},
      corners: initial?.corners || photo.corners,
      status: initial ? '' : 'Preparing the saved card scan…',
    };
    activeCard = card;
    renderCardLabels(card);
    $('#ocrLines').replaceChildren();
    $('.mulkiya-viewer-body').scrollTop = 0;
    const title = photo.side === 'back' ? 'Mulkiya back' : 'Mulkiya front';
    $('#mulkiyaViewerTitle').textContent = title;
    stage.classList.remove('needs-crop','checking-crop');
    image.dataset.side = photo.side;
    image.alt = title;
    // Show the saved crop immediately when it exists; only fall back to the
    // original while an unsaved side is still being prepared.
    const enhanced = !stage.classList.contains('show-original');
    const immediate = enhanced ? initial?.url || photo.url : photo.url;
    if (immediate && image.getAttribute('src') !== immediate) image.src = immediate;
    [...sides.children].forEach((button, i) => button.setAttribute('aria-pressed', String(photos[i] === photo)));
    const scan = initial || await prepareScan(photo);
    if (activeCard !== card) return;
    card.scan = scan;
    card.positions = scan.positions || {};
    card.corners = scan.corners || photo.corners;
    card.status = '';
    const showEnhanced = !stage.classList.contains('show-original');
    stage.classList.toggle('needs-crop', !scan.url);
    const next = showEnhanced ? scan.url || photo.url : photo.url;
    if (next && image.getAttribute('src') !== next) image.src = next;
    renderCardLabels(card);
  }
  for (const photo of photos) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = photo.side === 'back' ? 'Back' : 'Front';
    button.onclick = () => choose(photo);
    sides.append(button);
  }
  choose(photos.find(photo => photo.url === url));
  setMulkiyaFilter(true);
  openMulkiyaViewer();
  $('.mulkiya-viewer-body').scrollTop = 0;
}

function setReading(reading) {
  const stage = $('#mulkiyaViewerStage');
  stage.classList.toggle('reading', reading);
  stage.scrollLeft = stage.scrollTop = 0;
  $('#scanZoom').textContent = reading ? 'Fit card' : 'Zoom in';
  $('#scanZoom').setAttribute('aria-pressed', String(reading));
  requestAnimationFrame(drawCardArrows);
}
$('#scanZoom').addEventListener('click', () => setReading(!$('#mulkiyaViewerStage').classList.contains('reading')));

function setMulkiyaFilter(enhanced) {
  const stage = $('#mulkiyaViewerStage');
  const toggle = $('#mulkiyaFilterToggle');
  const note = $('#mulkiyaViewerNote');
  if (!stage || !toggle) return;
  stage.classList.toggle('show-original', !enhanced);
  const image = $('#mulkiyaViewerImage');
  if (activeCard) {
    const next = enhanced ? activeCard.scan?.url || activeCard.photo.url : activeCard.photo.url;
    if (next && image.getAttribute('src') !== next) image.src = next;
  }
  requestAnimationFrame(drawCardArrows);
  toggle.setAttribute('aria-pressed', String(enhanced));
  toggle.textContent = enhanced ? 'Enhanced' : 'Original';
  if (note) {
    note.textContent = enhanced
      ? 'Select Enhanced to view the original without arrows'
      : 'Showing the original scan exactly as captured';
  }
}

$('#closeMulkiyaViewer')?.addEventListener('click', closeMulkiyaViewer);
$('#mulkiyaViewerDialog').addEventListener('cancel', (event) => {
  event.preventDefault();
  closeMulkiyaViewer();
});
$('#mulkiyaViewerDialog').addEventListener('animationend', (event) => {
  if (event.target === event.currentTarget) requestAnimationFrame(drawCardArrows);
});
$('#mulkiyaViewerDialog').addEventListener('close', () => {
  $('#mulkiyaViewerDialog').classList.remove('closing');
  endCrop();
  activeCard = null;
  for (const id of ['ocrAbove', 'ocrBelow', 'ocrLines', 'ocrStatus']) $(`#${id}`).replaceChildren();
  $('#mulkiyaViewerImage').removeAttribute('src');
  $('#mulkiyaViewerStage').classList.remove('needs-crop','checking-crop');
  $('#mulkiyaViewerStage canvas')?.remove();
  $('#mulkiyaDetails').replaceChildren();
  $('#mulkiyaSides').replaceChildren();
});
$('#mulkiyaFilterToggle')?.addEventListener('click', () => {
  const toggle = $('#mulkiyaFilterToggle');
  setMulkiyaFilter(toggle?.getAttribute('aria-pressed') !== 'true');
});
$('#mulkiyaViewerDialog')?.addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeMulkiyaViewer();
});
document.addEventListener('click', (event) => {
  const vinButton = event.target.closest('[data-check-vin]');
  if (vinButton) checkVehicleVariant(vinButton.dataset.checkVin);
  const filterButton = event.target.closest('[data-queue-filter]');
  if (filterButton) setQueueFilter(filterButton.dataset.queueFilter);
  const recordButton = event.target.closest('[data-record-id]');
  if (recordButton) selectRecord(recordButton.dataset.recordId);
  const vehiclePhoto = event.target.closest('[data-photo-url]');
  if (vehiclePhoto) {
    openPhotoViewer(vehiclePhoto.dataset.photoTitle, vehiclePhoto.dataset.photoUrl);
  }
  const mulkiyaButton = event.target.closest('[data-mulkiya-url]');
  if (mulkiyaButton) {
    const record = selectedRecord();
    const url = mulkiyaButton.dataset.mulkiyaUrl;
    if (record?.mulkiyaPhotos?.some(photo => photo.available && photo.url === url)) showMulkiya(record, url);
  }
});
async function signOut() {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
  location.replace('/login');
}
$('#logoutButton').addEventListener('click', signOut);
$('#mobileLogoutButton').addEventListener('click', signOut);

function setNavigationOpen(open) {
  $('.top-nav').classList.toggle('navigation-open', open);
  $('#menuButton').setAttribute('aria-expanded', String(open));
  $('#menuButton').setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  $('#menuButton span').textContent = open ? '×' : '☰';
}

$('#menuButton').addEventListener('click', () => {
  setNavigationOpen($('#menuButton').getAttribute('aria-expanded') !== 'true');
});
$('#primaryNavigation').addEventListener('click', (event) => {
  if (event.target.closest('a, button')) setNavigationOpen(false);
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.top-nav')) setNavigationOpen(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('#menuButton').getAttribute('aria-expanded') === 'true') {
    setNavigationOpen(false);
    $('#menuButton').focus();
  }
});
$('.top-nav').addEventListener('focusout', (event) => {
  if (!event.currentTarget.contains(event.relatedTarget)) setNavigationOpen(false);
});
window.matchMedia('(max-width: 1100px)').addEventListener('change', () => setNavigationOpen(false));

$('#receptionDate').textContent = `RECEPTION / ${new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dubai',
}).format(new Date()).toUpperCase()}`;

(async () => {
  if (await ensureSession()) {
    await loadRecords();
    setInterval(loadRecords, 5000);
  }
})();
