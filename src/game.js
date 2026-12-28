'use strict';

// Notices which game is played full screen, so its notes and quests can follow. It only asks the system which window
// is in front, how big it is and what it is called. It never opens or touches the game.
const { execFile, spawn } = require('child_process');

const POLL_MS = 3000;

// Full screen, but not games.
const IGNORED = new Set(`explorer navi navi-companion electron moonlight sunshine steam steamwebhelper epicgameslauncher
  galaxyclient playnite.fullscreenapp playnite.desktopapp lockapp searchhost searchapp shellexperiencehost
  startmenuexperiencehost textinputhost chrome msedge firefox brave brave-browser opera vivaldi librewolf zen chromium
  google-chrome microsoft-edge vlc mpv mpc-hc64 mpc-be64 kodi plex plexhtpc obs obs64 discord spotify teams ms-teams
  zoom powerpnt acrobat code windowsterminal plasmashell kwin_x11 kwin_wayland spectacle`.split(/\s+/));

// One program for many games: their windows are told apart by title.
const SHARED = /^(applicationframehost|javaw?|java|retroarch|dolphin|cemu|ryujinx|yuzu|pcsx2.*|rpcs3|ppsspp.*|duckstation.*|xemu|wine.*|proton)$/;

// "ELDEN RING™" and "Minecraft* 1.21.4 - Singleplayer" without what is not their name.
function cleanTitle(title) {
  return String(title || '')
    .replace(/[™®©\u0000-\u001f\u007f]/g, '')
    .replace(/\*?\s+v?\d+(\.\d+)+.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

// -> { id, title }, or null for a window that is no game. id stays the same when the title changes.
function asGame(program, title) {
  const id = String(program || '').toLowerCase().replace(/\.exe$/, '').slice(0, 100);
  if (!id || IGNORED.has(id)) return null;
  const name = cleanTitle(title) || id;
  return { id: SHARED.test(id) ? `${id}:${name}` : id, title: name };
}

// A window without a title bar that covers its whole monitor. Prints one line of JSON each time.
const WINDOWS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class NaviFront {
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct Info { public int Size; public Box Screen, Work; public int Flags; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Box b);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr w, int index);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr w, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref Info i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int max);
  public static uint Pid; public static string Title;
  public static bool Look() {
    IntPtr w = GetForegroundWindow(); Box b; Info i = new Info(); i.Size = Marshal.SizeOf(typeof(Info));
    if (w == IntPtr.Zero || !GetWindowRect(w, out b) || !GetMonitorInfo(MonitorFromWindow(w, 2), ref i)) return false;
    if ((GetWindowLong(w, -16) & 0x00C00000) == 0x00C00000) return false;
    if (b.L > i.Screen.L || b.T > i.Screen.T || b.R < i.Screen.R || b.B < i.Screen.B) return false;
    StringBuilder s = new StringBuilder(256); GetWindowText(w, s, 256); Title = s.ToString();
    GetWindowThreadProcessId(w, out Pid); return true;
  }
}
'@
while ($true) {
  $line = '{}'
  if ([NaviFront]::Look()) {
    $p = Get-Process -Id ([NaviFront]::Pid) -ErrorAction SilentlyContinue
    if ($p) { $line = ConvertTo-Json -Compress @{ program = $p.ProcessName; title = [NaviFront]::Title } }
  }
  [Console]::Out.WriteLine($line)
  Start-Sleep -Milliseconds ${POLL_MS}
}
`;

const xprop = (args) => new Promise((resolve) => {
  execFile('xprop', args, { timeout: 2000 }, (err, stdout) => resolve(err ? '' : stdout));
});

// What xprop says about a window, to { program, title }, or null when it does not fill the screen.
function readXprop(text) {
  if (!/^_NET_WM_STATE.*_NET_WM_STATE_FULLSCREEN/m.test(text)) return null;
  const program = (/^WM_CLASS.*"([^"]*)"\s*$/m.exec(text) || [])[1];
  const title = (/^_NET_WM_NAME.*? = "(.*)"$/m.exec(text) || /^WM_NAME.*? = "(.*)"$/m.exec(text) || [])[1];
  return { program, title: title && title.replace(/\\(.)/g, '$1') };
}

// ponytail: sees X11 and XWayland windows, which is what Proton games use. A native Wayland game goes unnoticed, and the
// helper picks it by hand.
async function frontOnLinux() {
  const id = (/# (0x[0-9a-f]+)/.exec(await xprop(['-root', '_NET_ACTIVE_WINDOW'])) || [])[1];
  if (!id || id === '0x0') return null;
  return readXprop(await xprop(['-id', id, '_NET_WM_STATE', 'WM_CLASS', '_NET_WM_NAME', 'WM_NAME']));
}

// Calls onGame({ id, title }) for as long as a game is in front. Returns a function that stops it.
function watchGame(onGame) {
  let last = '';
  // Twice in a row, so that a loading window or a quick look at something else does not count.
  const seen = (front) => {
    const game = front && front.program ? asGame(front.program, front.title) : null;
    if (game && game.id === last) onGame(game);
    last = game ? game.id : '';
  };

  if (process.platform === 'win32') {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS], {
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
          seen(JSON.parse(line));
        } catch {
          // Not a whole line: the next one comes soon.
        }
      }
    });
    child.stderr.on('data', (chunk) => console.warn('Could not look for the game:', String(chunk).trim().slice(0, 500)));
    child.on('error', (err) => console.warn('Could not look for the game:', err.message));
    return () => child.kill();
  }

  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    const front = await frontOnLinux();
    busy = false;
    seen(front);
  }, POLL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { asGame, cleanTitle, readXprop, watchGame };
