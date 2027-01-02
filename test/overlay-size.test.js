'use strict';
// The overlay has to go on covering the whole screen when the taskbar takes or gives back room, or marks land too high.
// Linux, without a window manager, stands in for that by making the window smaller: NAVI_XVFB=1 xvfb-run ...
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const WebSocket = require('ws');

const WINDOWS = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Takes this many pixels from the bottom of the room for windows, as a taskbar does, and tells every window.
const takeRoom = (pixels) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Room {
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SystemParametersInfo(uint a, uint b, ref Box c, uint d);
  public static bool Take(int n) { SetProcessDPIAware(); Box b = new Box { R = GetSystemMetrics(0), B = GetSystemMetrics(1) - n }; return SystemParametersInfo(0x2F, 0, ref b, 2); }
}
'@
if (-not [Room]::Take(${pixels})) { throw 'The room for windows did not change' }`]);

function shrink() {
  const line = execFileSync('xwininfo', ['-root', '-tree'], { encoding: 'utf8' }).split('\n').find((l) => l.includes('"Navi Overlay"'));
  execFileSync('xdotool', ['windowsize', line.trim().split(' ')[0], '1280', '740']);
}

test('the overlay keeps covering the screen', { skip: !WINDOWS && !process.env.NAVI_XVFB && 'Windows only', timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-size-'));
  fs.writeFileSync(path.join(dir, 'role.json'), '{"role":"player","welcomed":{"player":true}}');
  const navi = spawn(require('electron'), ['--remote-debugging-port=9362', `--user-data-dir=${dir}`, ...(WINDOWS ? [] : ['--no-sandbox', '--ozone-platform=x11']), path.join(__dirname, '..')], { stdio: 'ignore' });
  t.after(() => navi.kill());

  let page;
  for (let i = 0; i < 100 && !page; i += 1) {
    await sleep(300);
    const pages = await fetch('http://127.0.0.1:9362/json').then((r) => r.json()).catch(() => []);
    page = pages.find((p) => p.url.includes('/overlay'));
  }
  assert.ok(page, 'no overlay');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const missing = () => new Promise((resolve) => {
    ws.once('message', (data) => resolve(JSON.parse(data).result.result.value));
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'Math.abs(screen.height - innerHeight)' } }));
  });
  await sleep(2000);
  assert.ok(await missing() <= 1, 'at the start');
  if (WINDOWS) t.after(() => takeRoom(0));
  for (const pixels of [60, 0, 90]) {
    if (WINDOWS) takeRoom(pixels); else shrink();
    await sleep(1500);
    const gap = await missing();
    assert.ok(gap <= 1, `${gap} too short after the taskbar took ${pixels}`);
  }
});
