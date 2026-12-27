'use strict';

// The helper's side of pairing: finds PCs that are showing a pairing code, and trades that code for the token.
const crypto = require('crypto');
const http = require('http');
const os = require('os');

const { trustProof } = require('./server');

const PORT = 47800;

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && i.address)
    .map((i) => i.address);
}

// "192.168.1.5", "192.168.1.5:47800" or a PC's name, to { host, port }.
function parseAddress(text) {
  if (typeof text !== 'string' || !/^[a-z0-9.-]{1,253}(:\d{1,5})?$/i.test(text.trim())) return null;
  const [host, port] = text.trim().split(':');
  const n = port === undefined ? PORT : Number(port);
  return n >= 1 && n <= 65535 ? { host, port: n } : null;
}

// Resolves to { status, body }, or null when nothing useful answered.
function ask({ host, port }, { path = '/pair', headers = {}, timeout = 1500 } = {}) {
  return new Promise((resolve) => {
    const req = http.get(
      { host, port, path, agent: false, headers, signal: AbortSignal.timeout(timeout) },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
          if (text.length > 4096) req.destroy();
        });
        res.on('error', () => resolve(null));
        res.on('close', () => resolve(null));
        res.on('end', () => {
          let body = null;
          try {
            body = JSON.parse(text);
          } catch {
            // Not Navi, or not pairing.
          }
          resolve({ status: res.statusCode, body: body && body.app === 'navi' ? body : null });
        });
      }
    );
    req.on('error', () => resolve(null));
  });
}

const cleanName = (name, fallback) => (typeof name === 'string' && name ? name.slice(0, 64) : fallback);

// Tries the 254 addresses next to each of this PC's own, and collects what check() makes of them.
async function scan(own, check) {
  const hosts = [...new Set(own.flatMap((ip) => {
    const base = ip.slice(0, ip.lastIndexOf('.'));
    return Array.from({ length: 254 }, (_, i) => `${base}.${i + 1}`);
  }))].filter((ip) => !own.includes(ip));
  const found = [];
  async function worker() {
    while (hosts.length) {
      const host = hosts.shift();
      const result = await check(host);
      if (result) found.push(result);
    }
  }
  await Promise.all(Array.from({ length: 128 }, worker));
  return found;
}

// PCs that are showing a code right now.
async function findPlayers({ port = PORT, own = lanAddresses() } = {}) {
  const found = await scan(own, async (host) => {
    const answer = await ask({ host, port });
    return answer && answer.status === 200 && answer.body && { address: `${host}:${port}`, name: cleanName(answer.body.name, host) };
  });
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

// Finds a PC that trusts this one, also when its address has changed. Resolves to { link }, { removed } or {}.
async function findTrusted(link, device, { own = lanAddresses() } = {}) {
  const url = new URL(link);
  const token = url.hash.slice(1);
  const port = Number(url.port);
  const check = async (host) => {
    const nonce = crypto.randomBytes(16).toString('hex');
    const answer = await ask({ host, port }, { path: '/trust', headers: { 'X-Navi-Device': device, 'X-Navi-Nonce': nonce } });
    if (answer && answer.body && answer.body.proof === trustProof(token, nonce)) return { link: `http://${host}:${port}/#${token}` };
    return answer && answer.body ? { removed: true } : null;
  };
  const last = await check(url.hostname);
  if (last && last.link) return last;
  const others = await scan(own, check);
  return others.find((r) => r.link) || last || {};
}

// device: this PC's own id, so that the player's PC can trust it. Resolves to { link, name, trusted } or { error }.
async function pair(address, code, device) {
  const target = parseAddress(address);
  const digits = String(code || '').replace(/\D/g, '');
  if (!target) return { error: 'That address does not look right. It should be like 192.168.1.20.' };
  if (digits.length !== 6) return { error: 'The code has 6 digits.' };
  const headers = { 'X-Navi-Code': digits, 'X-Navi-Device': device, 'X-Navi-Name': encodeURIComponent(os.hostname().slice(0, 64)) };
  if (!device) delete headers['X-Navi-Device'];
  const answer = await ask(target, { headers, timeout: 5000 });
  if (!answer) return { error: 'That PC did not answer. Is Navi open there, and allowed through its firewall?' };
  if (answer.status === 403) return { error: 'That code is not right. Check it on the player\'s screen.' };
  const token = answer.body && answer.body.token;
  if (answer.status !== 200 || !/^[0-9a-f]{32}$/.test(token)) {
    return { error: 'That PC is not showing a code. Open Navi there, choose Helpers, and use the code it shows.' };
  }
  return { link: `http://${target.host}:${target.port}/#${token}`, name: cleanName(answer.body.name, target.host), trusted: answer.body.trusted === true };
}

module.exports = { findPlayers, findTrusted, lanAddresses, pair, parseAddress };
