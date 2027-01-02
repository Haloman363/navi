'use strict';

const { execFile, execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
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
  ipcMain,
  Menu,
  protocol,
  screen,
  shell,
  Tray,
} = require('electron');
const QRCode = require('qrcode');
const { createServer, CHOICES } = require('./server');
const { addToJournal } = require('./journal');
const { checkAntiCheat } = require('./anticheat');
const { createCapture } = require('./capture');
const { watchGame } = require('./game');
const { followWindow } = require('./follow');
const { createAutostart } = require('./autostart');
const { findPlayers, findTrusted, lanAddresses, pair } = require('./find');
const { cleanEnv, findMoonlight, listApps, startStream } = require('./moonlight');
const { isHomeAddress } = require('../public/navi');

const guideFlagIdx = process.argv.indexOf('--guide');

const dataFile = (name) => path.join(app.getPath('userData'), name);

function readJson(name) {
  try {
    const value = JSON.parse(fs.readFileSync(dataFile(name), 'utf8'));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function writeJson(name, value) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(dataFile(name), JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    console.warn(`Could not save ${name}:`, err.message);
  }
}

// Out of sight: started together with the PC, or again by a helper, who may not cover the game with a window.
// An update starts Navi without arguments, so that leaves a file.
const QUIET_FILE = 'quiet.json';
const quiet = process.argv.includes('--quiet') || Date.now() - readJson(QUIET_FILE).at < 5 * 60000;
fs.rmSync(dataFile(QUIET_FILE), { force: true });

// Who sits at this PC, and which introductions they have seen: { role, welcomed: { player, helper } }
function setRole(role) {
  writeJson('role.json', { ...readJson('role.json'), role });
}
const wasWelcomed = (role) => Object(readJson('role.json').welcomed)[role] === true;
function setWelcomed(role, done) {
  const all = readJson('role.json');
  writeJson('role.json', { ...all, welcomed: { ...Object(all.welcomed), [role]: done } });
}

// Second-screen mode: Navi runs on the helper's PC, and the player looks at a phone or tablet.
// Nothing of Navi runs on the player's PC.
const isSecond = guideFlagIdx === -1 && readJson('settings.json').second === true;

if (process.platform === 'linux') app.commandLine.appendSwitch('enable-speech-dispatcher'); // spoken hints

// While someone plays, none of Navi's windows is in front, and Windows then gives it what the game leaves over: marks
// came up to 0.4 s late. Navi needs very little, but it needs it at once.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
if (process.platform === 'win32') app.commandLine.appendSwitch('disable-features', 'UseEcoQoSForBackgroundProcess,CalculateNativeWinOcclusion');
function comeFirst() {
  if (process.platform !== 'win32') return;
  for (const { pid } of app.getAppMetrics()) {
    try {
      os.setPriority(pid, os.constants.priority.PRIORITY_HIGH);
    } catch {
      // It has just ended.
    }
  }
}

// Whatever started Navi may have stopped listening; that is no reason to stop too.
for (const out of [process.stdout, process.stderr]) out.on('error', () => {});

// Some launchers, such as Gear Lever, can start programs without telling them where the desktop is. Navi would then
// quit without a word, so it asks systemd. Returns true if that helped.
function findDesktop() {
  if (process.platform !== 'linux' || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return false;
  try {
    const known = execFileSync('systemctl', ['--user', 'show-environment'], { encoding: 'utf8', timeout: 3000 });
    for (const line of known.split('\n')) {
      const m = /^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP)=([\w./:-]+)$/.exec(line);
      if (m) process.env[m[1]] = m[2];
    }
  } catch {
    // No systemd: nothing more to try.
  }
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}
const foundDesktop = findDesktop();

// The overlay, and the drawing window over Moonlight, can only stay on top under X11 or XWayland. Electron chooses
// before this file runs, so appendSwitch comes too late: windows would never be drawn. Hence a second start.
const wrongDisplay =
  process.platform === 'linux' &&
  !isSecond &&
  Boolean(process.env.DISPLAY) &&
  (Boolean(process.env.WAYLAND_DISPLAY) || process.env.XDG_SESSION_TYPE === 'wayland') &&
  !process.argv.some((arg) => arg.startsWith('--ozone-platform='));

// How to start this same program again.
function self() {
  const file = process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  return { file, args: app.isPackaged ? [] : [app.getAppPath()] };
}

// app.relaunch() leaves an AppImage hanging while it mounts itself, so Linux starts the new copy directly.
function startAgain(args) {
  const { file } = self();
  if (process.platform === 'linux') spawn(file, args, { detached: true, stdio: 'inherit' }).unref();
  else app.relaunch({ execPath: file, args });
}

function restart(extra = []) {
  if (process.platform === 'linux') {
    app.once('quit', () => {
      app.releaseSingleInstanceLock();
      startAgain([...self().args, ...extra]);
    });
  } else {
    startAgain([...self().args, ...extra]);
  }
  app.quit();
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

// The helper's drawing tools are this Navi's own, whatever version the player has: navi://app/ is the folder public.
// Not marked as secure, or the page could not reach the player's plain ws:// address.
const TOOLS = 'navi://app/';
const PUBLIC = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
protocol.registerSchemesAsPrivileged([{ scheme: 'navi', privileges: { standard: true, supportFetchAPI: true } }]);
function serveTools() {
  protocol.handle('navi', (request) => {
    const { host, pathname } = new URL(request.url);
    const name = pathname === '/' ? 'guide.html' : pathname.slice(1);
    const type = TYPES[path.extname(name)];
    if (host !== 'app' || !type || !/^(fonts\/)?[\w.-]+$/.test(name)) return new Response('', { status: 404 });
    try {
      return new Response(fs.readFileSync(path.join(PUBLIC, name)), { headers: { 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src ws:" } });
    } catch {
      return new Response('', { status: 404 });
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

// Fetches a newer release and installs it when Navi closes. Looks at start and then every few hours, but only while idle()
// says so: a download must not compete with a game or its stream. The button in Settings always looks.
// status: '', 'checking', 'loading' (percent), 'newest', 'failed', 'ready' (version, install, manual) or 'never'.
const updates = { status: '', onChange: null, idle: null, updater: null };
function setUpdate(next) {
  Object.assign(updates, next);
  updates.onChange();
}
const updateState = () => ({ status: updates.status, percent: updates.percent, version: updates.version, manual: updates.manual });

function lookForUpdate() {
  if (!updates.updater || ['checking', 'loading', 'ready'].includes(updates.status)) return;
  setUpdate({ status: 'checking' });
  updates.updater.checkForUpdates().then((result) => {
    if (!result && updates.status === 'checking') setUpdate({ status: 'failed' });
  }, () => {}); // reported by 'error'
}

// Calling this again, after a change of role, replaces both functions.
function followUpdates(onChange, idle) {
  const first = !updates.onChange;
  Object.assign(updates, { onChange, idle });
  if (!first) return;
  // Unpacked builds have nothing to install over.
  if (!app.isPackaged || (process.platform === 'linux' && !process.env.APPIMAGE)) {
    updates.status = 'never';
    return;
  }
  const { autoUpdater } = require('electron-updater');
  const manual = Boolean(process.env.PORTABLE_EXECUTABLE_DIR); // the portable .exe cannot replace itself
  updates.updater = autoUpdater;
  autoUpdater.allowPrerelease = true; // every release so far is a preview
  autoUpdater.autoDownload = !manual;
  autoUpdater.on('error', (err) => {
    console.warn('Update check failed:', err && err.message);
    if (updates.status !== 'ready') setUpdate({ status: 'failed' });
  });
  autoUpdater.on('update-not-available', () => setUpdate({ status: 'newest' }));
  autoUpdater.on('update-available', ({ version }) => setUpdate(manual
    ? { status: 'ready', version, manual, install: () => shell.openExternal('https://haloman363.github.io/navi/') }
    : { status: 'loading', percent: 0, version }));
  autoUpdater.on('download-progress', ({ percent }) => {
    const whole = Math.floor(percent);
    if (whole !== updates.percent) setUpdate({ percent: whole });
  });
  autoUpdater.on('update-downloaded', ({ version }) => setUpdate({ status: 'ready', version, install: (silent = false) => autoUpdater.quitAndInstall(silent, true) }));
  const look = () => updates.idle() && lookForUpdate();
  look();
  setInterval(look, 4 * 60 * 60 * 1000);
}

// The button: installs what is ready, or looks for something newer.
function update() {
  if (updates.status === 'ready') updates.install();
  else lookForUpdate();
}

// Navi's own window, the same for the player and the helper.
let lastPlace = null; // so it stays where it was when the role changes
function createWindow() {
  const win = new BrowserWindow({
    width: 880,
    height: 620,
    ...lastPlace,
    minWidth: 720,
    minHeight: 520,
    autoHideMenuBar: true,
    backgroundColor: '#161918',
    title: 'Navi',
    icon: path.join(__dirname, '..', 'public', 'tray.png'),
    webPreferences: {
      preload: path.join(__dirname, 'home-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, 'home.html'));
  return win;
}

// Lets that window, and no other, run these actions.
function handleActions(getWindow, actions) {
  ipcMain.handle('home', (event, action, arg) => {
    const win = getWindow();
    if (!win || event.sender !== win.webContents || !Object.hasOwn(actions, action)) return undefined;
    return actions[action](arg);
  });
}

// The first question, and everything on the helper's PC.
function runHome() {
  const cliArg = guideFlagIdx === -1 ? undefined : process.argv[guideFlagIdx + 1];
  const rawLink = cliArg && !cliArg.startsWith('--') ? cliArg : null;

  // With --guide, Navi may be running already, as the player's side or in second-screen mode.
  if (guideFlagIdx === -1 && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  let role = guideFlagIdx === -1 ? readJson('role.json').role : 'helper';
  // { link, name, trusted, known, device, app, size, rate, moonlight }. known: every PC paired with, { link, name, trusted }
  let saved = readJson('guide.json');
  if (!/^[0-9a-f]{16}$/.test(saved.device)) saved.device = crypto.randomBytes(8).toString('hex');
  saved.known = (Array.isArray(saved.known) ? saved.known : [saved]).filter((k) => k && parsePairingLink(k.link)).map(({ link, name, trusted }) => ({ link, name: String(name || 'Their PC'), trusted: trusted === true }));
  let finding = false; // looking for a trusted PC
  let error = '';
  let homeWin = null;
  let guideWin = null;
  let controlling = false; // their PC, with the helper's own mouse
  let becomingPlayer = false;
  let tray = null;
  let stream = null; // the Moonlight that Navi started
  let streamAgain = false;
  let stopped = false; // on purpose
  let watching = ''; // 'starting' or 'on'
  const autostart = createAutostart(app);

  const isPaired = () => Boolean(parsePairingLink(saved.link));
  let page = isPaired() ? 'watch' : 'connection';
  let touring = !isPaired() && !wasWelcomed('helper');
  // Whoever has not had the introduction gets it from the start, even if an older Navi knows their role.
  if (guideFlagIdx === -1 && (role === 'helper' ? touring : true)) role = undefined;

  function state() {
    if (role !== 'helper') return { view: 'choose', version: app.getVersion() };
    const parsed = parsePairingLink(saved.link);
    return {
      view: 'app',
      toolbar: true, // this Navi can arrange it
      role,
      page,
      tour: touring,
      error,
      watching,
      finding,
      known: saved.known.map((k) => ({ name: k.name, address: new URL(k.link).hostname, current: k.link === saved.link })),
      paired: Boolean(parsed),
      name: String(saved.name || 'the player'),
      address: parsed ? new URL(parsed.link).hostname : '',
      app: saved.app,
      size: saved.size || '',
      rate: saved.rate || '',
      windowed: saved.windowed === true,
      settings: { updates: readJson('settings.json').updates !== false, autostart: autostart.on },
      version: app.getVersion(),
      update: updateState(),
    };
  }

  function sendState() {
    if (homeWin) homeWin.webContents.send('state', state());
    updateTray();
  }

  // The way back to the tools when they are hidden and the shortcut does not reach Navi.
  function updateTray() {
    if (role !== 'helper' || rawLink) return;
    try {
      if (!tray) {
        tray = new Tray(path.join(__dirname, '..', 'public', 'tray.png'));
        tray.setToolTip('Navi');
        tray.on('click', () => showAgain());
      }
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Show the drawing tools', enabled: Boolean(guideWin), click: () => showAgain() },
        { label: 'Hide the drawing tools', enabled: Boolean(guideWin), click: () => guideWin && guideWin.hide() },
        { label: 'Stop the stream', enabled: Boolean(stream), click: () => actions.stop() },
        { type: 'separator' },
        {
          label: 'Open Navi',
          click: () => {
            if (guideWin && guideWin.isFullScreen()) guideWin.hide(); // or it would lie on top and take the clicks
            showHome();
          },
        },
        { label: 'Quit', click: () => app.quit() },
      ]));
    } catch (err) {
      console.warn('Tray unavailable:', err.message);
    }
  }

  function save(change) {
    saved = { ...saved, ...change };
    // The link of this PC's own second-screen mode is not the one to come back to.
    if (!/^http:\/\/127\.0\.0\.1:/.test(saved.link || '')) writeJson('guide.json', saved);
  }

  function showHome(message = '') {
    if (becomingPlayer) return;
    error = message;
    if (message) page = isPaired() ? 'watch' : 'connection';
    updateTray();
    if (homeWin && !homeWin.isDestroyed()) {
      sendState();
      homeWin.show();
      homeWin.focus();
      return;
    }
    homeWin = createWindow();
    homeWin.on('closed', () => {
      homeWin = null;
    });
  }

  function pairWith(link, name, trusted = false) {
    const known = saved.known.filter((k) => k.name !== name && k.link !== link);
    save({ link, name, trusted, app: undefined, known: [...known, { link, name, trusted }] });
    page = 'watch';
    showHome();
  }

  // Makes sure a PC that trusts us is where we think it is. Resolves to { error } if not.
  async function reach() {
    if (!saved.trusted) return {};
    if (finding) return { error: 'Still looking for their PC.' };
    const { link, name } = saved;
    finding = true;
    sendState();
    const found = await findTrusted(link, saved.device);
    finding = false;
    if (saved.link !== link) return { error: '' }; // another PC was chosen meanwhile
    if (found.link && found.link !== link) save({ link: found.link, known: saved.known.map((k) => (k.link === link ? { ...k, link: found.link } : k)) });
    sendState();
    if (found.link) return {};
    return {
      error: found.removed
        ? `${name} no longer lets this PC in. Connect to it again with new numbers.`
        : `Could not find ${name}. Is it on, with Navi open?`,
    };
  }

  async function reachThen(open) {
    const { error: problem } = await reach();
    if (problem !== undefined) return { error: problem };
    open();
    return {};
  }

  // size: the stream's, when Navi started it. pid: that Moonlight, when it has a window of its own to follow.
  // editing: only to arrange the bar, without a connection.
  function openGuide(over, size, pid, editing = false) {
    const parsed = parsePairingLink(saved.link);
    if (!parsed && !editing) return;
    globalShortcut.unregisterAll();
    const old = guideWin;
    guideWin = null;
    if (old) old.destroy();
    const place = homeWin ? screen.getDisplayMatching(homeWin.getBounds()).bounds : screen.getPrimaryDisplay().bounds;
    const win = new BrowserWindow({
      ...(over
        ? { ...place, transparent: true, frame: false, hasShadow: false, ...(pid ? { show: false, skipTaskbar: true, resizable: false } : { fullscreen: true, alwaysOnTop: true }) }
        : { width: 1200, height: 800, autoHideMenuBar: true, backgroundColor: '#161918' }),
      title: 'Navi',
      icon: path.join(__dirname, '..', 'public', 'tray.png'),
      webPreferences: {
        ...(over
          ? {
              preload: path.join(__dirname, 'guide-preload.js'),
              additionalArguments: [
                ...(size ? ['--navi-streaming'] : []),
                ...(!pid && screen.getAllDisplays().length > 1 ? ['--navi-monitors'] : []),
              ],
            }
          : {}),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    guideWin = win;
    controlling = false;
    if (over && !pid) win.setAlwaysOnTop(true, 'screen-saver');
    updateTray();
    // A name that is no home address is one the page refuses to call itself; then it comes from the player's PC.
    const host = parsed && new URL(parsed.link).host;
    const own = editing || isHomeAddress(host);
    blockExternalNavigation(win, own ? null : parsed.origin);
    let failed = '';
    win.on('closed', () => {
      if (guideWin !== win) return;
      guideWin = null;
      globalShortcut.unregisterAll();
      if (stream) {
        // onEnd brings the launcher back
        if (failed) error = failed;
        stream.stop();
        return;
      }
      if (rawLink && !failed) app.quit(); // opened just to draw
      else showHome(failed);
    });
    // Without this, a failed load leaves an invisible window over the whole desktop.
    win.webContents.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: superseded by another navigation
      failed = 'Could not reach their PC. Is Navi running there? Then try again.';
      win.destroy();
    });
    const query = editing ? '?over=1&stream=1920x1080&edit=1' : over ? `?over=1${size ? `&stream=${size.w}x${size.h}` : ''}` : '';
    win.loadURL(editing ? TOOLS + query : own ? `${TOOLS}${query}#${parsed.token}@${host}` : `${parsed.origin}/${query}#${parsed.token}`).catch(() => {});
    if (homeWin) homeWin.hide();
    if (!over) return;

    // An active fullscreen window outranks "always on top", and Moonlight takes the focus as it opens.
    // So the tools ask for it, now and until the stream has settled.
    let asks = 0;
    if (pid) follow(win, pid);
    const claim = pid ? null : setInterval(() => {
      asks += 1;
      if (win.isDestroyed() || asks > 8) {
        clearInterval(claim);
      } else if (win.isVisible() && !win.isFocused()) {
        win.moveTop();
        win.focus();
      }
    }, 400);

    try {
      const ok = globalShortcut.register('CommandOrControl+Alt+D', () => {
        if (win.isDestroyed()) return;
        if (controlling) showAgain();
        else if (win.isVisible()) win.hide();
        else win.show();
      });
      if (!ok) console.warn('Could not register global shortcut Ctrl+Alt+D');
    } catch (err) {
      console.warn('Could not register global shortcut Ctrl+Alt+D:', err.message);
    }
  }

  // Keeps the drawing window over Moonlight's window.
  function follow(win, pid) {
    let found = false;
    let away = false; // hidden together with Moonlight, not by the helper
    const own = () => win.getNativeWindowHandle().readUInt32LE(0);
    const stop = followWindow({ pid, own: () => (win.isDestroyed() ? 0 : own()) }, (place) => {
      if (win.isDestroyed()) return;
      if (!place) {
        if (found && win.isVisible()) {
          away = true;
          win.hide();
        }
        return;
      }
      const pixels = { x: place.x, y: place.y, width: place.width, height: place.height };
      const scale = screen.getPrimaryDisplay().scaleFactor;
      const bounds = process.platform === 'win32'
        ? screen.screenToDipRect(null, pixels)
        : Object.fromEntries(Object.entries(pixels).map(([k, v]) => [k, Math.round(v / scale)]));
      win.setBounds(bounds);
      if (win.isAlwaysOnTop() !== place.front) win.setAlwaysOnTop(place.front, 'screen-saver'); // or it would cover other programs
      if (!found) {
        found = true;
        clearTimeout(lost);
        win.show();
        win.focus();
      } else if (away) {
        away = false;
        win.showInactive();
      }
      win.setBounds(bounds); // some desktops choose a place of their own for a window that has just opened
    });
    // Not every system tells. Then the tools cover the screen, and are lined up with the picture by hand.
    const lost = setTimeout(() => {
      if (!found && guideWin === win) openGuide(true);
    }, 8000);
    win.on('closed', () => {
      clearTimeout(lost);
      stop();
    });
  }

  async function watch() {
    const parsed = parsePairingLink(saved.link);
    if (!parsed || stream) return {};
    const command = await findMoonlight(saved.moonlight);
    if (!command) return { error: 'Moonlight was not found on this PC.' };
    if (stream) return {};
    const name = saved.app || 'Desktop';
    error = '';
    stopped = false;
    watching = 'starting';
    const mine = startStream(command, new URL(parsed.link).hostname, name, saved, {
      onReady(size) {
        watching = 'on';
        openGuide(true, size, saved.windowed ? mine.pid : undefined);
        sendState();
      },
      onEnd(why) {
        if (stream !== mine) return;
        const started = watching === 'on';
        stream = null;
        watching = '';
        const old = guideWin;
        guideWin = null;
        if (old) old.destroy();
        if (becomingPlayer) return;
        globalShortcut.unregisterAll();
        if (streamAgain) {
          streamAgain = false;
          watch().then((result) => result.error && showHome(result.error));
          return;
        }
        showHome(error || (started || stopped ? '' : why || 'Moonlight closed before the stream started.'));
      },
    });
    stream = mine;
    sendState();
    return {};
  }

  // While the helper controls their PC, the window is cut down to its bar, and Moonlight gets the mouse everywhere else.
  function control(parts) {
    if (!guideWin) return;
    const numbers = (p) => p && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(p[k]) && Math.abs(p[k]) < 20000);
    const shape = (Array.isArray(parts) ? parts : []).filter(numbers).slice(0, 10)
      .map((p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), width: Math.ceil(p.width), height: Math.ceil(p.height) }));
    guideWin.setShape(shape);
    if (controlling && !shape.length) {
      guideWin.show();
      guideWin.moveTop();
      guideWin.focus();
    }
    controlling = shape.length > 0;
  }

  // From the buttons on the drawing page
  const tools = {
    hide: () => guideWin.hide(),
    stop: () => actions.stop(),
    restart() {
      if (!stream) return;
      streamAgain = true;
      stream.stop();
    },
    monitor() {
      const all = screen.getAllDisplays();
      const now = screen.getDisplayMatching(guideWin.getBounds()).id;
      const next = all[(all.findIndex((d) => d.id === now) + 1) % all.length];
      guideWin.setFullScreen(false);
      guideWin.setBounds(next.bounds);
      guideWin.setFullScreen(true);
    },
  };

  const STOP_FIRST = 'Stop the stream first.';
  const actions = {
    async apps() {
      const parsed = parsePairingLink(saved.link);
      const command = await findMoonlight(saved.moonlight);
      if (!command) return { missing: true };
      return parsed ? listApps(command, new URL(parsed.link).hostname) : {};
    },
    async watch({ app: name, size, rate, windowed }) {
      if (typeof name !== 'string' || !name || name.startsWith('-') || name.length > 200) return { error: 'Choose what to watch.' };
      if (name !== 'Desktop' && name !== saved.app) {
        const choice = dialog.showMessageBoxSync(homeWin, {
          title: 'Navi',
          message: `Start ${name} on their PC?`,
          detail: 'If they are already playing something, choose Desktop instead: it shows whatever is on their screen.',
          buttons: ['Start', 'Cancel'],
          cancelId: 1,
        });
        if (choice !== 0) return {};
      }
      save({ app: name, size: String(size || ''), rate: String(rate || ''), windowed: windowed === true });
      const { error: problem } = await reach();
      return problem === undefined ? watch() : { error: problem };
    },
    stop() {
      stopped = true;
      if (stream) stream.stop();
    },
    async moonlight() {
      const command = await findMoonlight(saved.moonlight);
      if (!command) return { error: 'Moonlight was not found on this PC.' };
      const child = spawn(command[0], command.slice(1), { detached: true, stdio: 'ignore', env: cleanEnv() });
      child.on('error', (err) => showHome(err.message));
      child.unref();
      return {};
    },
    // Where Moonlight is, in words
    async where() {
      const command = await findMoonlight(saved.moonlight);
      return { path: command && (command.length > 1 ? 'Installed with Flatpak' : command[0]) };
    },
    install: () => shell.openExternal('https://moonlight-stream.org'),
    async locate() {
      const { filePaths } = await dialog.showOpenDialog(homeWin, { title: 'Where is Moonlight?', properties: ['openFile'] });
      if (filePaths[0]) save({ moonlight: filePaths[0] });
      return { changed: Boolean(filePaths[0]) };
    },
    state,
    tour(on) {
      touring = on === true;
      if (!touring) {
        setWelcomed('helper', true);
        page = isPaired() ? 'watch' : 'connection';
      }
      sendState();
    },
    go(to) {
      if (!['watch', 'connection', 'settings'].includes(to)) return;
      page = to;
      error = '';
      sendState();
    },
    set({ name, value }) {
      if (name === 'autostart') autostart.set(value === true);
      if (name === 'updates' && typeof value === 'boolean') writeJson('settings.json', { ...readJson('settings.json'), updates: value });
      sendState();
    },
    update,
    show: () => showAgain(),
    find: () => findPlayers(),
    async pair({ address, code }) {
      if (stream) return { error: STOP_FIRST };
      const result = await pair(address, code, saved.device);
      if (result.link) pairWith(result.link, result.name, result.trusted);
      return { error: result.error };
    },
    paste() {
      if (stream) return { error: STOP_FIRST };
      const parsed = parsePairingLink(clipboard.readText());
      if (!parsed) return { error: 'You have not copied a Navi link yet. It looks like http://192.168.1.20:47800/#…' };
      pairWith(parsed.link, new URL(parsed.link).hostname);
      return {};
    },
    draw: () => reachThen(() => openGuide(true)),
    window: () => reachThen(() => openGuide(false)),
    toolbar() {
      if (guideWin) {
        showAgain();
        guideWin.webContents.send('edit');
      } else if (!stream) {
        openGuide(true, null, null, true);
      }
      return {};
    },
    use(name) {
      if (stream) return { error: STOP_FIRST };
      const next = saved.known.find((k) => k.name === name);
      if (next) pairWith(next.link, next.name, next.trusted);
      return {};
    },
    drop(name) {
      const gone = saved.known.find((k) => k.name === name);
      if (!gone) return {};
      if (gone.link === saved.link) {
        const result = actions.forget();
        if (result.error) return result;
      }
      save({ known: saved.known.filter((k) => k !== gone) });
      sendState();
      return {};
    },
    forget() {
      if (stream) return { error: STOP_FIRST };
      const old = guideWin;
      guideWin = null;
      if (old) old.destroy();
      save({ link: undefined, name: undefined, trusted: undefined, app: undefined });
      page = 'connection';
      showHome();
      return {};
    },
    second() {
      const choice = dialog.showMessageBoxSync(homeWin, {
        title: 'Navi',
        message: 'Switch to second-screen mode?',
        detail: 'Navi then runs only on this PC. Quit it on theirs. Hints appear on a phone or tablet beside the player, not on their screen.',
        buttons: ['Switch', 'Cancel'],
        cancelId: 1,
      });
      if (choice !== 0) return;
      writeJson('settings.json', { ...readJson('settings.json'), second: true });
      restart();
    },
    role(next) {
      if (next !== 'player' && next !== 'helper') return;
      if (next === role) return;
      if (stream && next === 'player') return { error: STOP_FIRST };
      role = next;
      setRole(role);
      if (role === 'helper') {
        showHome();
      } else if (guideFlagIdx !== -1) {
        restart();
      } else {
        becomingPlayer = true;
        ipcMain.removeHandler('home');
        if (tray) tray.destroy();
        if (stream) stream.stop();
        const old = guideWin;
        guideWin = null;
        if (old) old.destroy();
        globalShortcut.unregisterAll();
        lastPlace = homeWin.getBounds();
        homeWin.destroy();
        app.removeListener('window-all-closed', quit);
        app.removeListener('second-instance', showAgain);
        runHostMode(true);
      }
    },
  };

  const quit = () => {
    if (!becomingPlayer) app.quit();
  };
  const showAgain = () => {
    if (!guideWin || guideWin.isDestroyed()) {
      showHome();
    } else if (controlling) {
      control(null);
      guideWin.webContents.send('draw');
    } else {
      guideWin.show();
    }
  };

  app.on('window-all-closed', quit);
  app.on('second-instance', showAgain);
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (stream) stream.stop();
  });

  app.whenReady().then(() => {
    serveTools();
    ipcMain.on('tools', (event, action) => {
      if (guideWin && event.sender === guideWin.webContents && Object.hasOwn(tools, action)) tools[action]();
    });
    ipcMain.on('control', (event, parts) => {
      if (guideWin && event.sender === guideWin.webContents) control(parts);
    });
    followUpdates(sendState, () => !stream && !guideWin && readJson('settings.json').updates !== false);
    handleActions(() => homeWin, actions);
    if (rawLink === null) {
      if (quiet && role) updateTray();
      else showHome();
      return;
    }
    const parsed = parsePairingLink(rawLink);
    if (!parsed) {
      showHome('That pairing link is not right. It looks like http://192.168.1.20:47800/#…');
      return;
    }
    pairWith(parsed.link, new URL(parsed.link).hostname);
    openGuide(true);
  });
}

function runHostMode(firstTime) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }

  let server = null;
  let overlay = null;
  let homeWin = null;
  let page = 'helpers';
  let touring = !isSecond && !wasWelcomed('player');
  let pairing = { code: '', status: '' }; // status: how the last code ended, if it did
  let tray = null;
  let shuttingDown = false;
  const autostart = createAutostart(app);
  const journalDir = () => path.join(app.getPath('pictures'), 'Navi Journal');

  let capture = null; // second-screen mode only

  function switchMode() {
    if (!server) return;
    server.setSettings({ second: !isSecond });
    restart();
  }

  function becomeHelper() {
    setRole('helper');
    if (isSecond) server.setSettings({ second: false });
    restart();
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
  let stopWatching = null;
  function followGame(on) {
    if (stopWatching) stopWatching();
    stopWatching = on ? watchGame((game) => server && server.setSeenGame(game)) : null;
  }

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
      followGame(false);
      if (overlay) overlay.destroy();
    } else {
      createOverlay();
      registerShortcuts();
      followGame(true);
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
        label: 'Open Navi',
        click: () => showHome(),
      },
      {
        label: 'Let a helper in',
        click: () => {
          showHome('helpers');
          if (!pairing.code) newCode();
          sendState();
        },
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
      { label: 'Second-screen mode (run Navi on the helper\'s PC)', type: 'checkbox', checked: isSecond, click: () => switchMode() },
      { label: 'I\'m the helper: draw on another PC', click: becomeHelper },
      toggle('Update automatically', 'updates'),
      ...(updates.status === 'ready' ? [{ label: `${updates.manual ? 'Get' : 'Restart to update to'} Navi ${updates.version}`, click: update }] : []),
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => app.quit(),
      },
    ]);
    tray.setContextMenu(menu);
    tray.setToolTip(safeName ? `Navi (Safe mode: ${safeName})` : paused ? 'Navi (Paused)' : 'Navi');
  }

  function state() {
    if (!server) return null;
    const hosts = lanAddresses();
    return {
      view: 'app',
      role: 'player',
      second: isSecond,
      page,
      tour: touring,
      pairing,
      adding,
      hosts: hosts.length ? hosts : ['127.0.0.1'],
      offline: !hosts.length,
      paused: server.paused,
      blocked: safeName,
      guides: server.guides,
      trusted: server.trusted,
      settings: { ...server.settings, autostart: autostart.on },
      version: app.getVersion(),
      update: updateState(),
    };
  }

  function sendState() {
    if (homeWin && server) homeWin.webContents.send('state', state());
  }

  let adding = false; // showing the way in for a new helper
  function newCode() {
    adding = true;
    pairing = { code: isSecond ? '' : server.openPairing(), status: '' };
  }

  // A code works only while it is on show.
  function goTo(to) {
    if (to === 'helpers' && (page !== to || !homeWin || touring)) {
      adding = isSecond || touring || !server.trusted.length;
      pairing = { code: '', status: '' };
      if (adding) newCode();
      else server.closePairing();
    }
    if (to !== 'helpers') server.closePairing();
    page = to;
  }

  function showHome(to) {
    if (!server) return;
    if (to || !homeWin) goTo(to || 'helpers');
    if (homeWin) {
      sendState();
      homeWin.show();
      homeWin.focus();
      return;
    }
    homeWin = createWindow();
    homeWin.on('closed', () => {
      if (server) server.closePairing();
      homeWin = null;
    });
  }

  // The link in a QR code or on the clipboard. Its token opens this PC, so the window itself never gets it as text.
  function linkTo({ to, host }) {
    if (!server || !['', 'player'].includes(to) || !state().hosts.includes(host)) return null;
    return `http://${host}:${server.port}/${to}#${server.token}`;
  }

  // For the camera: the app on the website, which sends browsers that cannot use it on to this PC's own page.
  // What follows the # is never sent to the website.
  function appLinkTo(arg) {
    const link = linkTo(arg);
    if (!link || arg.to) return link;
    return `https://haloman363.github.io/navi/app/#${server.token}@${arg.host}:${server.port},${encodeURIComponent(os.hostname().slice(0, 64))}`;
  }

  const actions = {
    state,
    go(to) {
      if (!server || !['helpers', 'fairy', 'settings'].includes(to)) return;
      goTo(to);
      sendState();
    },
    add() {
      if (!server) return;
      newCode();
      sendState();
    },
    code() {
      if (!server || page !== 'helpers') return;
      newCode();
      sendState();
    },
    qr(arg) {
      const link = appLinkTo(arg);
      return link && QRCode.toDataURL(link, { width: 408, margin: 2 });
    },
    copy(arg) {
      const link = linkTo(arg);
      if (link) clipboard.writeText(link);
    },
    pause: (on) => server && server.setPaused(on === true),
    set({ name, value }) {
      if (name === 'autostart') autostart.set(value === true);
      else if (server && name !== 'second' && Object.hasOwn(CHOICES, name)) server.setSettings({ [name]: value });
      sendState();
    },
    tour(on) {
      if (!server || isSecond) return;
      touring = on === true;
      if (!touring) setWelcomed('player', true);
      goTo('helpers');
      sendState();
    },
    demo: () => ({ ok: Boolean(server && server.demo()) }),
    journal: () => openJournal(),
    quit: () => app.quit(),
    distrust(id) {
      const helper = server && server.trusted.find((h) => h.id === id);
      if (!helper) return;
      const choice = dialog.showMessageBoxSync(homeWin, {
        title: 'Navi',
        message: `Stop letting in ${helper.name}?`,
        detail: 'They can no longer see your screen, and need new numbers to come back.',
        buttons: ['Stop letting them in', 'Cancel'],
        cancelId: 1,
      });
      if (choice === 0 && server) {
        server.removeTrusted(id);
        if (!server.trusted.length && !pairing.code) newCode();
      }
      sendState();
    },
    draw: () => isSecond && drawOverMoonlight(),
    choose: () => capture && capture.choose(),
    update,
    second() {
      if (!isSecond) {
        const choice = dialog.showMessageBoxSync(homeWin, {
          title: 'Navi',
          message: 'Switch to second-screen mode?',
          detail: 'Do this on the helper\'s PC only. Navi then runs next to Moonlight here, and hints appear on a phone or tablet beside the player.',
          buttons: ['Switch', 'Cancel'],
          cancelId: 1,
        });
        if (choice !== 0) return;
      }
      switchMode();
    },
    role: (next) => next === 'helper' && becomeHelper(),
  };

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

    // On Windows a new window leaves room for the taskbar, whatever it was told, and every mark would land too high.
    overlay.setBounds(bounds);
    overlay.setAlwaysOnTop(true, 'screen-saver');
    overlay.setIgnoreMouseEvents(true);
    blockExternalNavigation(overlay, origin);
    overlay.loadURL(`${origin}/overlay#${server.token}`);
    overlay.once('ready-to-show', () => markGamescopeOverlay(overlay));
    overlay.webContents.on('did-finish-load', comeFirst);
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

  app.on('second-instance', () => showHome());

  app.on('window-all-closed', () => {
    // Keep running in the tray / background when the window closes.
  });

  app.on('before-quit', (event) => {
    if (shuttingDown || !server) return;
    event.preventDefault();
    shuttingDown = true;
    followGame(false);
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

    handleActions(() => homeWin, actions);
    server.on('pairing', (status) => {
      // Old numbers make way for new ones, for as long as somebody may be reading them.
      if (status === 'expired' && homeWin) newCode();
      else pairing = { code: '', status };
      sendState();
    });
    server.on('state', sendState);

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
        followGame(true);
      }
      setInterval(lookForAntiCheat, 10000);
    }
    server.on('settings', updateTrayMenu);
    server.on('paused', updateTrayMenu);
    const showVersion = () => server && !isSecond && server.setNavi({ version: app.getVersion(), update: updateState() });
    followUpdates(() => {
      updateTrayMenu();
      sendState();
      showVersion();
    }, () => Boolean(server) && server.settings.updates && !server.guides.length);
    showVersion();

    // A helper updates or restarts this Navi. Updates come only from where Navi always gets them.
    let leaving = false;
    server.on('remote', (action) => {
      const updating = action === 'update';
      if (leaving || (updating && updates.manual)) return;
      if (updating && updates.status !== 'ready') {
        lookForUpdate();
        return;
      }
      leaving = true;
      server.tell(`Your helper is ${updating ? 'updating' : 'restarting'} Navi. It comes back by itself.`);
      setTimeout(() => { // long enough to read
        leaving = false;
        if (!server || server.paused) return; // paused just now: a new start would share the screen again
        if (!updating) {
          restart(['--quiet']);
          return;
        }
        writeJson(QUIET_FILE, { at: Date.now() });
        updates.install(true);
      }, 3000);
    });

    try {
      tray = new Tray(path.join(__dirname, '..', 'public', 'tray.png'));
      tray.on('click', () => showHome());
      updateTrayMenu();
    } catch (err) {
      console.warn('Tray unavailable:', err && err.message ? err.message : err);
      tray = null;
    }

    // Whoever opens Navi wants to see it. In Steam's game mode it would cover the game.
    if (isFirstLaunch || firstTime || (!quiet && !isGamescope())) showHome();
  });
}

if (wrongDisplay || foundDesktop) {
  startAgain([...process.argv.slice(1), ...(quiet ? ['--quiet'] : []), ...(wrongDisplay ? ['--ozone-platform=x11'] : [])]);
  app.exit(0);
} else if (isSecond || (guideFlagIdx === -1 && readJson('role.json').role === 'player' && wasWelcomed('player'))) {
  runHostMode();
} else {
  runHome();
}
