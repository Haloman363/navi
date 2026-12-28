'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('../src/server');
const { findPlayers, pair, parseAddress } = require('../src/find');

const token = 'ab'.repeat(16);
const start = async (t) => {
  const server = await createServer({ token, port: 0, host: '0.0.0.0' });
  t.after(() => server.close());
  return { server, address: `127.0.0.1:${server.port}`, ended: [] };
};
const wrong = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');

test('the right code gives the pairing link once', async (t) => {
  const { server, address, ended } = await start(t);
  server.on('pairing', (why) => ended.push(why));
  assert.match((await pair(address, '123456')).error, /not showing any numbers/);
  const code = server.openPairing();
  assert.match(code, /^\d{6}$/);
  const { link, name } = await pair(address, `${code.slice(0, 3)} ${code.slice(3)}`);
  assert.equal(link, `http://${address}/#${token}`);
  assert.ok(name);
  assert.deepEqual(ended, ['paired']);
  assert.match((await pair(address, code)).error, /not showing any numbers/);
});

test('five wrong codes end pairing, and closing the window does too', async (t) => {
  const { server, address, ended } = await start(t);
  server.on('pairing', (why) => ended.push(why));
  const code = server.openPairing();
  for (let i = 0; i < 5; i += 1) assert.match((await pair(address, wrong(code))).error, /not right/);
  assert.deepEqual(ended, ['locked']);
  assert.ok((await pair(address, code)).error);
  const next = server.openPairing();
  server.closePairing();
  assert.ok((await pair(address, next)).error);
});

test('a PC is found, says whether it shows a code, and never gives the token away', async (t) => {
  const { server, address } = await start(t);
  const look = () => findPlayers({ port: server.port, own: ['127.0.0.9'] });
  const seen = async () => (await look()).find((p) => p.address === address).state;
  assert.equal(await seen(), 'closed');
  server.openPairing();
  assert.equal(await seen(), 'ready');
  const res = await fetch(`http://${address}/pair`);
  assert.ok(!(await res.text()).includes(token));
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('a Navi from before the codes is recognised, and other programs are not', async (t) => {
  let page = `<!doctype html><title>Navi Guide</title>${'x'.repeat(9000)}`;
  const old = require('node:http').createServer((req, res) => {
    res.statusCode = req.url === '/' ? 200 : 404;
    res.end(req.url === '/' ? page : 'Not Found');
  });
  await new Promise((resolve) => old.listen(0, '127.0.0.1', resolve));
  t.after(() => old.close());
  const look = () => findPlayers({ port: old.address().port, own: ['127.0.0.9'] });
  assert.deepEqual((await look()).map((p) => p.state), ['old']);
  page = '<title>Printer</title>';
  assert.deepEqual(await look(), []);
});

test('addresses', () => {
  assert.deepEqual(parseAddress(' 192.168.1.5 '), { host: '192.168.1.5', port: 47800 });
  assert.deepEqual(parseAddress('den-pc:1234'), { host: 'den-pc', port: 1234 });
  for (const bad of ['', 'http://x', 'a/b', 'x:99999', 'u@h', null]) assert.equal(parseAddress(bad), null);
});

test('a busy browser connection does not stall closing', async () => {
  const server = await createServer({ token, port: 0, host: '127.0.0.1' });
  const socket = require('node:net').connect(server.port, '127.0.0.1');
  socket.on('error', () => {});
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.write('GET / HTTP/1.1\r\nHost: x\r\n'); // a request that never ends
  await new Promise((resolve) => setTimeout(resolve, 50));
  const late = new Promise((_, reject) => setTimeout(() => reject(new Error('close() stalled')), 2000).unref());
  await Promise.race([server.close(), late]);
});

test('a helper paired once is trusted, found again at another address, and can be removed', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const WebSocket = require('ws');
  const { findTrusted } = require('../src/find');
  const dataDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'navi-trust-'));
  let server = await createServer({ dataDir, port: 0, host: '0.0.0.0' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const device = 'cd'.repeat(8);
  const first = await pair(`127.0.0.1:${server.port}`, server.openPairing(), device);
  assert.equal(first.trusted, true);
  assert.notEqual(first.link.split('#')[1], server.token);
  assert.equal(fs.statSync(path.join(dataDir, 'trusted.json')).mode & 0o077 & (process.platform === 'win32' ? 0 : 0o777), 0);

  // after a restart, at another address, without a code
  const { port } = server;
  await server.close();
  server = await createServer({ dataDir, port, host: '0.0.0.0' });
  const moved = first.link.replace('127.0.0.1', '127.0.1.77');
  const own = ['127.0.0.9'];
  assert.match((await findTrusted(moved.replace('127.0.1.77', '192.0.2.1'), device, { own })).link, /^http:\/\/127\.0\.0\.\d+:/);
  assert.deepEqual(await findTrusted(first.link, 'ee'.repeat(8), { own: [] }), { removed: true });
  assert.deepEqual(await findTrusted(first.link.replace(/#.*/, `#${'0'.repeat(32)}`), device, { own: [] }), { removed: true });

  const hello = (role) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', role, token: first.link.split('#')[1] })));
    ws.once('message', () => resolve({ ws, ok: true }));
    ws.once('close', (code) => resolve({ ws, ok: false, code }));
  });
  assert.equal((await hello('overlay')).ok, false); // a helper's token only makes a helper
  const { ws, ok } = await hello('guide');
  assert.ok(ok);
  assert.equal(server.trusted[0].here, true);
  assert.ok(!('token' in server.trusted[0]));
  const closed = new Promise((resolve) => ws.once('close', resolve));
  server.removeTrusted(device);
  assert.equal(await closed, 4001);
  assert.equal((await hello('guide')).ok, false);
  assert.deepEqual(await findTrusted(first.link, device, { own: [] }), { removed: true });
});

test('only the app on the website may pair from another site', async (t) => {
  const { server, address } = await start(t);
  const app = 'https://haloman363.github.io';
  const call = (origin, options = {}) => fetch(`http://${address}/pair`, { ...options, headers: { Origin: origin, ...options.headers } });
  const asked = await call(app, { method: 'OPTIONS' });
  assert.equal(asked.status, 204);
  assert.equal(asked.headers.get('access-control-allow-origin'), app);
  assert.match(asked.headers.get('access-control-allow-headers'), /X-Navi-Code/);
  const code = server.openPairing();
  const paired = await call(app, { headers: { 'X-Navi-Code': code, 'X-Navi-Device': 'ab'.repeat(8), 'X-Navi-Name': 'Android%20phone' } });
  assert.equal(paired.headers.get('access-control-allow-origin'), app);
  assert.match((await paired.json()).token, /^[0-9a-f]{32}$/);
  assert.equal(server.trusted[0].name, 'Android phone');
  const evil = await call('https://evil.example', { method: 'OPTIONS' });
  assert.equal(evil.status, 405);
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`http://${address}/trust`, { headers: { Origin: app } })).headers.get('access-control-allow-origin'), null);
});
