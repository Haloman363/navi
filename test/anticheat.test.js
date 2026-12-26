'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { findAntiCheat } = require('../src/anticheat');

test('finds anti-cheat in the Windows program list', () => {
  const list = (p) => `"System","4","Services","0","144 K"\r\n"${p}","812","Console","1","20,000 K"\r\n`;
  assert.equal(findAntiCheat(list('EasyAntiCheat_EOS.exe'), 'win32'), 'Easy Anti-Cheat');
  assert.equal(findAntiCheat(list('League of Legends.exe'), 'win32'), 'Vanguard');
  assert.equal(findAntiCheat(list('GameMon.des'), 'win32'), 'nProtect GameGuard');
  // Vanguard's service can run all day, so on its own it means nothing.
  assert.equal(findAntiCheat(list('vgc.exe'), 'win32'), null);
  assert.equal(findAntiCheat('', 'win32'), null);
});

test('finds Windows anti-cheat running under Proton', () => {
  assert.equal(findAntiCheat('/usr/bin/bash\nZ:\\games\\EasyAntiCheat\\EasyAntiCheat_EOS.exe -x\n', 'linux'), 'Easy Anti-Cheat');
  assert.equal(findAntiCheat('/home/me/League of Legends.exe\n', 'linux'), 'Vanguard');
  assert.equal(findAntiCheat('vim easyanticheat.exe\n/opt/notbeservice.exe\n', 'linux'), null);
});
