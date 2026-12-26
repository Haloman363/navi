'use strict';

// Saves screenshots with captions in a folder, plus one page to look through them.
const fs = require('fs');
const path = require('path');

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const two = (n) => String(n).padStart(2, '0');

function page(entries) {
  const items = [...entries].reverse().map((e) => `<figure><a href="${encodeURIComponent(e.file)}"><img src="${encodeURIComponent(e.file)}" loading="lazy" alt=""></a>
<figcaption>${e.text ? `<strong>${escapeHtml(e.text)}</strong>` : ''}<span>${escapeHtml([e.game, e.when].filter(Boolean).join(' · '))}</span></figcaption></figure>`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Adventure journal</title>
<style>
body { margin: 0; padding: 24px; background: #0b2a22; color: #fdf6d8; font: 18px/1.4 Georgia, serif; }
h1 { color: #e9c75a; text-align: center; }
main { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(420px, 100%), 1fr)); gap: 24px; max-width: 1400px; margin: auto; }
figure { margin: 0; background: #123a2c; border: 2px solid #e9c75a; border-radius: 10px; overflow: hidden; }
img { display: block; width: 100%; }
figcaption { padding: 12px 16px; }
strong { display: block; font-size: 1.2em; }
span { color: #bccdaf; }
</style></head><body><h1>Adventure journal</h1><main>
${items.join('\n')}
</main></body></html>
`;
}

function readEntries(dir) {
  const file = path.join(dir, 'journal.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return list.filter((e) => e && typeof e.file === 'string');
  } catch {
    // Fall through: keep the damaged list and start another. The pictures are untouched.
  }
  fs.renameSync(file, `${file}.bad`);
  return [];
}

function addToJournal(dir, { jpeg, text = '', game = '' }, now = new Date()) {
  fs.mkdirSync(dir, { recursive: true });
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const base = `${day} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
  let file = `${base}.jpg`;
  for (let n = 2; fs.existsSync(path.join(dir, file)); n += 1) file = `${base} (${n}).jpg`;

  const entries = readEntries(dir);
  fs.writeFileSync(path.join(dir, file), jpeg);
  entries.push({ file, text, game, when: `${day} ${two(now.getHours())}:${two(now.getMinutes())}` });
  const list = path.join(dir, 'journal.json');
  fs.writeFileSync(`${list}.tmp`, JSON.stringify(entries, null, 2));
  fs.renameSync(`${list}.tmp`, list);
  fs.writeFileSync(path.join(dir, 'index.html'), page(entries));
  return file;
}

module.exports = { addToJournal };
