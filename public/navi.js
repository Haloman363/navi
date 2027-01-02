(function (root) {
  'use strict';

  var STROKE_LIFE = 5000;
  var FADE_MS = 1000;
  var HINT_LIFE = 8000;
  var SIZE = 0.45; // what 100% means on the player's screen
  var MAX_PEN_POINTS = 500;
  var TOKEN_KEY = 'navi.token';
  var COLORS = ['#ffd83d', '#5fd6ff', '#ff7a6b', '#ffffff'];
  var HEX_RE = /^#[0-9a-fA-F]{6}$/;

  function fit(outerW, outerH, innerW, innerH) {
    if (
      !Number.isFinite(outerW) || !Number.isFinite(outerH) ||
      !Number.isFinite(innerW) || !Number.isFinite(innerH) ||
      outerW <= 0 || outerH <= 0 || innerW <= 0 || innerH <= 0
    ) {
      return { x: 0, y: 0, w: 0, h: 0 };
    }
    var scale = Math.min(outerW / innerW, outerH / innerH);
    var w = innerW * scale;
    var h = innerH * scale;
    return {
      x: (outerW - w) / 2,
      y: (outerH - h) / 2,
      w: w,
      h: h
    };
  }

  function screenRect(viewW, viewH, stream, screen) {
    if (!stream || !screen) return { x: 0, y: 0, w: 0, h: 0 };
    var r1 = fit(viewW, viewH, stream.w, stream.h);
    var r2 = fit(r1.w, r1.h, screen.w, screen.h);
    return {
      x: r1.x + r2.x,
      y: r1.y + r2.y,
      w: r2.w,
      h: r2.h
    };
  }

  function toScreen(px, py, viewW, viewH, stream, screen) {
    var rect = screenRect(viewW, viewH, stream, screen);
    if (rect.w <= 0 || rect.h <= 0) return null;
    if (px < rect.x || px > rect.x + rect.w || py < rect.y || py > rect.y + rect.h) {
      return null;
    }
    return [(px - rect.x) / rect.w, (py - rect.y) / rect.h];
  }

  function fromScreen(nx, ny, viewW, viewH, stream, screen) {
    var rect = screenRect(viewW, viewH, stream, screen);
    if (rect.w <= 0 || rect.h <= 0) return null;
    return [rect.x + nx * rect.w, rect.y + ny * rect.h];
  }

  function round4(n) {
    return Math.round(n * 10000) / 10000;
  }

  function thinPoints(points, maxPoints) {
    var limit = maxPoints || MAX_PEN_POINTS;
    if (!Array.isArray(points) || points.length === 0) return [];
    if (points.length <= limit) return points;
    if (limit <= 1) return [points[0]];
    if (limit === 2) return [points[0], points[points.length - 1]];

    // Compute cumulative arc length so resampling preserves the whole path shape.
    var lengths = [0];
    var total = 0;
    for (var i = 1; i < points.length; i++) {
      var dx = points[i][0] - points[i - 1][0];
      var dy = points[i][1] - points[i - 1][1];
      total += Math.hypot(dx, dy);
      lengths.push(total);
    }

    var out = [points[0]];
    if (total === 0) {
      out.push(points[points.length - 1]);
      return out;
    }

    var seg = 0;
    var last = limit - 1;
    for (var j = 1; j < last; j++) {
      var target = (j / last) * total;
      while (seg < lengths.length - 2 && lengths[seg + 1] < target) {
        seg++;
      }
      var segStart = lengths[seg];
      var segLen = lengths[seg + 1] - segStart;
      var t = segLen > 0 ? (target - segStart) / segLen : 0;
      var a = points[seg];
      var b = points[seg + 1];
      out.push([
        round4(a[0] + (b[0] - a[0]) * t),
        round4(a[1] + (b[1] - a[1]) * t)
      ]);
    }
    out.push(points[points.length - 1]);
    return out;
  }

  function alphaFor(stroke, age) {
    if (!stroke) return 0;
    if (stroke.pin) return 1;
    if (age >= STROKE_LIFE) return 0;
    if (age > STROKE_LIFE - FADE_MS) {
      return Math.max(0, 1 - (age - (STROKE_LIFE - FADE_MS)) / FADE_MS);
    }
    return 1;
  }

  function reducedMotion() {
    if (typeof root.matchMedia !== 'function') return false;
    return root.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function safeColor(color) {
    return typeof color === 'string' && HEX_RE.test(color) ? color : COLORS[0];
  }

  function strokePair(ctx, drawPath, color, width) {
    // Dark outline first so strokes stay legible over bright game scenes.
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = 'rgba(6, 12, 22, 0.86)';
    ctx.lineWidth = width * 2.1;
    ctx.beginPath();
    drawPath();
    ctx.stroke();

    // Glowing coloured stroke on top.
    ctx.shadowColor = color;
    ctx.shadowBlur = width * 3.1;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    drawPath();
    ctx.stroke();
  }

  function drawDot(ctx, x, y, color, width) {
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = 'rgba(6, 12, 22, 0.86)';
    ctx.beginPath();
    ctx.arc(x, y, width * 1.15, 0, Math.PI * 2);
    ctx.fill();

    ctx.shadowColor = color;
    ctx.shadowBlur = width * 3;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, width * 0.65, 0, Math.PI * 2);
    ctx.fill();
  }

  // Four arrowheads close in on the spot, then breathe.
  function drawPing(ctx, x, y, color, base, age, still) {
    var k = still ? 1 : Math.min(1, age / 380);
    var ease = 1 - Math.pow(1 - k, 3);
    var size = base * 3.4;
    var dist = size * (2.3 + (1 - ease) * 4 + (still ? 0 : 0.18 * Math.sin(age / 170)));
    ctx.translate(x, y);
    ctx.rotate(Math.PI / 4 + (1 - ease) * Math.PI / 2);
    ctx.shadowColor = color;
    for (var i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(0, -dist);
      ctx.lineTo(-size * 0.62, -dist - size);
      ctx.lineTo(size * 0.62, -dist - size);
      ctx.closePath();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(6, 22, 16, 0.9)';
      ctx.lineWidth = base * 1.3;
      ctx.stroke();
      ctx.shadowBlur = base * 2;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.rotate(Math.PI / 2);
    }
  }

  // A size setting as a factor. A Navi before 0.10.0 sends none, and draws at full size.
  function sizeOf(percent) {
    return percent ? SIZE * percent / 100 : 1;
  }

  // Where the fairy hovers for a stroke: just off its top left.
  function perch(stroke, rect, size) {
    var pts = stroke.points;
    var first = pts[0], last = pts[pts.length - 1];
    var px = function (p) { return [rect.x + p[0] * rect.w, rect.y + p[1] * rect.h]; };
    var at = px(stroke.kind === 'circle' ? first : last);
    var gap = Math.max(34, rect.w * 0.056) * (size || 1);
    if (stroke.kind === 'circle') {
      var edge = px(last);
      gap = Math.hypot(edge[0] - at[0], edge[1] - at[1]) * 0.71 + gap * 0.5;
    }
    return [Math.max(rect.x + 30, at[0] - gap), Math.max(rect.y + 34, at[1] - gap)];
  }

  // Pressing View and a D-pad direction answers the guide. Takes a standard gamepad's buttons.
  function padReply(buttons) {
    var down = function (i) { return Boolean(buttons[i] && buttons[i].pressed); };
    if (!down(8)) return null;
    return down(12) ? 'ok' : down(15) ? 'again' : down(13) ? 'where' : down(14) ? 'help' : null;
  }

  // Short tones made here, so there are no sound files.
  var audio = null, lastTone = 0;
  function play(sound) {
    var notes = { chime: [1319, 1760], bell: [988] }[sound];
    var now = Date.now();
    if (!notes || now - lastTone < 400 || !root.AudioContext) return;
    lastTone = now;
    audio = audio || new root.AudioContext();
    if (audio.state === 'suspended') audio.resume();
    notes.forEach(function (freq, i) {
      [1, 2.76].forEach(function (partial, p) {
        var osc = audio.createOscillator(), gain = audio.createGain();
        var at = audio.currentTime + i * 0.09, end = at + (sound === 'bell' ? 1.1 : 0.45) / (p + 1);
        osc.frequency.value = freq * partial;
        gain.gain.setValueAtTime(p ? 0.02 : 0.07, at);
        gain.gain.exponentialRampToValueAtTime(0.0001, end);
        osc.connect(gain).connect(audio.destination);
        osc.start(at);
        osc.stop(end);
      });
    });
  }

  var CHEER_LIFE = 3200;
  function cheer(parent, text) {
    var box = document.createElement('div');
    box.className = 'cheer';
    for (var i = 0; i < 28; i++) {
      var spark = document.createElement('i');
      var angle = i / 28 * Math.PI * 2, far = 16 + Math.random() * 22;
      spark.style.setProperty('--dx', (Math.cos(angle) * far).toFixed(1) + 'cqw');
      spark.style.setProperty('--dy', (Math.sin(angle) * far * 0.6).toFixed(1) + 'cqw');
      spark.style.animationDelay = (Math.random() * 0.35).toFixed(2) + 's';
      box.appendChild(spark);
    }
    var words = document.createElement('b');
    words.textContent = text;
    box.appendChild(words);
    parent.appendChild(box);
    setTimeout(function () { box.remove(); }, CHEER_LIFE);
  }

  function fairy(parent) {
    var box = document.createElement('div');
    box.className = 'fairy gone';
    box.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < 5; i++) box.appendChild(document.createElement('i'));
    var img = document.createElement('img');
    img.src = 'fairy.svg';
    img.alt = '';
    box.appendChild(img);
    var tag = document.createElement('b');
    box.appendChild(tag);
    parent.appendChild(box);
    function set(x, y) {
      box.style.setProperty('--x', x + 'px');
      box.style.setProperty('--y', y + 'px');
    }
    return {
      go: function (x, y) {
        if (box.classList.contains('gone')) {
          // Fly in from the bottom rather than appearing on the spot.
          box.classList.add('still');
          set(box.clientWidth / 2, box.clientHeight + 60);
          void box.offsetWidth;
          box.classList.remove('still', 'gone');
        }
        set(x, y);
      },
      hide: function () { box.classList.add('gone'); },
      style: function (color, trail, name) {
        box.dataset.color = color || 'blue';
        box.dataset.trail = trail || 'sparks';
        tag.textContent = name || '';
      },
      remove: function () { box.remove(); }
    };
  }

  function draw(ctx, stroke, rect, age, size) {
    if (!ctx || !stroke || !rect || rect.w <= 0 || rect.h <= 0) return false;
    var pts = stroke.points;
    if (!Array.isArray(pts) || pts.length === 0) return false;
    var alpha = alphaFor(stroke, age || 0);
    if (alpha <= 0) return false;

    var color = safeColor(stroke.color);
    size = size || 1;
    var base = Math.max(1.5, Math.max(3, Math.min(7, Math.hypot(rect.w, rect.h) * 0.0032)) * size);
    var px = function (p) { return rect.x + p[0] * rect.w; };
    var py = function (p) { return rect.y + p[1] * rect.h; };

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (stroke.kind === 'ping') {
      drawPing(ctx, px(pts[0]), py(pts[0]), color, base, Math.max(0, age || 0), reducedMotion());
    } else if (stroke.kind === 'circle') {
      var cx = px(pts[0]);
      var cy = py(pts[0]);
      var edge = pts[1] || pts[0];
      var r = Math.hypot(px(edge) - cx, py(edge) - cy);
      if (r < 2) {
        drawDot(ctx, cx, cy, color, base);
      } else {
        strokePair(ctx, function () {
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
        }, color, base);
      }
    } else if (stroke.kind === 'arrow') {
      var x1 = px(pts[0]);
      var y1 = py(pts[0]);
      var head = pts[1] || pts[0];
      var x2 = px(head);
      var y2 = py(head);
      var len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 3) {
        drawDot(ctx, x1, y1, color, base);
      } else {
        var ang = Math.atan2(y2 - y1, x2 - x1);
        var hl = Math.min(len * 0.72, Math.max(14, Math.min(38, len * 0.28)) * size);
        var wx1 = x2 - hl * Math.cos(ang - 0.5);
        var wy1 = y2 - hl * Math.sin(ang - 0.5);
        var wx2 = x2 - hl * Math.cos(ang + 0.5);
        var wy2 = y2 - hl * Math.sin(ang + 0.5);
        strokePair(ctx, function () {
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.moveTo(wx1, wy1);
          ctx.lineTo(x2, y2);
          ctx.lineTo(wx2, wy2);
        }, color, base);
      }
    } else {
      if (pts.length === 1) {
        drawDot(ctx, px(pts[0]), py(pts[0]), color, base);
      } else {
        strokePair(ctx, function () {
          ctx.moveTo(px(pts[0]), py(pts[0]));
          if (pts.length === 2) {
            ctx.lineTo(px(pts[1]), py(pts[1]));
          } else {
            for (var i = 1; i < pts.length - 1; i++) {
              var mx = (px(pts[i]) + px(pts[i + 1])) / 2;
              var my = (py(pts[i]) + py(pts[i + 1])) / 2;
              ctx.quadraticCurveTo(px(pts[i]), py(pts[i]), mx, my);
            }
            var lastPt = pts[pts.length - 1];
            ctx.lineTo(px(lastPt), py(lastPt));
          }
        }, color, base);
      }
    }

    ctx.restore();
    return true;
  }

  // Shows [R3] as a keycap and *crystal* in colour. Text only, never HTML.
  function fillKeycaps(el, text) {
    el.replaceChildren();
    String(text == null ? '' : text).split(/(\[[^\[\]]{1,24}\]|\*[^*]{1,60}\*)/).forEach(function (part, i) {
      var word = part.slice(1, -1);
      if (i % 2 && part[0] === '[') word = word.replace(/^(pad|ps|key):/i, ''); // device marks are for keys.js
      if (!(i % 2) || !word.trim()) {
        if (part) el.appendChild(document.createTextNode(part));
        return;
      }
      var node = document.createElement(part[0] === '[' ? 'kbd' : 'em');
      if (part[0] === '[') node.className = 'keycap';
      node.textContent = word.trim();
      el.appendChild(node);
    });
  }

  function readToken() {
    var hash = (root.location && root.location.hash) ? root.location.hash.replace(/^#/, '').trim() : '';
    if (hash) {
      try {
        if (root.localStorage) root.localStorage.setItem(TOKEN_KEY, hash);
      } catch (_) {}
      return hash;
    }
    try {
      if (root.localStorage) return root.localStorage.getItem(TOKEN_KEY) || '';
    } catch (_) {}
    return '';
  }

  // Only addresses inside a home: a link must never send the drawing page elsewhere.
  function isHomeAddress(host) {
    var m = /^(?:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})|[a-z0-9-]{1,63}\.local)(?::(\d{1,5}))?$/i.exec(String(host || ''));
    if (!m || (m[5] && (Number(m[5]) < 1 || Number(m[5]) > 65535))) return false;
    if (!m[1]) return true;
    var a = Number(m[1]), b = Number(m[2]);
    if ([a, b, Number(m[3]), Number(m[4])].some(function (n) { return n > 255; })) return false;
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b < 128);
  }

  // "token", or "token@address,name" when the page does not come from the player's PC itself.
  function parseLink(hash) {
    var m = /^#?([^@]*)(?:@([^,]*)(?:,(.*))?)?$/.exec(String(hash || '').trim()) || [];
    var name = '';
    try { name = decodeURIComponent(m[3] || '').slice(0, 64); } catch (_) {}
    return { token: m[1] || '', host: isHomeAddress(m[2]) ? m[2] : '', name: name };
  }

  function deviceName() {
    var ua = (root.navigator && root.navigator.userAgent) || '';
    return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet') : 'Web browser';
  }

  function connect(role, handlers) {
    var h = handlers || {};
    var token = readToken();
    var ws = null;
    var retryTimer = null;
    var retryMs = 600;
    var stopped = false;

    function clearRetry() {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    }

    function failAuth() {
      stopped = true;
      clearRetry();
      if (h.onError) h.onError('bad pairing link');
      if (h.onClose) h.onClose({ code: 4001, fatal: true, reason: 'bad pairing link' });
    }

    function scheduleReconnect() {
      if (stopped) return;
      clearRetry();
      retryTimer = setTimeout(function () {
        retryTimer = null;
        open();
      }, retryMs);
      retryMs = Math.min(5000, Math.round(retryMs * 1.6));
    }

    function open() {
      if (stopped) return;
      var link = parseLink(token);
      if (!link.token) {
        failAuth();
        return;
      }
      var proto = (root.location && root.location.protocol === 'https:') ? 'wss://' : 'ws://';
      var host = link.host || (root.location ? root.location.host : '');
      if (link.host) proto = 'ws://';
      try {
        ws = new root.WebSocket(proto + host + '/ws');
      } catch (_) {
        if (h.onClose) h.onClose({ code: 0, fatal: false });
        scheduleReconnect();
        return;
      }
      ws.binaryType = 'blob';

      ws.addEventListener('open', function () {
        retryMs = 600;
        try {
          ws.send(JSON.stringify({ t: 'hello', token: link.token, role: role }));
        } catch (_) {}
        if (h.onOpen) h.onOpen();
      });

      ws.addEventListener('message', function (ev) {
        if (typeof ev.data !== 'string') {
          if (h.onFrame) h.onFrame(ev.data);
          return;
        }
        var msg;
        try {
          msg = JSON.parse(ev.data);
        } catch (_) {
          return;
        }
        if (!msg || typeof msg.t !== 'string') return;
        switch (msg.t) {
          case 'state': if (h.onState) h.onState(msg); break;
          case 'stroke': if (h.onStroke) h.onStroke(msg); break;
          case 'layout': if (h.onLayout) h.onLayout(msg.layout); break;
          case 'boxes': if (h.onBoxes) h.onBoxes(msg.boxes); break;
          case 'drawn': if (h.onDrawn) h.onDrawn(msg.id); break;
          case 'remove': if (h.onRemove) h.onRemove(msg.id); break;
          case 'clear': if (h.onClear) h.onClear(); break;
          case 'say': if (h.onSay) h.onSay(msg); break;
          case 'cheer': if (h.onCheer) h.onCheer(msg); break;
          case 'picture': if (h.onPicture) h.onPicture(msg); break;
          case 'picture.hide': if (h.onPicture) h.onPicture(null); break;
          case 'reply': if (h.onReply) h.onReply(msg.kind); break;
          case 'saved': if (h.onSaved) h.onSaved(msg.ok); break;
          case 'help': if (h.onHelp) h.onHelp(); break;
          case 'navi': if (h.onNavi) h.onNavi(msg.navi); break;
          case 'watching': if (h.onWatching) h.onWatching(); break;
          case 'noframe': if (h.onNoFrame) h.onNoFrame(msg.reason); break;
        }
      });

      ws.addEventListener('close', function (ev) {
        ws = null;
        if (ev && ev.code === 4001) {
          failAuth();
          return;
        }
        if (h.onClose) h.onClose({ code: ev ? ev.code : 0, fatal: false });
        scheduleReconnect();
      });
    }

    function onHashChange() {
      var next = readToken();
      if (!next || next === token) return;
      token = next;
      stopped = false;
      retryMs = 600;
      clearRetry();
      if (ws) {
        try { ws.close(); } catch (_) {}
        ws = null;
      }
      open();
    }

    if (typeof root.addEventListener === 'function') {
      root.addEventListener('hashchange', onHashChange);
    }

    open();

    return {
      send: function (obj) {
        if (!ws || ws.readyState !== 1) return false;
        try {
          ws.send(JSON.stringify(obj));
          return true;
        } catch (_) {
          return false;
        }
      },
      close: function () {
        stopped = true;
        clearRetry();
        if (typeof root.removeEventListener === 'function') {
          root.removeEventListener('hashchange', onHashChange);
        }
        if (ws) {
          try { ws.close(); } catch (_) {}
          ws = null;
        }
      }
    };
  }

  var Navi = {
    STROKE_LIFE: STROKE_LIFE,
    FADE_MS: FADE_MS,
    HINT_LIFE: HINT_LIFE,
    MAX_PEN_POINTS: MAX_PEN_POINTS,
    COLORS: COLORS,
    fit: fit,
    screenRect: screenRect,
    isHomeAddress: isHomeAddress,
    parseLink: parseLink,
    deviceName: deviceName,
    toScreen: toScreen,
    fromScreen: fromScreen,
    thinPoints: thinPoints,
    alphaFor: alphaFor,
    reducedMotion: reducedMotion,
    draw: draw,
    perch: perch,
    sizeOf: sizeOf,
    fairy: fairy,
    padReply: padReply,
    play: play,
    cheer: cheer,
    CHEER_LIFE: CHEER_LIFE,
    fillKeycaps: fillKeycaps,
    connect: connect
  };

  root.Navi = Navi;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Navi;
  }
})(globalThis);
