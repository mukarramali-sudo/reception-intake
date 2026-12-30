const PHOTO_SLOTS = ['front', 'back', 'left', 'right', 'odometer'];
const STAGES = [
  { key: 'mulkiya', label: 'Card scanned', shortLabel: 'Card' },
  { key: 'crm', label: 'Saved to database', shortLabel: 'Saved' },
  { key: 'driver', label: 'Vehicle photos', shortLabel: 'Photos' },
  { key: 'job', label: 'Job request', shortLabel: 'Job' },
];

function normalizePlateValue(value) {
  return String(value || '').toUpperCase()
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeEmirate(value) {
  const normalized = String(value || '').toLowerCase()
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/[\s_-]/g, '');
  const aliases = {
    abudhabi: 'AD', auh: 'AD', ad: 'AD', ابوظبي: 'AD',
    dubai: 'DXB', dxb: 'DXB', دبي: 'DXB',
    sharjah: 'SHJ', shj: 'SHJ', الشارقه: 'SHJ', شارقه: 'SHJ',
    ajman: 'AJM', ajm: 'AJM', عجمان: 'AJM',
    ummalquwain: 'UAQ', uaq: 'UAQ', امالقيوين: 'UAQ',
    fujairah: 'FUJ', fuj: 'FUJ', الفجيره: 'FUJ',
    rasalkhaimah: 'RAK', rak: 'RAK', راسالخيمه: 'RAK',
  };
  return aliases[normalized] || '';
}

function inspectionMatchesDetails(inspection, details, requireEmirate = false) {
  const plate = details?.plate || {};
  const number = normalizePlateValue(plate.number);
  const code = normalizePlateValue(plate.code);
  const observedNumber = normalizePlateValue(inspection?.carPlateNumber);
  const observedCode = normalizePlateValue(inspection?.carPlateCode);
  const observedPlate = normalizePlateValue(inspection?.carPlate);
  if (!number) return false;
  if (requireEmirate && (!code || !observedNumber || observedCode !== code)) return false;
  // Match the complete identity, never a number/code substring.
  const exactParts = observedNumber
    ? observedNumber === number && (!code || observedCode === code)
    : Boolean(observedPlate && observedPlate === `${code}${number}`);
  if (!exactParts) return false;
  const emirate = normalizeEmirate(plate.emirate);
  const observedEmirate = normalizeEmirate(inspection?.carPlateEmirate);
  if (requireEmirate && (!emirate || !observedEmirate)) return false;
  return !emirate || !observedEmirate || emirate === observedEmirate;
}

function photoEvidence(record) {
  // Older versions could link an unrelated pending driver record to a card.
  // Keep its source files, but never present them as this vehicle's photos.
  const unrelatedLink = record.source === 'driver-inspection-linked'
    && !inspectionMatchesDetails(record.inspection, record.details);
  const slots = unrelatedLink ? [] : PHOTO_SLOTS.filter((slot) => (
    typeof record.files?.[slot]?.data === 'string' && record.files[slot].data.length > 0
  ));
  const odometer = record.inspection?.odometerKm;
  const odometerReady = odometer !== null && odometer !== undefined && odometer !== ''
    && Number.isFinite(Number(odometer)) && Number(odometer) >= 0;
  const verified = record.needsMulkiya !== true && slots.length === PHOTO_SLOTS.length
    && record.inspection?.plateMatch === true && odometerReady
    && inspectionMatchesDetails(record.inspection, record.details);
  return { slots, count: slots.length, unrelatedLink, verified };
}

function workflowFor(record) {
  const photos = photoEvidence(record);
  const scanned = record.needsMulkiya !== true && Boolean(record.details?.plate);
  const saved = Boolean(record.crmSavedAt || record.localSavedAt);
  const jobComplete = photos.verified && record.stage === 'job'
    && Boolean(record.jobNumber && record.jobCreatedAt);
  const states = [
    scanned ? 'complete' : 'current',
    saved ? 'complete' : scanned ? 'current' : 'upcoming',
    photos.verified ? 'complete' : scanned && saved && photos.count ? 'current' : 'upcoming',
    jobComplete ? 'complete' : photos.verified ? 'current' : 'upcoming',
  ];
  const index = !scanned ? 0 : !saved ? 1 : photos.verified ? 3 : 2;
  const stage = jobComplete ? 'job' : !scanned ? 'mulkiya' : saved ? 'driver' : 'crm';
  const stageLabel = !scanned ? 'Card needed'
    : jobComplete ? 'Complete'
      : !saved ? 'Save unconfirmed'
        : photos.verified ? 'Creating job request'
          : photos.count === 0 ? 'Awaiting vehicle photos'
            : photos.count < PHOTO_SLOTS.length ? `Awaiting photos (${photos.count} / ${PHOTO_SLOTS.length})`
              : 'Vehicle photos need verification';
  return {
    stage,
    stageIndex: index,
    stageLabel,
    needsMulkiya: !scanned,
    photoCount: photos.count,
    photosComplete: photos.verified,
    jobComplete,
    progressPercent: Math.round(states.filter((state) => state === 'complete').length / STAGES.length * 100),
    stages: STAGES.map((item, i) => ({
      ...item, state: states[i],
      label: i !== 1 ? item.label : !saved ? 'Save pending' : record.crmSavedAt ? item.label : 'Saved locally',
    })),
  };
}

module.exports = { PHOTO_SLOTS, STAGES, normalizePlateValue, inspectionMatchesDetails, photoEvidence, workflowFor };
