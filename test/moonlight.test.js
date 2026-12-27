'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { listApps, reason, startStream, streamArgs } = require('../src/moonlight');

test('stream options', () => {
  const plain = streamArgs('10.0.0.2', 'Desktop', { size: '', rate: '' });
  assert.deepEqual(plain.slice(0, 5), ['stream', '10.0.0.2', 'Desktop', '--display-mode', 'borderless']);
  assert.ok(!plain.includes('--resolution') && !plain.includes('--quit-after'));
  assert.deepEqual(streamArgs('h', 'a', { size: '1920x1080', rate: '60' }).slice(-4), ['--resolution', '1920x1080', '--fps', '60']);
  assert.ok(!streamArgs('h', 'a', { size: '--evil', rate: '61' }).includes('--evil'));
});

test('reasons are readable', () => {
  assert.equal(reason('00:00:00 - SDL Info (0): x\n00:00:00 - Qt Critical: Computer den has not been paired. Please open Moonlight.\nmore'), 'Computer den has not been paired. Please open Moonlight.');
  assert.equal(reason('nothing here'), '');
});

test('lists, starts and stops a program that talks like Moonlight', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-ml-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = path.join(dir, 'moonlight');
  fs.writeFileSync(fake, `#!/bin/sh
if [ "$1" = list ]; then [ "$2" = new ] && { echo "Computer new has not been paired." >&2; exit 1; }; printf 'Desktop\\nA game\\n'; exit 0; fi
echo "SDL Info (0): Video stream is 1280x800x60 (format 0x1)" >&2
echo "SDL Info (0): Received first video packet after 0 ms" >&2
exec sleep 30
`, { mode: 0o755 });
  assert.deepEqual(await listApps([fake], 'den'), { apps: ['Desktop', 'A game'] });
  assert.equal((await listApps([fake], 'new')).unpaired, true);
  const size = await new Promise((resolve, reject) => {
    // "sh -c" stands for the wrapper a Flatpak has around it
    const s = startStream(['sh', '-c', `"${fake}" "$@"; true`, 'sh'], 'den', 'Desktop', {}, {
      onReady(got) {
        s.stop();
        resolve(new Promise((done) => { t.ended = () => done(got); }));
      },
      onEnd: () => (t.ended ? t.ended() : setTimeout(() => t.ended(), 10)),
    });
    setTimeout(() => reject(new Error('never ended')), 4000).unref();
  });
  assert.deepEqual(size, { w: 1280, h: 800 });
});
