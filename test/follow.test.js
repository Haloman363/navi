'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const { findStreams, followWindow, readPlace } = require('../src/follow');
const { inX11, streamArgs } = require('../src/moonlight');
const { desktopEntry } = require('../src/autostart');

test('the stream is told from Moonlight\'s other windows', () => {
  const tree = `
     0x1a00006 "Moonlight": ("moonlight" "com.moonlight_stream.Moonlight")  1920x1080+0+0  +0+0
     0x1c00003 "den "x" - Moonlight": ("moonlight" "moonlight")  1280x720+4+30  +104+130
     0x1c00004 (has no name): ()  1x1+0+0  +0+0
     0x1e00004 "How to use Moonlight - Browser": ("chrome" "Chrome")  2000x1200+0+0  +0+0
     0x1c00009 "tip": ("moonlight" "moonlight")  90x20+0+0  +0+0`;
  assert.deepEqual(findStreams(tree), ['0x1c00003']);
  const text = '  Absolute upper-left X:  -104\n  Absolute upper-left Y:  130\n  Width: 1280\n  Height: 720\n  Map State: ';
  assert.deepEqual(readPlace(`${text}IsViewable`), { x: -104, y: 130, width: 1280, height: 720 });
  assert.equal(readPlace(`${text}IsUnMapped`), null);
  assert.equal(readPlace(''), null);
});

test('a windowed stream', () => {
  assert.deepEqual(streamArgs('h', 'a', { windowed: true }).slice(3, 5), ['--display-mode', 'windowed']);
  if (process.platform === 'win32') return;
  const flatpak = inX11(['flatpak', 'run', 'some.App']).command;
  assert.deepEqual(flatpak.slice(0, 4), ['flatpak', 'run', '--socket=x11', '--nosocket=wayland']);
  assert.equal(flatpak.at(-1), 'some.App');
  const { command, env } = inX11(['/usr/bin/moonlight']);
  assert.deepEqual(command, ['/usr/bin/moonlight']);
  assert.equal(env.SDL_VIDEODRIVER, 'x11');
  assert.equal(env.WAYLAND_DISPLAY, undefined);
});

test('starting with the PC copes with odd file names', () => {
  assert.match(desktopEntry('/home/a b/100% "Navi".AppImage'), /^Exec="\/home\/a b\/100%% \\\\"Navi\\\\".AppImage" --no-sandbox --quiet$/m);
});

test('Windows tells where a window is, and when it is away', { skip: process.platform !== 'win32' && 'Windows only', timeout: 90000 }, async (t) => {
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', `
    Add-Type -AssemblyName System.Windows.Forms
    $f = New-Object Windows.Forms.Form -Property @{ Text = 'den - Moonlight'; StartPosition = 'Manual'; Left = 100; Top = 80; Width = 640; Height = 400 }
    $script:n = 0
    $timer = New-Object Windows.Forms.Timer -Property @{ Interval = 4000 }
    $timer.Add_Tick({ $script:n++; if ($script:n -eq 1) { $f.Left = 300 } elseif ($script:n -eq 2) { $f.WindowState = 'Minimized' } })
    $f.Add_Shown({ $f.Activate(); $timer.Start() })
    [Windows.Forms.Application]::Run($f)`], { stdio: 'inherit' });
  let stop = () => {};
  t.after(() => { stop(); child.kill(); });
  const seen = await new Promise((resolve) => {
    const all = [];
    stop = followWindow({ pid: child.pid }, (place) => {
      if (place || all.length) all.push(place);
      if (!place && all.length > 1) resolve(all);
    });
  });
  const places = seen.filter(Boolean);
  assert.ok(places[0].x > 100 && places[0].y > 80 && places[0].width < 640, JSON.stringify(places[0]));
  assert.equal(places.at(-1).x, places[0].x + 200);
});
