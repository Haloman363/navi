'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { WebSocket, WebSocketServer } = require('ws');
const { PACKS } = require('../public/packs');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MAX_PAYLOAD = 1024 * 1024; // a picture; everything else is far smaller
const AUTH_TIMEOUT_MS = 5000;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HEX32_RE = /^[0-9a-f]{32}$/i;
const DEVICE_RE = /^[0-9a-f]{16}$/;
const MAX_TRUSTED = 50;
const JPEG_RE = /^\/9j\/[A-Za-z0-9+/]+={0,2}$/;

// The app on Navi's website may pair and look for PCs from there. No other site may read these answers.
const APP_ORIGIN = 'https://haloman363.github.io';

const FAIRY_COLORS = ['blue', 'gold', 'rose', 'green', 'violet'];
const SIZES = Array.from({ length: 21 }, (_, i) => 50 + i * 10); // percent
const CHOICES = {
  color: FAIRY_COLORS,
  trail: ['sparks', 'stars', 'none'],
  sound: ['off', 'chime', 'bell'],
  boxSize: SIZES,
  fairySize: SIZES,
  markSize: SIZES,
  voice: [false, true],
  pad: [true, false],
  updates: [true, false],
  remote: [true, false],
  safe: [true, false],
  second: [false, true],
};
const GUIDE_SETTINGS = ['color', 'trail', 'sound', 'voice', 'boxSize', 'fairySize', 'markSize']; // the rest is for the player only
const DEFAULT_SETTINGS = { color: 'blue', trail: 'sparks', sound: 'off', boxSize: 100, fairySize: 100, markSize: 100, voice: false, pad: true, updates: true, remote: true, safe: true, second: false };

// A taught hint comes back after each of these gaps, then stops.
const TEACH_GAPS_MS = [2, 5, 12, 30].map((m) => m * 60000);
const TEACH_QUIET_MS = 20000;

// A pairing code dies after this long, one use, or a few wrong guesses.
const PAIR_MS = 10 * 60000;
const PAIR_TRIES = 5;

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
});

const HTML_CSP =
  "default-src 'self'; img-src 'self' blob: data:; connect-src 'self' ws: wss:";

const hasOwn = Object.prototype.hasOwnProperty;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isFiniteUnit(n) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
}

function isPoint(p) {
  return Array.isArray(p) && p.length === 2 && isFiniteUnit(p[0]) && isFiniteUnit(p[1]);
}

function isId(s) {
  return typeof s === 'string' && s.length >= 1 && s.length <= 64;
}

function isGameName(s) {
  return typeof s === 'string' && s.length >= 1 && s.length <= 80;
}

function validateItems(items) {
  if (!Array.isArray(items) || items.length > 60) return null;
  const out = [];
  for (const item of items) {
    if (!isPlainObject(item)) return null;
    if (typeof item.key !== 'string' || item.key.length > 40) return null;
    if (typeof item.text !== 'string' || item.text.length > 300) return null;
    out.push({ key: item.key, text: item.text });
  }
  return out;
}

function isText(s, max) {
  return typeof s === 'string' && s.length >= 1 && s.length <= max;
}

function validateQuests(q) {
  if (!isPlainObject(q) || typeof q.show !== 'boolean') return null;
  if (!Array.isArray(q.items) || q.items.length > 30) return null;
  const items = [];
  for (const it of q.items) {
    if (!isPlainObject(it) || !isText(it.text, 100) || typeof it.done !== 'boolean') return null;
    items.push({ text: it.text, done: it.done });
  }
  return { show: q.show, items };
}

// The quests of each game: { show, games: { name: items } }. Before 0.7.0 there was one list, kept under ''.
function loadQuests(dataDir) {
  const saved = loadJson(dataDir, 'quests.json');
  const out = { show: false, games: Object.create(null) };
  if (!isPlainObject(saved)) return out;
  out.show = saved.show === true;
  const games = isPlainObject(saved.games) ? saved.games : { '': saved.items };
  for (const game of Object.keys(games)) {
    const list = validateQuests({ show: true, items: games[game] });
    if (list && list.items.length && (game === '' || isGameName(game))) out.games[game] = list.items;
  }
  return out;
}

// Which game is on, and what the helper called the programs Navi saw: { current, names: { program: name } }
function loadGames(dataDir) {
  const saved = loadJson(dataDir, 'games.json');
  const names = Object.create(null);
  if (!isPlainObject(saved)) return { current: '', names };
  if (isPlainObject(saved.names)) {
    for (const id of Object.keys(saved.names)) if (isGameName(saved.names[id])) names[id] = saved.names[id];
  }
  return { current: isGameName(saved.current) ? saved.current : '', names };
}

