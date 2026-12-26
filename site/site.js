// The demo runs Navi's own drawing code (navi.js, keys.js) over a picture.
(function () {
  'use strict';
  var screen = document.getElementById('screen'), canvas = document.getElementById('ink'), ctx = canvas.getContext('2d');
  var hint = document.getElementById('demo-hint'), fairy = Navi.fairy(screen);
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
    var before = strokes.length;
    strokes = strokes.filter(function (s) { return Navi.draw(ctx, s, { x: 0, y: 0, w: w, h: h }, Math.max(0, now - s.at)); });
    if (strokes.length !== before) follow();
    if (strokes.length && !raf) raf = requestAnimationFrame(paint);
  }
  function add(s) { s.at = performance.now(); if (strokes.indexOf(s) < 0) strokes.push(s); follow(); if (!raf) raf = requestAnimationFrame(paint); }

  function follow() {
    var s = strokes[strokes.length - 1];
    if (s) { var p = Navi.perch(s, { x: 0, y: 0, w: w, h: h }); fairy.go(p[0], p[1]); }
    else if (!hint.hidden) fairy.go(hint.offsetLeft - hint.offsetWidth / 2 + 6, hint.offsetTop + 2);
    else fairy.hide();
  }

  function say(text) {
    clearTimeout(hintTimer);
    hint.hidden = false;
    Keys.dialog(hint, text);
    follow();
    hintTimer = setTimeout(function () { hint.hidden = true; follow(); }, Navi.HINT_LIFE);
  }

  function play(button) {
    if (button.dataset.cheer) { Navi.cheer(screen, button.dataset.cheer); return; }
    strokes = [];
    var c = (button.dataset.circle || button.dataset.ping || '').split(',').map(Number);
    if (button.dataset.circle) add({ kind: 'circle', color: '#ffd83d', points: [[c[0], c[1]], [c[0] + c[2], c[1]]] });
    if (button.dataset.ping) add({ kind: 'ping', color: '#ffd83d', points: [c] });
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
    active = { kind: 'ping', color: '#ffd83d', points: [at(ev)] };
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

  // Start the demo when it first comes into view.
  var seen = new IntersectionObserver(function (e) {
    if (e[0].isIntersecting) { seen.disconnect(); play(buttons[0]); }
  }, { threshold: 0.5 });
  seen.observe(screen);
})();
