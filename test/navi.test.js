'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Navi = require('../public/navi.js');

function assertClose(actual, expected, eps = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`
  );
}

test('fit centres and preserves aspect ratio', () => {
  // Exact match
  assert.deepEqual(Navi.fit(1920, 1080, 1920, 1080), { x: 0, y: 0, w: 1920, h: 1080 });

  // Pillarboxed (wide outer, narrower inner)
  const pillar = Navi.fit(2560, 1440, 1920, 1200);
  assertClose(pillar.h, 1440);
  assertClose(pillar.w, 2304);
  assertClose(pillar.x, 128);
  assertClose(pillar.y, 0);

  // Letterboxed (tall outer, wider inner)
  const letter = Navi.fit(2560, 1440, 3440, 1440);
  assertClose(letter.w, 2560);
  assertClose(letter.h, 2560 * 1440 / 3440);
  assertClose(letter.x, 0);
  assertClose(letter.y, (1440 - letter.h) / 2);

  // Degenerate inputs
  assert.deepEqual(Navi.fit(0, 100, 100, 100), { x: 0, y: 0, w: 0, h: 0 });
  assert.deepEqual(Navi.fit(100, 100, -1, 100), { x: 0, y: 0, w: 0, h: 0 });
});

test('toScreen/fromScreen round trip with matching aspects', () => {
  const stream = { w: 1920, h: 1080 };
  const screen = { w: 1920, h: 1080 };
  const viewW = 1280;
  const viewH = 720;

  for (const [nx, ny] of [[0, 0], [1, 1], [0.5, 0.5], [0.23, 0.77]]) {
    const [px, py] = Navi.fromScreen(nx, ny, viewW, viewH, stream, screen);
    const back = Navi.toScreen(px, py, viewW, viewH, stream, screen);
    assert.ok(back !== null);
    assertClose(back[0], nx);
    assertClose(back[1], ny);
  }
});

test('toScreen/fromScreen round trip with pillarbox and rejects bars', () => {
  // 4:3 screen inside 16:9 stream inside 16:9 window
  const viewW = 1920;
  const viewH = 1080;
  const stream = { w: 1920, h: 1080 };
  const screen = { w: 1440, h: 1080 };

  // Left and right black bars are 240 px wide
  assert.equal(Navi.toScreen(100, 540, viewW, viewH, stream, screen), null);
  assert.equal(Navi.toScreen(1820, 540, viewW, viewH, stream, screen), null);
  assert.equal(Navi.toScreen(239.5, 540, viewW, viewH, stream, screen), null);
  assert.equal(Navi.toScreen(1680.5, 540, viewW, viewH, stream, screen), null);

  for (const [nx, ny] of [[0, 0], [0.25, 0.6], [0.5, 0.5], [1, 1]]) {
    const [px, py] = Navi.fromScreen(nx, ny, viewW, viewH, stream, screen);
    const back = Navi.toScreen(px, py, viewW, viewH, stream, screen);
    assert.ok(back !== null);
    assertClose(back[0], nx);
    assertClose(back[1], ny);
  }
});

test('toScreen/fromScreen round trip with differing double letterbox (2560x1440, 1920x1080, 3440x1440)', () => {
  const viewW = 2560;
  const viewH = 1440;
  const stream = { w: 1920, h: 1080 };
  const screen = { w: 3440, h: 1440 };

  const expectedH = 2560 * 1440 / 3440;
  const topBar = (1440 - expectedH) / 2;

  // Points inside top and bottom letterbox bars return null
  assert.equal(Navi.toScreen(1280, 50, viewW, viewH, stream, screen), null);
  assert.equal(Navi.toScreen(1280, topBar - 1, viewW, viewH, stream, screen), null);
  assert.equal(Navi.toScreen(1280, 1440 - topBar + 1, viewW, viewH, stream, screen), null);
  assert.equal(Navi.toScreen(1280, 1430, viewW, viewH, stream, screen), null);

  for (const [nx, ny] of [[0, 0], [0.1, 0.2], [0.5, 0.5], [0.85, 0.9], [1, 1]]) {
    const [px, py] = Navi.fromScreen(nx, ny, viewW, viewH, stream, screen);
    const back = Navi.toScreen(px, py, viewW, viewH, stream, screen);
    assert.ok(back !== null);
    assertClose(back[0], nx);
    assertClose(back[1], ny);
  }
});

test('toScreen rejects points in both outer pillarbox and inner letterbox', () => {
  // 16:9 window, 16:10 stream (outer pillarbox), 21:9 screen (inner letterbox)
  const viewW = 2560;
  const viewH = 1440;
  const stream = { w: 1920, h: 1200 };
  const screen = { w: 3440, h: 1440 };

  // Outer pillarbox left/right
  assert.equal(Navi.toScreen(50, 720, viewW, viewH, stream, screen), null);
  assert.equal(Navi.toScreen(2510, 720, viewW, viewH, stream, screen), null);
  // Inner letterbox top/bottom
  assert.equal(Navi.toScreen(1280, 100, viewW, viewH, stream, screen), null);
  assert.equal(Navi.toScreen(1280, 1340, viewW, viewH, stream, screen), null);

  const [px, py] = Navi.fromScreen(0.5, 0.5, viewW, viewH, stream, screen);
  const mid = Navi.toScreen(px, py, viewW, viewH, stream, screen);
  assertClose(mid[0], 0.5);
  assertClose(mid[1], 0.5);
});

test('thinPoints caps at 500 and preserves endpoints', () => {
  const many = [];
  for (let i = 0; i < 1200; i++) {
    many.push([i / 1199, Math.sin(i / 20) * 0.25 + 0.5]);
  }
  const thinned = Navi.thinPoints(many, 500);
  assert.equal(thinned.length, 500);
  assert.deepEqual(thinned[0], many[0]);
  assert.deepEqual(thinned[499], many[1199]);

  const short = [[0, 0], [0.5, 0.5], [1, 1]];
  assert.deepEqual(Navi.thinPoints(short, 500), short);
});

test('alphaFor fades during last second and keeps pinned strokes opaque', () => {
  assert.equal(Navi.alphaFor({ pin: false }, 0), 1);
  assert.equal(Navi.alphaFor({ pin: false }, 4000), 1);
  assertClose(Navi.alphaFor({ pin: false }, 4500), 0.5);
  assert.equal(Navi.alphaFor({ pin: false }, 5000), 0);
  assert.equal(Navi.alphaFor({ pin: true }, 99999), 1);
});

test('draw renders circle radius in pixels regardless of aspect ratio', () => {
  const arcs = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    fill() {},
    arc(x, y, r) { arcs.push({ x, y, r }); }
  };
  const stroke = {
    kind: 'circle',
    color: '#67e8f9',
    points: [[0.5, 0.5], [0.6, 0.5]],
    pin: false
  };
  const rect = { x: 0, y: 0, w: 2000, h: 1000 };
  const drawn = Navi.draw(ctx, stroke, rect, 100);
  assert.equal(drawn, true);
  assert.ok(arcs.length >= 2);
  // 0.1 * 2000px = 200px radius
  assertClose(arcs[0].x, 1000);
  assertClose(arcs[0].y, 500);
  assertClose(arcs[0].r, 200);
});

test('connect sends hello first and stops retrying on close code 4001', () => {
  const origWS = globalThis.WebSocket;
  const origLocation = globalThis.location;
  const origLocalStorage = globalThis.localStorage;

  const created = [];
  const sent = [];
  const errors = [];
  const closes = [];

  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.listeners = {};
      created.push(this);
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    emit(type, ev) {
      for (const fn of this.listeners[type] || []) fn(ev);
    }
    send(data) {
      sent.push(JSON.parse(data));
    }
    close() {}
  }

  globalThis.WebSocket = FakeWS;
  globalThis.location = { protocol: 'http:', host: 'localhost:47800', hash: '#abcdef1234' };
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) || null,
    setItem: (k, v) => store.set(k, v)
  };

  try {
    const client = Navi.connect('guide', {
      onError: (m) => errors.push(m),
      onClose: (info) => closes.push(info)
    });

    assert.equal(created.length, 1);
    created[0].emit('open', {});
    assert.deepEqual(sent[0], { t: 'hello', token: 'abcdef1234', role: 'guide' });
    assert.equal(store.get('navi.token'), 'abcdef1234');

    created[0].emit('close', { code: 4001 });
    assert.deepEqual(errors, ['bad pairing link']);
    assert.equal(closes[0].fatal, true);
    assert.equal(created.length, 1);
    client.close();
  } finally {
    globalThis.WebSocket = origWS;
    globalThis.location = origLocation;
    globalThis.localStorage = origLocalStorage;
  }
});

test('View with a D-pad direction is a reply, either alone is not', () => {
  const press = (...on) => Navi.padReply(Array.from({ length: 17 }, (_, i) => ({ pressed: on.includes(i) })));
  assert.deepEqual([press(8, 12), press(8, 15), press(8, 13), press(8, 14)], ['ok', 'again', 'where', 'help']);
  assert.deepEqual([press(8), press(12), press(), Navi.padReply([])], [null, null, null, null]);
});

test('a link only ever leads to an address inside a home', () => {
  const token = 'ab'.repeat(16);
  assert.deepEqual(Navi.parseLink(`#${token}`), { token, host: '', name: '' });
  assert.deepEqual(Navi.parseLink(`#${token}@192.168.1.5:47800,Den%20PC`), { token, host: '192.168.1.5:47800', name: 'Den PC' });
  assert.equal(Navi.parseLink(`#${token}@evil.example:80`).host, '');
  assert.equal(Navi.parseLink(`#${token}@192.168.1.5,%`).name, '');
  for (const ok of ['10.0.0.2', '172.16.0.1:47800', '100.64.0.9', 'den-pc.local:47800']) assert.ok(Navi.isHomeAddress(ok), ok);
  for (const bad of ['8.8.8.8', '172.32.0.1', '192.168.1.999', '192.168.1.5:99999', '192.168.1.5.evil.com', 'x@10.0.0.1', '', null]) assert.ok(!Navi.isHomeAddress(bad), String(bad));
});
