const state = {
  records: [],
  selectedFile: null,
  details: null,
  intake: null,
  busy: false,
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

function setBusy(busy, label = 'Read with AI') {
  state.busy = busy;
  $('#scanButton').disabled = busy;
  $('#scanButton').textContent = busy ? 'Reading…' : label;
}

function pickFile(file) {
  if (!file) return;
  state.selectedFile = file;
  $('#previewImage').src = URL.createObjectURL(file);
  $('#previewName').textContent = file.name;
  $('#previewMeta').textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB · Ready for AI reading`;
  $('#previewBox').classList.remove('hidden');
  setMessage('');
}

async function scanMulkia() {
  if (!state.selectedFile || state.busy) return;
  setBusy(true);
  setMessage('Sending the card to the vision reader…');
  try {
    const form = new FormData();
    form.append('image', state.selectedFile);
    const result = await request('/api/scan-mulkia', { method: 'POST', body: form });
    state.details = result.details;
    state.intake = null;
    renderDetails();
    renderProcess(null);
    setMessage('Mulkiya read. Review the reception-only fields before saving.', 'success');
  } catch (error) {
    setMessage(error.message, 'error');
  } finally {
    setBusy(false);
  }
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
  state.selectedFile = null;
  state.details = null;
  state.intake = null;
  $('#cardInput').value = '';
  $('#previewBox').classList.add('hidden');
  $('#detailsPanel').classList.add('hidden');
  renderProcess(null);
  setMessage('');
  document.querySelector('#new-intake').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('#cardInput').addEventListener('change', (event) => pickFile(event.target.files[0]));
$('#chooseImage').addEventListener('click', () => $('#cardInput').click());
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
