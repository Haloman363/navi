'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  Menu,
  nativeImage,
  screen,
  Tray,
} = require('electron');
const QRCode = require('qrcode');
const { createServer } = require('./server');

const guideFlagIdx = process.argv.indexOf('--guide');
const isGuideMode = guideFlagIdx !== -1;

if (!isGuideMode && process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parsePairingLink(raw) {
  if (typeof raw !== 'string') return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:') return null;
  if (!u.hostname || !u.port) return null;
  if (u.username || u.password || u.search) return null;
  if (u.pathname !== '/') return null;
  const token = u.hash.startsWith('#') ? u.hash.slice(1) : '';
  if (!/^[0-9a-f]{32}$/i.test(token)) return null;
  return {
    origin: u.origin,
    token: token.toLowerCase(),
    link: `${u.origin}/#${token.toLowerCase()}`,
  };
}

function getLanIpv4Addresses() {
  const ifaces = os.networkInterfaces();
  const addrs = [];
  for (const name of Object.keys(ifaces)) {
    const list = ifaces[name];
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (info && info.family === 'IPv4' && !info.internal && info.address) {
        addrs.push(info.address);
      }
    }
  }
  return addrs;
}

function createOrbIcon() {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  const half = (size - 1) / 2;
  const isBE = os.endianness() === 'BE';

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > 1) continue;

      const core = Math.max(0, 1 - dist / 0.55);
      const glow = Math.pow(Math.max(0, 1 - dist), 1.8);
      const alpha = Math.min(1, core * 0.95 + glow * 0.65);

      const r = Math.round(90 * glow + 240 * core * core);
      const g = Math.round(215 * glow + 252 * core);
      const b = Math.round(255 * glow + 255 * core);
      const a = Math.round(Math.min(255, alpha * 255));

      const i = (y * size + x) * 4;
      if (isBE) {
        buf[i] = a;
        buf[i + 1] = Math.min(255, r);
        buf[i + 2] = Math.min(255, g);
        buf[i + 3] = Math.min(255, b);
      } else {
        // Premultiplied BGRA for Skia N32 on little-endian platforms.
        buf[i] = Math.min(255, Math.round(b * alpha));
        buf[i + 1] = Math.min(255, Math.round(g * alpha));
        buf[i + 2] = Math.min(255, Math.round(r * alpha));
        buf[i + 3] = a;
      }
    }
  }

  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function isGamescope() {
  if (process.platform !== 'linux') return false;
  if (process.env.GAMESCOPE_WAYLAND_DISPLAY) return true;
  const desktop = process.env.XDG_CURRENT_DESKTOP || '';
  return desktop.split(':').includes('gamescope');
}

function markGamescopeOverlay(win) {
  if (!isGamescope() || win.isDestroyed()) return;
  const handle = win.getNativeWindowHandle();
  if (!handle || handle.length < 4) {
    console.warn('Could not read native window handle for gamescope overlay');
    return;
  }
  const xid =
    os.endianness() === 'BE' ? handle.readUInt32BE(handle.length - 4) : handle.readUInt32LE(0);
  if (!xid) return;

  execFile(
    'xprop',
    ['-id', String(xid), '-f', 'GAMESCOPE_EXTERNAL_OVERLAY', '32c', '-set', 'GAMESCOPE_EXTERNAL_OVERLAY', '1'],
    (err) => {
      if (err) {
        console.warn('Failed to set GAMESCOPE_EXTERNAL_OVERLAY via xprop:', err.message);
      }
    }
  );
}

function blockExternalNavigation(win, allowedOrigin) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== allowedOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });
}

function primaryScreenSize() {
  const { width, height } = screen.getPrimaryDisplay().bounds;
  return { w: width, h: height };
}