const sameGame = (a, b) => plainName(a) === plainName(b);
const plainName = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Where the helper put the things on the player's screen: { item: { x, y, size } }, x and y of the middle.
const ITEMS = ['hint', 'card', 'quests', 'picture'];
function validatePlace(p) {
  if (!isPlainObject(p) || !isFiniteUnit(p.x) || !isFiniteUnit(p.y)) return null;
  if (typeof p.size !== 'number' || !(p.size >= 0.5 && p.size <= 2.5)) return null;
  return { x: p.x, y: p.y, size: p.size };
}
function loadLayout(dataDir) {
  const saved = loadJson(dataDir, 'layout.json');
  const out = {};
  if (!isPlainObject(saved)) return out;
  for (const item of ITEMS) {
    const place = validatePlace(saved[item]);
    if (place) out[item] = place;
  }
  return out;
}

// Keeps only known settings with allowed values.
function pickSettings(obj, names = Object.keys(CHOICES)) {
  const out = {};
  if (!isPlainObject(obj)) return out;
  for (const name of names) {
    if (hasOwn.call(obj, name) && CHOICES[name].includes(obj[name])) out[name] = obj[name];
  }
  return out;
}

function validateStroke(msg) {
  if (!isId(msg.id)) return null;
  if (typeof msg.color !== 'string' || !COLOR_RE.test(msg.color)) return null;
  const pin = msg.pin === undefined ? false : msg.pin;
  if (typeof pin !== 'boolean') return null;

  const { kind, points } = msg;
  if (!Array.isArray(points)) return null;

  let validCount = false;
  if (kind === 'ping') validCount = points.length === 1;
  else if (kind === 'circle' || kind === 'arrow') validCount = points.length === 2;
  else if (kind === 'pen') validCount = points.length >= 1 && points.length <= 500;
  if (!validCount) return null;

  const cleanPoints = [];
  for (const p of points) {
    if (!isPoint(p)) return null;
    cleanPoints.push([p[0], p[1]]);
  }

  return {
    t: 'stroke',
    id: msg.id,
    kind,
    color: msg.color,
    points: cleanPoints,
    pin,
  };
}

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const trustProof = (token, nonce) => crypto.createHmac('sha256', token).update(`navi-trust:${nonce}`).digest('hex');

function loadOrCreateToken(dataDir, providedToken) {
  if (typeof providedToken === 'string' && providedToken.length > 0) {
    return providedToken;
  }
  if (!dataDir) {
    return crypto.randomBytes(16).toString('hex');
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const tokenPath = path.join(dataDir, 'token');
  try {
    const existing = fs.readFileSync(tokenPath, 'utf8').trim();
    if (HEX32_RE.test(existing)) return existing;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const fresh = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(tokenPath, fresh + '\n', { mode: 0o600 });
  return fresh;
}

function loadNotes(dataDir) {
  const notes = Object.create(null);
  if (!dataDir) return notes;
  const notesPath = path.join(dataDir, 'notes.json');
  let raw;
  try {
    raw = fs.readFileSync(notesPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return notes;
    throw err;
  }

  let parsed;
  let corrupt = false;
  try {
    parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      corrupt = true;
    } else {
      for (const game of Object.keys(parsed)) {
        if (!isGameName(game)) {
          corrupt = true;
          break;
        }
        const items = validateItems(parsed[game]);
        if (!items) {
          corrupt = true;
          break;
        }
        notes[game] = items;
      }
    }
  } catch {
    corrupt = true;
  }

  if (corrupt) {
    const badPath = path.join(dataDir, 'notes.json.bad');
    try {
      fs.renameSync(notesPath, badPath);
    } catch {
      // Leave corrupt file intact if rename fails.
    }
    return Object.create(null);
  }
  return notes;
}

// For quests and settings, where starting fresh is no great loss.
function loadJson(dataDir, name) {
  if (!dataDir) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
  } catch {
    return null;
  }
}

// Helpers who paired with a code, each with a token of their own, so one can be removed without the others.
function loadTrusted(dataDir) {
  const list = loadJson(dataDir, 'trusted.json');
  if (!Array.isArray(list)) return [];
  return list
    .filter((h) => isPlainObject(h) && DEVICE_RE.test(h.id) && HEX32_RE.test(h.token) && typeof h.name === 'string' && Number.isFinite(h.added))
    .map(({ id, token, name, added }) => ({ id, token, name: name.slice(0, 64), added }));
}

// What a helper calls itself: a header can only carry plain characters, hence the encoding.
function deviceName(header) {
  let name = '';
  try {
    name = decodeURIComponent(header || '');
  } catch {
    // Not worth refusing a helper for.
  }
  return name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64) || 'A helper';
}

