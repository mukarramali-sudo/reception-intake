const DRIVER_STEPS = [
  { key: 'front', label: 'Front', hint: 'Center the front bumper and license plate' },
  { key: 'back', label: 'Back', hint: 'Capture the rear bumper and tail lights' },
  { key: 'left', label: 'Left', hint: 'Capture the complete left side' },
  { key: 'right', label: 'Right', hint: 'Capture the complete right side' },
  { key: 'odometer', label: 'Odometer', hint: 'Capture the dashboard odometer and fuel gauge' },
];

const driverState = {
  records: [],
  active: null,
  step: 0,
  files: {},
  urls: {},
  stream: null,
  submitting: false,
};

const driver$ = (selector) => document.querySelector(selector);

function driverEsc(value) {
  return String(value ?? '—')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

function driverMessage(text, type = '') {
  const node = driver$('#driverMessage');
  node.textContent = text;
  node.className = `driver-message ${type}`.trim();
}

function setDriverStage(label) {
  const node = driver$('#driverStageLabel');
  if (node) node.textContent = `Current stage: ${label}`;
}

async function driverRequest(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) {
    location.replace('/driver/login');
    throw new Error('Driver login required.');
  }
  if (!response.ok) {
    const error = new Error(body.error || 'Driver request failed.');
    error.body = body;
    throw error;
  }
  return body;
}

async function loadDriverQueue() {
  try {
    const body = await driverRequest('/api/driver/intakes');
    driverState.records = body.intakes || [];
    setDriverStage(driverState.records.length ? 'With driver for photos' : 'No vehicle assigned');
    const queue = driver$('#driverQueue');
    if (!driverState.records.length) {
      queue.innerHTML = '<div class="driver-empty">No vehicles are waiting for driver photos.</div>';
      return;
    }
    queue.innerHTML = driverState.records.map((record) => {
      const plate = record.plate || {};
      const vehicle = record.vehicle || {};
      return `<article class="driver-card">
        <div>
          <h2>${driverEsc(plate.code || '')} · ${driverEsc(plate.number || 'Plate pending')}</h2>
          <p>${driverEsc([vehicle.make, vehicle.model, vehicle.year].filter(Boolean).join(' ') || 'Vehicle details pending')}</p>
          <p>Assigned automatically · ${driverEsc(record.id)}</p>
        </div>
        <button type="button" data-driver-id="${driverEsc(record.id)}">Start photos</button>
      </article>`;
    }).join('');
    queue.querySelectorAll('[data-driver-id]').forEach((button) => {
      button.addEventListener('click', () => openDriverInspection(button.dataset.driverId));
    });
  } catch (error) {
    driverMessage(error.message, 'error');
  }
}

function stopDriverCamera() {
  driverState.stream?.getTracks().forEach((track) => track.stop());
  driverState.stream = null;
  const video = driver$('#driverVideo');
  if (video) video.srcObject = null;
}

function clearDriverPhotos() {
  Object.values(driverState.urls).forEach((url) => URL.revokeObjectURL(url));
  driverState.files = {};
  driverState.urls = {};
  driverState.step = 0;
}

async function openDriverInspection(id) {
  const record = driverState.records.find((item) => item.id === id);
  if (!record) return;
  stopDriverCamera();
  clearDriverPhotos();
  driverState.submitting = false;
  driverState.active = record;
  driver$('#driverCameraTitle').textContent = `${record.plate?.code || ''} · ${record.plate?.number || 'Vehicle'} `;
  driver$('#driverCameraSubtitle').textContent = 'Capture the front plate';
  driver$('#driverCamera').classList.remove('hidden');
  renderDriverSteps();
  try {
    driverState.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    const video = driver$('#driverVideo');
    video.srcObject = driverState.stream;
    await video.play();
  } catch {
    driverMessage('Camera permission was blocked. Use the File button for each photo.', 'error');
  }
}

