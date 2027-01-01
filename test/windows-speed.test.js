'use strict';
// A game that keeps every processor core busy must not hold up the helper's marks. Windows only: that is where programs
// without a window in front get what is left over.
// NAVI_EXE=<file> tests that program instead of the Electron version; on Linux only whether marks arrive at all.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const WebSocket = require('ws');

const NATIVE = process.env.NAVI_EXE;
const WINDOWS = process.platform === 'win32';
const { PRIORITY_HIGH, PRIORITY_HIGHEST, PRIORITY_NORMAL } = os.constants.priority;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const answers = () => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port: 47800, path: '/pair', agent: false }, (res) => { res.resume(); res.on('end', () => resolve(true)); })
    .on('error', () => resolve(false));
});

test('marks reach a busy player quickly', { skip: !WINDOWS && !NATIVE && 'Windows only', timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-speed-'));
  fs.writeFileSync(path.join(dir, 'role.json'), '{"role":"player","welcomed":{"player":true}}');
  const navi = NATIVE
    ? spawn(NATIVE, [], { stdio: 'inherit', detached: !WINDOWS, env: { ...process.env, NAVI_DATA: dir } })
    : spawn(require('electron'), [`--user-data-dir=${dir}`, path.join(__dirname, '..')], { stdio: 'ignore' });
  const busy = [];
  t.after(() => {
    for (const p of [navi, ...busy]) p.kill();
    if (NATIVE && !WINDOWS) process.kill(-navi.pid, 'SIGKILL'); // an AppImage is a program around the real one
  });
  for (let i = 0; i < 100 && !(await answers()); i += 1) await sleep(300);
  await sleep(8000); // the overlay has loaded

  const ws = new WebSocket('ws://127.0.0.1:47800/ws');
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.on('error', () => {});
  const waiting = new Map();
  ws.on('message', (data) => {
    const msg = JSON.parse(data);
    if (msg.t === 'drawn' && waiting.has(msg.id)) waiting.get(msg.id)();
  });
  ws.send(JSON.stringify({ t: 'hello', token: fs.readFileSync(path.join(dir, 'token'), 'utf8').trim(), role: 'guide' }));
  await sleep(NATIVE ? 8000 : 500); // the Rust version opens its overlay only now

  let n = 0;
  async function measure(name) {
    const took = [];
    for (let i = 0; i < 40; i += 1) {
      const id = `mark-${n += 1}`, from = performance.now();
      const drawn = new Promise((resolve) => { waiting.set(id, resolve); });
      ws.send(JSON.stringify({ t: 'stroke', id, kind: 'circle', color: '#ffd83d', points: [[0.5, 0.5], [0.6, 0.5]], pin: false }));
      await Promise.race([drawn, sleep(2000)]);
      took.push(performance.now() - from);
      await sleep(120);
    }
    took.sort((a, b) => a - b);
    console.log(`Marks, ${name}: half within ${took[20].toFixed(0)} ms, 95% within ${took[38].toFixed(0)} ms, slowest ${took[39].toFixed(0)} ms`);
    return took[38];
  }
  if (WINDOWS) os.setPriority(PRIORITY_HIGHEST); // this clock must not wait either
  const quiet = await measure('quiet PC');
  assert.ok(quiet < 1500, `${quiet} ms`);
  if (!WINDOWS) return;
  for (let i = 0; i < os.cpus().length * 2; i += 1) {
    busy.push(spawn(process.execPath, ['-e', 'for (;;);'], { stdio: 'ignore' }));
    os.setPriority(busy.at(-1).pid, PRIORITY_NORMAL);
  }
  await sleep(1000);
  const now = await measure('busy PC');
  const pids = execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process ${NATIVE ? 'navi,msedgewebview2' : 'electron'}).Id`], { encoding: 'utf8' }).match(/\d+/g).map(Number);
  console.log('Priority of Navi:', pids.map((pid) => os.getPriority(pid)).join(' '), `(high is ${PRIORITY_HIGH})`);
  for (const pid of pids) os.setPriority(pid, PRIORITY_NORMAL);
  await measure('busy PC, without the priority Navi gives itself');
  assert.ok(now < 150, `${now} ms`);
});
