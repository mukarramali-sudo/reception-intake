const params = new URLSearchParams(location.search);
const id = params.get('id');
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '—')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');

function plateLogo(plate = {}) {
  return `<div class="plate-logo" aria-label="Plate ${esc(plate.code)} ${esc(plate.number)}">
    <div class="plate-side">UAE</div>
    <div class="plate-content">
      <span class="plate-code">${esc(plate.code || 'CODE')}</span>
      <span class="plate-number">${esc(plate.number || '—')}</span>
    </div>
  </div>`;
}

function render(data) {
  $('#customerLoading').classList.add('hidden');
  $('#customerError').classList.add('hidden');
  $('#customerStatus').classList.remove('hidden');
  const stageLabel = data.stageLabel || data.stages[data.stageIndex]?.label || 'Processing';
  $('#customerStageLabel').textContent = stageLabel;
  $('#customerCard').innerHTML = `
    <div class="customer-card">
      <div class="customer-card-top">
        ${plateLogo(data.plate)}
        <div>
          <h2>${esc(data.vehicle.label)}</h2>
          <p>Vehicle received at the reception desk</p>
        </div>
      </div>
      <span class="customer-city">● ${esc(data.city)}</span>
    </div>
  `;
  const progress = Math.round(((data.stageIndex + 1) / Math.max(1, data.stages.length)) * 100);
  $('#customerProgressFill').style.width = `${progress}%`;
  $('#customerProgressLabel').textContent = data.needsMulkiya
    ? 'Waiting for Mulkiya scan'
    : data.stage === 'job'
    ? 'Job created automatically'
    : data.stages[data.stageIndex]?.label || 'Processing';
  $('#customerTimeline').innerHTML = `
    <div class="timeline">
      ${data.stages.map((stage) => `
        <div class="timeline-row ${stage.state}">
          <span class="timeline-dot"></span>
          <span class="timeline-label">${esc(stage.label)}</span>
          <span class="timeline-state">${stage.state === 'complete' ? 'Done' : stage.state === 'current' ? 'In progress' : 'Next'}</span>
        </div>
      `).join('')}
    </div>
  `;
}

async function load() {
  if (!id) {
    $('#customerLoading').classList.add('hidden');
    $('#customerError').textContent = 'This customer display link is missing an intake ID.';
    $('#customerError').classList.remove('hidden');
    return;
  }
  try {
    const response = await fetch(`/api/intakes/${encodeURIComponent(id)}/customer`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Unable to load this vehicle.');
    render(data);
  } catch (error) {
    $('#customerLoading').classList.add('hidden');
    $('#customerError').textContent = error.message;
    $('#customerError').classList.remove('hidden');
  }
}

load();
setInterval(load, 10000);
