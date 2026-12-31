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
  var questsEl = document.getElementById('quests');
  var questListEl = document.getElementById('quest-list');
  var pictureEl = document.getElementById('picture');
  var toastEl = document.getElementById('toast');
  var pictureTimer = null;
  var toastTimer = null;
  var cheersUntil = 0;

  var settings = {};
  var guides = [];
  var quests = null;
  var questGame = '';
  var fairies = new Map(); // one for each guide, and 0 for a guide who has left
  var hintBy = 0;
  var lastHint = null;
  var recent = []; // latest marks, for "Show me again"
  var PICTURE_LIFE = 12000;

  // Second-screen mode: the same parts on the player's phone or tablet (player.html).
  var second = document.body.classList.contains('second');
  var stageEl = document.getElementById('stage');
  var shotEl = document.getElementById('shot');
  var idleEl = document.getElementById('idle');

  // Where the game is on this page. The overlay lies right on top of it.
  function area() {
    if (!second) return { x: 0, y: 0, w: viewW, h: viewH };
    var r = stageEl.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  function askFrame() {
    if (second && strokes.size && conn) conn.send({ t: 'frame' });
  }

  function syncStage() {
    if (!second || stageEl.hidden === !strokes.size) return;
    stageEl.hidden = !strokes.size;
    if (stageEl.hidden) setShot(null); else askFrame();
  }

  function setShot(url) {
    if (shotEl.src) URL.revokeObjectURL(shotEl.src);
    if (url) shotEl.src = url; else shotEl.removeAttribute('src');
  }

  function guideOf(by) {
    return guides.find(function (g) { return g.id === by; }) || null;
  }

  function nameOf(by) {
    var guide = guideOf(by);
    return guide && guides.length > 1 ? guide.name : '';
  }

  function fairyOf(by) {
    var guide = guideOf(by), id = guide ? by : 0;
    if (!fairies.has(id)) fairies.set(id, Navi.fairy(document.body));
    var fairy = fairies.get(id);
    fairy.style(guide ? guide.color : settings.color, settings.trail, nameOf(by));
    return fairy;
  }

  // On the player's phone the page is made for reading up close, so 100% is its own size there.
  function sizeOf(name) {
    return second ? (settings[name] || 100) / 100 : Navi.sizeOf(settings[name] || 100);
  }

  function applySizes() {
    document.body.style.setProperty('--boxes', sizeOf('boxSize'));
    document.body.style.setProperty('--fairy', sizeOf('fairySize'));
  }

  function resize() {
    var dpr = window.devicePixelRatio || 1;
    viewW = window.innerWidth || 1;
    viewH = window.innerHeight || 1;
    canvas.width = Math.max(1, Math.round(viewW * dpr));
    canvas.height = Math.max(1, Math.round(viewH * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderFrame(performance.now());
    if (second) moveFairy(); else applyLayout();
  }

  function hasCard() {
    return Boolean(!paused && cardGame && Array.isArray(notes[cardGame]) && notes[cardGame].length > 0);
  }

  // The helper can put these elsewhere and make them bigger or smaller.
  var ITEMS = { hint: hintEl, card: cardEl, quests: questsEl, picture: pictureEl };
  var layout = {};
  var toldBoxes = '';

  function applyLayout() {
    if (second) return;
    Object.keys(ITEMS).forEach(function (name) {
      var el = ITEMS[name], place = layout[name], css = el.style;
      if (!place) {
        css.left = css.top = css.right = css.bottom = css.transform = '';
        return;
      }
      css.right = css.bottom = 'auto';
      var zoom = el.currentCSSZoom || 1; // left and top are zoomed too, offsetWidth is not
      var w = el.offsetWidth * zoom || 1, h = el.offsetHeight * zoom || 1;
      // All of it stays on the screen, also when the list grows.
      var size = Math.min(place.size, viewW * 0.98 / w, viewH * 0.98 / h);
      var keep = function (at, room, len) { return Math.max(len / 2, Math.min(room - len / 2, at * room)); };
      css.left = keep(place.x, viewW, w * size) / zoom + 'px';
      css.top = keep(place.y, viewH, h * size) / zoom + 'px';
      css.transform = 'translate(-50%, -50%) scale(' + size + ')';
    });
    moveFairy();
    tellBoxes();
  }

  // So that the helper's page can put its handles in the right places.
  function tellBoxes() {
    if (second || !conn) return;
    var boxes = {}, part = function (n) { return Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000; };
    Object.keys(ITEMS).forEach(function (name) {
      var r = ITEMS[name].getBoundingClientRect();
      if (r.width && r.height) boxes[name] = [part(r.left / viewW), part(r.top / viewH), part(r.width / viewW), part(r.height / viewH)];
    });
    var text = JSON.stringify(boxes);
    if (text !== toldBoxes && conn.send({ t: 'boxes', boxes: boxes })) toldBoxes = text;
  }

  function syncVisible() {
    var on = strokes.size > 0 || hasHint || hasCard() || !questsEl.hidden || !pictureEl.hidden || !toastEl.hidden || cheersUntil > Date.now();
    if (on !== lastVisible) {
      lastVisible = on;
      if (conn) conn.send({ t: 'visible', on: on });
    }
  }

  // Each fairy goes to its guide's newest mark, else to the corner of their hint.
  function moveFairy() {
    syncStage();
    var spots = new Map();
    if (hasHint) {
      var box = hintEl.getBoundingClientRect();
      spots.set(fairyOf(hintBy), { at: -1, x: box.left + 6, y: box.top + 2 });
    }
    strokes.forEach(function (entry) {
      var fairy = fairyOf(entry.stroke.by), spot = spots.get(fairy);
      if (spot && spot.at > entry.updatedAt) return;
      var p = Navi.perch(entry.stroke, area(), (sizeOf('fairySize') + sizeOf('markSize')) / 2);
      spots.set(fairy, { at: entry.updatedAt, x: p[0], y: p[1] });
    });
    fairies.forEach(function (fairy) {
      var spot = spots.get(fairy);
      if (spot) fairy.go(spot.x, spot.y); else fairy.hide();
    });
  }

  function stopRaf() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function renderFrame(now) {
    ctx.clearRect(0, 0, viewW, viewH);
    var rect = area();
    var still = Navi.reducedMotion();
    var needsMore = false;
    var expired = [];

    strokes.forEach(function (entry, id) {
      var age = now - entry.updatedAt;
      var drawn = Navi.draw(ctx, entry.stroke, rect, age, sizeOf('markSize'));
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

  function showHint(text, by) {
    if (typeof text !== 'string' || !text.trim()) return;
    if (hintTimer !== null) clearTimeout(hintTimer);
    if (hintFadeTimer !== null) clearTimeout(hintFadeTimer);

    hintBy = by || 0;
    Keys.dialog(hintEl, text, nameOf(by));
    hintEl.classList.remove('fading');
    hintEl.hidden = false;
    hasHint = true;
    moveFairy();
    syncVisible();
    if (second) return; // stays until the next one, or "Got it"

    hintFadeTimer = setTimeout(function () {
      hintFadeTimer = null;
      hintEl.classList.add('fading');
    }, Math.max(0, Navi.HINT_LIFE - 350));

    hintTimer = setTimeout(function () {
      hintTimer = null;
      clearHint();
    }, Navi.HINT_LIFE);
  }

  function toast(text, ms) {
    clearTimeout(toastTimer);
    toastEl.textContent = text;
    toastEl.hidden = false;
    syncVisible();
    toastTimer = setTimeout(function () { toastEl.hidden = true; syncVisible(); }, ms || 2500);
  }

  function hidePicture() {
    clearTimeout(pictureTimer);
    pictureEl.hidden = true;
    pictureEl.firstElementChild.removeAttribute('src');
    syncVisible();
  }

  function speak(text) {
    if (!settings.voice || !window.speechSynthesis) return;
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(Keys.spoken(text)));
  }

  function celebrate(text) {
    Navi.cheer(document.body, text);
    cheersUntil = Date.now() + Navi.CHEER_LIFE;
    syncVisible();
    setTimeout(syncVisible, Navi.CHEER_LIFE + 50);
    Navi.play(settings.sound);
    speak(text);
  }

  function renderQuests(next, game) {
    var finished = Boolean(quests && game === questGame && next.show && !paused && next.items.some(function (it) {
      return it.done && quests.items.some(function (old) { return old.text === it.text && !old.done; });
    }));
    quests = next;
    questGame = game;
    questListEl.replaceChildren();
    next.items.forEach(function (it) {
      var li = document.createElement('li');
      li.className = 'quest' + (it.done ? ' done' : '');
      li.textContent = it.text;
      questListEl.appendChild(li);
    });
    questsEl.hidden = paused || !next.show || !next.items.length;
    if (finished) celebrate('Quest complete!');
  }

  function onReply(kind) {
    if (kind === 'ok') {
      clearHint();
      hidePicture();
      toast('Got it');
    } else if (kind === 'where') {
      toast(guides.length ? 'Asked where' : 'No helper is connected');
    } else if (kind === 'again' && !paused) {
      if (!lastHint && !recent.length) { toast('Nothing to show again'); return; }
      if (lastHint) { showHint(lastHint.text, lastHint.by); speak(lastHint.text); }
      var now = performance.now(), newest = recent.length ? recent[recent.length - 1].at : 0;
      recent.forEach(function (r) {
        if (r.at > newest - Navi.STROKE_LIFE) strokes.set(r.stroke.id, { stroke: r.stroke, updatedAt: now });
      });
      moveFairy();
      kickDraw();
    }
  }

  // The controller. This page keeps running while its window is hidden.
  var padHeld = {};
  setInterval(function () {
    if (second || !settings.pad || !navigator.getGamepads) return;
    Array.prototype.forEach.call(navigator.getGamepads(), function (pad) {
      if (!pad || pad.mapping !== 'standard') return;
      var kind = Navi.padReply(pad.buttons);
      if (kind && kind !== padHeld[pad.index] && conn) conn.send({ t: 'reply', kind: kind });
      padHeld[pad.index] = kind;
    });
  }, 80);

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
    hidePicture();
    questsEl.hidden = true;
    syncVisible();
  }

  window.addEventListener('resize', resize);
  resize();

  conn = Navi.connect('overlay', {
    onState: function (msg) {
      var wasPaused = paused;
      settings = msg.settings || {};
      applySizes();
      guides = Array.isArray(msg.guideList) ? msg.guideList : [];
      paused = Boolean(msg.paused);
      document.body.classList.toggle('hint-top', Boolean(msg.hintTop));
      if (second) {
        document.getElementById('pause').setAttribute('aria-pressed', paused ? 'true' : 'false');
        idleEl.textContent = paused ? 'Paused' : guides.length ? 'Your helper is watching over you' : 'Waiting for your helper';
        if (msg.screen) stageEl.style.aspectRatio = msg.screen.w + ' / ' + msg.screen.h;
      }
      notes = (msg.notes && typeof msg.notes === 'object') ? msg.notes : {};
      fairies.forEach(function (fairy, id) {
        if (id && !guideOf(id)) { fairy.remove(); fairies.delete(id); }
      });
      cardGame = typeof msg.card === 'string' ? msg.card : null;
      if (paused) {
        strokes.clear();
        stopRaf();
        ctx.clearRect(0, 0, viewW, viewH);
        clearHint();
        hidePicture();
        lastHint = null;
        recent = [];
      }
      if (paused !== wasPaused) showHint(paused ? 'Navi paused' : 'Navi is back');
      renderCard();
      renderQuests(msg.quests || { show: false, items: [] }, msg.game);
      layout = msg.layout || {};
      applyLayout();
      moveFairy();
      kickDraw(); // pinned marks may have a new size
    },
    onLayout: function (next) {
      layout = next || {};
      applyLayout();
    },
    onStroke: function (msg) {
      if (paused || !msg.id) return;
      var now = performance.now();
      var isNew = !strokes.has(msg.id);
      if (isNew) Navi.play(settings.sound);
      strokes.set(msg.id, { stroke: msg, updatedAt: now });
      recent = recent.filter(function (r) { return r.stroke.id !== msg.id; }).slice(-19);
      recent.push({ stroke: msg, at: now });
      moveFairy();
      kickDraw();
      // On show, or as good as: told after the first frame that has it.
      if (isNew) requestAnimationFrame(function () { setTimeout(function () { conn.send({ t: 'drawn', id: msg.id }); }, 0); });
    },
    onRemove: function (id) {
      recent = recent.filter(function (r) { return r.stroke.id !== id; });
      if (strokes.delete(id)) {
        moveFairy();
        kickDraw();
      }
    },
    onClear: function () {
      strokes.clear();
      recent = [];
      hidePicture();
      stopRaf();
      ctx.clearRect(0, 0, viewW, viewH);
      moveFairy();
      syncVisible();
    },
    onSay: function (msg) {
      if (paused) return;
      showHint(msg.text, msg.by);
      if (msg.by) lastHint = msg; // not Navi's own messages
      if (msg.by) speak(msg.text);
      if (second && navigator.vibrate) navigator.vibrate(80);
      Navi.play(settings.sound);
    },
    onCheer: function (msg) {
      if (!paused) celebrate(msg.text);
    },
    onPicture: function (msg) {
      if (!msg || paused) { hidePicture(); return; }
      clearTimeout(pictureTimer);
      pictureEl.firstElementChild.src = 'data:image/jpeg;base64,' + msg.jpeg;
      pictureEl.hidden = false;
      if (!msg.keep && !second) pictureTimer = setTimeout(hidePicture, PICTURE_LIFE);
      Navi.play(settings.sound);
      syncVisible();
    },
    onReply: onReply,
    onWatching: function () { toast('Your helper is watching now', 6000); },
    onSaved: function (ok) {
      toast(ok ? 'Saved to your journal' : 'Could not save this moment');
    },
    onFrame: function (blob) {
      if (second && strokes.size) setShot(URL.createObjectURL(blob));
    },
    onError: function () {
      if (second) idleEl.textContent = 'This link no longer works. Scan the code again.';
    },
    onClose: function (info) {
      clearAll();
      toldBoxes = '';
      lastVisible = false;
      if (second && !info.fatal) idleEl.textContent = 'Looking for Navi…';
    }
  });

  // Things grow, shrink, come and go.
  var sizes = new ResizeObserver(applyLayout);
  Object.keys(ITEMS).forEach(function (name) { sizes.observe(ITEMS[name], { box: 'border-box' }); });

  if (second) {
    setInterval(askFrame, 700);
    document.querySelectorAll('[data-reply]').forEach(function (b) {
      b.addEventListener('click', function () { conn.send({ t: 'reply', kind: b.dataset.reply }); });
    });
    document.getElementById('pause').addEventListener('click', function () { conn.send({ t: 'pause', on: !paused }); });
    document.getElementById('begin').addEventListener('click', function () {
      document.getElementById('start').hidden = true;
      // Phones only allow speech that began with a tap.
      if (window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
    });
  }
})();