function saveJson(dataDir, name, value) {
  if (!dataDir) return;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = path.join(dataDir, `${name}.${process.pid}.${Date.now()}.tmp`);
    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, path.join(dataDir, name));
  } catch (err) {
    // A full or read-only disk must not take the app down mid-game.
    console.warn(`Could not save ${name}:`, err.message);
  }
}

function resolveStaticFile(reqUrl) {
  const rawPath = (reqUrl || '/').split('?')[0].split('#')[0];
  let pathname;
  try {
    pathname = decodeURIComponent(rawPath);
  } catch {
    return { status: 400 };
  }
  if (pathname.includes('\0') || pathname.includes('\\')) {
    return { status: 400 };
  }

  let target;
  if (pathname === '/') {
    target = path.join(PUBLIC_DIR, 'guide.html');
  } else if (pathname === '/player') {
    target = path.join(PUBLIC_DIR, 'player.html');
  } else if (pathname === '/overlay') {
    target = path.join(PUBLIC_DIR, 'overlay.html');
  } else {
    if (pathname.split('/').includes('..')) {
      return { status: 404 };
    }
    const normalized = path.posix.normalize(pathname);
    if (!normalized.startsWith('/') || normalized === '/' || normalized.includes('/..')) {
      return { status: 404 };
    }
    target = path.resolve(PUBLIC_DIR, normalized.slice(1));
    const rel = path.relative(PUBLIC_DIR, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return { status: 404 };
    }
  }

  return { status: 200, target };
}

