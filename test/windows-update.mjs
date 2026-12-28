// Installs an older release on Windows, lets it update itself through its own button, and checks the result.
// Changes the PC it runs on, so only for a throwaway one: node test/windows-update.mjs 0.6.2 0.6.3
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [from, to] = process.argv.slice(2);
if (process.platform !== 'win32' || !process.env.CI) throw new Error('Only for a Windows CI machine');
const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'navi-companion', 'Navi.exe');
const setup = path.resolve(`Navi-Setup-${from}.exe`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const versionOf = (file) =>
  execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item '${file}').VersionInfo.ProductVersion`], { encoding: 'utf8' }).trim();
async function until(what, seconds, check) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(2000)) {
    const result = await check();
    if (result) return result;
  }
  throw new Error(`Timed out: ${what}`);
}

const url = `https://github.com/Haloman363/navi/releases/download/v${from}/Navi-Setup-${from}.exe`;
writeFileSync(setup, Buffer.from(await (await fetch(url)).arrayBuffer()));
execFileSync(setup, ['/S']);
await until('installing', 60, () => existsSync(exe));
console.log('Installed', versionOf(exe));
if (!versionOf(exe).startsWith(from)) throw new Error('Wrong version installed');

const data = path.join(process.env.APPDATA, 'navi-companion');
mkdirSync(data, { recursive: true });
writeFileSync(path.join(data, 'role.json'), JSON.stringify({ role: 'player', welcomed: { player: true } }));
const child = spawn(exe, ['--remote-debugging-port=9333'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
child.unref();

const inWindow = async (expression) => {
  const pages = await fetch('http://127.0.0.1:9333/json').then((r) => r.json(), () => []);
  const page = pages.find((p) => p.url.includes('home.html'));
  if (!page) return null;
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => Object.assign(ws, { onopen: resolve, onerror: reject }));
  const answer = new Promise((resolve) => { ws.onmessage = (m) => resolve(JSON.parse(m.data).result.result.value); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression } }));
  const value = await answer;
  ws.close();
  return value;
};
// Since 0.9.0 there is a button to look at once; pressing it while Navi already looks does nothing.
await until('the window', 60, () => inWindow("(document.querySelector('#update-now')?.click(), true)"));
const words = await until('downloading the update', 240, () => inWindow("!document.querySelector('#update').hidden && document.querySelector('#update').textContent"));
console.log('Button says:', words);
if (!words.includes(to)) throw new Error(`Expected ${to}`);
await inWindow("document.querySelector('#update').click()");
await until('installing the update', 120, () => existsSync(exe) && versionOf(exe).startsWith(to));
await until('Navi opening again', 60, () => fetch('http://127.0.0.1:47800/pair').then((r) => r.json(), () => null));
console.log('Updated itself to', versionOf(exe), 'and opened again');
process.exit(0);
