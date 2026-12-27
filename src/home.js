'use strict';

// Navi's window, for the player and for the helper. src/main.js holds the state; this shows it.
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const call = (action, arg) => window.home.call(action, arg);

let state = {};
let page = null; // the page on screen, or null
let kind = ''; // 'player', 'second' or 'helper'

function setText(sel, text, root) {
  for (const el of $$(sel, root)) if (el.textContent !== text) el.textContent = text;
}

function showError(text) {
  const box = page && $(`#page-${page} .error`);
  if (!box) return;
  box.textContent = text || '';
  box.hidden = !text;
}

function render(next) {
  if (!next) return;
  state = next;
  const choosing = state.view === 'choose';
  $('#choose').hidden = !choosing;
  $('#app-shell').hidden = choosing;
  if (choosing) {
    page = null;
    return;
  }
  const nextKind = state.role === 'helper' ? 'helper' : state.second ? 'second' : 'player';
  if (kind !== nextKind) {
    kind = nextKind;
    for (const el of $$('[data-for]')) el.hidden = !el.dataset.for.split(' ').includes(kind);
  }
  const moved = page !== state.page;
  page = state.page;
  for (const el of $$('section')) el.hidden = el.id !== `page-${page}`;
  for (const el of $$('nav button')) {
    if (el.dataset.page === page) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  if (moved) $('#content').scrollTop = 0;
  showError(state.error);
  renderSettings(moved);
  if (kind === 'helper') renderHelper(moved);
  else renderPlayer();
}

function renderStatus(dot, words, more) {
  $('#dot').className = dot;
  setText('#status', words);
  setText('#status-more', more);
}

// ---- Settings ----

function renderSettings(moved) {
  for (const box of $$('[data-set]')) box.checked = Boolean(state.settings[box.dataset.set]);
  setText('#version', `Navi ${state.version}`);
  setText('#settings-lead', kind === 'player' ? 'How Navi behaves on this PC.' : 'How Navi works for you.');
  $('#update').hidden = !state.update;
  setText('#update', `Restart to update to ${state.update}`);
  if (moved && page === 'settings' && kind === 'helper') showMoonlight();
}

async function showMoonlight() {
  const { path } = await call('where');
  setText('#moonlight-path', path || 'Not found on this PC.');
  setText('#moonlight-change', path ? 'Change' : 'Find it');
  $('#moonlight-open').hidden = !path;
}

for (const key of $$('#shortcuts dd')) {
  key.replaceChildren(...['Ctrl', 'Alt', key.textContent].map((name) => Object.assign(document.createElement('kbd'), { textContent: name })));
}

for (const box of $$('[data-choices]')) {
  const name = box.dataset.choices;
  const values = { color: ['blue', 'gold', 'rose', 'green', 'violet'], trail: ['sparks', 'stars', 'none'], sound: ['off', 'chime', 'bell'] }[name];
  box.append(...values.map((value) => {
    const label = document.createElement('label');
    label.append(Object.assign(document.createElement('input'), { type: 'radio', name, value }));
    if (name === 'color') {
      label.dataset.color = value;
      label.append(document.createElement('i'));
    }
    label.append(value[0].toUpperCase() + value.slice(1));
    return label;
  }));
  box.addEventListener('change', (event) => call('set', { name, value: event.target.value }));
}

// ---- Player ----

const ENDED = {
  paired: 'Your helper is paired',
  locked: 'Too many wrong tries',
  expired: 'This code is too old',
};
let host = ''; // the address on show
let shownLinks = '';

function renderPlayer() {
  const { guides, hosts, pairing, settings, paused, blocked } = state;
  const count = guides.length ? `${guides.length} watching` : 'Nobody watching';
  renderStatus(blocked || paused ? 'wait' : 'on', blocked ? 'Safe mode is on' : paused ? 'Paused' : 'Sharing', blocked ? 'Navi is off your screen' : count);
  $('#sharing').checked = !paused && !blocked;
  $('#sharing').disabled = Boolean(blocked);

  setText('#helpers-title', kind === 'second' ? 'Devices' : 'Helpers');
  setText('#helpers-lead', kind === 'second' ? 'Connect the screen beside the player.' : state.pairing.status === 'paired' ? 'You can close this window now. Navi keeps running.' : 'Let someone see your screen and draw on it.');
  $('#blocked').hidden = !blocked;
  setText('#blocked', blocked ? `Safe mode: ${blocked} is running, so Navi stays off your screen until it closes.` : '');
  $('#offline').hidden = !state.offline;

  const { code, status } = pairing;
  $('#pair-code').hidden = $('#pair-note').hidden = !code;
  if ($('#pair-code').textContent !== code) {
    $('#pair-code').replaceChildren(...(code ? [code.slice(0, 3), code.slice(3)] : []).map((part) => Object.assign(document.createElement('span'), { textContent: part })));
  }
  $('#code-card .meta').hidden = Boolean(status);
  $('#code-words').hidden = Boolean(status);
  $('#code-after').hidden = !status;
  setText('#code-after', status === 'paired' ? 'They can connect any time now. Make a new code for another helper.' : 'Make a new code and try again.');
  $('#pair-ended').hidden = !status;
  $('#pair-ended').className = status;
  setText('#pair-ended p', ENDED[status] || '');

  $('#guides').replaceChildren(...guides.map((guide) => {
    const item = document.createElement('li');
    item.dataset.color = guide.color;
    item.append(document.createElement('i'), guide.name || 'A helper');
    return item;
  }));
  $('#nobody').hidden = guides.length > 0;

  if (!hosts.includes(host)) host = hosts[0];
  renderLinks();

  $('#preview').dataset.color = settings.color;
  $('#preview').dataset.trail = settings.trail;
  for (const radio of $$('[data-choices] input')) radio.checked = settings[radio.name] === radio.value;
}

// One card for each link: for the helper's phone, and in second-screen mode first one for the player's.
function renderLinks() {
  const wanted = [kind, host, ...state.hosts].join();
  if (page !== 'helpers' || wanted === shownLinks) return;
  shownLinks = wanted;
  const cards = kind === 'second'
    ? [['player', 'The player\'s phone or tablet', 'Put it next to the game. Your marks and hints appear on it.'], ['', 'Another helper', 'They can draw too, from a phone, tablet or browser.']]
    : [['', 'Helper on a phone or tablet', 'Scan this with the camera, or send them the link. No app needed.']];
  $('#links').replaceChildren(...cards.map(([to, title, words]) => {
    const card = $('#link-card').content.firstElementChild.cloneNode(true);
    const link = { to, host };
    setText('h2', title, card);
    setText('p:not(.meta)', words, card);
    $('img', card).alt = `QR code: ${title}`;
    call('qr', link).then((src) => { if (src) $('img', card).src = src; });
    const copy = $('.copy', card);
    copy.addEventListener('click', async () => {
      await call('copy', link);
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy link'; }, 1600);
    });
    return card;
  }));
  for (const [i, place] of $$('.host').filter((el) => !el.closest('[hidden]:not(section)')).entries()) place.replaceChildren(hostPicker(i));
  // Once is enough: the first card has the address.
  $$('#links .meta').forEach((el, i) => { el.hidden = kind === 'player' || i > 0; });
}

function hostPicker(i) {
  if (state.hosts.length === 1) return Object.assign(document.createElement('output'), { textContent: host });
  const select = Object.assign(document.createElement('select'), { className: 'field', title: 'If one does not work, try another' });
  select.setAttribute('aria-label', 'Address');
  select.append(...state.hosts.map((ip) => new Option(ip, ip, false, ip === host)));
  select.addEventListener('change', () => {
    host = select.value;
    renderLinks();
    const again = $$('.host select')[i];
    if (again) again.focus();
  });
  return select;
}

$('#sharing').addEventListener('change', (event) => call('pause', !event.target.checked));

// ---- Helper ----

let looking = false;
let listed = null; // the PC whose list of games is shown
let moonlight = ''; // '', 'missing' or 'unpaired'
let listProblem = false;
let wasPaired = true;

function renderHelper(moved) {
  const { paired, watching, name, address } = state;
  renderStatus(watching === 'starting' ? 'wait' : paired ? 'on' : '', watching === 'on' ? 'Streaming' : watching ? 'Starting' : paired ? 'Paired' : 'Not paired', paired ? name : 'No PC yet');
  $('#status-more').title = paired ? name : '';
  setText('.pc-name', name || 'their PC');
  setText('.pc-address', address);
  setText('.app-name', state.app || 'Desktop');
  setText('#connection-lead', paired ? 'You are paired, and ready to watch.' : 'Pair with the PC of the person you help.');
  $('#pair').hidden = $('#paste').hidden = paired;
  $('#paired').hidden = !paired;
  $('#not-paired').hidden = paired;
  $('#ready').hidden = !paired;
  if ((moved || wasPaired) && page === 'connection' && !paired) look();
  wasPaired = paired;
  for (const button of $$('[data-action=forget]')) button.disabled = Boolean(watching);
  if (!paired) {
    listed = null;
    return;
  }
  if (listed !== address) {
    listed = address;
    moonlight = '';
    $('#size').value = state.size;
    $('#rate').value = state.rate;
    fillApps(['Desktop'], state.app);
    loadApps(state.app);
  }
  renderWatch();
}

function renderWatch() {
  const { watching } = state;
  $('#watch').hidden = Boolean(watching || moonlight);
  $('#missing').hidden = Boolean(watching) || moonlight !== 'missing';
  $('#unpaired').hidden = Boolean(watching) || moonlight !== 'unpaired';
  $('#starting').hidden = watching !== 'starting';
  $('#streaming').hidden = watching !== 'on';
  $('#others').hidden = Boolean(watching);
}

function fillApps(apps, chosen) {
  $('#app').replaceChildren(...apps.map((name) => new Option(name === 'Desktop' ? 'Desktop (whatever is on their screen)' : name, name)));
  $('#app').value = apps.includes(chosen) ? chosen : apps.includes('Desktop') ? 'Desktop' : apps[0];
}

let loading = false;
let reload = false;
async function loadApps(chosen) {
  if (loading) {
    reload = true; // something changed since this answer was asked for
    return;
  }
  loading = true;
  const from = listed;
  const note = $('#app-note');
  note.textContent = 'Asking their PC for its games…';
  note.classList.remove('bad');
  $('#retry').hidden = true;
  $('#app-spin').hidden = false;
  const { apps, error, unpaired, missing } = (await call('apps')) || {};
  loading = false;
  $('#app-spin').hidden = true;
  if (from !== listed || reload) {
    reload = false; // paired with another one meanwhile
    if (listed) loadApps(state.app);
    return;
  }
  moonlight = missing ? 'missing' : unpaired ? 'unpaired' : '';
  if (apps) fillApps(apps, chosen || $('#app').value);
  listProblem = Boolean(error || missing);
  note.textContent = error || '';
  note.classList.toggle('bad', Boolean(error));
  $('#retry').hidden = !error;
  renderWatch();
}

async function look() {
  if (looking) return;
  looking = true;
  $('#again').disabled = true;
  $('#looking').textContent = 'Looking for their PC…';
  const before = $('input[name=player]:checked');
  const list = (await call('find')) || [];
  $('#players').replaceChildren(...list.map((p, i) => {
    const row = document.createElement('label');
    row.className = 'player';
    const checked = !$('#address').value && (before && list.some((q) => q.address === before.value) ? p.address === before.value : i === 0);
    const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'player', value: p.address, checked });
    const name = Object.assign(document.createElement('b'), { textContent: p.name });
    const where = Object.assign(document.createElement('small'), { textContent: p.address.split(':')[0] });
    row.append(radio, name, where);
    return row;
  }));
  $('#looking').textContent = list.length ? 'Not the right one?' : 'No PC found yet. Keep the code open on their PC.';
  $('#again').disabled = false;
  looking = false;
  if (list.length && page === 'connection' && document.activeElement !== $('#address')) $('#code').focus();
}

