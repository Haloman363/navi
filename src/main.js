'use strict';

const { execFile, spawn } = require('child_process');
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
  screen,
  shell,
  Tray,
} = require('electron');
const QRCode = require('qrcode');
const { createServer, CHOICES } = require('./server');
const { addToJournal } = require('./journal');
const { checkAntiCheat } = require('./anticheat');
const { createCapture } = require('./capture');

const guideFlagIdx = process.argv.indexOf('--guide');
const isGuideMode = guideFlagIdx !== -1;

// Second-screen mode: Navi runs on the helper's PC, and the player looks at a phone or tablet.
// Nothing of Navi runs on the player's PC.
function readSecond() {
  try {
    return JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8')).second === true;
  } catch {
    return false;
  }
}
const isSecond = !isGuideMode && readSecond();

if (!isGuideMode && process.platform === 'linux') {
  if (!isSecond) app.commandLine.appendSwitch('ozone-platform', 'x11'); // the overlay needs it
  app.commandLine.appendSwitch('enable-speech-dispatcher'); // spoken hints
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

async function getFrame(maxWidth = 1280, quality = 70) {
  try {
    const display = screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    const fullW = Math.max(1, Math.round(display.bounds.width * scale));
    const fullH = Math.max(1, Math.round(display.bounds.height * scale));
    const targetW = Math.min(maxWidth, fullW);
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

    const buf = thumb.toJPEG(quality);
    return buf && buf.length > 0 ? buf : null;
  } catch (err) {
    console.warn('Screen capture unavailable:', err && err.message ? err.message : err);
    return null;
  }
}

// Fetches a newer release in the background and installs it when Navi closes.
// Only at start, so a download never competes with a game or its stream hours later.
function checkForUpdates(onReady) {
  if (!app.isPackaged) return;
  // The portable .exe and unpacked builds have nothing to install over.
  if (process.env.PORTABLE_EXECUTABLE_DIR || (process.platform === 'linux' && !process.env.APPIMAGE)) return;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.allowPrerelease = true; // every release so far is a preview
  autoUpdater.on('error', (err) => console.warn('Update check failed:', err && err.message));
  autoUpdater.on('update-downloaded', (info) => onReady(info.version, () => autoUpdater.quitAndInstall()));
  autoUpdater.checkForUpdates().catch(() => {}); // reported by 'error'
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
  body { font-family: 'Alegreya Sans', 'Trebuchet MS', system-ui, sans-serif; margin: 0; padding: 20px; background: #123a2c; color: #fdf6d8; }
  h1 { font-size: 16px; margin: 0 0 8px; }
  p { font-size: 13px; color: #c9d6b8; margin: 0 0 12px; }
  p.err { color: #ff8a8a; }
  input { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #e9c75a; background: #081f19; color: #fdf6d8; font-size: 13px; }
  button { margin-top: 10px; padding: 8px 14px; border: 0; border-radius: 6px; background: #e9c75a; color: #0b2a22; font-size: 13px; cursor: pointer; }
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
    checkForUpdates(() => {});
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
  let update = null; // { version, install }
  const journalDir = () => path.join(app.getPath('pictures'), 'Navi Journal');

  let capture = null; // second-screen mode only

  // How to start this same program again.
  function self() {
    const file = process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    return { file, args: app.isPackaged ? [] : [app.getAppPath()] };
  }

  function switchMode() {
    if (!server) return;
    server.setSettings({ second: !isSecond });
    const { file, args } = self();
    app.relaunch({ execPath: file, args });
    app.quit();
  }

  function drawOverMoonlight() {
    if (!server) return;
    const { file, args } = self();
    const child = spawn(file, [...args, '--guide', `http://127.0.0.1:${server.port}/#${server.token}`], { detached: true, stdio: 'ignore' });
    child.on('error', (err) => console.warn('Could not open the drawing window:', err.message));
    child.unref();
  }

  // Closes everything an anti-cheat might object to while one is running.
  let looking = false;
  let clearChecks = 0;
  let safeName = null;
  async function lookForAntiCheat() {
    if (looking || !server) return;
    looking = true;
    const found = server.settings.safe ? await checkAntiCheat() : null;
    looking = false;
    if (!server || found === undefined) return;
    clearChecks = found ? 0 : clearChecks + 1;
    if (found === safeName || (!found && safeName && server.settings.safe && clearChecks < 2)) return; // a restart is not the end
    safeName = found;
    server.setBlocked(found);
    if (found) {
      globalShortcut.unregisterAll();
      if (overlay) overlay.destroy();
    } else {
      createOverlay();
      registerShortcuts();
    }
    updateTrayMenu();
  }

  async function saveMoment({ text, game }) {
    const jpeg = capture ? await capture.frame(Infinity, 0.9) : await getFrame(Infinity, 90);
    if (!jpeg) return false;
    addToJournal(journalDir(), { jpeg, text, game });
    return true;
  }

  function openJournal() {
    const index = path.join(journalDir(), 'index.html');
    if (fs.existsSync(index)) shell.openPath(index);
    else dialog.showMessageBox({ title: 'Navi', message: 'The adventure journal is empty.', detail: 'Press Ctrl+Alt+J during a game to save the first moment.' });
  }

  // A menu of radio buttons for one setting.
  function choose(label, name) {
    return {
      label,
      submenu: CHOICES[name].map((value) => ({
        label: value[0].toUpperCase() + value.slice(1),
        type: 'radio',
        checked: server.settings[name] === value,
        click: () => server && server.setSettings({ [name]: value }),
      })),
    };
  }

  function toggle(label, name) {
    return {
      label,
      type: 'checkbox',
      checked: server.settings[name],
      click: (item) => server && server.setSettings({ [name]: item.checked }),
    };
  }

  function updateTrayMenu() {
    if (!tray || !server) return;
    const paused = server.paused;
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
      ...(isSecond
        ? [
            { label: 'Draw over Moonlight on this PC', click: drawOverMoonlight },
            { label: 'Choose the game window again', click: () => capture && capture.choose() },
          ]
        : []),
      ...(safeName ? [{ label: `Safe mode: ${safeName} is running`, enabled: false }] : []),
      ...(isSecond ? [] : [
      { type: 'separator' },
      { label: 'Ask for help (Ctrl+Alt+H)', click: () => server && server.help() },
      { label: 'Got it (Ctrl+Alt+G)', click: () => server && server.reply('ok') },
      { label: 'Show me again (Ctrl+Alt+A)', click: () => server && server.reply('again') },
      { label: 'Where? (Ctrl+Alt+W)', click: () => server && server.reply('where') },
      ]),
      { type: 'separator' },
      { label: 'Save this moment (Ctrl+Alt+J)', click: () => server && server.keepMoment() },
      { label: 'Open adventure journal', click: openJournal },
      { type: 'separator' },
      {
        label: 'Fairy',
        submenu: [choose('Colour', 'color'), choose('Trail', 'trail'), choose('Sound', 'sound')],
      },
      toggle('Read hints aloud', 'voice'),
      ...(isSecond ? [] : [toggle('Reply with the controller (View + D-pad)', 'pad'), toggle('Safe mode when anti-cheat runs', 'safe')]),
      { label: 'Second-screen mode (run Navi on the helper\'s PC)', type: 'checkbox', checked: isSecond, click: switchMode },
      toggle('Update automatically', 'updates'),
      ...(update ? [{ label: `Restart to update to ${update.version}`, click: update.install }] : []),
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => app.quit(),
      },
    ]);
    tray.setContextMenu(menu);
    tray.setToolTip(safeName ? `Navi (Safe mode: ${safeName})` : paused ? 'Navi (Paused)' : 'Navi');
  }

  async function openPairWindow() {
    if (!server) return;
    if (pairWin && !pairWin.isDestroyed()) {
      pairWin.show();
      pairWin.focus();
      return;
    }

    const lanAddrs = getLanIpv4Addresses();
    const hosts = lanAddrs.length ? lanAddrs : ['127.0.0.1'];
    const pages = isSecond ? [['For the player\'s phone or tablet', 'player'], ['For you and other helpers', '']] : [['', '']];
    const links = pages.flatMap(([, page]) => hosts.map((ip) => `http://${ip}:${server.port}/${page}#${server.token}`));
    const items = [];
    for (let i = 0; i < links.length; i += 1) {
      const qr = await QRCode.toDataURL(links[i], { width: 200, margin: 2 });
      items.push(
        `${pages[i / hosts.length] && pages[i / hosts.length][0] ? `<h2>${escapeHtml(pages[i / hosts.length][0])}</h2>` : ''}<div class="card">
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
  body { font-family: 'Alegreya Sans', 'Trebuchet MS', system-ui, sans-serif; margin: 0; padding: 18px; background: #123a2c; color: #fdf6d8; }
  h1 { font-size: 16px; margin: 0 0 6px; }
  h2 { font-size: 15px; margin: 0 0 8px; color: #e9c75a; }
  .mode a { color: #7fe0ff; }
  p { font-size: 13px; color: #c9d6b8; margin: 0 0 14px; }
  .card { background: #0b2a22; border-radius: 10px; padding: 14px; margin-bottom: 12px; text-align: center; }
  img { background: #fff; border-radius: 6px; display: block; margin: 0 auto 10px; }
  .row { display: flex; gap: 6px; }
  input { flex: 1; min-width: 0; padding: 6px 8px; border-radius: 6px; border: 1px solid #e9c75a; background: #081f19; color: #fdf6d8; font-size: 12px; font-family: monospace; }
  .btn { padding: 6px 12px; border-radius: 6px; background: #e9c75a; color: #0b2a22; text-decoration: none; font-size: 12px; line-height: 1.5; }
</style>
</head>
<body>
  <h1>Pair a device</h1>
  <p>${escapeHtml(note)}</p>
  ${items.join('\n')}
  <p class="mode">${isSecond
    ? 'Second-screen mode is on: run this on the helper\'s PC, next to Moonlight. <a href="http://copy.invalid/?mode=1">Go back to the overlay</a>'
    : 'Playing online with anti-cheat? Run Navi on the helper\'s PC instead, and <a href="http://copy.invalid/?mode=1">use second-screen mode</a>.'}</p>
</body>
</html>`;

    pairWin = new BrowserWindow({
      width: 440,
      height: Math.min(720, 200 + links.length * 290),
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
          if (u.searchParams.has('mode')) {
            switchMode();
            return;
          }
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

  }

  function followServer() {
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
      ['CommandOrControl+Alt+G', () => server && server.reply('ok')],
      ['CommandOrControl+Alt+A', () => server && server.reply('again')],
      ['CommandOrControl+Alt+W', () => server && server.reply('where')],
      ['CommandOrControl+Alt+J', () => server && server.keepMoment()],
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
      if (isSecond && /[HGAW]$/.test(accel)) continue; // the player has buttons for these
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
        getFrame: () => (capture ? capture.frame() : getFrame()),
        saveMoment,
        screen: isSecond ? undefined : primaryScreenSize(),
        secondScreen: isSecond,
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

    if (isSecond) {
      capture = createCapture((size) => server && server.setScreen(size));
      registerShortcuts();
    } else {
      followServer();
      // Look before the overlay opens for the first time.
      await lookForAntiCheat();
      if (!server) return;
      if (!safeName) {
        createOverlay();
        registerShortcuts();
      }
      setInterval(lookForAntiCheat, 10000);
    }
    server.on('settings', updateTrayMenu);
    server.on('paused', updateTrayMenu);
    if (server.settings.updates) {
      checkForUpdates((version, install) => {
        update = { version, install };
        updateTrayMenu();
      });
    }

    try {
      tray = new Tray(path.join(__dirname, '..', 'public', 'tray.png'));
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
