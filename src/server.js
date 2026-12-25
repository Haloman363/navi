'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { WebSocket, WebSocketServer } = require('ws');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MAX_PAYLOAD = 128 * 1024;
const AUTH_TIMEOUT_MS = 5000;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HEX32_RE = /^[0-9a-f]{32}$/i;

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

function saveNotes(dataDir, notes) {
  if (!dataDir) return;
  try {
    writeNotes(dataDir, notes);
  } catch (err) {
    // A full or read-only disk must not take the app down mid-game.
    console.warn('Could not save notes:', err.message);
  }
}

function writeNotes(dataDir, notes) {
  fs.mkdirSync(dataDir, { recursive: true });
  const notesPath = path.join(dataDir, 'notes.json');
  const tmpPath = path.join(dataDir, `notes.json.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(notes, null, 2), 'utf8');
  fs.renameSync(tmpPath, notesPath);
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

function createServer({ dataDir, token, port = 47800, host = '0.0.0.0', getFrame, screen } = {}) {
  const emitter = new EventEmitter();
  const authToken = loadOrCreateToken(dataDir, token);
  const notes = loadNotes(dataDir);

  let paused = false;
  let card = null;
  let hintTop = false;
  let visible = false;
  let screenSize =
    screen && typeof screen.w === 'number' && typeof screen.h === 'number' && screen.w > 0 && screen.h > 0
      ? { w: screen.w, h: screen.h }
      : { w: 1920, h: 1080 };

  const clients = new Set();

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

  function broadcastState() {
    const payload = JSON.stringify({
      t: 'state',
      paused,
      card,
      hintTop,
      notes,
      screen: screenSize,
      guides: guideCount(),
    });
    for (const c of clients) {
      sendJson(c, payload);
    }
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

  function handleFrame(client) {
    if (client.frameInFlight) return;
    if (paused) {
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
          if (paused) {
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

  const httpServer = http.createServer((req, res) => {
    const baseHeaders = {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    };

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendResponse(res, 405, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' }, 'Method Not Allowed');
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
      role: null,
      authed: false,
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
        broadcastState();
      } else if (client.role === 'overlay' && overlayCount() === 0) {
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
        if (
          msg.t !== 'hello' ||
          (msg.role !== 'guide' && msg.role !== 'overlay') ||
          !tokensEqual(msg.token, authToken)
        ) {
          ws.close(4001, 'unauthorized');
          return;
        }
        clearTimeout(client.timer);
        client.authed = true;
        client.role = msg.role;
        clients.add(client);
        if (client.role === 'guide') {
          broadcastState();
        } else {
          sendJson(client, {
            t: 'state',
            paused,
            card,
            hintTop,
            notes,
            screen: screenSize,
            guides: guideCount(),
          });
        }
        return;
      }

      if (client.role === 'overlay') {
        if (msg.t === 'visible' && typeof msg.on === 'boolean') {
          setVisible(msg.on);
        }
        return;
      }

      switch (msg.t) {
        case 'stroke': {
          if (paused) return;
          const clean = validateStroke(msg);
          if (clean) relay(client, clean);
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
          if (paused) return;
          if (typeof msg.text === 'string' && msg.text.length >= 1 && msg.text.length <= 200) {
            relay(client, { t: 'say', text: msg.text });
          }
          break;
        }
        case 'card': {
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
            broadcastState();
          }
          break;
        }
        case 'notes.save': {
          if (!isGameName(msg.game)) return;
          const items = validateItems(msg.items);
          if (!items) return;
          notes[msg.game] = items;
          saveNotes(dataDir, notes);
          broadcastState();
          break;
        }
        case 'notes.delete': {
          if (!isGameName(msg.game)) return;
          if (hasOwn.call(notes, msg.game)) {
            delete notes[msg.game];
            if (card === msg.game) card = null;
            saveNotes(dataDir, notes);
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

  emitter.token = authToken;
  emitter.port = port;

  emitter.setPaused = function setPaused(next) {
    const value = Boolean(next);
    if (value === paused) return;
    paused = value;
    if (paused) broadcastAll({ t: 'clear' });
    broadcastState();
  };

  emitter.help = function help() {
    const payload = JSON.stringify({ t: 'help' });
    for (const c of clients) {
      if (c.role === 'guide') sendJson(c, payload);
      else sendJson(c, { t: 'say', text: guideCount() ? 'Asked for help' : 'No guide is connected' });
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

  emitter.close = function close() {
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

module.exports = { createServer };
