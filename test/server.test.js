'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const WebSocket = require('ws');
const { createServer } = require('../src/server');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'navi-test-'));
}

function connectWs(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages = [];
    ws.on('message', (data, isBinary) => {
      if (isBinary) messages.push({ binary: true, data });
      else messages.push(JSON.parse(data.toString('utf8')));
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

function waitForClose(ws) {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: ws._closeCode, reason: '' });
      return;
    }
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

function waitForMessage(messages, predicate, timeoutMs = 1500) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    function check() {
      const idx = messages.findIndex(predicate);
      if (idx !== -1) {
        resolve(messages.splice(idx, 1)[0]);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error('Timed out waiting for message'));
        return;
      }
      setTimeout(check, 10);
    }
    check();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rawHttpGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: rawPath, method: 'GET' },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        );
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function hello(port, token, role) {
  const conn = await connectWs(port);
  conn.ws.send(JSON.stringify({ t: 'hello', token, role }));
  const state = await waitForMessage(conn.messages, (m) => m.t === 'state');
  return { ...conn, state };
}

test('bad token is closed with 4001', async (t) => {
  const dir = makeTempDir();
  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const { ws } = await connectWs(server.port);
  const closed = waitForClose(ws);
  ws.send(JSON.stringify({ t: 'hello', token: '0'.repeat(32), role: 'guide' }));
  const { code } = await closed;
  assert.equal(code, 4001);
});

test('no relay before hello', async (t) => {
  const dir = makeTempDir();
  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const overlay = await hello(server.port, server.token, 'overlay');
  const anon = await connectWs(server.port);
  const closed = waitForClose(anon.ws);

  anon.ws.send(
    JSON.stringify({
      t: 'stroke',
      id: 'pre-auth',
      kind: 'ping',
      color: '#ff0000',
      points: [[0.5, 0.5]],
      pin: false,
    })
  );

  const { code } = await closed;
  assert.equal(code, 4001);
  await sleep(60);
  assert.equal(overlay.messages.filter((m) => m.t === 'stroke').length, 0);
  overlay.ws.close();
});

test('valid stroke relayed to overlay and not echoed to sender', async (t) => {
  const dir = makeTempDir();
  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const overlay = await hello(server.port, server.token, 'overlay');
  const guide = await hello(server.port, server.token, 'guide');

  const stroke = {
    t: 'stroke',
    id: 's1',
    kind: 'arrow',
    color: '#00ffaa',
    points: [
      [0.1, 0.2],
      [0.8, 0.9],
    ],
    pin: true,
  };
  guide.ws.send(JSON.stringify(stroke));

  const got = await waitForMessage(overlay.messages, (m) => m.t === 'stroke');
  assert.deepEqual(got, { ...stroke, by: guide.state.guideList[0].id });

  await sleep(60);
  assert.equal(guide.messages.filter((m) => m.t === 'stroke').length, 0);

  guide.ws.close();
  overlay.ws.close();
});

test('invalid strokes are dropped and connection survives', async (t) => {
  const dir = makeTempDir();
  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const overlay = await hello(server.port, server.token, 'overlay');
  const guide = await hello(server.port, server.token, 'guide');

  const badStrokes = [
    { t: 'stroke', id: '', kind: 'ping', color: '#ff0000', points: [[0.5, 0.5]], pin: false },
    { t: 'stroke', id: 'x'.repeat(65), kind: 'ping', color: '#ff0000', points: [[0.5, 0.5]], pin: false },
    { t: 'stroke', id: 'b1', kind: 'ping', color: 'red', points: [[0.5, 0.5]], pin: false },
    { t: 'stroke', id: 'b2', kind: 'ping', color: '#ff0000', points: [[1.2, 0.5]], pin: false },
    { t: 'stroke', id: 'b3', kind: 'circle', color: '#ff0000', points: [[0.5, 0.5]], pin: false },
    { t: 'stroke', id: 'b4', kind: 'arrow', color: '#ff0000', points: [[0.1, 0.1], [0.2, 0.2], [0.3, 0.3]], pin: false },
    {
      t: 'stroke',
      id: 'b5',
      kind: 'pen',
      color: '#ff0000',
      points: Array.from({ length: 501 }, () => [0.5, 0.5]),
      pin: false,
    },
    { t: 'stroke', id: 'b6', kind: 'ping', color: '#ff0000', points: [['0.5', 0.5]], pin: false },
    { t: 'stroke', id: 'b7', kind: 'unknown', color: '#ff0000', points: [[0.5, 0.5]], pin: false },
    { t: 'stroke', id: 'b8', kind: 'ping', color: '#ff0000', points: [[0.5, 0.5]], pin: 'yes' },
  ];

  for (const s of badStrokes) {
    guide.ws.send(JSON.stringify(s));
  }
  guide.ws.send('{not valid json');

  const ok = {
    t: 'stroke',
    id: 'good',
    kind: 'ping',
    color: '#ffffff',
    points: [[0.25, 0.75]],
    pin: false,
  };
  guide.ws.send(JSON.stringify(ok));

  const got = await waitForMessage(overlay.messages, (m) => m.t === 'stroke');
  assert.deepEqual(got, { ...ok, by: guide.state.guideList[0].id });
  assert.equal(overlay.messages.filter((m) => m.t === 'stroke').length, 0);

  guide.ws.close();
  overlay.ws.close();
});

