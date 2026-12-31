'use strict';

// Starts and stops the Moonlight that is already installed, through its command line. No streaming code here.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const FLATPAK = 'com.moonlight_stream.Moonlight';
const SIZES = ['', '1280x720', '1920x1080', '2560x1440', '3840x2160']; // '' is whatever Moonlight is set to
const RATES = ['', '30', '60', '120'];
const WINDOWS = process.platform === 'win32';

// Navi's own AppImage libraries are not for other programs.
function cleanEnv() {
  const env = { ...process.env };
  delete env.LD_LIBRARY_PATH;
  return env;
}

function run(file, args, timeout) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, env: cleanEnv(), windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

// Resolves to the command that runs Moonlight, such as ['flatpak', 'run', ...], or null.
async function findMoonlight(chosen) {
  if (chosen && fs.existsSync(chosen)) return [chosen];
  const names = WINDOWS ? ['Moonlight.exe'] : ['moonlight', 'moonlight-qt'];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(path.isAbsolute);
  if (WINDOWS) {
    for (const base of [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
      if (base) dirs.push(path.join(base, 'Moonlight Game Streaming'));
    }
  }
  for (const dir of dirs) {
    for (const name of names) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return [file];
    }
  }
  if (!WINDOWS && (await run('flatpak', ['info', FLATPAK], 10000)).ok) return ['flatpak', 'run', FLATPAK];
  return null;
}

// Moonlight's own words when it gives up, without the time and the log level.
function reason(log) {
  const lines = log.split('\n').filter((l) => /Qt Critical:|^Failed to connect|has not been paired/.test(l));
  return lines.length ? lines[lines.length - 1].replace(/^.*Qt Critical:\s*/, '').trim().slice(0, 200) : '';
}

// Moonlight's window can only be followed under X11 (follow.js), so there it may not use Wayland. Changes the command.
function inX11([file, ...args]) {
  if (WINDOWS) return { command: [file, ...args], env: cleanEnv() };
  const settings = { QT_QPA_PLATFORM: 'xcb', SDL_VIDEODRIVER: 'x11', SDL_VIDEO_DRIVER: 'x11' };
  const env = { ...cleanEnv(), ...settings };
  delete env.WAYLAND_DISPLAY;
  if (args[0] !== 'run') return { command: [file, ...args], env };
  const flags = Object.entries(settings).map(([name, value]) => `--env=${name}=${value}`);
  return { command: [file, 'run', '--socket=x11', '--nosocket=wayland', ...flags, ...args.slice(1)], env: cleanEnv() };
}

// Resolves to { apps } or { error, unpaired }.
async function listApps([file, ...args], host) {
  const { ok, stdout, stderr } = await run(file, [...args, 'list', host], 25000);
  const apps = stdout.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 200);
  if (ok && apps.length) return { apps };
  if (/has not been paired/.test(stderr)) return { unpaired: true, error: 'Moonlight is not paired with this PC yet.' };
  return { error: reason(stderr) || 'Moonlight could not reach this PC. Is Sunshine running there?' };
}

function streamArgs(host, app, { size, rate, windowed } = {}) {
  return [
    'stream', host, app,
    '--display-mode', windowed ? 'windowed' : 'borderless',
    '--capture-system-keys', 'never', // or Navi's own shortcut would go to the player
    '--absolute-mouse', // in Control, the pointer can still leave for the drawing tools
    '--no-mute-on-focus-loss', // the drawing tools have the focus
    '--no-quit-after', // the game belongs to the player
    ...(size && SIZES.includes(size) ? ['--resolution', size] : []),
    ...(rate && RATES.includes(rate) ? ['--fps', rate] : []),
  ];
}

// In a Flatpak, the process we started is only a wrapper; Moonlight itself is below it.
function lastDescendants(pid) {
  const children = new Map();
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      children.set(parent, [...(children.get(parent) || []), Number(name)]);
    } catch {
      // It has just ended.
    }
  }
  const leaves = (id) => (children.has(id) ? children.get(id).flatMap(leaves) : [id]);
  return leaves(pid);
}

// onReady({ w, h }) runs when the picture arrives, onEnd(reason) when Moonlight has closed, for whatever cause.
function startStream(moonlight, host, app, options, { onReady, onEnd }) {
  const { command: [file, ...args], env } = options.windowed ? inX11(moonlight) : { command: moonlight, env: cleanEnv() };
  const child = spawn(file, [...args, ...streamArgs(host, app, options)], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let tail = '';
  let size = null;
  let ready = false;
  let ended = false;
  let killer = null;

  const end = (why) => {
    if (ended) return;
    ended = true;
    clearTimeout(killer);
    onEnd(why);
  };
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    tail = (tail + chunk).slice(-20000);
    if (ready) return;
    const m = /Video stream is (\d+)x(\d+)x/.exec(tail);
    if (m) size = { w: Number(m[1]), h: Number(m[2]) };
    if (size && /Received first video packet/.test(tail)) {
      ready = true;
      onReady(size);
    }
  });
  child.on('error', (err) => end(err.message));
  child.on('close', () => end(reason(tail)));

  return {
    pid: child.pid,
    // Asks Moonlight to close, so the player's PC hears of it, and insists after a while.
    stop() {
      if (ended || killer || !child.pid) return;
      if (WINDOWS) {
        execFile('taskkill', ['/PID', String(child.pid)], () => {});
      } else {
        for (const pid of lastDescendants(child.pid)) {
          try {
            process.kill(pid, 'SIGTERM');
          } catch {
            // Already gone.
          }
        }
      }
      killer = setTimeout(() => child.kill('SIGKILL'), 5000);
    },
  };
}

module.exports = { findMoonlight, inX11, listApps, startStream, streamArgs, reason, cleanEnv, SIZES, RATES };
