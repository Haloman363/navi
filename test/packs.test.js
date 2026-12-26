'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Keys = require('../public/keys.js');
const Packs = require('../public/packs.js');

test('games are unique and sorted alphabetically', () => {
  const names = Packs.PACKS.map((p) => p.game);
  assert.equal(new Set(names).size, names.length);
  const sorted = [...names].sort((a, b) => a.localeCompare(b));
  assert.deepEqual(names, sorted);
});

test('every row key is recognised by Keys.parse and texts meet limits', () => {
  for (const pack of Packs.PACKS) {
    const devices = [];
    if (pack.pad) devices.push(['pad', 'pad'], ['ps', 'ps']);
    if (pack.key) devices.push(['key', 'key']);
    assert.ok(devices.length > 0, `${pack.game} must have at least one device`);

    for (const [device, prefix] of devices) {
      const list = Packs.rows(pack, device);
      assert.ok(list.length >= 8 && list.length <= 20, `${pack.game} (${device}) has ${list.length} rows`);
      const seen = new Set();
      for (const row of list) {
        assert.ok(typeof row.text === 'string' && row.text.length >= 1 && row.text.length <= 60,
          `${pack.game} (${device}) "${row.key}" bad text length: ${row.text.length}`);
        assert.ok(!seen.has(row.key), `${pack.game} (${device}) duplicate key: ${row.key}`);
        seen.add(row.key);

        const parts = row.key.split('+');
        const spec = Keys.parse(`[${prefix}:${row.key}]`);
        assert.ok(spec, `${pack.game} (${device}) not recognised: [${prefix}:${row.key}]`);
        assert.equal(spec.device, prefix === 'key' ? 'key' : 'pad');
        assert.equal(spec.ps, prefix === 'ps');
        assert.equal(spec.lit.length, parts.length,
          `${pack.game} (${device}) [${prefix}:${row.key}] lit=${spec.lit.join(',')} expected ${parts.length}`);
      }
    }
  }
});

test('rows() translates pad buttons for ps and falls back when a device is missing', () => {
  const elden = Packs.PACKS.find((p) => p.game === 'Elden Ring');
  const psRows = Packs.rows(elden, 'ps');
  for (const expected of ['Cross', 'Circle', 'Square', 'Triangle+R1', 'L1', 'R1', 'L2', 'R2', 'L3', 'R3', 'D-pad down', 'Share', 'Options']) {
    assert.ok(psRows.some((r) => r.key === expected), `expected ${expected} in ps rows`);
  }

  const mc = Packs.PACKS.find((p) => p.game === 'Minecraft: Java Edition');
  assert.equal(mc.pad, undefined);
  assert.deepEqual(Packs.rows(mc, 'pad'), Packs.rows(mc, 'key'));
  assert.deepEqual(Packs.rows(mc, 'ps'), Packs.rows(mc, 'key'));

  const padOnly = { game: 'PadOnly', pad: [['A', 'Jump']] };
  assert.deepEqual(Packs.rows(padOnly, 'key'), [{ key: 'A', text: 'Jump' }]);
});
