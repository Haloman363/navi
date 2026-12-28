'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const { asGame, cleanTitle, readXprop, watchGame } = require('../src/game');

test('a title loses what is not the name of the game', () => {
  assert.equal(cleanTitle('ELDEN RING™'), 'ELDEN RING');
  assert.equal(cleanTitle('Minecraft* 1.21.4 - Singleplayer'), 'Minecraft');
  assert.equal(cleanTitle('Portal 2'), 'Portal 2');
  assert.equal(cleanTitle('  Hades\u0007 II '), 'Hades II');
  assert.equal(cleanTitle(undefined), '');
});

test('browsers and launchers are no games, and shared programs go by title', () => {
  assert.equal(asGame('chrome', 'A video'), null);
  assert.equal(asGame('Navi.exe', 'Navi'), null);
  assert.equal(asGame('', 'x'), null);
  assert.deepEqual(asGame('eldenring.exe', 'ELDEN RING™'), { id: 'eldenring', title: 'ELDEN RING' });
  assert.deepEqual(asGame('steam_app_620', ''), { id: 'steam_app_620', title: 'steam_app_620' });
  assert.deepEqual(asGame('javaw', 'Minecraft 1.21.4'), { id: 'javaw:Minecraft', title: 'Minecraft' });
});

test('on Linux only a full-screen window counts', () => {
  const text = (state) => `_NET_WM_STATE(ATOM) = ${state}\nWM_CLASS(STRING) = "steam_app_620", "steam_app_620"\n_NET_WM_NAME(UTF8_STRING) = "Portal \\"2\\""\nWM_NAME(STRING) = "x"\n`;
  assert.deepEqual(readXprop(text('_NET_WM_STATE_ABOVE, _NET_WM_STATE_FULLSCREEN')), { program: 'steam_app_620', title: 'Portal "2"' });
  assert.equal(readXprop(text('_NET_WM_STATE_MAXIMIZED_VERT')), null);
  assert.equal(readXprop(''), null);
});

// A real window without borders over the whole screen, as a game makes one.
test('Windows tells which game is in front', { skip: process.platform !== 'win32' && 'Windows only', timeout: 90000 }, async (t) => {
  const game = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', `
    Add-Type -AssemblyName System.Windows.Forms
    $f = New-Object Windows.Forms.Form -Property @{ Text = 'Test Quest 1.2.3'; FormBorderStyle = 'None'; WindowState = 'Maximized'; TopMost = $true }
    $f.Add_Shown({ $f.Activate() })
    [Windows.Forms.Application]::Run($f)`], { stdio: 'inherit' });
  let stop = () => {};
  t.after(() => { stop(); game.kill(); });
  const seen = await new Promise((resolve) => { stop = watchGame(resolve); });
  assert.equal(seen.title, 'Test Quest');
});
