(function () {
  'use strict';

  var canvas = document.getElementById('canvas');
  var ctx = canvas.getContext('2d');
  var hintEl = document.getElementById('hint');
  var cardEl = document.getElementById('card');
  var cardTitleEl = document.getElementById('card-title');
  var cardListEl = document.getElementById('card-list');

  var strokes = new Map();
  var notes = {};
  var cardGame = null;
  var paused = false;
  var hintTimer = null;
  var hintFadeTimer = null;
  var hasHint = false;
  var rafId = 0;
  var lastVisible = false;
  var viewW = 1;
  var viewH = 1;
  var conn = null;
  var fairy = Navi.fairy(document.body);

  function resize() {
    var dpr = window.devicePixelRatio || 1;
    viewW = window.innerWidth || 1;
    viewH = window.innerHeight || 1;
    canvas.width = Math.max(1, Math.round(viewW * dpr));
    canvas.height = Math.max(1, Math.round(viewH * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderFrame(performance.now());
  }

  function hasCard() {
    return Boolean(!paused && cardGame && Array.isArray(notes[cardGame]) && notes[cardGame].length > 0);
  }

  function syncVisible() {
    var on = strokes.size > 0 || hasHint || hasCard();
    if (on !== lastVisible) {
      lastVisible = on;
      if (conn) conn.send({ t: 'visible', on: on });
    }
  }

  // The fairy goes to the newest mark, else to the corner of the hint box.
  function moveFairy() {
    var newest = null;
    strokes.forEach(function (entry) {
      if (!newest || entry.updatedAt >= newest.updatedAt) newest = entry;
    });
    if (newest) {
      var spot = Navi.perch(newest.stroke, { x: 0, y: 0, w: viewW, h: viewH });
      fairy.go(spot[0], spot[1]);
    } else if (hasHint) {
      var box = hintEl.getBoundingClientRect();
      fairy.go(box.left + 6, box.top + 2);
    } else {
      fairy.hide();
    }
  }

  function stopRaf() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function renderFrame(now) {
    ctx.clearRect(0, 0, viewW, viewH);
    var rect = { x: 0, y: 0, w: viewW, h: viewH };
    var still = Navi.reducedMotion();
    var needsMore = false;
    var expired = [];

    strokes.forEach(function (entry, id) {
      var age = now - entry.updatedAt;
      var drawn = Navi.draw(ctx, entry.stroke, rect, age);
      if (!drawn && !entry.stroke.pin) {
        expired.push(id);
        return;
      }
      if (!entry.stroke.pin || (entry.stroke.kind === 'ping' && !still)) {
        needsMore = true;
      }
    });

    for (var i = 0; i < expired.length; i++) {
      strokes.delete(expired[i]);
    }
    if (expired.length) moveFairy();
    syncVisible();
    return needsMore;
  }

  function tick(now) {
    rafId = 0;
    if (renderFrame(now)) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function kickDraw() {
    if (!rafId) {
      if (renderFrame(performance.now())) {
        rafId = requestAnimationFrame(tick);
      }
    }
  }

  function clearHint() {
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }
    if (hintFadeTimer !== null) {
      clearTimeout(hintFadeTimer);
      hintFadeTimer = null;
    }
    hasHint = false;
    hintEl.hidden = true;
    hintEl.classList.remove('fading');
    hintEl.replaceChildren();
    moveFairy();
    syncVisible();
  }

  function showHint(text) {
    if (typeof text !== 'string' || !text.trim()) return;
    if (hintTimer !== null) clearTimeout(hintTimer);
    if (hintFadeTimer !== null) clearTimeout(hintFadeTimer);

    Keys.dialog(hintEl, text);
    hintEl.classList.remove('fading');
    hintEl.hidden = false;
    hasHint = true;
    moveFairy();
    syncVisible();

    hintFadeTimer = setTimeout(function () {
      hintFadeTimer = null;
      hintEl.classList.add('fading');
    }, Math.max(0, Navi.HINT_LIFE - 350));

    hintTimer = setTimeout(function () {
      hintTimer = null;
      clearHint();
    }, Navi.HINT_LIFE);
  }

  function renderCard() {
    while (cardListEl.firstChild) cardListEl.removeChild(cardListEl.firstChild);
    if (!hasCard()) {
      cardEl.hidden = true;
      syncVisible();
      return;
    }
    cardTitleEl.textContent = cardGame;
    var items = notes[cardGame];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item) continue;
      var li = document.createElement('li');
      li.className = 'card-row';

      var keyText = typeof item.key === 'string' ? item.key.trim() : '';
      var bodyText = typeof item.text === 'string' ? item.text : '';

      if (keyText) {
        var keyWrap = document.createElement('span');
        keyWrap.className = 'card-key';
        if (/^\[.+\]$/.test(keyText)) {
          Navi.fillKeycaps(keyWrap, keyText);
        } else {
          var kbd = document.createElement('kbd');
          kbd.className = 'keycap';
          kbd.textContent = keyText;
          keyWrap.appendChild(kbd);
        }
        li.appendChild(keyWrap);
      }

      if (bodyText) {
        var textWrap = document.createElement('span');
        textWrap.className = 'card-text';
        Navi.fillKeycaps(textWrap, bodyText);
        li.appendChild(textWrap);
      }

      if (li.firstChild) cardListEl.appendChild(li);
    }
    cardEl.hidden = !cardListEl.firstChild;
    syncVisible();
  }

  function clearAll() {
    strokes.clear();
    stopRaf();
    ctx.clearRect(0, 0, viewW, viewH);
    clearHint();
    cardGame = null;
    notes = {};
    renderCard();
    syncVisible();
  }

  window.addEventListener('resize', resize);
  resize();

  conn = Navi.connect('overlay', {
    onState: function (msg) {
      var wasPaused = paused;
      paused = Boolean(msg.paused);
      document.body.classList.toggle('hint-top', Boolean(msg.hintTop));
      notes = (msg.notes && typeof msg.notes === 'object') ? msg.notes : {};
      cardGame = typeof msg.card === 'string' ? msg.card : null;
      if (paused) {
        strokes.clear();
        stopRaf();
        ctx.clearRect(0, 0, viewW, viewH);
        clearHint();
      }
      if (paused !== wasPaused) showHint(paused ? 'Navi paused' : 'Navi is back');
      renderCard();
      syncVisible();
    },
    onStroke: function (msg) {
      if (paused || !msg.id) return;
      strokes.set(msg.id, { stroke: msg, updatedAt: performance.now() });
      moveFairy();
      kickDraw();
    },
    onRemove: function (id) {
      if (strokes.delete(id)) {
        moveFairy();
        kickDraw();
      }
    },
    onClear: function () {
      strokes.clear();
      stopRaf();
      ctx.clearRect(0, 0, viewW, viewH);
      moveFairy();
      syncVisible();
    },
    onSay: function (msg) {
      if (paused) return;
      showHint(msg.text);
    },
    onClose: function () {
      clearAll();
      lastVisible = false;
    }
  });
})();
