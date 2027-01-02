'use strict';
// A helper updates and restarts the player's Navi: who may, and that it comes back by itself, out of sight.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const WebSocket = require('ws');
const { createServer } = require('../src/server');

const WINDOWS = process.platform === 'win32';
const TOKEN = 'ab'.repeat(16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const trust = (dir) => fs.writeFileSync(path.join(dir, 'trusted.json'), JSON.stringify([{ id: 'cd'.repeat(8), token: TOKEN, name: 'Den', added: 1 }]));

async function guide(port, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const got = { ws, navi: null, closed: false };
  ws.on('message', (data, binary) => {
    const msg = binary ? {} : JSON.parse(data);
    if (msg.t === 'navi') got.navi = msg.navi;
  });
  ws.on('close', () => { got.closed = true; });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.on('error', () => {});
  ws.send(JSON.stringify({ t: 'hello', token, role: 'guide' }));
  got.ask = (action) => ws.send(JSON.stringify({ t: 'remote', action }));
  await sleep(200);
  return got;
}

test('only trusted helpers may, while the player allows it and is not paused', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-remote-'));
  trust(dir);
  const server = await createServer({ port: 0, host: '127.0.0.1', dataDir: dir });
  t.after(() => server.close());
  const asked = [];
  server.on('remote', (action) => asked.push(action));
  const den = await guide(server.port, TOKEN);
  const link = await guide(server.port, server.token);
  const askAll = async () => { den.ask('restart'); link.ask('restart'); await sleep(100); return asked.splice(0); };

  assert.equal(den.navi, null);
  assert.deepEqual(await askAll(), [], 'nothing to restart yet');
  server.setNavi({ version: '1.0.0', update: { status: '' } });
  assert.deepEqual(await askAll(), ['restart'], 'the trusted one only');
  assert.equal(den.navi.version, '1.0.0');
  assert.equal(link.navi, null);
  den.ask('format');
  assert.deepEqual(await askAll(), ['restart']);

  den.ws.send(JSON.stringify({ t: 'settings', remote: false }));
  assert.deepEqual(await askAll(), ['restart'], 'helpers cannot change the setting');
  server.setPaused(true);
  assert.deepEqual(await askAll(), [], 'paused');
  server.setPaused(false);
  server.setSettings({ remote: false });
  assert.deepEqual(await askAll(), [], 'not allowed');
  assert.equal(den.navi, null);
});

// Navi starts again with its usual folder, so only on a throwaway PC, or with NAVI_XVFB=1 and a HOME of its own.
const real = (WINDOWS && process.env.CI) || process.env.NAVI_XVFB;
test('Navi restarts by itself', { skip: !real && 'changes the PC it runs on', timeout: 60000 }, async (t) => {
  const dir = path.join(WINDOWS ? process.env.APPDATA : process.env.XDG_CONFIG_HOME, 'navi-companion');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'role.json'), '{"role":"player","welcomed":{"player":true}}');
  trust(dir);
  const navi = spawn(require('electron'), [...(WINDOWS ? [] : ['--no-sandbox', '--ozone-platform=x11']), path.join(__dirname, '..')], { stdio: 'ignore' });
  t.after(() => navi.kill());
  const join = async () => {
    for (let i = 0; i < 60; i += 1) {
      const g = await guide(47800, TOKEN).catch(() => null);
      if (g && !g.closed) return g;
      await sleep(400);
    }
    throw new Error('Navi does not answer');
  };
  const before = await join();
  for (let i = 0; i < 20 && !before.navi; i += 1) await sleep(200);
  assert.ok(before.navi);
  before.ask('restart');
  for (let i = 0; i < 50 && !before.closed; i += 1) await sleep(200);
  assert.ok(before.closed, 'it did not close');
  const after = await join();
  await sleep(1500);
  assert.ok(!after.closed && after.navi);
  after.ws.terminate();
});
