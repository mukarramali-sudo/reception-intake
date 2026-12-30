const params = new URLSearchParams(location.search);
const id = params.get('id');
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '—')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');

function plateLogo(plate = {}, city = '') {
  return window.SaroPlates.plateLogo(plate, city);
}

function render(data) {
  $('#customerLoading').classList.add('hidden');
  $('#customerError').classList.add('hidden');
  $('#customerStatus').classList.remove('hidden');
  const stageLabel = data.stage === 'job'
    ? 'Complete'
    : data.stageLabel || data.stages[data.stageIndex]?.label || 'Processing';
  $('#customerStageLabel').textContent = stageLabel;
  $('#customerCard').innerHTML = `
    <div class="customer-card">
      <div class="customer-card-top">
        ${plateLogo(data.plate, data.city)}
        <div>
          <h2>${esc(data.vehicle.label)}</h2>
          <p>${data.vehicle.variant ? `Variant: ${esc(data.vehicle.variant)}` : 'Vehicle received at the reception desk'}</p>
        </div>
      </div>
      <span class="customer-city">● ${esc(data.city)}</span>
    </div>
  `;
  const progress = data.progressPercent ?? Math.round(
    data.stages.filter((stage) => stage.state === 'complete').length / Math.max(1, data.stages.length) * 100,
  );
  $('#customerProgressFill').style.width = `${progress}%`;
  $('#customerProgressLabel').textContent = data.needsMulkiya
    ? 'Waiting for card scan'
    : data.stage === 'job'
    ? 'Complete · job created automatically'
    : data.stageLabel || data.stages[data.stageIndex]?.label || 'Processing';
  $('#customerTimeline').innerHTML = `
    <div class="timeline">
      ${data.stages.map((stage) => `
        <div class="timeline-row ${stage.state}">
          <span class="timeline-dot"></span>
          <span class="timeline-label">${esc(stage.label)}</span>
          <span class="timeline-state">${stage.state === 'complete' ? 'Done' : stage.state === 'current' ? (stage.key === 'driver' ? 'Awaiting verification' : 'In progress') : 'Pending'}</span>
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
