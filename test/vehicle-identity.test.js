const test = require('node:test');
const assert = require('node:assert/strict');

const VIN = '1HGCM82633A004352'; // NHTSA's public example VIN.
const details = () => ({ vehicle: { vin: VIN, chassisNo: VIN, make: 'Honda', model: 'Accord', year: 2003 }, plate: { number: '12345' } });
function setup(t, data) {
  const previous = process.env.AUTO_DEV_API_KEY;
  delete process.env.AUTO_DEV_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.AUTO_DEV_API_KEY;
    else process.env.AUTO_DEV_API_KEY = previous;
  });
  delete require.cache[require.resolve('../vehicle-identity')];
  const calls = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    calls.push({ url, options });
    if (typeof data === 'function') return data(url, options);
    if (data instanceof Error) throw data;
    return { ok: true, json: async () => ({ Results: [{ VIN, ErrorCode: '0', Make: 'HONDA', Model: 'Accord', ModelYear: '2003', Trim: 'EX-V6', ...data }] }) };
  });
  return { ...require('../vehicle-identity'), calls };
}
test('successful VIN decode displays the actual trim and source, preserving original fields', async (t) => {
  const { enrichVehicleIdentity, calls } = setup(t, {});
  const input = details();
  const result = await enrichVehicleIdentity(input);
  assert.equal(result.vehicle.variant, 'EX-V6');
  assert.equal(result.vehicle.vinLookup.status, 'confirmed');
  assert.equal(result.vehicle.variantSource, 'NHTSA vPIC');
  assert.equal(result.vehicle.vin, VIN);
  assert.equal(input.vehicle.variant, undefined);
  assert.equal(calls[0].url, `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesExtended/${VIN}?format=json`);
});

function fallback(t, overrides = {}, status = 200, primary = {}) {
  const harness = setup(t, url => {
    if (url.startsWith('https://vpic.')) return {
      ok: true, json: async () => ({ Results: [{ VIN, ErrorCode: '5', ...primary }] }),
    };
    return { status, json: async () => ({
      vin: VIN, vinValid: true, ambiguous: false, yearAmbiguous: false,
      make: 'Honda', model: 'Accord', vehicle: { year: 2003 }, trim: 'EX-V6', ...overrides,
    }) };
  });
  process.env.AUTO_DEV_API_KEY = 'test-only';
  return harness;
}

test('optional international fallback sends only VIN, authenticates and reuses result', async t => {
  const { enrichVehicleIdentity, calls } = fallback(t);
  const result = await enrichVehicleIdentity(details());
  assert.equal(result.vehicle.variantSource, 'Auto.dev');
  assert.equal(result.vehicle.variant, 'EX-V6');
  await enrichVehicleIdentity(details());
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, `https://api.auto.dev/vin/${VIN}`);
  assert.equal(calls[1].options.headers.Authorization, 'Bearer test-only');
  assert.equal(calls[1].options.body, undefined);
});
for (const [name, fields, status] of [
  ['ambiguous', { ambiguous: true }], ['wrong VIN', { vin: '1HGCM82633A004353' }],
  ['wrong model', { model: 'Civic' }], ['wrong year', { vehicle: { year: 2020 } }],
  ['partial', {}, 207], ['quota exhausted', {}, 429], ['empty trim', { trim: null }],
]) {
  test(`international fallback rejects ${name}`, async t => {
    const { enrichVehicleIdentity } = fallback(t, fields, status);
    assert.equal((await enrichVehicleIdentity(details())).vehicle.variant, null);
  });
}
test('confirmed primary trim costs no fallback calls', async t => {
  const { enrichVehicleIdentity, calls } = fallback(t, {}, 200, {
    ErrorCode: '0', Make: 'Honda', Model: 'Accord', Trim: 'EX',
  });
  assert.equal((await enrichVehicleIdentity(details())).vehicle.variant, 'EX');
  assert.equal(calls.length, 1);
});
test('missing, short, forbidden-character and conflicting VINs never send a request', async (t) => {
  const { enrichVehicleIdentity, calls } = setup(t, {});
  for (const [vehicle, status] of [
    [{}, 'missing'],
    [{ chassisNo: '12345' }, 'invalid'],
    [{ vin: '1IGCM82633A004352' }, 'invalid'],
    [{ vin: VIN, chassisNo: '1HGCM82633A004353' }, 'conflict'],
  ]) {
    const result = await enrichVehicleIdentity({ vehicle });
    assert.equal(result.vehicle.vinLookup.status, status);
    assert.equal(result.vehicle.variant, null);
  }
  assert.equal(calls.length, 0);
});
test('partial decode cannot invent a verified variant', async (t) => {
  const { enrichVehicleIdentity } = setup(t, { ErrorCode: '1,5' });
  const result = await enrichVehicleIdentity(details());
  assert.equal(result.vehicle.variant, null);
  assert.equal(result.vehicle.vinLookup.status, 'unconfirmed');
});
test('decoder corrections are not silently substituted for the captured VIN', async (t) => {
  const { enrichVehicleIdentity } = setup(t, { SuggestedVIN: '1HGCM82633A004353' });
  const result = await enrichVehicleIdentity(details());
  assert.equal(result.vehicle.variant, null);
  assert.equal(result.vehicle.vin, VIN);
});
for (const [field, value] of [['Make', 'TOYOTA'], ['Model', 'Civic'], ['ModelYear', '2004']]) {
  test(`conflicting decoded ${field} is not confirmed`, async (t) => {
    const { enrichVehicleIdentity } = setup(t, { [field]: value });
    const result = await enrichVehicleIdentity(details());
    assert.equal(result.vehicle.vinLookup.status, 'conflict');
    assert.equal(result.vehicle.variant, null);
  });
}
test('series-only result is identified as a series, not a confirmed trim', async (t) => {
  const { enrichVehicleIdentity } = setup(t, { Trim: '', Series: 'Sport' });
  const result = await enrichVehicleIdentity(details());
  assert.equal(result.vehicle.variant, 'Sport');
  assert.equal(result.vehicle.vinLookup.status, 'series');
});
test('missing trim and series stay unconfirmed', async (t) => {
  const { enrichVehicleIdentity } = setup(t, { Trim: '', Series: '' });
  assert.equal((await enrichVehicleIdentity(details())).vehicle.variant, null);
});
test('network/timeout failures never discard a successful Mulkiya scan', async (t) => {
  const { enrichVehicleIdentity } = setup(t, new Error('network unavailable'));
  const input = details();
  const result = await enrichVehicleIdentity(input);
  assert.equal(result.vehicle.vinLookup.status, 'unavailable');
  assert.equal(result.plate.number, input.plate.number);
  assert.equal(result.vehicle.model, input.vehicle.model);
});
