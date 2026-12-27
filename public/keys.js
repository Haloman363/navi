// Finds buttons named in a hint, such as "[R3] crouch", and draws a controller or keyboard with them lit.
(function (root) {
  'use strict';

  var TOKEN = /\[(?:(pad|ps|key):)?([^\[\]]{1,24})\]/gi;

  var PAD = {
    a: 'a', cross: 'a', b: 'b', circle: 'b', x: 'x', square: 'x', y: 'y', triangle: 'y',
    lb: 'lb', l1: 'lb', rb: 'rb', r1: 'rb', lt: 'lt', l2: 'lt', rt: 'rt', r2: 'rt',
    l3: 'l3', r3: 'r3', ls: 'ls', 'left stick': 'ls', rs: 'rs', 'right stick': 'rs',
    up: 'up', down: 'down', left: 'left', right: 'right', 'd-pad': 'dpad', dpad: 'dpad',
    'd-pad up': 'up', 'd-pad down': 'down', 'd-pad left': 'left', 'd-pad right': 'right',
    start: 'start', menu: 'start', options: 'start', select: 'select', view: 'select', share: 'select', create: 'select'
  };
  var PS_ONLY = /^(cross|circle|square|triangle|l1|r1|l2|r2|options|share|create)$/;

  // Where it is, in words, for people who do not know the names yet.
  var WHERE = {
    a: 'Bottom of the four buttons on the right', b: 'Right of the four buttons on the right',
    x: 'Left of the four buttons on the right', y: 'Top of the four buttons on the right',
    lb: 'Top left edge, left index finger', rb: 'Top right edge, right index finger',
    lt: 'Left trigger, underneath', rt: 'Right trigger, underneath',
    l3: 'Push the left stick in until it clicks', r3: 'Push the right stick in until it clicks',
    ls: 'Tilt the left stick', rs: 'Tilt the right stick', dpad: 'The cross-shaped pad on the left',
    start: 'Small button, right of the middle', select: 'Small button, left of the middle'
  };

  // [id, label, width]; ids double as the accepted names
  var ROWS = [
    [['esc', 'Esc', 1], ['1', '1', 1], ['2', '2', 1], ['3', '3', 1], ['4', '4', 1], ['5', '5', 1], ['6', '6', 1], ['7', '7', 1], ['8', '8', 1], ['9', '9', 1], ['0', '0', 1], ['backspace', 'Bksp', 2]],
    [['tab', 'Tab', 1.5], ['q', 'Q', 1], ['w', 'W', 1], ['e', 'E', 1], ['r', 'R', 1], ['t', 'T', 1], ['y', 'Y', 1], ['u', 'U', 1], ['i', 'I', 1], ['o', 'O', 1], ['p', 'P', 1.5]],
    [['caps', 'Caps', 1.75], ['a', 'A', 1], ['s', 'S', 1], ['d', 'D', 1], ['f', 'F', 1], ['g', 'G', 1], ['h', 'H', 1], ['j', 'J', 1], ['k', 'K', 1], ['l', 'L', 1], ['enter', 'Enter', 2.25]],
    [['shift', 'Shift', 2.25], ['z', 'Z', 1], ['x', 'X', 1], ['c', 'C', 1], ['v', 'V', 1], ['b', 'B', 1], ['n', 'N', 1], ['m', 'M', 1], [',', ',', 1], ['.', '.', 1], ['up', '↑', 1]],
    [['ctrl', 'Ctrl', 1.5], ['alt', 'Alt', 1.5], ['space', 'Space', 6.25], ['left', '←', 1], ['down', '↓', 1], ['right', '→', 1]]
  ];
  var KEY = {
    escape: 'esc', control: 'ctrl', spacebar: 'space', 'return': 'enter', 'caps lock': 'caps', 'up arrow': 'up',
    'down arrow': 'down', 'left arrow': 'left', 'right arrow': 'right',
    lmb: 'lmb', 'left click': 'lmb', click: 'lmb', rmb: 'rmb', 'right click': 'rmb',
    mmb: 'mmb', wheel: 'mmb', scroll: 'mmb', 'middle click': 'mmb'
  };
  ROWS.forEach(function (row) { row.forEach(function (k) { KEY[k[0]] = k[0]; }); });

  function lookup(table, name) {
    return Object.prototype.hasOwnProperty.call(table, name) ? table[name] : null;
  }

  // -> { device: 'pad'|'key', ps, lit: [ids], tie } or null
  function parse(text, device0) {
    var forced = device0 || null, ps = false, pad = [], key = [], m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(String(text || ''))) !== null) {
      var prefix = (m[1] || '').toLowerCase();
      if (prefix && !forced) forced = prefix === 'key' ? 'key' : 'pad';
      if (prefix === 'ps') ps = true;
      var names = m[2].length > 1 ? m[2].split('+') : [m[2]];
      names.forEach(function (raw) {
        var name = raw.trim().toLowerCase();
        var p = lookup(PAD, name), k = lookup(KEY, name);
        if (p && pad.indexOf(p) < 0) pad.push(p);
        if (k && key.indexOf(k) < 0) key.push(k);
        if (PS_ONLY.test(name)) ps = true;
      });
    }
    var device = forced || (key.length > pad.length ? 'key' : 'pad');
    var lit = device === 'key' ? key : pad;
    if (!lit.length) return null;
    return { device: device, ps: device === 'pad' && ps, lit: lit, tie: !forced && pad.length === key.length };
  }

  // "Hold [LT], then tap [A]" or "[A] > [B]" -> [{lit: ['lt']}, {lit: ['lt', 'a']}], else [].
  function steps(text) {
    var whole = parse(text);
    if (!whole) return [];
    var held = [], out = [];
    String(text).split(/>|→|\bthen\b/i).forEach(function (part) {
      if (/\b(release|let go)\b/i.test(part)) held = [];
      var spec = parse(part, whole.device);
      if (!spec) return;
      var fresh = spec.lit.filter(function (id) { return held.indexOf(id) < 0; });
      out.push({ lit: held.concat(fresh), fresh: fresh });
      if (/\bhold\b/i.test(part)) held = held.concat(fresh);
    });
    return out.length > 1 ? out : [];
  }

  // For reading aloud: no brackets, stars or device marks.
  function spoken(text) {
    return String(text || '').replace(TOKEN, '$2').replace(/\*/g, '').replace(/\s*(>|→)\s*/g, ', then ').trim();
  }

  function isLit(id, lit) {
    return lit.indexOf(id) >= 0 || (lit.indexOf('dpad') >= 0 && /^(up|down|left|right)$/.test(id));
  }

  // Names like [A] exist on both devices. Mark them with the one the player is using.
  function tag(text, device) {
    var spec = parse(text);
    if (!spec || !(spec.tie || (device === 'ps' && spec.device === 'pad'))) return text;
    var out = text.replace(TOKEN, function (all, prefix, name) { return prefix ? all : '[' + device + ':' + name + ']'; });
    return out.length <= 200 ? out : text;
  }

  function el(name, attrs, parent, text) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', name);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (text != null) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  // onPick(token), when given, makes every button pressable.
  function svg(spec, onPick) {
    var pad = spec.device === 'pad';
    var prefix = pad ? (spec.ps ? 'ps' : 'pad') : 'key';
    var root = el('svg', {
      viewBox: pad ? '0 0 320 214' : '0 0 556 176',
      'class': 'keys keys-' + spec.device,
      role: onPick ? 'group' : 'img',
      'aria-label': (pad ? 'Controller' : 'Keyboard and mouse') + (spec.lit.length ? ', highlighted: ' + spec.lit.join(', ') : '')
    });

    function button(id, name, build) {
      var g = el('g', { 'class': 'btn' + (isLit(id, spec.lit) ? ' lit' : ''), 'data-id': id }, root);
      build(g);
      if (!onPick) return;
      g.setAttribute('role', 'button');
      g.setAttribute('tabindex', '0');
      g.setAttribute('aria-label', name);
      var pick = function () { onPick('[' + prefix + ':' + name + ']'); };
      g.addEventListener('click', pick);
      g.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); }
      });
    }

    if (pad) drawPad(root, spec.ps, button); else drawKeyboard(button);
    return root;
  }

  function drawPad(root, ps, button) {
    function box(id, name, x, y, w, h, r) {
      button(id, name, function (g) {
        el('rect', { x: x, y: y, width: w, height: h, rx: r }, g);
        el('text', { x: x + w / 2, y: y + h / 2 }, g, name);
      });
    }
    box('lt', ps ? 'L2' : 'LT', 52, 4, 52, 26, 11);
    box('rt', ps ? 'R2' : 'RT', 216, 4, 52, 26, 11);
    box('lb', ps ? 'L1' : 'LB', 44, 34, 68, 20, 9);
    box('rb', ps ? 'R1' : 'RB', 208, 34, 68, 20, 9);
    el('path', {
      'class': 'body',
      d: 'M80 58 H240 C276 58 290 84 298 122 C306 162 308 206 282 208 C260 210 250 180 232 172 H88 C70 180 60 210 38 208 C12 206 14 162 22 122 C30 84 44 58 80 58 Z'
    }, root);

    var hi = [78, 100], lo = [122, 142];
    var stickAt = ps ? lo : hi, dpadAt = ps ? hi : lo;
    [['ls', 'l3', 'L3', 'Left stick', stickAt], ['rs', 'r3', 'R3', 'Right stick', [198, 142]]].forEach(function (s) {
      var c = s[4];
      button(s[0], s[3], function (g) { el('circle', { cx: c[0], cy: c[1], r: 24 }, g); });
      button(s[1], s[2], function (g) {
        el('circle', { cx: c[0], cy: c[1], r: 14 }, g);
        el('text', { x: c[0], y: c[1] }, g, s[2]);
      });
    });

    [['up', 0, -1, '↑'], ['down', 0, 1, '↓'], ['left', -1, 0, '←'], ['right', 1, 0, '→']].forEach(function (d) {
      var x = dpadAt[0] + d[1] * 16, y = dpadAt[1] + d[2] * 16;
      button(d[0], 'D-pad ' + d[0], function (g) {
        el('rect', { x: x - 8, y: y - 8, width: 16, height: 16, rx: 3 }, g);
        el('text', { x: x, y: y }, g, d[3]);
      });
    });

    [['a', 0, 1, 'A', '✕', 'Cross'], ['b', 1, 0, 'B', '○', 'Circle'], ['x', -1, 0, 'X', '□', 'Square'], ['y', 0, -1, 'Y', '△', 'Triangle']].forEach(function (f) {
      var x = 242 + f[1] * 21, y = 100 + f[2] * 21;
      button(f[0], ps ? f[5] : f[3], function (g) {
        el('circle', { cx: x, cy: y, r: 12 }, g);
        el('text', { x: x, y: y }, g, ps ? f[4] : f[3]);
      });
    });

    [['select', ps ? 'Share' : 'View', 137], ['start', ps ? 'Options' : 'Menu', 183]].forEach(function (s) {
      button(s[0], s[1], function (g) {
        el('rect', { x: s[2] - 11, y: 84, width: 22, height: 13, rx: 6 }, g);
        el('text', { x: s[2], y: 77, 'class': 'small' }, g, s[1]);
      });
    });
  }

  function drawKeyboard(button) {
    ROWS.forEach(function (row, r) {
      var x = 4;
      row.forEach(function (k) {
        var w = k[2] * 34 - 4, at = x;
        button(k[0], k[1] === '↑' || k[1] === '↓' || k[1] === '←' || k[1] === '→' ? k[0][0].toUpperCase() + k[0].slice(1) : (k[0] === 'backspace' ? 'Backspace' : k[1]), function (g) {
          el('rect', { x: at, y: 4 + r * 34, width: w, height: 30, rx: 5 }, g);
          el('text', { x: at + w / 2, y: 19 + r * 34 }, g, k[1]);
        });
        x += k[2] * 34;
      });
    });
    button('lmb', 'Left click', function (g) {
      el('path', { d: 'M490 74 H458 V54 Q458 24 490 24 Z' }, g);
      el('text', { x: 472, y: 54 }, g, 'L');
    });
    button('rmb', 'Right click', function (g) {
      el('path', { d: 'M494 74 H526 V54 Q526 24 494 24 Z' }, g);
      el('text', { x: 512, y: 54 }, g, 'R');
    });
    button('mmb', 'Wheel', function (g) { el('rect', { x: 486, y: 36, width: 12, height: 26, rx: 6 }, g); });
    button('mouse', 'Mouse', function (g) { el('path', { d: 'M458 78 H526 V120 Q526 154 492 154 Q458 154 458 120 Z' }, g); });
  }
  KEY.mouse = 'mouse';

  function caption(spec) {
    return spec.device === 'pad' && spec.lit.length === 1 ? WHERE[spec.lit[0]] || '' : '';
  }

  // The hint box: words, where the button is, and its picture.
  function dialog(box, text, from) {
    var spec = parse(text), combo = steps(text);
    var words = document.createElement('p');
    words.className = 'words';
    root.Navi.fillKeycaps(words, text);
    if (from) {
      var who = document.createElement('span');
      who.className = 'from';
      who.textContent = from;
      words.prepend(who);
    }
    box.replaceChildren(words);
    if (!spec) return;
    var where = document.createElement('span');
    where.className = 'where';
    where.textContent = caption(spec);
    if (combo.length || caption(spec)) words.appendChild(where);
    var picture = svg(spec);
    box.appendChild(picture);
    if (!combo.length) return;

    // Light the steps one after another, over and over, until the box shows something else.
    var at = 0;
    var show = function () {
      var step = combo[at], place = caption({ device: spec.device, lit: step.fresh });
      picture.querySelectorAll('.btn').forEach(function (g) { g.classList.toggle('lit', isLit(g.dataset.id, step.lit)); });
      where.textContent = 'Step ' + (at + 1) + ' of ' + combo.length + (place ? ': ' + place : '');
      at = (at + 1) % combo.length;
    };
    show();
    var timer = setInterval(function () {
      if (picture.isConnected) show(); else clearInterval(timer);
    }, 1300);
  }

  var Keys = { TOKEN: TOKEN, parse: parse, tag: tag, svg: svg, steps: steps, spoken: spoken, caption: caption, dialog: dialog };
  root.Keys = Keys;
  if (typeof module !== 'undefined' && module.exports) module.exports = Keys;
})(globalThis);
