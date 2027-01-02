'use strict';
// Replies, pictures, quests, practice, settings, cheers, journal and several guides.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const WebSocket = require('ws');
const { createServer } = require('../src/server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-feat-'));
  const start = () => createServer({ dataDir: dir, port: 0, host: '127.0.0.1', ...options });
  const box = { server: await start(), dir };
  box.restart = async () => { await box.server.close(); box.server = await start(); };
  t.after(async () => { await box.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  box.join = async (role) => {
    const ws = new WebSocket(`ws://127.0.0.1:${box.server.port}/ws`);
    const c = { all: [], send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close() };
    ws.on('message', (d) => c.all.push(JSON.parse(d.toString())));
    c.of = (type) => c.all.filter((m) => m.t === type);
    c.last = (type) => c.of(type).at(-1);
    c.until = async (check) => {
      for (let i = 0; i < 200; i += 1) { if (check()) return; await sleep(10); }
      assert.fail(`timed out: ${check}`);
    };
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    c.send({ t: 'hello', token: box.server.token, role });
    await c.until(() => c.last('state'));
    return c;
  };
  return box;
}

test('the player can reply from the overlay or a shortcut', async (t) => {
  const box = await setup(t);
  const overlay = await box.join('overlay'), guide = await box.join('guide');
  overlay.send({ t: 'reply', kind: 'again' });
  await guide.until(() => guide.last('reply'));
  assert.equal(guide.last('reply').kind, 'again');
  box.server.reply('where');
  box.server.reply('nonsense');
  overlay.send({ t: 'reply', kind: 'help' });
  await guide.until(() => guide.last('help'));
  assert.deepEqual(guide.of('reply').map((m) => m.kind), ['again', 'where']);
  guide.send({ t: 'reply', kind: 'ok' }); // only the player replies
  await sleep(50);
  assert.equal(overlay.of('reply').some((m) => m.kind === 'ok'), false);
});

test('pictures and cheers reach the overlay, bad ones and paused ones do not', async (t) => {
  const box = await setup(t);
  const overlay = await box.join('overlay'), guide = await box.join('guide');
  const jpeg = '/9j/' + 'A'.repeat(800000);
  for (const bad of [{ jpeg: 'iVBORw0KGgo=', keep: false }, { jpeg: '/9j/"><script>', keep: false }, { jpeg: 5, keep: true }, { jpeg: '/9j/AAAA' }]) {
    guide.send({ t: 'picture', ...bad });
  }
  guide.send({ t: 'cheer', text: 'x'.repeat(41) });
  guide.send({ t: 'picture', jpeg, keep: true });
  guide.send({ t: 'cheer', text: 'Nice one!' });
  await overlay.until(() => overlay.last('cheer'));
  assert.equal(overlay.of('picture').length, 1);
  assert.equal(overlay.last('picture').jpeg.length, jpeg.length);
  assert.equal(overlay.of('cheer').length, 1);
  box.server.setPaused(true);
  guide.send({ t: 'picture', jpeg: '/9j/AAAA', keep: true });
  guide.send({ t: 'cheer', text: 'Hi' });
  guide.send({ t: 'teach', text: 'Hi' });
  await sleep(60);
  assert.equal(overlay.of('picture').length + overlay.of('cheer').length + overlay.of('say').length, 2);
});

test('quests and settings are checked and survive a restart', async (t) => {
  const box = await setup(t);
  const guide = await box.join('guide');
  const items = [{ text: 'Find the boat', done: true }];
  guide.send({ t: 'quests', show: true, items });
  guide.send({ t: 'quests', show: true, items: [{ text: '', done: true }] });
  guide.send({ t: 'quests', show: true, items: Array(31).fill(items[0]) });
  guide.send({ t: 'settings', trail: 'stars', sound: 'explosion', boxSize: 150, fairySize: 1000, markSize: '70', pad: false, updates: false, __proto__: { voice: true } });
  await guide.until(() => guide.last('state').settings.trail === 'stars');
  box.server.setSettings({ color: 'rose', pad: false });
  await box.restart();
  const state = (await box.join('guide')).last('state');
  assert.deepEqual(state.quests, { show: true, items });
  // Guides cannot change the player's own switches; the player can.
  const { remote, ...settings } = state.settings; // remote: not in the Rust version yet
  assert.notEqual(remote, false);
  assert.deepEqual(settings, { color: 'rose', trail: 'stars', sound: 'off', boxSize: 150, fairySize: 100, markSize: 100, voice: false, pad: false, updates: true, safe: true, second: false });
});

test('what was resized by hand before 0.10.0 keeps its size, once', async (t) => {
  const box = await setup(t);
  fs.writeFileSync(path.join(box.dir, 'layout.json'), JSON.stringify({ quests: { x: 0.2, y: 0.2, size: 0.6 }, card: { x: 0.8, y: 0.2, size: 1 } }));
  fs.rmSync(path.join(box.dir, 'settings.json')); // older versions only wrote it after a change
  for (let i = 0; i < 2; i += 1) {
    await box.restart();
    const { layout } = (await box.join('guide')).last('state');
    assert.ok(Math.abs(layout.quests.size - 0.6 / 0.45) < 0.001);
    assert.equal(layout.card.size, 1);
  }
});

test('a practised hint returns less and less often, then stops', async (t) => {
  const box = await setup(t, { teachGaps: [100, 200, 400], teachQuiet: 20 });
  const overlay = await box.join('overlay'), guide = await box.join('guide');
  const at = [];
  const start = Date.now();
  guide.send({ t: 'teach', text: '[R3] crouch' });
  for (let n = 1; n <= 4; n += 1) {
    await overlay.until(() => overlay.of('say').length === n);
    at.push(Date.now() - start);
  }
  assert.ok(at[1] - at[0] >= 80 && at[2] - at[1] >= 180 && at[3] - at[2] >= 380, String(at));
  await guide.until(() => guide.last('state').teaching.length === 0);
  await sleep(500);
  assert.equal(overlay.of('say').length, 4);
});

test('"Got it" makes a practised hint rarer, once per showing; it can be stopped', async (t) => {
  const box = await setup(t);
  const overlay = await box.join('overlay'), guide = await box.join('guide');
  guide.send({ t: 'teach', text: 'Roll' });
  await overlay.until(() => overlay.last('say'));
  const left = () => guide.last('state').teaching[0].left;
  await guide.until(() => guide.last('state').teaching.length === 1);
  assert.equal(left(), 4);
  box.server.reply('ok');
  box.server.reply('ok');
  await guide.until(() => left() === 3);
  await sleep(50);
  assert.equal(left(), 3);
  guide.send({ t: 'teach.stop', text: 'Roll' });
  await guide.until(() => guide.last('state').teaching.length === 0);
});

test('each guide has a name and their own fairy colour', async (t) => {
  const box = await setup(t);
  const overlay = await box.join('overlay'), one = await box.join('guide'), two = await box.join('guide');
  await overlay.until(() => overlay.last('state').guideList.length === 2);
  assert.deepEqual(overlay.last('state').guideList.map((g) => g.color), ['blue', 'gold']);
  two.send({ t: 'me', name: 'Sam', color: 'blue' });
  two.send({ t: 'me', name: 'x'.repeat(21), color: 'blue' });
  two.send({ t: 'me', name: 'Sam', color: 'plaid' });
  await overlay.until(() => overlay.last('state').guideList[1].name === 'Sam');
  const list = overlay.last('state').guideList;
  assert.deepEqual(list.map((g) => g.color), ['gold', 'blue']);
  one.send({ t: 'say', text: 'one' });
  await overlay.until(() => overlay.last('say'));
  assert.equal(overlay.last('say').by, list[0].id);
  two.close();
  await overlay.until(() => overlay.last('state').guideList.length === 1);
});

test('saving a moment reports success, failure and pause', async (t) => {
  const saved = [];
  const box = await setup(t, { saveMoment: async (m) => { if (m.text === 'bad') throw new Error('disk full'); saved.push(m); return true; } });
  const guide = await box.join('guide');
  const next = async (n) => { await guide.until(() => guide.of('saved').length === n); return guide.last('saved').ok; };
  guide.send({ t: 'journal', text: 'Boss down' });
  assert.equal(await next(1), true);
  assert.deepEqual(saved, [{ text: 'Boss down', game: '' }]);
  guide.send({ t: 'journal', text: 'bad' });
  assert.equal(await next(2), false);
  box.server.setPaused(true);
  guide.send({ t: 'journal', text: 'secret' });
  assert.equal(await next(3), false);
  assert.equal(saved.length, 1);
});

test('safe mode stops drawing and pictures, and names the reason', async (t) => {
  let frames = 0;
  const box = await setup(t, { getFrame: async () => { frames += 1; return Buffer.from('x'); } });
  const overlay = await box.join('overlay'), guide = await box.join('guide');
  box.server.setBlocked('BattlEye');
  await guide.until(() => guide.last('state').blocked === 'BattlEye');
  assert.equal(guide.last('state').paused, true);
  box.server.setPaused(true);
  box.server.setPaused(false); // resuming must not lift safe mode
  guide.send({ t: 'say', text: 'hi' });
  guide.send({ t: 'frame' });
  await guide.until(() => guide.last('noframe'));
  assert.equal(frames, 0);
  assert.equal(overlay.of('say').length, 0);
  box.server.setBlocked(null);
  await guide.until(() => guide.last('state').paused === false);
});

test('only in second-screen mode can the player\'s page ask for the picture', async (t) => {
  for (const secondScreen of [false, true]) {
    let frames = 0;
    const box = await setup(t, { secondScreen, getFrame: async () => { frames += 1; return null; } });
    const player = await box.join('overlay');
    player.send({ t: 'frame' });
    player.send({ t: 'pause', on: true });
    await player.until(() => player.last('state').paused);
    assert.equal(frames, secondScreen ? 1 : 0);
    assert.equal(player.last('state').secondScreen, secondScreen);
  }
});

test('the player is told when somebody starts watching, once', async (t) => {
  const { server, overlay } = await (async () => {
    const s = await createServer({ token: 'ab'.repeat(16), port: 0, host: '127.0.0.1' });
    t.after(() => s.close());
    const open = (role) => new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws`);
      const got = [];
      ws.on('message', (d) => { got.push(JSON.parse(d).t); resolve({ ws, got }); });
      ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', role, token: 'ab'.repeat(16) })));
    });
    return { server: { open }, overlay: await open('overlay') };
  })();
  const first = await server.open('guide');
  first.ws.close();
  await new Promise((r) => setTimeout(r, 60));
  const again = await server.open('guide'); // a phone that dropped off for a moment
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(overlay.got.filter((m) => m === 'watching').length, 1);
  assert.ok(!again.got.includes('watching'));
});

test('every game has its own quests, and the old single list is kept', async (t) => {
  const box = await setup(t);
  await box.server.close();
  const file = path.join(box.dir, 'quests.json');
  fs.writeFileSync(file, JSON.stringify({ show: true, items: [{ text: 'old one', done: false }] }));
  await box.restart();
  let guide = await box.join('guide');
  assert.deepEqual(guide.last('state').quests, { show: true, items: [{ text: 'old one', done: false }] });
  guide.send({ t: 'game', game: 'Hades' });
  await guide.until(() => guide.last('state').game === 'Hades');
  assert.deepEqual(guide.last('state').quests.items, []);
  guide.send({ t: 'quests', game: 'Hades', show: true, items: [{ text: 'escape', done: false }] });
  guide.send({ t: 'quests', game: 'Portal 2', show: true, items: [{ text: 'cake', done: true }] }); // not the one on show
  guide.send({ t: 'quests', game: 5, show: true, items: [] });
  guide.send({ t: 'game', game: 'x'.repeat(81) });
  await guide.until(() => guide.last('state').games.includes('Portal 2'));
  assert.equal(guide.last('state').quests.items[0].text, 'escape');
  await box.restart();
  guide = await box.join('guide');
  assert.equal(guide.last('state').game, 'Hades');
  assert.equal(guide.last('state').quests.items[0].text, 'escape');
  guide.send({ t: 'game', game: 'Portal 2' });
  await guide.until(() => guide.last('state').quests.items[0]?.text === 'cake');
  guide.send({ t: 'game', game: '' });
  await guide.until(() => guide.last('state').quests.items[0]?.text === 'old one');
});

test('the game in front brings its notes and quests, and learns a better name', async (t) => {
  const box = await setup(t);
  let guide = await box.join('guide');
  const state = () => guide.last('state');
  guide.send({ t: 'notes.save', game: 'Elden Ring', items: [{ key: 'B', text: 'roll' }] });
  guide.send({ t: 'notes.save', game: 'Hades', items: [{ key: 'A', text: 'dash' }] });
  guide.send({ t: 'card', game: 'Hades' });
  await guide.until(() => state().card === 'Hades');
  box.server.setSeenGame({ id: 'eldenring', title: 'ELDEN RING' });
  await guide.until(() => state().game === 'Elden Ring' && state().card === 'Elden Ring');
  box.server.setSeenGame({ id: 'abc', title: 'abc-win64' });
  await guide.until(() => state().game === 'abc-win64' && state().card === null);
  guide.send({ t: 'game', game: 'Hades' }); // the helper knows better
  await guide.until(() => state().game === 'Hades' && state().card === 'Hades');
  box.server.setSeenGame({ id: 'abc', title: 'abc-win64' }); // still the same program
  await box.restart();
  guide = await box.join('guide');
  box.server.setSeenGame({ id: 'eldenring', title: 'ELDEN RING' });
  await guide.until(() => state().game === 'Elden Ring');
  box.server.setSeenGame({ id: 'abc', title: 'something else' });
  await guide.until(() => state().game === 'Hades');
  box.server.setPaused(true);
  box.server.setSeenGame({ id: 'eldenring', title: 'ELDEN RING' });
  await sleep(50);
  assert.equal(state().game, 'Hades');
});

test('things on the screen can be moved and resized, and stay there', async (t) => {
  const box = await setup(t);
  const overlay = await box.join('overlay');
  let guide = await box.join('guide');
  const place = { x: 0.2, y: 0.3, size: 1.5 };
  guide.send({ t: 'layout', item: 'quests', place, done: false });
  await overlay.until(() => overlay.last('layout'));
  assert.deepEqual(overlay.last('layout').layout, { quests: place });
  for (const bad of [{ item: 'toast', place }, { item: 'card', place: { ...place, size: 9 } }, { item: 'card', place: { x: 2, y: 0, size: 1 } }, { item: '__proto__', place }, { item: 'card' }]) {
    guide.send({ t: 'layout', done: true, ...bad });
  }
  guide.send({ t: 'layout', item: 'hint', place, done: true });
  await guide.until(() => guide.last('state').layout.hint);
  assert.deepEqual(guide.last('state').layout, { quests: place, hint: place });
  await box.restart();
  guide = await box.join('guide');
  assert.deepEqual(guide.last('state').layout, { quests: place, hint: place });
  guide.send({ t: 'hintTop', on: true }); // top means top, not where it was dragged
  await guide.until(() => guide.last('state').hintTop);
  guide.send({ t: 'layout', item: 'quests', place: null, done: true });
  await guide.until(() => !guide.last('state').layout.quests);
  assert.deepEqual(guide.last('state').layout, {});
  const again = await box.join('overlay');
  again.send({ t: 'boxes', boxes: { quests: [0.1, 0.1, 0.2, 0.2], card: [5, 0, 0, 0], other: [0, 0, 0, 0] } });
  await guide.until(() => guide.last('boxes'));
  assert.deepEqual(guide.last('boxes').boxes, { quests: [0.1, 0.1, 0.2, 0.2] });
});