test('overlay role cannot draw and can emit visible', async (t) => {
  const dir = makeTempDir();
  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const visibleEvents = [];
  server.on('visible', (on) => visibleEvents.push(on));

  const overlay = await hello(server.port, server.token, 'overlay');
  const guide = await hello(server.port, server.token, 'guide');

  overlay.ws.send(
    JSON.stringify({
      t: 'stroke',
      id: 'ov1',
      kind: 'ping',
      color: '#ff0000',
      points: [[0.5, 0.5]],
      pin: false,
    })
  );
  overlay.ws.send(JSON.stringify({ t: 'say', text: 'hi' }));
  overlay.ws.send(JSON.stringify({ t: 'clear' }));
  overlay.ws.send(JSON.stringify({ t: 'remove', id: 's1' }));
  overlay.ws.send(JSON.stringify({ t: 'notes.save', game: 'bad', items: [] }));
  overlay.ws.send(JSON.stringify({ t: 'visible', on: true }));
  overlay.ws.send(JSON.stringify({ t: 'visible', on: false }));

  await sleep(80);
  assert.equal(guide.messages.filter((m) => m.t !== 'state').length, 0);
  assert.deepEqual(visibleEvents, [true, false]);

  guide.ws.close();
  overlay.ws.close();
});

test('pause drops strokes, clears, and answers frame with noframe', async (t) => {
  const dir = makeTempDir();
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const server = await createServer({
    dataDir: dir,
    port: 0,
    host: '127.0.0.1',
    getFrame: async () => fakeJpeg,
  });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const overlay = await hello(server.port, server.token, 'overlay');
  const guide = await hello(server.port, server.token, 'guide');

  server.setPaused(true);
  await waitForMessage(overlay.messages, (m) => m.t === 'clear');
  await waitForMessage(guide.messages, (m) => m.t === 'state' && m.paused === true);

  guide.ws.send(
    JSON.stringify({
      t: 'stroke',
      id: 'p1',
      kind: 'ping',
      color: '#ff0000',
      points: [[0.5, 0.5]],
      pin: false,
    })
  );
  guide.ws.send(JSON.stringify({ t: 'say', text: 'blocked' }));
  guide.ws.send(JSON.stringify({ t: 'frame' }));

  const noframe = await waitForMessage(guide.messages, (m) => m.t === 'noframe');
  assert.deepEqual(noframe, { t: 'noframe', reason: 'paused' });

  await sleep(60);
  assert.equal(overlay.messages.filter((m) => m.t === 'stroke' || m.t === 'say').length, 0);

  server.setPaused(false);
  await waitForMessage(guide.messages, (m) => m.t === 'state' && m.paused === false);
  guide.ws.send(JSON.stringify({ t: 'frame' }));
  const bin = await waitForMessage(guide.messages, (m) => m.binary === true);
  assert.deepEqual(bin.data, fakeJpeg);

  guide.ws.close();
  overlay.ws.close();
});

