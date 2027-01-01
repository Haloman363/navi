'use strict';
// Lets the tests of the server and of pairing run against the Rust server, unchanged:
//   NODE_OPTIONS="--require ./test/native.js" node --test test/server.test.js
// Calls wait for their answer, as the tests expect from an object in the same program.
const { execFileSync, spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const SERVE = process.env.NAVI_SERVE || path.join(__dirname, '../native/target-core/debug/examples/serve');

function createServer({ getFrame, saveMoment, ...options }) {
  const emitter = new EventEmitter();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-native-'));
  const fifo = path.join(dir, 'answers');
  execFileSync('mkfifo', [fifo]);
  const answers = fs.openSync(fifo, 'r+');
  const child = spawn(SERVE, [fifo, JSON.stringify({ port: 47800, host: '0.0.0.0', ...options, getFrame: Boolean(getFrame), saveMoment: Boolean(saveMoment) })], { stdio: ['pipe', 'pipe', 'inherit'] });
  const gone = new Promise((resolve) => child.on('close', resolve));
  let n = 0;
  let rest = '';
  const write = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  const call = (name, arg = null) => {
    n += 1;
    write({ n, call: name, arg });
    const buffer = Buffer.alloc(65536);
    for (;;) {
      const at = rest.indexOf('\n');
      if (at === -1) {
        rest += buffer.toString('utf8', 0, fs.readSync(answers, buffer));
        continue;
      }
      const answer = JSON.parse(rest.slice(0, at));
      rest = rest.slice(at + 1);
      if (answer.n === n) return answer.result;
    }
  };
  for (const name of ['setPaused', 'setBlocked', 'setSettings', 'setSeenGame', 'reply', 'openPairing', 'closePairing', 'removeTrusted']) {
    emitter[name] = (arg) => call(name, arg);
  }
  for (const name of ['trusted', 'settings', 'paused']) Object.defineProperty(emitter, name, { get: () => call(name) });
  emitter.call = call;
  let closing = null;
  emitter.close = () => {
    closing ||= (async () => {
      call('close');
      child.stdin.end();
      await gone;
      fs.closeSync(answers);
      fs.rmSync(dir, { recursive: true, force: true });
    })();
    return closing;
  };
  return new Promise((resolve, reject) => {
    readline.createInterface({ input: child.stdout }).on('line', async (line) => {
      const m = JSON.parse(line);
      if (m.failed) reject(Object.assign(new Error(m.failed), { code: m.failed }));
      else if (m.port) resolve(Object.assign(emitter, { port: m.port, token: m.token }));
      else if (m.event) emitter.emit(m.event, m.arg);
      else if (m.ask) {
        let value = null;
        try {
          value = await (m.ask === 'getFrame' ? getFrame() : saveMoment(m.arg));
        } catch {
          // The server hears null.
        }
        n += 1;
        write({ n, call: 'answer', arg: { id: m.id, value: Buffer.isBuffer(value) ? [...value] : value } });
      }
    });
  });
}

// One program for all of these; each takes a moment, so it runs apart from this one.
function find(what, arg) {
  return new Promise((resolve, reject) => {
    const child = spawn(SERVE, [what, JSON.stringify(arg)], { stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    // A little later, so that what the server told meanwhile has arrived.
    child.on('close', (code) => setTimeout(() => (code ? reject(new Error(`${what}: ${code}`)) : resolve(JSON.parse(text))), 30));
  });
}
const native = {
  '../src/server': { createServer },
  '../src/find': {
    pair: (address, code, device) => find('pair', { address, code, device }),
    findPlayers: ({ port, own }) => find('findPlayers', { port, own }),
    findTrusted: (link, device, { own }) => find('findTrusted', { link, device, own }),
    parseAddress: (text) => JSON.parse(execFileSync(SERVE, ['parseAddress', JSON.stringify(text)])),
  },
};
const load = Module._load;
Module._load = function (name, ...args) {
  return Object.hasOwn(native, name) ? native[name] : load.call(this, name, ...args);
};