function sendResponse(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

function createServer({
  dataDir,
  token,
  port = 47800,
  host = '0.0.0.0',
  getFrame,
  saveMoment,
  screen,
  secondScreen = false,
  teachGaps = TEACH_GAPS_MS,
  teachQuiet = TEACH_QUIET_MS,
} = {}) {
  const emitter = new EventEmitter();
  const authToken = loadOrCreateToken(dataDir, token);
  const notes = loadNotes(dataDir);

  let trusted = loadTrusted(dataDir); // { id, token, name, added }
  let paused = false;
  let blocked = null; // name of the anti-cheat that made Navi step aside
  let card = null;
  let hintTop = false;
  let followCard = false; // the notes stay on show when the game changes
  const quests = loadQuests(dataDir);
  const games = loadGames(dataDir);
  let seenGame = ''; // the program that is on, as main.js reported it
  const layout = loadLayout(dataDir);
  let boxes = {}; // where things are on the player's screen right now, as the overlay measured them
  const savedSettings = pickSettings(loadJson(dataDir, 'settings.json'));
  let settings = { ...DEFAULT_SETTINGS, ...savedSettings };
  if (!savedSettings.boxSize) {
    // Up to 0.9.0 everything was drawn 1 / 0.45 times as big. What was resized by hand keeps the size it had.
    for (const place of Object.values(layout)) if (place.size !== 1) place.size = Math.max(0.5, Math.min(2.5, place.size / 0.45));
    saveJson(dataDir, 'layout.json', layout);
    saveJson(dataDir, 'settings.json', { ...loadJson(dataDir, 'settings.json'), boxSize: 100 });
  }
  let teaching = []; // { text, by, step, due }
  let lastSaid = { text: '', at: 0 };
  let savingMoment = false;
  let nextClientId = 1;
  let visible = false;
  let pairing = null; // { code, tries, timer }
  let screenSize =
    screen && typeof screen.w === 'number' && typeof screen.h === 'number' && screen.w > 0 && screen.h > 0
      ? { w: screen.w, h: screen.h }
      : { w: 1920, h: 1080 };

  const clients = new Set();

  // Nothing is drawn and no picture leaves the PC.
  const closed = () => paused || blocked !== null;

  function setVisible(next) {
    const on = Boolean(next);
    if (on === visible) return;
    visible = on;
    emitter.emit('visible', visible);
  }

  function guideCount() {
    let n = 0;
    for (const c of clients) {
      if (c.role === 'guide') n += 1;
    }
    return n;
  }

  function overlayCount() {
    let n = 0;
    for (const c of clients) {
      if (c.role === 'overlay') n += 1;
    }
    return n;
  }

  function sendJson(client, payload) {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    }
  }

  // A guide without a colour of their own gets the player's choice, or the next free one.
  function guideList() {
    const guides = [...clients].filter((c) => c.role === 'guide');
    const used = new Set(guides.map((g) => g.color));
    return guides.map((g) => {
      let color = g.color;
      if (!color) {
        color = [settings.color, ...FAIRY_COLORS].find((c) => !used.has(c)) || settings.color;
        used.add(color);
      }
      return { id: g.id, name: g.name, color };
    });
  }

  function stateMessage() {
    const list = guideList();
    return JSON.stringify({
      t: 'state',
      paused: closed(),
      blocked,
      secondScreen,
      card,
      hintTop,
      layout,
      notes,
      game: games.current,
      games: [...new Set([...Object.keys(notes), ...Object.keys(quests.games)])].filter(Boolean),
      quests: { show: quests.show, items: quests.games[games.current] || [] },
      settings,
      teaching: teaching.map((e) => ({ text: e.text, left: teachGaps.length - e.step })),
      screen: screenSize,
      guides: list.length,
      guideList: list,
    });
  }

  // The version of this Navi and its updates, for helpers this PC trusts. null: it cannot be restarted from elsewhere.
  let navi = null;
  const mayRemote = (client) => Boolean(navi && settings.remote && client.trustedId);
  function sendNavi(client) {
    const now = mayRemote(client) ? navi : null;
    if (now === (client.navi || null)) return;
    client.navi = now;
    sendJson(client, { t: 'navi', navi: now });
  }

  function broadcastState() {
    const payload = stateMessage();
    for (const c of clients) {
      sendJson(c, payload);
      if (c.role === 'guide') sendNavi(c);
    }
    emitter.emit('state');
  }

  // Its own notes and quests come with it.
  function setGame(name) {
    if (name === games.current) return;
    games.current = name;
    saveJson(dataDir, 'games.json', games);
    if (followCard) card = hasOwn.call(notes, name) ? name : null;
    broadcastState();
  }

  function relay(sender, obj) {
    const payload = JSON.stringify(obj);
    for (const c of clients) {
      if (c !== sender) sendJson(c, payload);
    }
  }

  function broadcastAll(obj) {
    const payload = JSON.stringify(obj);
    for (const c of clients) {
      sendJson(c, payload);
    }
  }

  function say(sender, text, by) {
    lastSaid = { text, at: Date.now() };
    relay(sender, { t: 'say', text, by });
  }

  // One due hint at a time, never on top of another.
  function teachTick() {
    const now = Date.now();
    if (closed() || overlayCount() === 0 || now - lastSaid.at < teachQuiet) return;
    const entry = teaching.find((e) => e.due <= now);
    if (!entry) return;
    say(null, entry.text, entry.by);
    moveLesson(entry, 1);
  }

  function moveLesson(entry, by) {
    entry.step = Math.max(0, entry.step + by);
    if (entry.step >= teachGaps.length) teaching = teaching.filter((e) => e !== entry);
    else entry.due = Date.now() + teachGaps[entry.step];
    broadcastState();
  }

  const teachTimer = setInterval(teachTick, Math.min(5000, teachQuiet || 5000));
  teachTimer.unref();

  function reply(kind) {
    if (kind === 'help') {
      emitter.help();
      return;
    }
    if (kind !== 'ok' && kind !== 'again' && kind !== 'where') return;
    broadcastAll({ t: 'reply', kind });
    // The answer to a taught hint decides how soon it returns.
    const entry = teaching.find((e) => e.text === lastSaid.text);
    if (!entry || Date.now() - lastSaid.at > 60000) return;
    if (kind === 'ok') {
      lastSaid.text = ''; // pressing it twice counts once
      moveLesson(entry, 1);
    }
    if (kind === 'again') moveLesson(entry, -1);
  }

  function setSettings(next, names) {
    const picked = pickSettings(next, names);
    if (Object.keys(picked).every((k) => settings[k] === picked[k])) return;
    settings = { ...settings, ...picked };
    saveJson(dataDir, 'settings.json', settings);
    broadcastState();
    emitter.emit('settings', settings);
  }

  function keepMoment(text) {
    if (closed() || savingMoment || typeof saveMoment !== 'function') {
      if (!savingMoment) broadcastAll({ t: 'saved', ok: false });
      return;
    }
    savingMoment = true;
    Promise.resolve()
      .then(() => saveMoment({ text, game: card || '' }))
      .then((ok) => broadcastAll({ t: 'saved', ok: Boolean(ok) }), (err) => {
        console.warn('Could not save the moment:', err && err.message);
        broadcastAll({ t: 'saved', ok: false });
      })
      .finally(() => {
        savingMoment = false;
      });
  }

  function handleFrame(client) {
    if (client.frameInFlight) return;
    if (closed()) {
      sendJson(client, { t: 'noframe', reason: 'paused' });
      return;
    }
    if (typeof getFrame !== 'function') {
      sendJson(client, { t: 'noframe', reason: 'unavailable' });
      return;
    }
    client.frameInFlight = true;
    Promise.resolve()
      .then(() => getFrame())
      .then(
        (buf) => {
          if (client.ws.readyState !== WebSocket.OPEN) return;
          if (closed()) {
            sendJson(client, { t: 'noframe', reason: 'paused' });
          } else if (Buffer.isBuffer(buf) && buf.length > 0) {
            client.ws.send(buf, { binary: true });
          } else {
            sendJson(client, { t: 'noframe', reason: 'unavailable' });
          }
        },
        () => {
          if (client.ws.readyState === WebSocket.OPEN) {
            sendJson(client, { t: 'noframe', reason: 'unavailable' });
          }
        }
      )
      .finally(() => {
        client.frameInFlight = false;
      });
  }

  function endPairing(why) {
    if (!pairing) return;
    clearTimeout(pairing.timer);
    pairing = null;
    if (why) emitter.emit('pairing', why);
  }

  // Without a code: says which PC this is, so a helper can find it. With the right one: hands over the token.
  // The code travels in a header of our own, which a web page elsewhere cannot send without permission.
  function answerPairing(req, res, headers) {
    const send = (status, body) =>
      sendResponse(res, status, { ...headers, 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': 'no-store' }, JSON.stringify(body));
    if (!pairing) {
      send(404, { app: 'navi' });
      return;
    }
    const name = os.hostname().slice(0, 64);
    const code = req.headers['x-navi-code'];
    if (code === undefined) {
      send(200, { app: 'navi', name });
    } else if (tokensEqual(code, pairing.code)) {
      const id = req.headers['x-navi-device'];
      if (DEVICE_RE.test(id)) {
        const helper = { id, token: crypto.randomBytes(16).toString('hex'), name: deviceName(req.headers['x-navi-name']), added: Date.now() };
        dropSockets(id); // its old token ends here
        trusted = [...trusted.filter((h) => h.id !== id), helper].slice(-MAX_TRUSTED);
        saveJson(dataDir, 'trusted.json', trusted);
        send(200, { app: 'navi', name, token: helper.token, trusted: true });
      } else {
        send(200, { app: 'navi', name, token: authToken }); // Navi 0.5.0
      }
      endPairing('paired');
    } else {
      send(403, { app: 'navi' });
      pairing.tries -= 1;
      if (pairing.tries <= 0) endPairing('locked');
    }
  }

  // Nobody starts watching unnoticed. A phone that drops off for a moment is not news.
  let lastGuideAt = -Infinity;
  function announce() {
    if (guideCount() || closed() || Date.now() - lastGuideAt < 60000) return;
    for (const c of clients) {
      if (c.role === 'overlay') sendJson(c, { t: 'watching' });
    }
  }

  function dropSockets(id) {
    for (const c of clients) {
      if (c.trustedId === id) c.ws.close(4001, 'unauthorized');
    }
  }

  // Lets a trusted helper find this PC again at a new address. It learns that this is the right PC, because only that
  // one can make the proof; nobody else learns more than "Navi runs here". The token itself is never sent.
  function answerTrust(req, res, headers) {
    const nonce = req.headers['x-navi-nonce'];
    const helper = trusted.find((h) => h.id === req.headers['x-navi-device']);
    const known = helper && HEX32_RE.test(nonce);
    sendResponse(
      res,
      known ? 200 : 404,
      { ...headers, 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': 'no-store' },
      JSON.stringify(known ? { app: 'navi', proof: trustProof(helper.token, nonce) } : { app: 'navi' })
    );
  }

  const httpServer = http.createServer((req, res) => {
    const baseHeaders = {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    };

    if (req.url === '/pair' && req.headers.origin === APP_ORIGIN) {
      Object.assign(baseHeaders, { 'Access-Control-Allow-Origin': APP_ORIGIN, Vary: 'Origin' });
      if (req.method === 'OPTIONS') {
        sendResponse(res, 204, {
          ...baseHeaders,
          'Access-Control-Allow-Headers': 'X-Navi-Code, X-Navi-Device, X-Navi-Name',
          'Access-Control-Allow-Private-Network': 'true',
        });
        return;
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendResponse(res, 405, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' }, 'Method Not Allowed');
      return;
    }

    if (req.method === 'GET' && req.url === '/pair') {
      answerPairing(req, res, baseHeaders);
      return;
    }

    if (req.method === 'GET' && req.url === '/trust') {
      answerTrust(req, res, baseHeaders);
      return;
    }

    const resolved = resolveStaticFile(req.url);
    if (resolved.status !== 200) {
      const text = resolved.status === 400 ? 'Bad Request' : 'Not Found';
      sendResponse(res, resolved.status, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' }, text);
      return;
    }

    let realPublic;
    let realTarget;
    let stat;
    try {
      realPublic = fs.realpathSync(PUBLIC_DIR);
      realTarget = fs.realpathSync(resolved.target);
      const rel = path.relative(realPublic, realTarget);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        sendResponse(res, 404, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
        return;
      }
      stat = fs.statSync(realTarget);
      if (!stat.isFile()) {
        sendResponse(res, 404, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
        return;
      }
    } catch {
      sendResponse(res, 404, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
      return;
    }

    const ext = path.extname(realTarget).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      ...baseHeaders,
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    };
    if (ext === '.html') {
      headers['Content-Security-Policy'] = HTML_CSP;
    }

    if (req.method === 'HEAD') {
      sendResponse(res, 200, headers);
      return;
    }

    fs.readFile(realTarget, (err, data) => {
      if (err) {
        sendResponse(res, 404, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
        return;
      }
      sendResponse(res, 200, headers, data);
    });
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: MAX_PAYLOAD,
  });

  // ws re-emits HTTP server errors here; the listen promise below reports them.
  wss.on('error', () => {});

  wss.on('connection', (ws) => {
    const client = {
      ws,
      id: nextClientId++,
      role: null,
      name: '',
      color: null,
      authed: false,
      trustedId: null,
      frameInFlight: false,
      timer: setTimeout(() => {
        if (!client.authed) ws.close(4001, 'auth timeout');
      }, AUTH_TIMEOUT_MS),
    };

    ws.on('error', () => {});

    ws.on('close', () => {
      clearTimeout(client.timer);
      if (!client.authed) return;
      clients.delete(client);
      if (client.role === 'guide') {
        lastGuideAt = Date.now();
        broadcastState();
      } else if (client.role === 'overlay' && overlayCount() === 0) {
        boxes = {};
        setVisible(false);
      }
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;

      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        if (!client.authed) ws.close(4001, 'unauthorized');
        return;
      }
      if (!isPlainObject(msg) || typeof msg.t !== 'string') {
        if (!client.authed) ws.close(4001, 'unauthorized');
        return;
      }

      if (!client.authed) {
        const helper = msg.role === 'guide' ? trusted.find((h) => tokensEqual(msg.token, h.token)) : undefined;
        if (
          msg.t !== 'hello' ||
          (msg.role !== 'guide' && msg.role !== 'overlay') ||
          (!helper && !tokensEqual(msg.token, authToken))
        ) {
          ws.close(4001, 'unauthorized');
          return;
        }
        clearTimeout(client.timer);
        client.authed = true;
        client.role = msg.role;
        client.trustedId = helper ? helper.id : null;
        if (client.role === 'guide') announce();
        clients.add(client);
        if (client.role === 'guide') {
          broadcastState();
          if (Object.keys(boxes).length) sendJson(client, { t: 'boxes', boxes });
        } else {
          sendJson(client, stateMessage());
        }
        return;
      }

      if (client.role === 'overlay') {
        if (msg.t === 'visible' && typeof msg.on === 'boolean') {
          setVisible(msg.on);
        } else if (msg.t === 'reply') {
          reply(msg.kind); // from the controller, or the player's page
        } else if (msg.t === 'pause' && typeof msg.on === 'boolean') {
          emitter.setPaused(msg.on);
        } else if (msg.t === 'drawn' && isId(msg.id)) {
          for (const c of clients) if (c.role === 'guide') sendJson(c, { t: 'drawn', id: msg.id });
        } else if (msg.t === 'frame' && secondScreen) {
          handleFrame(client);
        } else if (msg.t === 'boxes' && isPlainObject(msg.boxes)) {
          boxes = {};
          for (const item of ITEMS) {
            const box = msg.boxes[item];
            if (Array.isArray(box) && box.length === 4 && box.every(isFiniteUnit)) boxes[item] = box;
          }
          for (const c of clients) if (c.role === 'guide') sendJson(c, { t: 'boxes', boxes });
        }
        return;
      }

      switch (msg.t) {
        case 'stroke': {
          if (closed()) return;
          const clean = validateStroke(msg);
          if (clean) relay(client, { ...clean, by: client.id });
          break;
        }
        case 'remove': {
          if (isId(msg.id)) relay(client, { t: 'remove', id: msg.id });
          break;
        }
        case 'clear': {
          relay(client, { t: 'clear' });
          break;
        }
        case 'say': {
          if (closed()) return;
          if (isText(msg.text, 200)) say(client, msg.text, client.id);
          break;
        }
        case 'cheer': {
          if (closed()) return;
          if (isText(msg.text, 40)) relay(client, { t: 'cheer', text: msg.text, by: client.id });
          break;
        }
        case 'picture': {
          if (closed()) return;
          if (typeof msg.jpeg !== 'string' || typeof msg.keep !== 'boolean' || !JPEG_RE.test(msg.jpeg)) return;
          for (const c of clients) {
            if (c.role === 'overlay') sendJson(c, { t: 'picture', jpeg: msg.jpeg, keep: msg.keep, by: client.id });
          }
          break;
        }
        case 'picture.hide': {
          relay(client, { t: 'picture.hide' });
          break;
        }
        case 'teach': {
          if (closed() || !isText(msg.text, 200)) return;
          teaching = teaching.filter((e) => e.text !== msg.text);
          if (teaching.length >= 10) teaching.shift();
          teaching.push({ text: msg.text, by: client.id, step: 0, due: Date.now() + teachGaps[0] });
          say(client, msg.text, client.id);
          broadcastState();
          break;
        }
        case 'teach.stop': {
          teaching = teaching.filter((e) => e.text !== msg.text);
          broadcastState();
          break;
        }
        case 'quests': {
          const next = validateQuests(msg);
          // The helper names the game, so a list never lands on a game that has just started.
          const game = msg.game === undefined ? games.current : msg.game;
          if (!next || (game !== '' && !isGameName(game))) return;
          quests.show = next.show;
          if (next.items.length) quests.games[game] = next.items;
          else delete quests.games[game];
          saveJson(dataDir, 'quests.json', quests);
          broadcastState();
          break;
        }
        case 'game': {
          if (msg.game !== '' && !isGameName(msg.game)) return;
          if (seenGame && msg.game) games.names[seenGame] = msg.game; // right from now on
          if (msg.game === games.current) saveJson(dataDir, 'games.json', games);
          else setGame(msg.game);
          break;
        }
        case 'layout': {
          const place = msg.place === null ? null : validatePlace(msg.place);
          if (!ITEMS.includes(msg.item) || (!place && msg.place !== null)) return;
          if (place) layout[msg.item] = place;
          else delete layout[msg.item];
          if (msg.done === true) {
            saveJson(dataDir, 'layout.json', layout);
            broadcastState();
          } else {
            // While dragging, only the screen itself needs to know.
            for (const c of clients) if (c.role === 'overlay') sendJson(c, { t: 'layout', layout });
          }
          break;
        }
        case 'settings': {
          setSettings(msg, GUIDE_SETTINGS);
          break;
        }
        case 'me': {
          if (typeof msg.name !== 'string' || msg.name.length > 20) return;
          if (msg.color !== null && !FAIRY_COLORS.includes(msg.color)) return;
          client.name = msg.name.trim();
          client.color = msg.color;
          broadcastState();
          break;
        }
        case 'remote': {
          // Not while paused: a Navi that has just started is not, and that is for the player to decide.
          if (closed() || !mayRemote(client) || !['update', 'restart'].includes(msg.action)) return;
          emitter.emit('remote', msg.action);
          break;
        }
        case 'journal': {
          if (typeof msg.text === 'string' && msg.text.length <= 120) keepMoment(msg.text);
          break;
        }
        case 'card': {
          followCard = msg.game !== null;
          if (msg.game === null) {
            if (card !== null) {
              card = null;
              broadcastState();
            }
          } else if (isGameName(msg.game) && hasOwn.call(notes, msg.game)) {
            if (card !== msg.game) {
              card = msg.game;
              broadcastState();
            }
          }
          break;
        }
        case 'hintTop': {
          if (typeof msg.on === 'boolean' && msg.on !== hintTop) {
            hintTop = msg.on;
            delete layout.hint; // top or bottom, not where it was dragged
            saveJson(dataDir, 'layout.json', layout);
            broadcastState();
          }
          break;
        }
        case 'notes.save': {
          if (!isGameName(msg.game)) return;
          const items = validateItems(msg.items);
          if (!items) return;
          notes[msg.game] = items;
          saveJson(dataDir, 'notes.json', notes);
          broadcastState();
          break;
        }
        case 'notes.delete': {
          if (!isGameName(msg.game)) return;
          if (hasOwn.call(notes, msg.game)) {
            delete notes[msg.game];
            if (card === msg.game) card = null;
            saveJson(dataDir, 'notes.json', notes);
            broadcastState();
          }
          break;
        }
        case 'frame': {
          handleFrame(client);
          break;
        }
        default:
          break;
      }
    });
  });

  Object.defineProperty(emitter, 'paused', {
    get() {
      return paused;
    },
  });

  Object.defineProperty(emitter, 'settings', {
    get() {
      return settings;
    },
  });

  Object.defineProperty(emitter, 'guides', { get: guideList });
  Object.defineProperty(emitter, 'trusted', {
    get: () => trusted.map(({ id, name, added }) => ({ id, name, added, here: [...clients].some((c) => c.trustedId === id) })),
  });
  emitter.removeTrusted = function removeTrusted(id) {
    if (!trusted.some((h) => h.id === id)) return;
    trusted = trusted.filter((h) => h.id !== id);
    saveJson(dataDir, 'trusted.json', trusted);
    dropSockets(id);
    broadcastState();
  };

  // Shows the player what a helper's mark and hint look like. False while nothing may be drawn.
  emitter.demo = function demo() {
    if (closed() || !overlayCount()) return false;
    for (const c of clients) {
      if (c.role !== 'overlay') continue;
      sendJson(c, { t: 'stroke', id: `demo-${Date.now()}`, kind: 'ping', color: '#ffd83d', points: [[0.5, 0.2]], pin: false, by: 0 });
      sendJson(c, { t: 'say', text: 'Your helper says *hello*', by: 0 });
    }
    return true;
  };
  // The game in front, from game.js. A new one brings its notes and quests; the helper's own choice stays until then.
  emitter.setSeenGame = function setSeenGame({ id, title }) {
    if (closed() || id === seenGame) return;
    seenGame = id;
    if (!hasOwn.call(games.names, id)) {
      const known = [...Object.keys(notes), ...Object.keys(quests.games), ...PACKS.map((p) => p.game)];
      games.names[id] = known.find((name) => name && sameGame(name, title)) || title;
      saveJson(dataDir, 'games.json', games);
    }
    setGame(games.names[id]);
  };
  emitter.setNavi = function setNavi(next) {
    navi = next;
    for (const c of clients) if (c.role === 'guide') sendNavi(c);
  };
  // A few words on the player's screen from Navi itself.
  emitter.tell = function tell(text) {
    for (const c of clients) if (c.role === 'overlay') sendJson(c, { t: 'say', text });
  };
  emitter.setSettings = (next) => setSettings(next);
  emitter.reply = reply;
  emitter.keepMoment = () => keepMoment('');
  emitter.token = authToken;
  emitter.port = port;

  emitter.setPaused = function setPaused(next) {
    const value = Boolean(next);
    if (value === paused) return;
    paused = value;
    if (paused) broadcastAll({ t: 'clear' });
    // Hints that came due meanwhile return one by one, not all at once.
    else teaching.forEach((e, i) => { e.due = Math.max(e.due, Date.now() + teachQuiet * (i + 1)); });
    broadcastState();
    emitter.emit('paused', paused);
  };

  emitter.setBlocked = function setBlocked(name) {
    const value = name || null;
    if (value === blocked) return;
    blocked = value;
    if (blocked) broadcastAll({ t: 'clear' });
    broadcastState();
  };

  emitter.help = function help() {
    const payload = JSON.stringify({ t: 'help' });
    for (const c of clients) {
      if (c.role === 'guide') sendJson(c, payload);
      else sendJson(c, { t: 'say', text: guideCount() ? 'Asked for help' : 'No helper is connected' });
    }
  };

  emitter.setScreen = function setScreen(next) {
    if (
      !next ||
      typeof next.w !== 'number' ||
      typeof next.h !== 'number' ||
      !Number.isFinite(next.w) ||
      !Number.isFinite(next.h) ||
      next.w <= 0 ||
      next.h <= 0
    ) {
      return;
    }
    screenSize = { w: next.w, h: next.h };
    broadcastState();
  };

  // Returns a new 6-digit code. Event 'pairing' tells how it ended: 'paired', 'locked' or 'expired'.
  emitter.openPairing = function openPairing() {
    endPairing();
    pairing = {
      code: String(crypto.randomInt(1000000)).padStart(6, '0'),
      tries: PAIR_TRIES,
      timer: setTimeout(() => endPairing('expired'), PAIR_MS),
    };
    pairing.timer.unref();
    return pairing.code;
  };
  emitter.closePairing = () => endPairing();

  emitter.close = function close() {
    endPairing();
    clearInterval(teachTimer);
    return new Promise((resolve) => {
      for (const ws of wss.clients) {
        try {
          ws.terminate();
        } catch {
          // Ignore close errors.
        }
      }
      wss.close(() => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections(); // a browser holding one open must not stall quitting
      });
    });
  };

  return new Promise((resolve, reject) => {
    const onError = (err) => {
      httpServer.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.removeListener('error', onError);
      const addr = httpServer.address();
      emitter.port = typeof addr === 'object' && addr ? addr.port : port;
      resolve(emitter);
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(port, host);
  });
}

module.exports = { createServer, trustProof, CHOICES };