test('notes survive server restart', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const s1 = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  const token = s1.token;
  const g1 = await hello(s1.port, token, 'guide');
  g1.ws.send(
    JSON.stringify({
      t: 'notes.save',
      game: 'Puzzle Quest',
      items: [{ key: 'E', text: 'Interact with [E]' }],
    })
  );
  await waitForMessage(g1.messages, (m) => m.t === 'state' && m.notes['Puzzle Quest']);
  g1.ws.close();
  await s1.close();

  const s2 = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  assert.equal(s2.token, token);
  const g2 = await hello(s2.port, token, 'guide');
  assert.deepEqual(g2.state.notes['Puzzle Quest'], [{ key: 'E', text: 'Interact with [E]' }]);
  g2.ws.close();
  await s2.close();
});

test('corrupt notes.json is kept as notes.json.bad', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const corrupt = '{not valid json';
  fs.writeFileSync(path.join(dir, 'notes.json'), corrupt, 'utf8');

  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(() => server.close());

  const badPath = path.join(dir, 'notes.json.bad');
  assert.equal(fs.existsSync(badPath), true);
  assert.equal(fs.readFileSync(badPath, 'utf8'), corrupt);

  const guide = await hello(server.port, server.token, 'guide');
  guide.ws.send(
    JSON.stringify({ t: 'notes.save', game: 'Fresh', items: [{ key: 'A', text: 'Jump' }] })
  );
  await waitForMessage(guide.messages, (m) => m.t === 'state' && m.notes.Fresh);
  assert.equal(fs.readFileSync(badPath, 'utf8'), corrupt);

  guide.ws.close();
});

test('__proto__ and constructor as game names are harmless', async (t) => {
  const dir = makeTempDir();
  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const guide = await hello(server.port, server.token, 'guide');
  guide.ws.send(
    '{"t":"notes.save","game":"__proto__","items":[{"key":"polluted","text":"no"}]}'
  );
  guide.ws.send(
    JSON.stringify({
      t: 'notes.save',
      game: 'constructor',
      items: [{ key: 'c', text: 'ok' }],
    })
  );

  const st = await waitForMessage(
    guide.messages,
    (m) => m.t === 'state' && Object.prototype.hasOwnProperty.call(m.notes, 'constructor')
  );
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(st.notes, '__proto__'), true);
  assert.deepEqual(st.notes.constructor, [{ key: 'c', text: 'ok' }]);

  guide.ws.close();
});

test('path traversal and malformed encoding give 404 or 400', async (t) => {
  const dir = makeTempDir();
  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cases = [
    '/../package.json',
    '/%2e%2e/package.json',
    '/..%2fpackage.json',
    '/..\\package.json',
    '/%ZZ',
    '/%00',
  ];

  for (const p of cases) {
    const res = await rawHttpGet(server.port, p);
    assert.ok(res.status === 400 || res.status === 404, `${p} returned ${res.status}`);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
  }
});

test('HTML routes serve security headers and CSP', async (t) => {
  const dir = makeTempDir();
  const server = await createServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const p of ['/', '/overlay']) {
    const res = await rawHttpGet(server.port, p);
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    const csp = res.headers['content-security-policy'] || '';
    assert.ok(csp.includes("'self'"), csp);
    assert.ok(csp.includes('blob:'), csp);
    assert.ok(csp.includes('data:'), csp);
    assert.ok(csp.includes('ws:'), csp);
    assert.ok(!csp.includes('unsafe-inline'), csp);
  }
});

test('a port already in use rejects instead of crashing', async () => {
  const first = await createServer({ token: 'a'.repeat(32), port: 0, host: '127.0.0.1' });
  await assert.rejects(
    createServer({ token: 'a'.repeat(32), port: first.port, host: '127.0.0.1' }),
    { code: 'EADDRINUSE' }
  );
  await first.close();
});

test('hint box position is shared through state', async () => {
  const s = await createServer({ token: 'a'.repeat(32), port: 0, host: '127.0.0.1' });
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws`);
  const seen = new Promise((resolve) => ws.on('message', (d) => { if (JSON.parse(d).hintTop) resolve(true); }));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ t: 'hello', token: 'a'.repeat(32), role: 'guide' }));
  ws.send(JSON.stringify({ t: 'hintTop', on: 'yes' }));
  ws.send(JSON.stringify({ t: 'hintTop', on: true }));
  assert.equal(await seen, true);
  ws.close();
  await s.close();
});
