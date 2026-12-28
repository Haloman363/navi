'use strict';
// Builds the website into _site. Its app is the drawing page of public/, able to run away from the player's PC.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, '_site');
const app = path.join(out, 'app');
const copy = (names, from, to) => names.forEach((n) => fs.cpSync(path.join(root, from, n), path.join(to, path.basename(n)), { recursive: true }));

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'site'), out, { recursive: true });
const shared = ['navi.js', 'keys.js', 'keys.css', 'theme.css', 'fairy.svg', 'frame.svg', 'fonts'];
copy(shared, 'public', out);
copy(['icon.svg', 'banner.png'], 'assets', out);
copy([...shared, 'guide.js', 'guide.css', 'packs.js', 'ui.css'], 'public', app);

const head = `<head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' ws:; img-src 'self' blob: data:">
  <meta name="referrer" content="no-referrer">
  <meta name="theme-color" content="#161918">
  <link rel="manifest" href="manifest.webmanifest">`;
const page = fs.readFileSync(path.join(root, 'public/guide.html'), 'utf8')
  .replace('<html lang="en">', '<html lang="en" data-app>')
  .replace('<head>', head)
  .replace(/(href|src)="\//g, '$1="');
fs.writeFileSync(path.join(app, 'draw.html'), page);

const files = fs.readdirSync(app, { recursive: true }).map((f) => f.split(path.sep).join('/'))
  .filter((f) => f !== 'sw.js' && f !== 'index.html' && fs.statSync(path.join(app, f)).isFile());
const worker = path.join(app, 'sw.js');
fs.writeFileSync(worker, `self.FILES = ${JSON.stringify(['./', ...files])};\n${fs.readFileSync(worker, 'utf8')}`);
