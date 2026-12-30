const LOOKUP_SOURCE = 'NHTSA vPIC';
const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/;
const cache = new Map();

function normalizeVin(value) {
  return String(value || '').toUpperCase().replace(/[\s-]/g, '');
}

function clean(value) {
  const text = String(value || '').trim();
  return /^(not applicable|not available|unknown|n\/a|null)$/i.test(text) ? '' : text;
}

function makeKey(value) {
  return clean(value).toUpperCase().replace(/[^A-Z0-9]/g, '')
    .replace(/^MERCEDES$/, 'MERCEDESBENZ').replace(/^VW$/, 'VOLKSWAGEN');
}

async function fetchVin(vin) {
  const cached = cache.get(vin);
  if (cached && Date.now() - cached.at < 24 * 60 * 60 * 1000) return cached.result;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(
      `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesExtended/${encodeURIComponent(vin)}?format=json`,
      { signal: controller.signal, headers: { Accept: 'application/json' } },
    );
    if (!response.ok) throw new Error('VIN lookup unavailable');
    const payload = await response.json();
    const result = payload.Results?.[0];
    if (!result || normalizeVin(result.VIN) !== vin) throw new Error('Invalid VIN lookup response');
    if (cache.size >= 200) cache.delete(cache.keys().next().value);
    cache.set(vin, { at: Date.now(), result });
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function decodePrimary(details) {
  const vehicle = details.vehicle || {};
  const vin = normalizeVin(vehicle.vin);
  const chassis = normalizeVin(vehicle.chassisNo);
  const lookupVin = vin || chassis;
  const lookup = { source: LOOKUP_SOURCE, checkedAt: new Date().toISOString(), status: 'unconfirmed', variant: null };
  const apply = () => ({
    ...details,
    vehicle: { ...vehicle, variant: lookup.variant, variantSource: lookup.variant ? LOOKUP_SOURCE : null, vinLookup: lookup },
  });
  if (!lookupVin) { lookup.status = 'missing'; return apply(); }
  if (vin && chassis && vin !== chassis) { lookup.status = 'conflict'; return apply(); }
  if (!VIN_PATTERN.test(lookupVin)) { lookup.status = 'invalid'; return apply(); }
  try {
    const decoded = await fetchVin(lookupVin);
    // A partial decode or corrected/suggested VIN is not a verified trim.
    if (String(decoded.ErrorCode).trim() !== '0' || clean(decoded.SuggestedVIN)) return apply();
    const make = clean(decoded.Make);
    const model = clean(decoded.Model);
    const expectedMake = makeKey(vehicle.make);
    if (expectedMake && makeKey(make) !== expectedMake) { lookup.status = 'conflict'; return apply(); }
    const expectedModel = makeKey(vehicle.model).replace(/CLASS$/, '');
    const decodedModel = makeKey(model).replace(/CLASS$/, '');
    if (expectedModel && decodedModel
      && !expectedModel.startsWith(decodedModel) && !decodedModel.startsWith(expectedModel)) {
      lookup.status = 'conflict';
      return apply();
    }
    const year = Number(decoded.ModelYear);
    if (vehicle.year && year && Number(vehicle.year) !== year) { lookup.status = 'conflict'; return apply(); }
    const trim = clean(decoded.Trim);
    const series = clean(decoded.Series);
    lookup.decodedMake = make || null;
    lookup.decodedModel = model || null;
    lookup.decodedYear = year || null;
    lookup.trim = trim || null;
    lookup.series = series || null;
    if (make && model && trim) {
      lookup.variant = trim;
      lookup.status = 'confirmed';
    } else if (make && model && series && makeKey(series) !== makeKey(model)) {
      lookup.variant = series;
      lookup.status = 'series';
    }
  } catch {
    // An unavailable decoder must not prevent a successful card scan.
    lookup.status = 'unavailable';
  }
  return apply();
}

const globalCache = new Map();
const inFlight = new Map();

async function globalDecode(vin, key) {
  const cached = globalCache.get(vin);
  if (cached && Date.now() - cached.at < 86400000) return cached.result;
  if (inFlight.has(vin)) return inFlight.get(vin);
  const request = (async () => {
    const response = await fetch(`https://api.auto.dev/vin/${vin}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    if (response.status === 207) return null;
    if (response.status !== 200) throw new Error('VIN lookup unavailable');
    const result = await response.json();
    if (normalizeVin(result?.vin) !== vin) return null;
    if (globalCache.size >= 500) globalCache.delete(globalCache.keys().next().value);
    globalCache.set(vin, { at: Date.now(), result });
    return result;
  })();
  inFlight.set(vin, request);
  try {
    return await request;
  } finally {
    inFlight.delete(vin);
  }
}

async function enrichVehicleIdentity(details) {
  const primary = await decodePrimary(details);
  const vehicle = primary.vehicle;
  const lookup = vehicle.vinLookup;
  const key = process.env.AUTO_DEV_API_KEY?.trim();
  if (!key || !['series', 'unconfirmed', 'unavailable'].includes(lookup.status)) return primary;
  const vin = normalizeVin(vehicle.vin) || normalizeVin(vehicle.chassisNo);
  try {
    // Never request a best guess. Only the VIN is sent to the second decoder.
    const data = await globalDecode(vin, key);
    if (!data || data.vinValid !== true || data.ambiguous !== false || data.yearAmbiguous
      || (data.vehicle?.vin && normalizeVin(data.vehicle.vin) !== vin)
      || typeof data.trim !== 'string' || !clean(data.trim)) return primary;
    const make = makeKey(data.make);
    const model = makeKey(data.model).replace(/CLASS$/, '');
    const year = Number(data.vehicle?.year ?? data.year);
    if (!make || !model || !Number.isInteger(year) || year < 1886) return primary;
    for (const expected of [vehicle.make, lookup.decodedMake, data.vehicle?.make]) {
      if (makeKey(expected) && makeKey(expected) !== make) return primary;
    }
    for (const expected of [vehicle.model, lookup.decodedModel, data.vehicle?.model]) {
      const name = makeKey(expected).replace(/CLASS$/, '');
      if (name && name !== model && name !== model + makeKey(data.trim)) return primary;
    }
    if ([vehicle.year, lookup.decodedYear].some(value => value && Number(value) !== year)) return primary;
    const variant = clean(data.trim);
    const source = 'Auto.dev';
    return {
      ...primary,
      vehicle: {
        ...vehicle, variant, variantSource: source,
        vinLookup: { source, checkedAt: new Date().toISOString(), status: 'confirmed', variant, trim: variant },
      },
    };
  } catch {
    return primary;
  }
}

module.exports = { normalizeVin, enrichVehicleIdentity };
