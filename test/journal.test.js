'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { addToJournal } = require('../src/journal');

test('journal keeps every picture and escapes captions', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-journal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(addToJournal(dir, { jpeg: Buffer.from('one'), text: '<b>Boss</b> "down"', game: 'A & B' }, now), '2026-01-02 03.04.05.jpg');
  assert.equal(addToJournal(dir, { jpeg: Buffer.from('two') }, now), '2026-01-02 03.04.05 (2).jpg');
  assert.equal(fs.readFileSync(path.join(dir, '2026-01-02 03.04.05.jpg'), 'utf8'), 'one');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.ok(!html.includes('<b>Boss'));
  assert.ok(html.includes('A &#38; B') && html.includes('(2).jpg'));

  // A damaged list is set aside, and saving still works.
  fs.writeFileSync(path.join(dir, 'journal.json'), '{oops');
  addToJournal(dir, { jpeg: Buffer.from('three') }, now);
  assert.ok(fs.existsSync(path.join(dir, 'journal.json.bad')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'journal.json'))).length, 1);
});
