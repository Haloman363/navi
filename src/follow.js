'use strict';

// Tells where Moonlight's window is, so that the drawing tools can lie over it when it does not fill the screen.
// It only asks the system about windows. On Linux, Moonlight has to run under X11 or XWayland for this (moonlight.js).
const { execFile, spawn } = require('child_process');

const run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 2000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
});

// The ids of windows that may be the stream, biggest first, from `xwininfo -root -tree`.
// The stream's window is called "<PC> - Moonlight", Moonlight's own just "Moonlight".
function findStreams(tree) {
  const found = [];
  for (const line of String(tree).split('\n')) {
    const m = /^\s*(0x[0-9a-f]+) "(.*)": \("([^"]*)" "([^"]*)"\)\s+(\d+)x(\d+)\+/.exec(line);
    if (!m || !/moonlight/i.test(`${m[3]} ${m[4]}`) || !/ - Moonlight$/.test(m[2])) continue;
    const area = Number(m[5]) * Number(m[6]);
    if (area >= 200 * 150) found.push({ id: m[1], area });
  }
  return found.sort((a, b) => b.area - a.area).map((w) => w.id);
}

// Where a window's picture is, from `xwininfo -id`, or null while it is not on show.
function readPlace(text) {
  const number = (label) => Number((new RegExp(`${label}:\\s+(-?\\d+)`).exec(text) || [])[1]);
  if (!/Map State: IsViewable/.test(text)) return null;
  const place = { x: number('Absolute upper-left X'), y: number('Absolute upper-left Y'), width: number('Width'), height: number('Height') };
  return Object.values(place).every(Number.isFinite) ? place : null;
}

// Prints a line of JSON each time something changes: the inside of the biggest window of one program, and whether that
// program or Navi is in front.
const windowsScript = (pid, own) => `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NaviFollow {
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct Spot { public int X, Y; }
  delegate bool Each(IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w, out Box b);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr w, ref Spot s);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  public static void Sharp() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {} }
  public static string Look(uint wanted, uint own) {
    int best = 0; string line = "{}"; uint front; GetWindowThreadProcessId(GetForegroundWindow(), out front);
    EnumWindows(delegate(IntPtr w, IntPtr l) {
      uint pid; GetWindowThreadProcessId(w, out pid); Box b; Spot s = new Spot();
      if (pid != wanted || !IsWindowVisible(w) || IsIconic(w) || !GetClientRect(w, out b) || b.R * b.B <= best || b.R < 200 || b.B < 150 || !ClientToScreen(w, ref s)) return true;
      best = b.R * b.B;
      line = "{\\"x\\":" + s.X + ",\\"y\\":" + s.Y + ",\\"width\\":" + b.R + ",\\"height\\":" + b.B + ",\\"front\\":" + (front == wanted || front == own ? "true" : "false") + "}";
      return true;
    }, IntPtr.Zero);
    return line;
  }
}
'@
[NaviFollow]::Sharp()
$last = ''
while ($true) {
  $line = [NaviFollow]::Look(${pid}, ${own})
  if ($line -ne $last) { [Console]::Out.WriteLine($line); $last = $line }
  Start-Sleep -Milliseconds 60
}
`;

// Calls onPlace({ x, y, width, height, front }) in real pixels when something changes, and onPlace(null) when the window
// is minimised or gone. front: that window or Navi's is the one in use. pid is Moonlight's, for Windows; own() gives the
// X11 id of the drawing window. Returns a function that stops it.
function followWindow({ pid, own = () => 0 }, onPlace) {
  let last;
  const tell = (place) => {
    const text = JSON.stringify(place);
    if (text === last) return;
    last = text;
    onPlace(place);
  };

  if (process.platform === 'win32') {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsScript(Number(pid), process.pid)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (text + chunk).split('\n');
      text = lines.pop();
      for (const line of lines) {
        try {
          const place = JSON.parse(line);
          tell(place.width ? place : null);
        } catch {
          // Not a whole line: the next one comes soon.
        }
      }
    });
    child.stderr.on('data', (chunk) => console.warn('Could not follow Moonlight:', String(chunk).trim().slice(0, 500)));
    child.on('error', (err) => console.warn('Could not follow Moonlight:', err.message));
    return () => child.kill();
  }

  // Which window is in front. A Wayland program does not show here, so then it is neither.
  let active = '';
  const spy = spawn('xprop', ['-root', '-spy', '_NET_ACTIVE_WINDOW'], { stdio: ['ignore', 'pipe', 'ignore'] });
  spy.on('error', () => {}); // without xprop there is no xwininfo either
  spy.stdout.setEncoding('utf8');
  spy.stdout.on('data', (chunk) => {
    const ids = chunk.match(/0x[0-9a-f]+/g);
    if (ids) active = Number(ids.at(-1));
  });

  let stopped = false;
  let id = null;
  let place = null;
  let moved = 0;
  const look = async () => {
    const before = JSON.stringify(place);
    place = id && readPlace(await run('xwininfo', ['-id', id]));
    if (!place) {
      id = null;
      for (const candidate of findStreams(await run('xwininfo', ['-root', '-tree']))) {
        place = readPlace(await run('xwininfo', ['-id', candidate]));
        if (place) {
          id = candidate;
          break;
        }
      }
    }
    if (stopped) return;
    if (JSON.stringify(place) !== before) moved = Date.now();
    tell(place ? { ...place, front: active === Number(id) || active === own() } : null);
    setTimeout(look, id && Date.now() - moved < 3000 ? 40 : 150);
  };
  look();
  return () => {
    stopped = true;
    spy.kill();
  };
}

module.exports = { findStreams, followWindow, readPlace };
