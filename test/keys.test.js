'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Keys = require('../public/keys.js');

const pick = (t) => { const s = Keys.parse(t); return s && [s.device, s.ps, s.lit.join()]; };

test('finds the device from the button names', () => {
  assert.deepEqual(pick('[R3] crouch'), ['pad', false, 'r3']);
  assert.deepEqual(pick('hold [Shift] and [W]'), ['key', false, 'shift,w']);
  assert.deepEqual(pick('[W][A][S][D] to move'), ['key', false, 'w,a,s,d']);
  assert.deepEqual(pick('[Ctrl+C]'), ['key', false, 'ctrl,c']);
  assert.deepEqual(pick('[Triangle]'), ['pad', true, 'y']);
  assert.deepEqual(pick('[ps:R3]'), ['pad', true, 'r3']);
});

test('no picture without a known button', () => {
  for (const t of ['', 'go left', '[constructor]', '[__proto__]', '[]', null]) assert.equal(Keys.parse(t), null);
});

test('names on both devices follow the chosen device', () => {
  assert.deepEqual(pick('[A] jump'), ['pad', false, 'a']);
  assert.equal(Keys.tag('[A] jump', 'key'), '[key:A] jump');
  assert.deepEqual(pick('[key:A] jump'), ['key', false, 'a']);
  assert.equal(Keys.tag('[Shift] run', 'pad'), '[Shift] run');
  assert.equal(Keys.tag('[R3] crouch', 'ps'), '[ps:R3] crouch');
  const long = '[A]' + 'x'.repeat(196);
  assert.equal(Keys.tag(long, 'key'), long);
});
