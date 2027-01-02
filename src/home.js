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
  setText('.version', state.version);
  if (state.view === 'choose') switching = false;
  const choosing = state.view === 'choose' || switching;
  $('#choose').hidden = !choosing;
  $('#choose-back').hidden = !switching || state.tour;
  $('#choose-later').hidden = switching;
  $('#tour').hidden = choosing || !state.tour;
  $('#app-shell').hidden = choosing || state.tour;
  if (choosing) {
    touring = '';
    page = null;
    return;
  }
  const nextKind = state.role === 'helper' ? 'helper' : state.second ? 'second' : 'player';
  if (kind !== nextKind) {
    kind = nextKind;
    for (const el of $$('[data-for]')) el.hidden = !el.dataset.for.split(' ').includes(kind);
  }
  setText('#who', kind === 'player' ? 'Playing' : 'Supporting');
  renderTour();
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

// Rows with a name, a line below it and buttons: [words, action, argument, look]. Redrawn only when something changed.
function fillRows(box, rows) {
  const key = JSON.stringify(rows);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...rows.map(({ name, more, buttons }) => {
    const row = Object.assign(document.createElement('div'), { className: 'row' });
    const words = document.createElement('div');
    words.append(Object.assign(document.createElement('b'), { textContent: name }), Object.assign(document.createElement('small'), { textContent: more }));
    const side = Object.assign(document.createElement('div'), { className: 'side' });
    side.append(...buttons.map(([text, action, arg, look]) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${look || ''}`, textContent: text });
      button.setAttribute('aria-label', `${text}: ${name}`);
      button.dataset.action = action;
      button.dataset.arg = arg;
      return button;
    }));
    row.append(words, side);
    return row;
  }));
}

// ---- The introduction ----

let switching = false; // "Who is using this PC?", asked again
let touring = ''; // whose introduction is on screen
let step = 0;
let byPhone = false;

function renderTour() {
  const wanted = state.tour ? kind : '';
  if (wanted !== touring) {
    touring = wanted;
    step = 0;
    byPhone = false;
    if (touring) showStep();
  }
  if (touring !== 'player') return;
  const { code, status } = state.pairing;
  $('#tour-code').hidden = byPhone || !code;
  if ($('#tour-code').textContent !== code) {
    $('#tour-code').replaceChildren(...(code ? [code.slice(0, 3), code.slice(3)] : []).map((part) => Object.assign(document.createElement('span'), { textContent: part })));
  }
  const here = status === 'paired' || state.guides.length > 0;
  $('#tour-done').hidden = byPhone ? !state.guides.length : !(status === 'paired');
  $('#tour-old').hidden = byPhone || !status || status === 'paired';
  $('#tour-qr').hidden = !byPhone || state.guides.length > 0;
  $('#tour-phone').hidden = here;
  setText('#tour-title', here ? 'Your helper is connected' : 'Let your helper in');
  $('#tour-waiting').hidden = $('#tour-privacy').hidden = here || status === 'locked';
  setText('#tour-words', here
    ? 'Next time they need no numbers. A message on your screen tells you when they start watching.'
    : byPhone ? "They point their phone's camera at this square. The phone must be on your home Wi-Fi." : 'Read these six numbers to them. They type them into Navi on their PC.');
  $('#tour-phone').setAttribute('aria-pressed', byPhone);
  setText('#tour-phone', byPhone ? 'My helper is using a PC' : 'My helper is using a phone');
  labelNext();
}

const steps = () => $$('#tour article').filter((el) => el.dataset.tour === touring);

function labelNext() {
  const last = step === steps().length - 1;
  const waiting = touring === 'player' && step === 0 && state.pairing.status !== 'paired' && !state.guides.length;
  setText('#tour-next', last ? (touring === 'helper' ? 'Connect to their PC' : 'Done') : waiting ? 'Do this later' : 'Next');
  $('#tour-next').classList.toggle('primary', !waiting);
  $('#tour-next').classList.toggle('ghost', waiting);
}

function showStep() {
  const all = steps();
  for (const el of $$('#tour article')) el.hidden = el !== all[step];
  $('#tour-skip').hidden = step === all.length - 1 || (touring === 'player' && step === 0);
  $('#tour-dots').replaceChildren(...all.map((_, i) => Object.assign(document.createElement('i'), { className: i === step ? 'on' : '' })));
  $('#tour-dots').setAttribute('aria-label', `Page ${step + 1} of ${all.length}`);
  labelNext();
  $('#tour-steps').scrollTop = 0;
  $('h1', all[step]).focus();
}

$('#tour-next').addEventListener('click', () => {
  if (step === steps().length - 1) {
    const player = touring === 'player';
    call('tour', false).then(() => player && window.close());
    return;
  }
  step += 1;
  showStep();
});
$('#tour-back').addEventListener('click', () => {
  if (step === 0) { // back to the question
    switching = true;
    render(state);
    return;
  }
  step -= 1;
  showStep();
});
$('#tour-skip').addEventListener('click', () => call('tour', false));
$('#tour-again').addEventListener('click', () => {
  switching = true; // the introduction starts with the question
  call('tour', true);
});
$('#tour-phone').addEventListener('click', async () => {
  byPhone = !byPhone;
  renderTour();
  if (byPhone) $('#tour-qr').src = (await call('qr', { to: '', host: state.hosts[0] })) || '';
});
$('#tour-demo').addEventListener('click', async () => {
  const { ok } = await call('demo');
  setText('#tour-demo', 'Show me again');
  if (!ok) $('#tour-demo-note').textContent = 'Navi is paused right now, so the fairy cannot appear.';
});
$('#who-switch').addEventListener('click', () => {
  switching = true;
  render(state);
});
$('#choose-back').addEventListener('click', () => {
  switching = false;
  render(state);
});

function renderStatus(dot, words, more) {
  $('#dot').className = dot;
  setText('#status', words);
  setText('#status-more', more);
}

// ---- Settings ----

function renderUpdate() {
  const { status, version, percent, manual } = state.update;
  const ready = status === 'ready';
  const words = manual ? `Get Navi ${version}` : `Update to ${version}`;
  $('#update').hidden = !ready;
  setText('#update', words);
  setText('#update-now', ready ? words : 'Check for updates');
  $('#update-now').hidden = status === 'never';
  $('#update-now').disabled = status === 'checking' || status === 'loading';
  $('#update-now').classList.toggle('primary', ready);
  setText('#update-words', {
    '': `You have ${state.version}.`,
    checking: 'Looking for a newer version…',
    loading: `Downloading ${version}… ${percent || 0}%`,
    newest: `You have the newest version, ${state.version}.`,
    failed: 'Could not look or download. Is this PC on the internet? Then try again.',
    ready: manual ? `Navi ${version} is out. Download it from the website.` : `Navi ${version} is ready. Navi closes for a moment and opens again.`,
    never: 'This copy of Navi cannot update itself.',
  }[status]);
}

function renderSettings(moved) {
  for (const box of $$('[data-set]')) box.checked = Boolean(state.settings[box.dataset.set]);
  for (const row of $$('[data-autostart]')) row.hidden = state.settings.autostart === undefined;
  $('#toolbar-row').hidden = kind !== 'helper' || !state.toolbar;
  for (const row of $$('[data-remote]')) row.hidden = kind !== 'player' || state.settings.remote === undefined;
  for (const input of $$('#sizes input')) {
    if (input.matches(':active')) continue; // being dragged
    input.value = state.settings[input.name] || 100;
    input.nextElementSibling.textContent = `${input.value}%`;
  }
  setText('#version', `Navi ${state.version}`);
  renderUpdate();
  setText('#settings-lead', kind === 'player' ? 'How Navi behaves on this PC.' : 'How Navi works for you.');
  if (moved && page === 'settings' && kind === 'helper') showMoonlight();
}

for (const input of $$('#sizes input')) {
  input.addEventListener('input', () => {
    input.nextElementSibling.textContent = `${input.value}%`;
    call('set', { name: input.name, value: Number(input.value) });
  });
}
$('#size-demo').addEventListener('click', async () => {
  const { ok } = await call('demo');
  setText('#size-note', ok ? 'Look at the top and the bottom of this screen.' : 'Navi is paused right now, so nothing can appear.');
});

async function showMoonlight() {
  const { path } = await call('where');
  setText('#moonlight-path', path ? 'The program Navi uses to show their screen. Ready.' : 'The program Navi uses to show their screen. Not found yet.');
  $('#moonlight-path').title = path || '';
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
  paired: 'Your helper is connected',
  locked: 'Too many wrong tries',
};
let host = ''; // the address on show
let shownLinks = '';

function renderPlayer() {
  const { guides, hosts, pairing, settings, paused, blocked } = state;
  const count = guides.length ? `${guides.length} watching` : 'Nobody watching';
  renderStatus(blocked || paused ? 'wait' : 'on', blocked ? 'Hidden for now' : paused ? 'Paused' : 'Sharing', blocked ? 'This game blocks Navi' : count);
  $('#sharing').checked = !paused && !blocked;
  $('#sharing').disabled = Boolean(blocked);

  const letIn = kind === 'second' || state.adding || !state.trusted.length;
  setText('#helpers-title', kind === 'second' ? 'Devices' : 'Helpers');
  setText('#helpers-lead', kind === 'second' ? 'Connect the screen beside the player.' : state.pairing.status === 'paired' ? 'Closing this window does not turn Navi off.' : letIn ? 'Let someone see your screen and draw on it.' : 'Closing this window does not turn Navi off.');
  $('#blocked').hidden = !blocked;
  setText('#blocked', blocked ? `Navi is hiding, because your game uses ${blocked}, which may not allow it. It comes back when you close the game.` : '');
  $('#offline').hidden = !state.offline;

  const { code, status } = pairing;
  if (kind === 'player') {
    $('#all-set').hidden = letIn;
    $('#code-card').hidden = !letIn;
    const names = state.trusted.map((h) => h.name).join(' or ');
    setText('#all-set-words', `Whoever helps you from ${names} can join by themselves.`);
  }
  $('#links').hidden = !letIn;
  $('#pair-code').hidden = $('#pair-note').hidden = !code;
  if ($('#pair-code').textContent !== code) {
    $('#pair-code').replaceChildren(...(code ? [code.slice(0, 3), code.slice(3)] : []).map((part) => Object.assign(document.createElement('span'), { textContent: part })));
  }
  $('#cant').hidden = Boolean(status);
  $('#code-words').hidden = Boolean(status);
  $('#code-after').hidden = !status;
  setText('#code-after', status === 'paired' ? 'They need no numbers next time.' : 'Get new numbers and try again.');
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
  $('#trusted').hidden = kind === 'second' || !state.trusted.length;
  fillRows($('#trusted-list'), state.trusted.map((h) => ({
    name: h.name,
    more: h.here ? 'Watching now' : `Added on ${new Date(h.added).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}`,
    buttons: [['Stop letting them in', 'distrust', h.id, 'ghost']],
  })));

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
  renderStatus(watching === 'starting' ? 'wait' : paired ? 'on' : '', watching === 'on' ? 'Streaming' : watching ? 'Starting' : state.finding ? 'Looking for it' : paired ? 'Ready' : 'Not connected', paired ? name : 'No PC yet');
  $('#status-more').title = paired ? name : '';
  setText('.pc-name', name || 'their PC');
  setText('.app-name', state.app || 'Desktop');
  setText('#connection-lead', paired ? 'You are connected. Choose Watch to start.' : 'Connect to the PC of the person you help.');
  $('#pair').hidden = paired;
  $('#paired').hidden = !state.known.length;
  $('#pair-another').hidden = !paired;
  fillRows($('#known'), state.known.map((k) => ({
    name: k.name,
    more: k.current ? 'In use now' : 'Needs no numbers',
    buttons: [...(k.current ? [] : [['Connect', 'use', k.name]]), ['Remove', 'drop', k.name, 'ghost']],
  })));
  $('#not-paired').hidden = paired;
  $('#ready').hidden = !paired;
  if ((moved || wasPaired) && page === 'connection' && !paired) look();
  wasPaired = paired;
  for (const button of $$('[data-action=forget], [data-action=use], [data-action=drop]')) button.disabled = Boolean(watching);
  for (const button of $$('#watch .btn.primary, [data-action=draw], [data-action=window]')) button.disabled = state.finding;
  if (!paired) {
    listed = null;
    return;
  }
  if (listed !== address) {
    listed = address;
    moonlight = '';
    $('#size').value = state.size;
    $('#rate').value = state.rate;
    $(`#shape [value=${state.windowed ? 'window' : 'full'}]`).checked = true;
    fillApps(['Desktop'], state.app);
    loadApps(state.app);
  }
  renderWatch();
}

let slowTimer = null;
function renderWatch() {
  const { watching } = state;
  $('#watch').hidden = Boolean(watching || moonlight);
  $('#missing').hidden = Boolean(watching) || moonlight !== 'missing';
  $('#unpaired').hidden = Boolean(watching) || moonlight !== 'unpaired';
  $('#starting').hidden = watching !== 'starting';
  clearTimeout(slowTimer);
  $('#slow').hidden = true;
  if (watching === 'starting') slowTimer = setTimeout(() => { $('#slow').hidden = false; }, 20000);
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

let lookTimer = null;
let lookedInVain = false;
async function look() {
  if (looking) return;
  looking = true;
  $('#again').disabled = true;
  clearTimeout(lookTimer);
  $('#look-spin').hidden = false;
  if (!lookedInVain) $('#looking').textContent = 'Looking for their PC…';
  const before = $('input[name=player]:checked');
  const all = (await call('find')) || [];
  const list = all.filter((p) => p.state === 'ready');
  const others = all.filter((p) => p.state !== 'ready');
  $('#not-ready').replaceChildren(...others.map((p) => {
    const row = document.createElement('p');
    row.append(Object.assign(document.createElement('b'), { textContent: p.address.startsWith(p.name) ? `A PC (${p.name})` : p.name }), p.state === 'old'
      ? ' has a Navi that is too old. Get the new one there, from haloman363.github.io/navi.'
      : ' has Navi on, but shows no numbers. Open the Navi window there and choose Helpers. Still no numbers? Press "New numbers" or "Add another helper".');
    return row;
  }));
  $('#players').replaceChildren(...list.map((p, i) => {
    const row = document.createElement('label');
    row.className = 'player';
    const checked = !$('#address').value && (before && list.some((q) => q.address === before.value) ? p.address === before.value : i === 0);
    const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'player', value: p.address, checked });
    const name = Object.assign(document.createElement('b'), { textContent: p.name });
    const where = Object.assign(document.createElement('small'), { textContent: list.filter((q) => q.name === p.name).length > 1 ? p.address.split(':')[0] : '' });
    row.append(radio, name, where);
    return row;
  }));
  lookedInVain = !list.length;
  $('#look-spin').hidden = !lookedInVain;
  $('#looking').textContent = list.length ? 'Not the right one?' : others.length ? 'Waiting for the six numbers to show on their PC…' : 'Still looking. Check that Navi is open on their PC and shows six numbers, and that both PCs use the same home internet.';
  if (lookedInVain && page === 'connection' && !state.paired) lookTimer = setTimeout(look, 5000);
  readyToConnect();
  $('#again').disabled = false;
  looking = false;
  if (list.length && page === 'connection' && document.activeElement !== $('#address')) $('#code').focus();
}

function readyToConnect() {
  const where = $('#address').value.trim() || $('input[name=player]:checked');
  $('#code-step').classList.toggle('waiting', !where);
  $('#code-wait').hidden = Boolean(where);
  $('#code').disabled = !where;
  $('#pair .btn.primary').disabled = !where || $('#code').value.replace(/\D/g, '').length !== 6;
}

// One real input, with its digits shown in six boxes behind it.
function drawCode() {
  const input = $('#code');
  readyToConnect();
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
  readyToConnect();
});
$('#players').addEventListener('change', () => {
  $('#address').value = '';
  readyToConnect();
});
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
  readyToConnect();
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
  const { error } = await call('watch', { app: $('#app').value, size: $('#size').value, rate: $('#rate').value, windowed: $('#shape [value=window]').checked });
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
  if (role) switching = false;
  const { error, changed } = (await call(role ? 'role' : action, role || button.dataset.arg)) || {};
  if (role && page === null) render(state); // the same role again
  if (error) showError(error);
  if (changed) {
    loadApps();
    showMoonlight();
  }
});
window.home.onState(render);
call('state').then(render);
