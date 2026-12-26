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
  cameraLastSteadyAt: 0,
  cameraLostAt: 0,
  cameraRejectUntil: 0,
  cameraBusy: false,
  verificationBusy: false,
  previousFrame: null,
  previousProbe: null,
  frontProbe: null,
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
  $('#previewMeta').textContent = busy ? 'AI is reading both sides…' : label;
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

function cardProbe(video) {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 100;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  // Analyse the same 1.48:1 centre crop shown by the camera guide. Analysing
  // the complete 16:9 stream made the old detector search in the wrong place.
  const width = video.videoWidth;
  const height = video.videoHeight;
  const ratio = 1.48;
  let cropWidth = Math.min(width, height * ratio);
  let cropHeight = cropWidth / ratio;
  if (cropHeight > height) {
    cropHeight = height;
    cropWidth = cropHeight * ratio;
  }
  context.drawImage(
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
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  return Uint8Array.from({ length: 16000 }, (_, index) => {
    const pixel = index * 4;
    return (pixels[pixel] + pixels[pixel + 1] * 2 + pixels[pixel + 2]) / 4;
  });
}

function cardCorners(probe) {
  function edge(vertical, reverse) {
    const n = vertical ? 160 : 100;
    const m = vertical ? 100 : 160;
    const pixel = (x, y) => vertical ? probe[y * 160 + x] : probe[x * 160 + y];
    const points = [];
    for (let y = Math.round(.13 * m); y < .87 * m; y += 3) {
      for (let index = 2; index < n * .29; index += 1) {
        const x = reverse ? n - 1 - index : index;
        const delta = (pixel(x + 1, y) + pixel(x + 2, y) - pixel(x - 1, y) - pixel(x - 2, y)) / 2;
        if (Math.abs(delta) >= 7) {
          points.push([y, x, Math.sign(delta)]);
          break;
        }
      }
    }
    let best = null;
    let count = 0;
    for (const [a, b, sign] of points) for (const [c, d] of points) {
      if (c - a < m * .38) continue;
      const slope = (d - b) / (c - a);
      const offset = b - slope * a;
      if (Math.abs(slope) > .42) continue;
      let hits = 0;
      for (const [y, x, currentSign] of points) {
        if (Math.abs(x - y * slope - offset) < 3.5) hits += 1;
      }
      if (hits > count || (hits === count && best && Math.abs(slope) < Math.abs(best.slope))) {
        count = hits;
        best = { slope, offset };
      }
    }
    return count >= m * .10 ? best : null;
  }

  const left = edge(true, false);
  const right = edge(true, true);
  const top = edge(false, false);
  const bottom = edge(false, true);
  if (!left || !right || !top || !bottom) return null;
  const cross = (vertical, horizontal) => {
    const x = (vertical.offset + vertical.slope * horizontal.offset)
      / (1 - vertical.slope * horizontal.slope);
    return [x, horizontal.offset + horizontal.slope * x];
  };
  const corners = [cross(left, top), cross(right, top), cross(right, bottom), cross(left, bottom)];
  if (corners.some(([x, y]) => x < 1 || x > 158 || y < 1 || y > 98)) return null;
  const lengths = corners.map(([x, y], index) => {
    const [nextX, nextY] = corners[(index + 1) % corners.length];
    return Math.hypot((x - nextX) * 1.48 / 160, (y - nextY) / 100);
  });
  const [topLength, rightLength, bottomLength, leftLength] = lengths;
  const ratio = (topLength + bottomLength) / (leftLength + rightLength);
  if (
    Math.min(topLength, bottomLength) < .70
    || Math.min(leftLength, rightLength) < .35
    || ratio < 1.18
    || ratio > 2.08
  ) return null;
  for (let index = 0; index < 4; index += 1) {
    const [x, y] = corners[index];
    const [nextX, nextY] = corners[(index + 1) % corners.length];
    for (const end of [0, 1]) {
      let support = 0;
      for (const distance of [.07, .10, .13, .16]) {
        const factor = end ? 1 - distance : distance;
        const sampleX = Math.round(x + (nextX - x) * factor);
        const sampleY = Math.round(y + (nextY - y) * factor);
        const step = index % 2 ? 1 : 160;
        const position = sampleY * 160 + sampleX;
        if (
          sampleX >= 3 && sampleX <= 156 && sampleY >= 3 && sampleY <= 96
          && Math.abs(probe[position - step * 3] - probe[position + step * 3]) >= 5
        ) support += 1;
      }
      if (support < 2) return null;
    }
  }
  return corners;
}

function frameMetric(video) {
  const probe = cardProbe(video);
  const corners = cardCorners(probe);
  const previous = state.previousProbe;
  const frontDifference = state.frontProbe
    ? probe.reduce((sum, value, index) => sum + Math.abs(value - state.frontProbe[index]), 0) / probe.length
    : 255;
  let motion = 0;
  if (previous) {
    for (let index = 0; index < probe.length; index += 4) {
      motion += Math.abs(probe[index] - previous[index]);
    }
    motion /= probe.length / 4;
  }
  state.previousProbe = probe;
  const sideChanged = state.cameraSide !== 'back' || frontDifference > 13;
  return {
    ready: Boolean(corners) && sideChanged,
    framed: Boolean(corners),
    sideChanged,
    score: corners ? Math.min(100, Math.round(78 + Math.max(0, 18 - motion) * 1.2)) : 0,
    motion,
    frontDifference,
    probe,
  };
}

function captureVideoFrame() {
  const video = $('#cameraVideo');
  const width = video.videoWidth;
  const height = video.videoHeight;
  const ratio = 1.48;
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
  if (state.cameraBusy || state.verificationBusy) return;
  const video = $('#cameraVideo');
  if (!video?.videoWidth) return;
  const side = state.cameraSide;
  const metric = frameMetric(video);
  if (!metric.framed) {
    $('#cameraHint').textContent = 'No Mulkiya detected. Show the UAE vehicle registration card.';
    return;
  }
  if (!metric.sideChanged) {
    state.cameraStableAt = 0;
    state.cameraLastSteadyAt = 0;
    $('#cameraHint').textContent = 'Card is still showing the front. Flip it to the back.';
    return;
  }
  if (!force && metric.motion > 55) {
    $('#cameraHint').textContent = 'Mulkiya framed. Keep it inside the guide for a moment.';
    return;
  }
  if (performance.now() < state.cameraRejectUntil) return;

  const imageDataUrl = captureVideoFrame();
  state.cameraBusy = true;
  state.verificationBusy = true;
  $('#captureSideButton').classList.add('hidden');
  $('#cameraHint').textContent = `Checking Mulkiya ${side}…`;
  try {
    const form = new FormData();
    form.append('image', dataUrlToFile(imageDataUrl, `mulkia-${side}.jpg`));
    form.append('side', side);
    const result = await request('/api/verify-mulkia', { method: 'POST', body: form });
    if (!state.cameraStream) return;
    if (!result.verification?.isMulkia) {
      state.cameraStableAt = 0;
      state.cameraLastSteadyAt = 0;
      state.cameraRejectUntil = performance.now() + 1400;
      $('#cameraHint').textContent = `Not a Mulkiya. Show the ${side} of the UAE vehicle registration card.`;
      setMessage(`Please scan the Mulkiya ${side}, not another card or photo.`, 'error');
      return;
    }

    setSideImage(side, imageDataUrl, `mulkia-${side}.jpg`);
    state.cameraStableAt = 0;
    state.cameraLastSteadyAt = 0;
    state.previousFrame = null;
    state.previousProbe = null;
    if (side === 'front') {
      state.frontProbe = metric.probe.slice();
      state.cameraSide = 'back';
      updateCameraSteps();
      $('#cameraHint').textContent = 'Mulkiya front captured. Flip the card to its back side.';
      setMessage('Mulkiya front captured. Turn the card over for the back.', 'success');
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
      $('#cameraHint').textContent = 'Could not verify the card. Keep the Mulkiya in the guide and try again.';
      setMessage(error.message, 'error');
    }
  } finally {
    state.cameraBusy = false;
    state.verificationBusy = false;
  }
}

function watchCamera() {
  if (!state.cameraStream) return;
  const metric = frameMetric($('#cameraVideo'));
  const now = performance.now();
  if (metric.framed && metric.sideChanged) {
    state.cameraLostAt = 0;
    $('#captureSideButton').classList.toggle('hidden', state.verificationBusy);
    if (!state.cameraStableAt) state.cameraStableAt = now;
    if (metric.motion < 55) state.cameraLastSteadyAt = now;
    const progress = Math.min(100, ((now - state.cameraStableAt) / 700) * 100);
    const quiet = state.cameraLastSteadyAt && now - state.cameraLastSteadyAt < 350;
    $('#cameraQuality').style.width = `${Math.max(metric.score, progress)}%`;
    $('#cameraHint').textContent = state.verificationBusy
      ? `Checking Mulkiya ${state.cameraSide}…`
      : progress >= 100 && quiet
        ? 'Mulkiya detected. Capturing…'
        : 'Mulkiya-shaped card detected. Keep it inside the guide.';
    if (
      !state.verificationBusy
      && now >= state.cameraRejectUntil
      && now - state.cameraStableAt >= 700
      && quiet
    ) captureCurrentSide();
  } else if (metric.framed && state.cameraSide === 'back' && !metric.sideChanged) {
    state.cameraLostAt = 0;
    state.cameraStableAt = 0;
    state.cameraLastSteadyAt = 0;
    $('#captureSideButton').classList.add('hidden');
    $('#cameraQuality').style.width = '25%';
    $('#cameraHint').textContent = 'Front detected. Flip the Mulkiya to its back side.';
  } else {
    $('#captureSideButton').classList.add('hidden');
    if (!state.cameraLostAt) state.cameraLostAt = now;
    if (now - state.cameraLostAt > 550) {
      state.cameraStableAt = 0;
      state.cameraLastSteadyAt = 0;
    }
    $('#cameraQuality').style.width = '0%';
    $('#cameraHint').textContent = 'No Mulkiya detected. Show the UAE vehicle registration card.';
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
    state.frontProbe = null;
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
    state.previousFrame = null;
    state.previousProbe = null;
    state.cameraStableAt = 0;
    state.cameraLastSteadyAt = 0;
    state.cameraLostAt = 0;
    state.cameraRejectUntil = 0;
    state.cameraBusy = false;
    state.verificationBusy = false;
    $('#cameraHint').textContent = 'Show the UAE Mulkiya front inside the guide.';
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
  state.cameraLastSteadyAt = 0;
  state.cameraLostAt = 0;
  state.cameraRejectUntil = 0;
  state.cameraBusy = false;
  state.verificationBusy = false;
  state.previousFrame = null;
  state.previousProbe = null;
  state.frontProbe = null;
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
