'use strict';
// The helper's toolbar is this Navi's own: it can be arranged without a player, and works with the player's Navi as it is.
// Windows, or Linux with NAVI_XVFB=1 xvfb-run.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const WebSocket = require('ws');
const { createServer } = require('../src/server');

const WINDOWS = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function page(t, want) {
  for (let i = 0; i < 100; i += 1) {
    const pages = await fetch('http://127.0.0.1:9363/json').then((r) => r.json()).catch(() => []);
    const found = pages.find((p) => want(p.url));
    if (found) {
      const ws = new WebSocket(found.webSocketDebuggerUrl);
      t.after(() => ws.terminate());
      await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
      return (expression) => new Promise((resolve) => {
        ws.once('message', (data) => resolve(JSON.parse(data).result.result.value));
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression } }));
      });
    }
    await sleep(200);
  }
  throw new Error('The page did not open');
}
async function until(what, check) {
  for (let i = 0; i < 50; i += 1) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail(what);
}

test('the toolbar is arranged without a player and stays that way', { skip: !WINDOWS && !process.env.NAVI_XVFB && 'needs a screen', timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-bar-'));
  const token = 'ab'.repeat(16);
  const server = await createServer({ token, port: 0, host: '127.0.0.1' });
  t.after(() => server.close());
  fs.writeFileSync(path.join(dir, 'role.json'), '{"role":"helper","welcomed":{"helper":true}}');
  fs.writeFileSync(path.join(dir, 'guide.json'), JSON.stringify({ link: `http://127.0.0.1:${server.port}/#${token}`, name: 'Den' }));
  const navi = spawn(require('electron'), ['--remote-debugging-port=9363', `--user-data-dir=${dir}`, ...(WINDOWS ? [] : ['--no-sandbox', '--ozone-platform=x11']), path.join(__dirname, '..')], { stdio: 'ignore' });
  t.after(() => navi.kill());

  const home = await page(t, (url) => url.endsWith('home.html'));
  await until('no Edit in Settings', () => home("document.querySelector('#toolbar-row')?.hidden === false"));
  await home("document.querySelector('[data-action=toolbar]').click()");
  const edit = await page(t, (url) => url.startsWith('navi://app/') && url.includes('edit=1'));
  await until('not in edit mode', () => edit("document.documentElement.classList.contains('is-arranging')"));
  await edit("document.querySelector('[data-tool=arrow]').click(); document.querySelector('#btn-exit').click()");
  await edit("document.querySelector('#btn-clear').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))");
  const saved = JSON.parse(await edit("localStorage.getItem('navi.tools')"));
  assert.deepEqual(saved.away, ['arrow'], 'Leave cannot be hidden');
  assert.ok(saved.order.indexOf('btn-clear') < saved.order.indexOf('btn-undo'));
  await edit("document.querySelector('#btn-edit-done').click()");

  await until('the edit page did not close', async () => !(await fetch('http://127.0.0.1:9363/json').then((r) => r.json())).some((p) => p.url.includes('edit=1')));
  await home("document.querySelector('[data-action=draw]').click()");
  const draw = await page(t, (url) => url.startsWith('navi://app/') && !url.includes('edit=1'));
  await until('not connected to the player', () => server.guides.length === 1);
  assert.equal(await draw("getComputedStyle(document.querySelector('[data-tool=arrow]')).display"), 'none');
});
