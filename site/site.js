// The demo runs Navi's own drawing code (navi.js, keys.js) over a picture.
(function () {
  'use strict';
  var screen = document.getElementById('screen'), canvas = document.getElementById('ink'), ctx = canvas.getContext('2d');
  var hint = document.getElementById('demo-hint'), keys = document.getElementById('demo-keys');
  var strokes = [], raf = 0, hintTimer = 0, active = null, w = 1, h = 1;

  new ResizeObserver(function () {
    var dpr = devicePixelRatio || 1;
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint();
  }).observe(screen);

  function paint() {
    raf = 0;
    var now = performance.now();
    ctx.clearRect(0, 0, w, h);
    strokes = strokes.filter(function (s) { return Navi.draw(ctx, s, { x: 0, y: 0, w: w, h: h }, Math.max(0, now - s.at)); });
    if (strokes.length && !raf) raf = requestAnimationFrame(paint);
  }
  function add(s) { s.at = performance.now(); if (strokes.indexOf(s) < 0) strokes.push(s); if (!raf) raf = requestAnimationFrame(paint); }

  function say(text) {
    clearTimeout(hintTimer);
    Navi.fillKeycaps(hint, text);
    hint.hidden = false;
    var spec = Keys.parse(text);
    keys.replaceChildren();
    keys.hidden = !spec;
    if (spec) {
      keys.appendChild(Keys.svg(spec));
      if (Keys.caption(spec)) { var p = document.createElement('p'); p.textContent = Keys.caption(spec); keys.appendChild(p); }
    }
    hintTimer = setTimeout(function () { hint.hidden = keys.hidden = true; }, Navi.HINT_LIFE);
  }

  function play(button) {
    if (button.dataset.circle) {
      var c = button.dataset.circle.split(',').map(Number);
      add({ kind: 'circle', color: '#fde047', points: [[c[0], c[1]], [c[0] + c[2], c[1]]] });
    }
    say(button.dataset.say);
  }
  var buttons = document.querySelectorAll('.try button');
  buttons.forEach(function (b) { b.addEventListener('click', function () { play(b); }); });

  function at(ev) {
    var r = canvas.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))];
  }
  canvas.addEventListener('pointerdown', function (ev) {
    canvas.setPointerCapture(ev.pointerId);
    active = { kind: 'ping', color: '#67e8f9', points: [at(ev)] };
    add(active);
  });
  canvas.addEventListener('pointermove', function (ev) {
    if (!active) return;
    var p = at(ev), a = active.points[0];
    if (active.kind === 'ping' && Math.hypot((p[0] - a[0]) * w, (p[1] - a[1]) * h) < 8) return;
    active.kind = 'pen';
    active.points = Navi.thinPoints(active.points.concat([p]));
    add(active);
  });
  ['pointerup', 'pointercancel'].forEach(function (t) { canvas.addEventListener(t, function () { active = null; }); });

  play(buttons[0]);
})();
