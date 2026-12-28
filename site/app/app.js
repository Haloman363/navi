(function () {
  'use strict';

  // PCs this device has been let in by: [{ host, name, token }]. Without a token, their own page remembers it.
  var KEY = 'navi.pcs';
  var DEVICE_KEY = 'navi.device-id';
  var $ = function (q) { return document.querySelector(q); };

  function load() {
    try {
      var list = JSON.parse(localStorage.getItem(KEY));
      return Array.isArray(list) ? list.filter(function (p) { return p && Navi.isHomeAddress(p.host); }) : [];
    } catch (_) { return []; }
  }
  function save(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (_) {}
  }
  function remember(pc) {
    save([pc].concat(load().filter(function (p) { return p.host !== pc.host; })).slice(0, 20));
    render();
  }

  // Chrome and Edge let a website reach the home network once you allow it. Other browsers do not have the question,
  // and refuse: there, the page on the player's PC does the work.
  async function permission() {
    if (!navigator.permissions) return '';
    for (var name of ['local-network', 'local-network-access']) {
      try { return (await navigator.permissions.query({ name: name })).state; } catch (_) {}
    }
    return '';
  }

  var plainLink = function (pc) { return 'http://' + pc.host + '/' + (pc.token ? '#' + pc.token : ''); };

  function note(text, link) {
    var el = $('#note');
    el.hidden = !text;
    el.textContent = text || '';
    if (!text || !link) return;
    var a = document.createElement('a');
    a.href = link;
    a.textContent = 'Open the page on their PC instead';
    el.append(a);
  }

  // The first time, the browser's question is on screen meanwhile, so there is no hurry.
  function ask(pc, options, state) {
    if (state === 'prompt') note('Your browser now asks if Navi may reach devices on your home network. Choose Allow: that is how it finds their PC.');
    return fetch('http://' + pc.host + '/pair', Object.assign({
      targetAddressSpace: 'local', cache: 'no-store', signal: AbortSignal.timeout(state === 'prompt' ? 120000 : 6000),
    }, options));
  }

  async function explain(pc) {
    if (await permission() === 'denied') {
      note('This browser may not reach devices on your home network. Allow "Local network" for this site in its settings, then try again.', plainLink(pc));
    } else {
      note('Could not reach that PC. Is it on, with Navi open, and is this device on the same Wi-Fi?', plainLink(pc));
    }
  }

  async function open(pc) {
    note('');
    var state = await permission();
    if (!state || !pc.token) { location.href = plainLink(pc); return; }
    busy(true);
    try {
      await ask(pc, { mode: 'no-cors' }, state); // any answer will do
      location.href = 'draw.html#' + pc.token + '@' + pc.host;
    } catch (_) {
      await explain(pc);
    }
    busy(false);
  }

  function busy(on) {
    document.querySelectorAll('button').forEach(function (b) { b.disabled = on; });
  }

  function deviceId() {
    var id = '';
    try { id = localStorage.getItem(DEVICE_KEY) || ''; } catch (_) {}
    if (!/^[0-9a-f]{16}$/.test(id)) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(8)), function (n) { return n.toString(16).padStart(2, '0'); }).join('');
      try { localStorage.setItem(DEVICE_KEY, id); } catch (_) {}
    }
    return id;
  }

  $('#pair').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var host = $('#address').value.trim().replace(/^http:\/\//, '').replace(/\/.*$/, '');
    if (!/:\d+$/.test(host)) host += ':47800';
    var code = $('#code').value.replace(/\D/g, '');
    if (!Navi.isHomeAddress(host)) { note('That address does not look right. It should be like 192.168.1.20.'); return; }
    if (code.length !== 6) { note('Type all six numbers.'); return; }
    note('');
    var pc = { host: host, name: '', token: '' };
    var state = await permission();
    if (!state) { // their own page asks for the numbers
      remember(pc);
      location.href = plainLink(pc);
      return;
    }
    busy(true);
    try {
      var answer = await ask(pc, { headers: { 'X-Navi-Code': code, 'X-Navi-Device': deviceId(), 'X-Navi-Name': encodeURIComponent(Navi.deviceName()) } }, state);
      var body = await answer.json();
      if (answer.status === 200 && /^[0-9a-f]{32}$/.test(body.token)) {
        pc.token = body.token;
        pc.name = String(body.name || '').slice(0, 64);
        remember(pc);
        location.href = 'draw.html#' + pc.token + '@' + pc.host;
      } else {
        note(answer.status === 403 ? 'Those numbers are not right. Check them on their PC.' : 'That PC is not showing any numbers. Open Navi there and choose Helpers.');
      }
    } catch (_) {
      await explain(pc);
    }
    busy(false);
  });

  function render() {
    var list = load();
    $('#saved').hidden = !list.length;
    $('#add').open = !list.length;
    $('#add summary').textContent = list.length ? 'Add another PC' : 'Connect to their PC';
    $('#pcs').replaceChildren.apply($('#pcs'), list.map(function (pc) {
      var li = document.createElement('li'), go = document.createElement('button'), drop = document.createElement('button');
      var name = document.createElement('b'), where = document.createElement('small');
      name.textContent = pc.name || 'Their PC';
      where.textContent = pc.host.replace(/:47800$/, '');
      go.type = drop.type = 'button';
      go.className = 'btn primary go';
      where.style.color = 'inherit';
      go.append(name, where);
      go.addEventListener('click', function () { open(pc); });
      drop.className = 'btn ghost';
      drop.textContent = 'Remove';
      drop.setAttribute('aria-label', 'Remove ' + name.textContent);
      drop.addEventListener('click', function () { save(load().filter(function (p) { return p.host !== pc.host; })); render(); });
      li.append(go, drop);
      return li;
    }));
  }
  render();

  // From the square code on their screen: #token@address,name. The part after # never leaves this device.
  var link = Navi.parseLink(location.hash);
  if (link.token && link.host) {
    history.replaceState(null, '', location.pathname);
    var pc = { host: link.host, name: link.name, token: link.token };
    remember(pc);
    open(pc);
  }

  // Installing
  var standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  var offer = null;
  window.addEventListener('beforeinstallprompt', function (ev) {
    ev.preventDefault();
    offer = ev;
    $('#install').hidden = $('#install-now').hidden = false;
  });
  $('#install-now').addEventListener('click', function () { if (offer) offer.prompt(); $('#install').hidden = true; });
  if (!standalone && /iPhone|iPad/.test(navigator.userAgent)) {
    $('#install').hidden = false;
    $('#install-words').textContent = 'Press the Share button, then "Add to Home Screen".';
  }
  window.addEventListener('pageshow', function () { busy(false); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
})();
