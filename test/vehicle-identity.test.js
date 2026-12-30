const test = require('node:test');
const assert = require('node:assert/strict');

const VIN = '1HGCM82633A004352'; // NHTSA's public example VIN.
const details = () => ({ vehicle: { vin: VIN, chassisNo: VIN, make: 'Honda', model: 'Accord', year: 2003 }, plate: { number: '12345' } });
function setup(t, data) {
  delete require.cache[require.resolve('../vehicle-identity')];
  const calls = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    calls.push({ url, options });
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