async function getFrame() {
  try {
    const display = screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    const fullW = Math.max(1, Math.round(display.bounds.width * scale));
    const fullH = Math.max(1, Math.round(display.bounds.height * scale));
    const targetW = Math.min(1280, fullW);
    const targetH = Math.max(1, Math.round((fullH * targetW) / fullW));

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: targetW, height: targetH },
    });
    if (!sources.length) return null;

    const match =
      sources.find((s) => s.display_id && String(s.display_id) === String(display.id)) ||
      sources[0];
    const thumb = match.thumbnail;
    if (!thumb || thumb.isEmpty()) return null;

    const buf = thumb.toJPEG(70);
    return buf && buf.length > 0 ? buf : null;
  } catch (err) {
    console.warn('Screen capture unavailable:', err && err.message ? err.message : err);
    return null;
  }
}

function runGuideMode() {
  const guideConfigPath = path.join(app.getPath('userData'), 'guide.json');
  const cliArg = process.argv[guideFlagIdx + 1];
  const rawArg = cliArg && !cliArg.startsWith('--') ? cliArg : null;

  let guideWin = null;
  let promptWin = null;

  function loadSavedLink() {
    try {
      const data = JSON.parse(fs.readFileSync(guideConfigPath, 'utf8'));
      return parsePairingLink(data && data.link);
    } catch {
      return null;
    }
  }

  function saveLink(link) {
    try {
      fs.mkdirSync(path.dirname(guideConfigPath), { recursive: true });
      fs.writeFileSync(guideConfigPath, JSON.stringify({ link }), 'utf8');
    } catch (err) {
      console.warn('Could not save guide.json:', err.message);
    }
  }

  function openGuideWindow(parsed) {
    if (guideWin && !guideWin.isDestroyed()) {
      guideWin.close();
    }
    guideWin = new BrowserWindow({
      transparent: true,
      frame: false,
      fullscreen: true,
      alwaysOnTop: true,
      focusable: true,
      hasShadow: false,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    guideWin.setAlwaysOnTop(true, 'screen-saver');
    blockExternalNavigation(guideWin, parsed.origin);
    // Without this, a failed load leaves an invisible window over the whole desktop.
    guideWin.webContents.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: superseded by another navigation
      const dead = guideWin;
      openPromptWindow(`Could not reach ${parsed.origin}. Is Navi running on the player's PC?`);
      if (dead) dead.close();
    });
    guideWin.loadURL(`${parsed.origin}/?over=1#${parsed.token}`).catch(() => {});
    guideWin.on('closed', () => {
      guideWin = null;
    });

    globalShortcut.unregisterAll();
    try {
      const ok = globalShortcut.register('CommandOrControl+Alt+D', () => {
        if (!guideWin || guideWin.isDestroyed()) return;
        if (guideWin.isVisible()) guideWin.hide();
        else guideWin.show();
      });
      if (!ok) console.warn('Could not register global shortcut Ctrl+Alt+D');
    } catch (err) {
      console.warn('Could not register global shortcut Ctrl+Alt+D:', err.message);
    }
  }

  function renderPromptHtml(errorMessage) {
    const errHtml = errorMessage
      ? `<p class="err">${escapeHtml(errorMessage)}</p>`
      : '';
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Navi Guide</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; padding: 20px; background: #141820; color: #e8eef6; }
  h1 { font-size: 16px; margin: 0 0 8px; }
  p { font-size: 13px; color: #b7c2d0; margin: 0 0 12px; }
  p.err { color: #ff8a8a; }
  input { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #354155; background: #0d1016; color: #e8eef6; font-size: 13px; }
  button { margin-top: 10px; padding: 8px 14px; border: 0; border-radius: 6px; background: #3b82f6; color: #fff; font-size: 13px; cursor: pointer; }
</style>
</head>
<body>
  <h1>Connect to Navi</h1>
  <p>Enter the pairing link shown on the player's PC.</p>
  ${errHtml}
  <form method="GET" action="http://pair.invalid/">
    <input name="link" type="text" placeholder="http://host:47800/#token" autofocus required>
    <button type="submit">Open Guide</button>
  </form>
</body>
</html>`;
  }

  function openPromptWindow(errorMessage) {
    if (promptWin && !promptWin.isDestroyed()) {
      promptWin.focus();
      return;
    }

    promptWin = new BrowserWindow({
      width: 420,
      height: 220,
      resizable: false,
      minimizable: false,
      maximizable: false,
      autoHideMenuBar: true,
      title: 'Navi Guide',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    promptWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    promptWin.webContents.on('will-navigate', (event, navUrl) => {
      event.preventDefault();
      let submitted = null;
      try {
        const u = new URL(navUrl);
        if (u.host === 'pair.invalid') {
          submitted = u.searchParams.get('link');
        }
      } catch {
        return;
      }
      const parsed = parsePairingLink(submitted);
      if (!parsed) {
        promptWin.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(
            renderPromptHtml('Invalid link. Expected http://host:port/#<32 hex>.')
          )}`
        );
        return;
      }
      saveLink(parsed.link);
      const old = promptWin;
      promptWin = null;
      old.close();
      openGuideWindow(parsed);
    });
    promptWin.on('closed', () => {
      promptWin = null;
    });
    promptWin.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(renderPromptHtml(errorMessage))}`
    );
  }

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.whenReady().then(() => {
    if (rawArg !== null) {
      const parsed = parsePairingLink(rawArg);
      if (!parsed) {
        openPromptWindow('Invalid pairing link. Expected http://host:port/#<32 hex>.');
        return;
      }
      saveLink(parsed.link);
      openGuideWindow(parsed);
      return;
    }

    const saved = loadSavedLink();
    if (saved) {
      openGuideWindow(saved);
    } else {
      openPromptWindow();
    }
  });
}

function runHostMode() {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }

  let server = null;
  let overlay = null;
  let pairWin = null;
  let tray = null;
  let shuttingDown = false;

  function updateTrayMenu() {
    if (!tray) return;
    const paused = server ? server.paused : false;
    const menu = Menu.buildFromTemplate([
      {
        label: 'Pair a device',
        click: () => openPairWindow(),
      },
      {
        label: paused ? 'Resume' : 'Pause',
        click: () => {
          if (!server) return;
          server.setPaused(!server.paused);
          updateTrayMenu();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => app.quit(),
      },
    ]);
    tray.setContextMenu(menu);
    tray.setToolTip(paused ? 'Navi (Paused)' : 'Navi');
  }

  async function openPairWindow() {
    if (!server) return;
    if (pairWin && !pairWin.isDestroyed()) {
      pairWin.show();
      pairWin.focus();
      return;
    }

    const lanAddrs = getLanIpv4Addresses();
    const links = (lanAddrs.length ? lanAddrs : ['127.0.0.1']).map(
      (ip) => `http://${ip}:${server.port}/#${server.token}`
    );
    const items = [];
    for (let i = 0; i < links.length; i += 1) {
      const qr = await QRCode.toDataURL(links[i], { width: 200, margin: 2 });
      items.push(
        `<div class="card">
          <img src="${qr}" width="200" height="200" alt="Pairing QR code">
          <div class="row">
            <input type="text" readonly value="${escapeHtml(links[i])}">
            <a class="btn" href="http://copy.invalid/?i=${i}">Copy</a>
          </div>
        </div>`
      );
    }

    const note = lanAddrs.length
      ? 'Open or scan a link on the guide device.'
      : 'No LAN IPv4 address found; showing localhost link.';

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Pair a device</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; padding: 18px; background: #141820; color: #e8eef6; }
  h1 { font-size: 16px; margin: 0 0 6px; }
  p { font-size: 13px; color: #b7c2d0; margin: 0 0 14px; }
  .card { background: #1d2330; border-radius: 10px; padding: 14px; margin-bottom: 12px; text-align: center; }
  img { background: #fff; border-radius: 6px; display: block; margin: 0 auto 10px; }
  .row { display: flex; gap: 6px; }
  input { flex: 1; min-width: 0; padding: 6px 8px; border-radius: 6px; border: 1px solid #354155; background: #0d1016; color: #e8eef6; font-size: 12px; font-family: monospace; }
  .btn { padding: 6px 12px; border-radius: 6px; background: #3b82f6; color: #fff; text-decoration: none; font-size: 12px; line-height: 1.5; }
</style>
</head>
<body>
  <h1>Pair a device</h1>
  <p>${escapeHtml(note)}</p>
  ${items.join('\n')}
</body>
</html>`;

    pairWin = new BrowserWindow({
      width: 440,
      height: Math.min(720, 140 + links.length * 290),
      autoHideMenuBar: true,
      title: 'Pair a device',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    pairWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    pairWin.webContents.on('will-navigate', (event, navUrl) => {
      event.preventDefault();
      try {
        const u = new URL(navUrl);
        if (u.host === 'copy.invalid') {
          const idx = Number(u.searchParams.get('i'));
          if (Number.isInteger(idx) && idx >= 0 && idx < links.length) {
            clipboard.writeText(links[idx]);
          }
        }
      } catch {
        // Ignore invalid navigation.
      }
    });
    pairWin.on('closed', () => {
      pairWin = null;
    });
    pairWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  }

  function createOverlay() {
    const bounds = screen.getPrimaryDisplay().bounds;
    const origin = `http://127.0.0.1:${server.port}`;

    overlay = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      show: false,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });

    overlay.setAlwaysOnTop(true, 'screen-saver');
    overlay.setIgnoreMouseEvents(true);
    blockExternalNavigation(overlay, origin);
    overlay.loadURL(`${origin}/overlay#${server.token}`);
    overlay.once('ready-to-show', () => markGamescopeOverlay(overlay));
    overlay.on('closed', () => {
      overlay = null;
    });
    markGamescopeOverlay(overlay);

    server.on('visible', (on) => {
      if (!overlay || overlay.isDestroyed()) return;
      if (on) {
        overlay.showInactive();
        markGamescopeOverlay(overlay);
      } else {
        overlay.hide();
      }
    });

    screen.on('display-metrics-changed', () => {
      if (!overlay || overlay.isDestroyed()) return;
      const next = screen.getPrimaryDisplay().bounds;
      overlay.setBounds(next);
      if (server) server.setScreen({ w: next.width, h: next.height });
    });
  }

  function registerShortcuts() {
    const bindings = [
      ['CommandOrControl+Alt+H', () => server && server.help()],
      [
        'CommandOrControl+Alt+N',
        () => {
          if (!server) return;
          server.setPaused(!server.paused);
          updateTrayMenu();
        },
      ],
    ];
    for (const [accel, handler] of bindings) {
      try {
        const ok = globalShortcut.register(accel, handler);
        if (!ok) console.warn(`Could not register global shortcut ${accel}`);
      } catch (err) {
        console.warn(`Could not register global shortcut ${accel}:`, err.message);
      }
    }
  }

  app.on('second-instance', () => {
    openPairWindow();
  });

  app.on('window-all-closed', () => {
    // Keep running in the tray / background when the pair window closes.
  });

  app.on('before-quit', (event) => {
    if (shuttingDown || !server) return;
    event.preventDefault();
    shuttingDown = true;
    globalShortcut.unregisterAll();
    const s = server;
    server = null;
    s.close().finally(() => app.quit());
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.whenReady().then(async () => {
    const userData = app.getPath('userData');
    const isFirstLaunch = !fs.existsSync(path.join(userData, 'token'));

    try {
      server = await createServer({
        dataDir: userData,
        getFrame,
        screen: primaryScreenSize(),
      });
    } catch (err) {
      const message =
        err && err.code === 'EADDRINUSE'
          ? 'Port 47800 is already in use. Close the other Navi instance and try again.'
          : `Failed to start Navi server: ${err && err.message ? err.message : String(err)}`;
      dialog.showErrorBox('Navi', message);
      app.quit();
      return;
    }

    createOverlay();
    registerShortcuts();

    try {
      tray = new Tray(createOrbIcon());
      tray.on('click', () => openPairWindow());
      updateTrayMenu();
    } catch (err) {
      console.warn('Tray unavailable:', err && err.message ? err.message : err);
      tray = null;
    }

    if (isFirstLaunch) {
      openPairWindow().catch((err) => {
        console.warn('Could not open pair window:', err && err.message ? err.message : err);
      });
    }
  });
}

if (isGuideMode) {
  runGuideMode();
} else {
  runHostMode();
}