function closeDriverInspection() {
  stopDriverCamera();
  clearDriverPhotos();
  driverState.submitting = false;
  driverState.active = null;
  driver$('#driverCamera').classList.add('hidden');
}

function renderDriverSteps() {
  const current = DRIVER_STEPS[driverState.step];
  driver$('#driverGuideLabel').textContent = current ? current.label.toUpperCase() : 'COMPLETE';
  driver$('#driverCameraSubtitle').textContent = current?.hint || 'Sending all photos to AI…';
  driver$('#driverProgress').innerHTML = `<strong>${Object.keys(driverState.files).length} / 5</strong> photos captured`;
  driver$('#driverSteps').innerHTML = DRIVER_STEPS.map((item, index) => {
    const state = driverState.files[item.key] ? 'done' : index === driverState.step ? 'current' : '';
    return `<span class="driver-step ${state}">${driverEsc(item.label)}${driverState.files[item.key] ? ' ✓' : ''}</span>`;
  }).join('');
  driver$('#driverShutter').disabled = driverState.submitting || !current;
  driver$('#driverFile').disabled = driverState.submitting || !current;
  driver$('#driverRetake').disabled = driverState.submitting || !Object.keys(driverState.files).length;
}

function storeDriverPhoto(blob) {
  const current = DRIVER_STEPS[driverState.step];
  if (!current || driverState.submitting) return;
  if (driverState.urls[current.key]) URL.revokeObjectURL(driverState.urls[current.key]);
  driverState.files[current.key] = blob;
  driverState.urls[current.key] = URL.createObjectURL(blob);
  if (driverState.step < DRIVER_STEPS.length - 1) driverState.step += 1;
  renderDriverSteps();
  if (Object.keys(driverState.files).length === DRIVER_STEPS.length) {
    window.setTimeout(submitDriverInspection, 250);
  }
}

function captureDriverPhoto() {
  const video = driver$('#driverVideo');
  if (!video?.videoWidth || driverState.submitting) {
    driverMessage('Wait for the camera image, or use the File button.', 'error');
    return;
  }
  const scale = Math.min(1, 1600 / video.videoWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((blob) => storeDriverPhoto(blob), 'image/jpeg', .9);
}

function handleDriverFile(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) storeDriverPhoto(file);
}

function retakeDriverPhotos() {
  if (driverState.submitting) return;
  clearDriverPhotos();
  driverMessage('Photos cleared. Start again with the front plate.', '');
  renderDriverSteps();
}

async function submitDriverInspection() {
  if (driverState.submitting || !driverState.active) return;
  if (Object.keys(driverState.files).length !== DRIVER_STEPS.length) return;
  driverState.submitting = true;
  renderDriverSteps();
  driverMessage('AI is matching the plate and reading the odometer…');
  try {
    const form = new FormData();
    DRIVER_STEPS.forEach((step) => form.append(step.key, driverState.files[step.key], `${step.key}.jpg`));
    const body = await driverRequest(`/api/driver/intakes/${encodeURIComponent(driverState.active.id)}/inspection`, {
      method: 'POST',
      body: form,
    });
    closeDriverInspection();
    setDriverStage('Job created');
    driverMessage(`Job ${body.jobNumber} created automatically. Plate matched and odometer recorded.`, 'success');
    await loadDriverQueue();
  } catch (error) {
    driverState.submitting = false;
    renderDriverSteps();
    driverMessage(error.message + ' Retake the required photos and try again.', 'error');
  }
}

driver$('#driverShutter').addEventListener('click', captureDriverPhoto);
driver$('#driverFile').addEventListener('change', handleDriverFile);
driver$('#driverRetake').addEventListener('click', retakeDriverPhotos);
driver$('#driverClose').addEventListener('click', closeDriverInspection);
driver$('#driverLogout').addEventListener('click', async (event) => {
  event.preventDefault();
  await fetch('/api/driver/logout', { method: 'POST' });
  location.replace('/driver/login');
});

loadDriverQueue();
window.setInterval(loadDriverQueue, 6000);
