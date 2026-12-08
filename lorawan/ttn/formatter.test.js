// Kør: node --test   (fra mappen lorawan/ttn)
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeUplink, encodeDownlink, decodeDownlink } = require('./formatter.js');

const up = (bytes, fPort = 1) => decodeUplink({ bytes, fPort });

test('eksemplerne fra opgaven', () => {
  assert.deepEqual(up([0x09, 0x2e]).data, { temperature: 23.5 });
  assert.deepEqual(up([0xfe, 0x0c]).data, { temperature: -5 });
});

test('grænserne for int16', () => {
  assert.equal(up([0x00, 0x00]).data.temperature, 0);
  assert.equal(up([0xff, 0xff]).data.temperature, -0.01);
  assert.equal(up([0x7f, 0xff]).data.temperature, 327.67);
  assert.equal(up([0x80, 0x00]).data.temperature, -327.68);
});

test('samme kodning som firmwaren: round(c * 100) som to bytes', () => {
  for (const c of [-55, -10.06, -0.5, 0.06, 21.94, 27, 85, 125]) {
    const t = Math.round(c * 100) & 0xffff;
    assert.equal(up([t >> 8, t & 0xff]).data.temperature, Math.round(c * 100) / 100, `${c} °C`);
  }
});

test('sensorfejl giver advarsler, ikke fejl', () => {
  const t = -12700 & 0xffff;
  assert.equal(up([t >> 8, t & 0xff]).warnings.length, 1);
  assert.equal(up([0x21, 0x34]).warnings.length, 1);                 // 8500 = 85 °C
  assert.deepEqual(up([0x09, 0x2e]).warnings, []);
});

test('forkert længde eller port afvises', () => {
  assert.ok(up([0x09]).errors);
  assert.ok(up([0x09, 0x2e, 0x00]).errors);
  assert.ok(up([0x09, 0x2e], 2).errors);
});

test('downlinks: encode og decode passer sammen', () => {
  assert.deepEqual(encodeDownlink({ data: { alarm: true } }), { fPort: 1, bytes: [1] });
  assert.deepEqual(encodeDownlink({ data: { alarm: false } }), { fPort: 1, bytes: [0] });
  assert.deepEqual(encodeDownlink({ data: { interval: 300 } }), { fPort: 2, bytes: [0x01, 0x2c] });
  assert.ok(encodeDownlink({ data: { interval: 5 } }).errors);
  for (const data of [{ alarm: true }, { alarm: false }, { interval: 300 }]) {
    assert.deepEqual(decodeDownlink(encodeDownlink({ data })).data, data);
  }
});