// One real input, with its digits shown in six boxes behind it.
function drawCode() {
  const input = $('#code');
  const digits = input.value.replace(/\D/g, '').slice(0, 6);
  if (input.value !== digits) input.value = digits;
  $$('.code span').forEach((box, i) => {
    box.textContent = digits[i] || '';
    box.classList.toggle('next', i === Math.min(digits.length, 5));
  });
}
$('#code').addEventListener('input', () => {
  drawCode();
  showError('');
});
for (const type of ['focus', 'click', 'keyup']) {
  $('#code').addEventListener(type, (event) => {
    const { value } = event.target;
    if (event.target.selectionStart === event.target.selectionEnd) event.target.setSelectionRange(value.length, value.length);
  });
}
drawCode();

// Typing an address and choosing a PC from the list replace each other.
$('#address').addEventListener('input', () => {
  for (const radio of $$('input[name=player]')) radio.checked = false;
});
$('#players').addEventListener('change', () => { $('#address').value = ''; });
$('#again').addEventListener('click', look);

$('#pair').addEventListener('submit', async (event) => {
  event.preventDefault();
  const picked = $('input[name=player]:checked');
  const address = $('#address').value.trim() || (picked && picked.value);
  if (!address) {
    $('#manual').open = true;
    showError('Choose their PC, or type its address.');
    return;
  }
  const button = $('#pair .btn.primary');
  button.disabled = true;
  showError('');
  const { error } = await call('pair', { address, code: $('#code').value });
  button.disabled = false;
  if (error) {
    showError(error);
    $('#code').focus();
    $('#code').select();
  } else {
    $('#code').value = '';
    $('#address').value = '';
    drawCode();
  }
});
$('#watch').addEventListener('submit', async (event) => {
  event.preventDefault();
  const { error } = await call('watch', { app: $('#app').value, size: $('#size').value, rate: $('#rate').value });
  showError(error);
});
$('#retry').addEventListener('click', () => loadApps());
window.addEventListener('focus', () => {
  if (listed && page === 'watch' && (moonlight || listProblem)) loadApps();
});

// ---- Everything with a button or a switch ----

document.addEventListener('change', (event) => {
  const { set } = event.target.dataset;
  if (set) call('set', { name: set, value: event.target.checked });
});
document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-page], [data-role], [data-action]');
  if (!button) return;
  const { role, action, page: to } = button.dataset;
  if (to) {
    await call('go', to);
    if (!button.closest('nav')) $('#content').focus(); // its button is gone
    return;
  }
  if (action === 'recheck') {
    loadApps();
    return;
  }
  const { error, changed } = (await call(role ? 'role' : action, role)) || {};
  if (error) showError(error);
  if (changed) {
    loadApps();
    showMoonlight();
  }
});
window.home.onState(render);
call('state').then(render);
