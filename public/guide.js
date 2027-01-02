(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);
  var isOver = params.get('over') === '1';
  if (isOver) {
    document.documentElement.classList.add('is-over');
  }

  var STREAM_KEY = 'navi.streamSize';
  var BASE_TITLE = 'Navi Guide';
  var FRAME_INTERVAL_MS = 500;
  var SEND_INTERVAL_MS = 16;
  var TAP_THRESHOLD_PX = 8;
  var ECHO_MS = 250;

  // Elements
  var statusEl = document.getElementById('status');
  var helpBanner = document.getElementById('help-banner');
  var btnHelpDismiss = document.getElementById('btn-help-dismiss');
  var errorBanner = document.getElementById('error-banner');
  var stageEl = document.getElementById('stage');
  var bgCanvas = document.getElementById('bg-canvas');
  var bgCtx = bgCanvas.getContext('2d');
  var drawCanvas = document.getElementById('draw-canvas');
  var drawCtx = drawCanvas.getContext('2d');
  var stageMessage = document.getElementById('stage-message');

  var btnStream = document.getElementById('btn-stream');
  var streamPanel = document.getElementById('stream-panel');
  var btnStreamClose = document.getElementById('btn-stream-close');
  var streamPreset = document.getElementById('stream-preset');
  var streamCustom = document.getElementById('stream-custom');
  var streamWInput = document.getElementById('stream-w');
  var streamHInput = document.getElementById('stream-h');
  var btnStreamApply = document.getElementById('btn-stream-apply');

  var btnNotes = document.getElementById('btn-notes');
  var notesPanel = document.getElementById('notes-panel');
  var btnNotesClose = document.getElementById('btn-notes-close');
  var notesDirtyBadge = document.getElementById('notes-dirty');
  var gameSelect = document.getElementById('game-select');
  var btnDeleteGame = document.getElementById('btn-delete-game');
  var addGameForm = document.getElementById('add-game-form');
  var newGameInput = document.getElementById('new-game-input');
  var btnShowCard = document.getElementById('btn-show-card');
  var notesList = document.getElementById('notes-list');
  var btnAddRow = document.getElementById('btn-add-row');
  var btnSaveNotes = document.getElementById('btn-save-notes');

  var hintForm = document.getElementById('hint-form');
  var hintInput = document.getElementById('hint-input');

  var toolButtons = Array.prototype.slice.call(document.querySelectorAll('.tool-btn[data-tool]'));
  var btnPin = document.getElementById('btn-pin');
  var btnUndo = document.getElementById('btn-undo');
  var btnClear = document.getElementById('btn-clear');

  // App state
  var conn = null;
  var connected = false;
  var fatalError = false;
  var paused = false;
  var pausedText = 'They paused Navi';
  var secondScreen = false;
  var screen = { w: 1920, h: 1080 };
  var given = /^(\d{3,4})x(\d{3,4})$/.exec(params.get('stream') || ''); // Navi started the stream and knows its size
  var customStream = given ? { w: Number(given[1]), h: Number(given[2]) } : loadStreamSize();
  // Where Moonlight's picture is in this window, in parts, when Navi did not open it: [x, y, w, h]
  var PICTURE_KEY = 'navi.picture';
  var picture = isOver && !given ? loadPicture() : null;
  var stageW = 1;
  var stageH = 1;

  // Drawing state
  var tool = 'pen';
  var color = Navi.COLORS[0];
  var pinned = false;
  var strokes = new Map();
  var myStrokeIds = [];
  var strokeSeq = 0;
  var rafId = 0;

  var activePointerId = null;
  var activeStroke = null;
  var activeStartPx = null;
  var activeDragged = false;
  var activeLastSentAt = 0;
  var activeSendTimer = null;

  // Frame capture state (normal mode only)
  var currentImg = null;
  var currentBlobUrl = null;
  var framePending = false;
  var lastFrameReqAt = 0;
  var frameTimer = null;
  var noFrameReason = null;

  // Notes state
  var serverNotes = {};
  var cardGame = null;
  var selectedGame = '';
  var draftItems = [];
  var draftIsNew = false;
  var notesDirty = false;
  var helpActive = false;
  var firstState = true;

  // The app on the website: this page, away from the player's PC.
  var isApp = document.documentElement.dataset.app !== undefined;
  if (isApp) {
    var btnBack = document.getElementById('btn-exit');
    btnBack.hidden = false;
    btnBack.addEventListener('click', function () { window.location.href = './'; });
  }

  // On the PC's own page, a visitor without a link can get in with the numbers on its screen.
  var codeForm = document.getElementById('code-form');
  codeForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var say = document.getElementById('code-error');
    var DEVICE_ID = 'navi.device-id', id = '';
    try { id = localStorage.getItem(DEVICE_ID) || ''; } catch (_) {}
    if (!/^[0-9a-f]{16}$/.test(id)) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(8)), function (n) { return n.toString(16).padStart(2, '0'); }).join('');
      try { localStorage.setItem(DEVICE_ID, id); } catch (_) {}
    }
    var code = document.getElementById('code-input').value.replace(/\D/g, '');
    if (code.length !== 6) { say.textContent = 'Type all six numbers.'; return; }
    fetch('/pair', { headers: { 'X-Navi-Code': code, 'X-Navi-Device': id, 'X-Navi-Name': encodeURIComponent(Navi.deviceName()) } })
      .then(function (r) { return r.json().then(function (body) { return { status: r.status, token: body.token }; }); })
      .then(function (r) {
        if (r.token) { window.location.hash = r.token; window.location.reload(); return; }
        say.textContent = r.status === 403 ? 'Those numbers are not right.' : 'That PC is not showing any numbers right now.';
      })
      .catch(function () { say.textContent = 'Could not reach that PC.'; });
  });

  if (isOver) {
    // One bar over the game: the panel buttons join the tools, and the status shows only when something is wrong.
    document.querySelector('.dock').appendChild(document.querySelector('.topbar-actions'));
    document.getElementById('notices').prepend(statusEl);
    btnStream.hidden = false;
    var btnExit = document.getElementById('btn-exit');
    btnExit.hidden = false;
    btnExit.addEventListener('click', function () { window.close(); });
    syncStreamInputs();
    if (window.naviApp) {
      document.getElementById('stream-tools').hidden = false;
      document.querySelectorAll('[data-app]').forEach(function (b) {
        if (b.dataset.needs && !window.naviApp[b.dataset.needs]) b.hidden = true;
        b.addEventListener('click', function () { window.naviApp.tools(b.dataset.app); });
      });
    }
  }

  function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.setAttribute('class', 'i');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#i-' + name);
    svg.appendChild(use);
    return svg;
  }

  // A small icon button. Its words show beside the icon where there is room for them.
  function iconButton(name, words, label) {
    var b = document.createElement('button');
    var span = document.createElement('span');
    b.type = 'button';
    b.className = 'icon-btn';
    b.title = words;
    if (label) b.setAttribute('aria-label', label);
    span.textContent = words;
    b.append(icon(name), span);
    return b;
  }

  function loadStreamSize() {
    try {
      var raw = localStorage.getItem(STREAM_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && parsed.w >= 160 && parsed.h >= 120) {
        return { w: Math.round(parsed.w), h: Math.round(parsed.h) };
      }
    } catch (_) {}
    return null;
  }

  function loadPicture() {
    try {
      var p = JSON.parse(localStorage.getItem(PICTURE_KEY));
      if (Array.isArray(p) && p.length === 4 && p.every(function (n) { return n >= 0 && n <= 1; }) && p[2] > 0.05 && p[3] > 0.05) return p;
    } catch (_) {}
    return null;
  }

  function saveStreamSize(size) {
    customStream = size;
    try {
      if (size) {
        localStorage.setItem(STREAM_KEY, JSON.stringify(size));
      } else {
        localStorage.removeItem(STREAM_KEY);
      }
    } catch (_) {}
  }

  function activeStream() {
    return customStream || screen;
  }

  function syncStreamInputs() {
    var s = activeStream();
    streamWInput.value = String(s.w);
    streamHInput.value = String(s.h);
    if (!customStream) {
      streamPreset.value = 'auto';
      streamCustom.hidden = true;
      return;
    }
    var key = customStream.w + 'x' + customStream.h;
    var found = false;
    for (var i = 0; i < streamPreset.options.length; i++) {
      if (streamPreset.options[i].value === key) {
        found = true;
        break;
      }
    }
    streamPreset.value = found ? key : 'custom';
    streamCustom.hidden = found;
  }

  function activeRect() {
    if (isOver) {
      var p = picture || [0, 0, 1, 1];
      var r = Navi.screenRect(stageW * p[2], stageH * p[3], activeStream(), screen);
      return { x: r.x + p[0] * stageW, y: r.y + p[1] * stageH, w: r.w, h: r.h };
    }
    return Navi.fit(stageW, stageH, screen.w, screen.h);
  }

  function setStatus(text, tone) {
    statusEl.textContent = text;
    statusEl.classList.remove('ok', 'warn', 'bad');
    if (tone) statusEl.classList.add(tone);
  }

  function updateStageMessage() {
    if (isOver || fatalError) {
      stageMessage.hidden = true;
      return;
    }
    if (!connected) {
      stageMessage.textContent = 'Connection lost. Trying again…';
      stageMessage.hidden = false;
    } else if (paused) {
      stageMessage.textContent = pausedText;
      stageMessage.hidden = false;
    } else if (noFrameReason === 'paused') {
      stageMessage.textContent = pausedText;
      stageMessage.hidden = false;
    } else if (noFrameReason === 'unavailable' && !currentImg) {
      stageMessage.textContent = secondScreen
        ? 'Start the stream in Moonlight on the PC that runs Navi.'
        : 'No picture of their screen. You can still draw here.';
      stageMessage.hidden = false;
    } else if (!currentImg) {
      stageMessage.textContent = 'Waiting for their screen. You can already draw here.';
      stageMessage.hidden = false;
    } else {
      stageMessage.hidden = true;
    }
  }

  function resize() {
    var rect = stageEl.getBoundingClientRect();
    stageW = Math.max(1, rect.width);
    stageH = Math.max(1, rect.height);
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.max(1, Math.round(stageW * dpr));
    var ph = Math.max(1, Math.round(stageH * dpr));
    bgCanvas.width = pw;
    bgCanvas.height = ph;
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawCanvas.width = pw;
    drawCanvas.height = ph;
    drawCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderBg();
    renderStrokes(performance.now());
    renderArrange();
  }

  function renderBg() {
    bgCtx.clearRect(0, 0, stageW, stageH);
    if (isOver) return;

    var r = activeRect();
    if (r.w <= 0 || r.h <= 0) return;

    if (currentImg && !paused) {
      bgCtx.drawImage(currentImg, r.x, r.y, r.w, r.h);
    } else {
      // Blank drawing frame matching the player's screen aspect.
      bgCtx.fillStyle = '#1a1e1c';
      bgCtx.fillRect(r.x, r.y, r.w, r.h);
    }
    bgCtx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    bgCtx.lineWidth = 1;
    bgCtx.strokeRect(r.x + 0.5, r.y + 0.5, Math.max(0, r.w - 1), Math.max(0, r.h - 1));
  }

  function revokeFrame() {
    currentImg = null;
    if (currentBlobUrl) {
      URL.revokeObjectURL(currentBlobUrl);
      currentBlobUrl = null;
    }
    renderBg();
  }

  function stopFrameTimer() {
    if (frameTimer !== null) {
      clearTimeout(frameTimer);
      frameTimer = null;
    }
  }

  function scheduleNextFrame() {
    if (isOver || fatalError || !connected || paused || framePending) return;
    if (document.visibilityState !== 'visible') return;
    stopFrameTimer();
    var elapsed = performance.now() - lastFrameReqAt;
    var wait = Math.max(0, FRAME_INTERVAL_MS - elapsed);
    frameTimer = setTimeout(function () {
      frameTimer = null;
      requestFrame();
    }, wait);
  }

  function requestFrame() {
    if (isOver || fatalError || !connected || paused || framePending) return;
    if (document.visibilityState !== 'visible') return;
    lastFrameReqAt = performance.now();
    framePending = true;
    if (!conn || !conn.send({ t: 'frame' })) {
      framePending = false;
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      scheduleNextFrame();
    } else {
      stopFrameTimer();
    }
  });

  window.addEventListener('beforeunload', revokeFrame);

  // Drawing & animation
  function renderStrokes(now) {
    drawCtx.clearRect(0, 0, stageW, stageH);
    var r = activeRect();
    var still = Navi.reducedMotion();
    var needsMore = false;
    var expired = [];

    strokes.forEach(function (entry, id) {
      var age = now - entry.updatedAt;
      // Over the stream, the real mark is in the picture. Ours only bridges the moment until it arrives.
      if (isOver && !secondScreen && (entry.stroke !== activeStroke && (age > ECHO_MS || myStrokeIds.indexOf(id) === -1))) {
        if (!entry.stroke.pin && age > Navi.STROKE_LIFE) expired.push(id);
        return;
      }
      var drawn = Navi.draw(drawCtx, entry.stroke, r, age, Navi.sizeOf(sizes.markSize));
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
    return needsMore;
  }

  function tick(now) {
    rafId = 0;
    if (renderStrokes(now)) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function kickDraw() {
    if (!rafId) {
      if (renderStrokes(performance.now())) {
        rafId = requestAnimationFrame(tick);
      }
    }
  }

  function newStrokeId() {
    strokeSeq++;
    return Date.now().toString(36) + '-' + strokeSeq.toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  }

  function round4(n) {
    return Math.round(n * 10000) / 10000;
  }

  function pointFromEvent(ev, clamp) {
    var bounds = drawCanvas.getBoundingClientRect();
    // A press can arrive before the resize observer has run.
    if (bounds.width !== stageW || bounds.height !== stageH) resize();
    var px = ev.clientX - bounds.left;
    var py = ev.clientY - bounds.top;

    var r = activeRect();
    if (r.w <= 0 || r.h <= 0) return null;
    if (!clamp && (px < r.x || px > r.x + r.w || py < r.y || py > r.y + r.h)) {
      return null;
    }
    return [
      round4(Math.max(0, Math.min(1, (px - r.x) / r.w))),
      round4(Math.max(0, Math.min(1, (py - r.y) / r.h)))
    ];
  }

  function clearSendTimer() {
    if (activeSendTimer !== null) {
      clearTimeout(activeSendTimer);
      activeSendTimer = null;
    }
  }

  function sendStroke(stroke, force) {
    if (!stroke || paused || !connected) return;
    var payload = {
      t: 'stroke',
      id: stroke.id,
      kind: stroke.kind,
      color: stroke.color,
      points: stroke.kind === 'pen' ? Navi.thinPoints(stroke.points, Navi.MAX_PEN_POINTS) : stroke.points,
      pin: Boolean(stroke.pin)
    };
    stroke.points = payload.points;

    var now = performance.now();
    if (!activeLastSentAt || stroke.id !== timed.id) timed = { id: stroke.id, at: now };
    if (force || now - activeLastSentAt >= SEND_INTERVAL_MS) {
      clearSendTimer();
      activeLastSentAt = now;
      if (conn) conn.send(payload);
    } else if (activeSendTimer === null) {
      var wait = Math.max(1, SEND_INTERVAL_MS - (now - activeLastSentAt));
      activeSendTimer = setTimeout(function () {
        activeSendTimer = null;
        if (activeStroke && activeStroke.id === stroke.id) {
          sendStroke(activeStroke, true);
        }
      }, wait);
    }
  }

  // How long a mark takes to their screen and back, so that a slow PC or network can be told from a slow picture.
  var timed = { id: '', at: 0 };
  var delays = [];
  function showDelay(id) {
    if (id !== timed.id || !timed.at) return;
    delays = delays.concat(performance.now() - timed.at).slice(-10);
    timed.at = 0;
    var ms = Math.round(delays.slice().sort(function (a, b) { return a - b; })[delays.length >> 1]);
    document.getElementById('delay').textContent = 'Your marks reach their screen in about ' + ms + ' ms' +
      (ms > 150 ? '. That is slow: their PC or network is very busy.' : '.');
  }

  function rememberOwnStroke(id) {
    myStrokeIds.push(id);
    if (myStrokeIds.length > 200) myStrokeIds.shift();
  }

  drawCanvas.addEventListener('pointerdown', function (ev) {
    if (activePointerId !== null) return;
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    if (paused || fatalError || tool === 'move' || tool === 'none' || tool === 'control') return;

    var pt = pointFromEvent(ev, false);
    if (!pt) return;

    activePointerId = ev.pointerId;
    try { drawCanvas.setPointerCapture(ev.pointerId); } catch (_) {}

    var bounds = drawCanvas.getBoundingClientRect();
    activeStartPx = [ev.clientX - bounds.left, ev.clientY - bounds.top];
    activeDragged = false;
    activeLastSentAt = 0;

    activeStroke = {
      id: newStrokeId(),
      kind: tool,
      color: color,
      points: [pt],
      pin: pinned
    };

    if (tool === 'ping') {
      strokes.set(activeStroke.id, { stroke: activeStroke, updatedAt: performance.now() });
      rememberOwnStroke(activeStroke.id);
      sendStroke(activeStroke, true);
      kickDraw();
    }
  });

  drawCanvas.addEventListener('pointermove', function (ev) {
    if (ev.pointerId !== activePointerId || !activeStroke) return;
    if (activeStroke.kind === 'ping') return;

    var bounds = drawCanvas.getBoundingClientRect();
    var dx = (ev.clientX - bounds.left) - activeStartPx[0];
    var dy = (ev.clientY - bounds.top) - activeStartPx[1];
    if (!activeDragged && Math.hypot(dx, dy) >= TAP_THRESHOLD_PX) {
      activeDragged = true;
      rememberOwnStroke(activeStroke.id);
    }
    if (!activeDragged) return;

    var pt = pointFromEvent(ev, true);
    if (!pt) return;

    if (activeStroke.kind === 'pen') {
      var prev = activeStroke.points[activeStroke.points.length - 1];
      if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 0.002) {
        activeStroke.points.push(pt);
        if (activeStroke.points.length > Navi.MAX_PEN_POINTS) {
          activeStroke.points = Navi.thinPoints(activeStroke.points, Navi.MAX_PEN_POINTS);
        }
      }
    } else {
      activeStroke.points = [activeStroke.points[0], pt];
    }

    strokes.set(activeStroke.id, { stroke: activeStroke, updatedAt: performance.now() });
    sendStroke(activeStroke, false);
    kickDraw();
  });

  function finishStroke(ev) {
    if (ev.pointerId !== activePointerId || !activeStroke) return;
    clearSendTimer();

    var convertedToPing = false;
    if (activeStroke.kind !== 'ping' && !activeDragged) {
      // A tap with any tool pings.
      activeStroke.kind = 'ping';
      activeStroke.points = [activeStroke.points[0]];
      convertedToPing = true;
      rememberOwnStroke(activeStroke.id);
    } else if (activeStroke.kind !== 'ping') {
      var endPt = pointFromEvent(ev, true);
      if (endPt) {
        if (activeStroke.kind === 'pen') {
          var prev = activeStroke.points[activeStroke.points.length - 1];
          if (!prev || Math.hypot(endPt[0] - prev[0], endPt[1] - prev[1]) >= 0.001) {
            activeStroke.points.push(endPt);
          }
          activeStroke.points = Navi.thinPoints(activeStroke.points, Navi.MAX_PEN_POINTS);
        } else {
          activeStroke.points = [activeStroke.points[0], endPt];
        }
      }
    }

    if (activeStroke.kind !== 'ping' || convertedToPing) {
      strokes.set(activeStroke.id, { stroke: activeStroke, updatedAt: performance.now() });
      sendStroke(activeStroke, true);
      kickDraw();
    }

    try { drawCanvas.releasePointerCapture(ev.pointerId); } catch (_) {}
    activePointerId = null;
    activeStroke = null;
    activeStartPx = null;
    activeDragged = false;
  }

  drawCanvas.addEventListener('pointerup', finishStroke);
  drawCanvas.addEventListener('pointercancel', finishStroke);

  // Toolbar controls
  function setTool(name) {
    if (tool === 'control' && name !== 'control') stopControl();
    tool = name;
    toolButtons.forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.tool === name ? 'true' : 'false'); });
    if (name === 'control') startControl();
    renderArrange();
  }
  toolButtons.forEach(function (btn) {
    btn.addEventListener('click', function () { setTool(btn.dataset.tool === tool ? 'none' : btn.dataset.tool); });
  });

  // Control: this window keeps only its bar and what hangs from it. Everything else is Moonlight's, mouse and keys.
  var canControl = Boolean(isOver && window.naviApp && window.naviApp.control);
  var controlTimer = 0;
  var controlParts = '';
  function tellParts() {
    var parts = Array.from(document.querySelectorAll('.dock, .panel, .notice, #status')).map(function (el) { return el.getBoundingClientRect(); })
      .filter(function (r) { return r.width && r.height; })
      .map(function (r) { return { x: r.left - 4, y: r.top - 4, width: r.width + 8, height: r.height + 8 }; });
    var text = JSON.stringify(parts);
    if (text !== controlParts) window.naviApp.control(parts);
    controlParts = text;
  }
  function startControl() {
    document.documentElement.classList.add('is-controlling');
    toast('Your mouse and keyboard now work on their PC. Press Ctrl+Alt+D to draw again.');
    tellParts();
    controlTimer = setInterval(tellParts, 200);
  }
  function stopControl() {
    clearInterval(controlTimer);
    controlParts = '';
    document.documentElement.classList.remove('is-controlling');
    window.naviApp.control(null);
  }
  if (canControl) {
    document.getElementById('btn-control').hidden = false;
    window.naviApp.onDraw(function () { setTool('pen'); });
  }

  // Lining up with a picture that Navi did not open: a frame with two corners to drag.
  var lineUp = document.getElementById('line-up');
  var lineBox = null; // left, top, right, bottom in parts of this window
  function renderLineUp() {
    lineUp.hidden = !lineBox;
    if (!lineBox) return;
    lineUp.style.left = lineBox[0] * 100 + '%';
    lineUp.style.top = lineBox[1] * 100 + '%';
    lineUp.style.width = (lineBox[2] - lineBox[0]) * 100 + '%';
    lineUp.style.height = (lineBox[3] - lineBox[1]) * 100 + '%';
  }
  function startLineUp() {
    var p = picture || [0.1, 0.1, 0.8, 0.8];
    lineBox = [p[0], p[1], p[0] + p[2], p[1] + p[3]];
    renderLineUp();
  }
  function endLineUp(next) {
    picture = next;
    lineBox = null;
    try { localStorage.setItem(PICTURE_KEY, JSON.stringify(next)); } catch (_) {}
    renderLineUp();
    renderStrokes(performance.now());
    renderArrange();
  }
  lineUp.querySelectorAll('i').forEach(function (corner) {
    var at = corner.dataset.corner === '0' ? 0 : 2;
    corner.addEventListener('pointerdown', function (ev) { ev.preventDefault(); corner.setPointerCapture(ev.pointerId); });
    corner.addEventListener('pointermove', function (ev) {
      if (!lineBox || !corner.hasPointerCapture(ev.pointerId)) return;
      var x = Math.max(0, Math.min(1, ev.clientX / stageW)), y = Math.max(0, Math.min(1, ev.clientY / stageH));
      lineBox[at] = at ? Math.max(x, lineBox[0] + 0.1) : Math.min(x, lineBox[2] - 0.1);
      lineBox[at + 1] = at ? Math.max(y, lineBox[1] + 0.1) : Math.min(y, lineBox[3] - 0.1);
      renderLineUp();
    });
  });
  document.getElementById('line-up-all').addEventListener('click', function () { endLineUp([0, 0, 1, 1]); });
  document.getElementById('line-up-done').addEventListener('click', function () {
    endLineUp([lineBox[0], lineBox[1], lineBox[2] - lineBox[0], lineBox[3] - lineBox[1]]);
  });
  if (isOver && !given) {
    var btnLineUp = document.getElementById('btn-line-up');
    btnLineUp.hidden = false;
    btnLineUp.addEventListener('click', function () { setPanel(btnStream, streamPanel, false); startLineUp(); });
    if (!picture) startLineUp();
  }

  // Moving and resizing what is on their screen. A box lies over each thing there, and one for hints, which come and go.
  var arrangeEl = document.getElementById('arrange');
  var ARRANGE = { hint: 'Hints', card: 'Notes', quests: 'Quests', picture: 'Picture' };
  var arrangeBoxes = {};
  var layout = {};
  var sizes = {}; // the size settings of the player's Navi
  var realBoxes = {}; // [x, y, w, h] in parts of their screen, measured there
  var held = null; // { name, pointer, size: resizing, from: pointer start, box, place }

  function clampPlace(p) {
    return { x: round4(Math.max(0, Math.min(1, p.x))), y: round4(Math.max(0, Math.min(1, p.y))), size: round4(Math.max(0.5, Math.min(2.5, p.size))) };
  }

  function boxOf(name) {
    if (held && held.name === name) return held.now;
    if (realBoxes[name]) return realBoxes[name];
    if (name !== 'hint') return null;
    var at = layout.hint || { x: 0.5, y: btnHintTop.getAttribute('aria-pressed') === 'true' ? 0.1 : 0.9, size: 1 };
    var k = Navi.sizeOf(sizes.boxSize) * at.size, w = 0.34 * k, h = 0.13 * k;
    return [Math.max(0, Math.min(1 - w, at.x - w / 2)), Math.max(0, Math.min(1 - h, at.y - h / 2)), w, h];
  }

  function placeOf(name) {
    var b = boxOf(name);
    return { x: b[0] + b[2] / 2, y: b[1] + b[3] / 2, size: layout[name] ? layout[name].size : 1 };
  }

  var lastPlaceAt = 0;
  function sendPlace(name, place, done) {
    if (done) {
      if (place) layout[name] = place; else delete layout[name];
    } else if (performance.now() - lastPlaceAt < SEND_INTERVAL_MS) return;
    lastPlaceAt = performance.now();
    if (conn) conn.send({ t: 'layout', item: name, place: place, done: done });
  }

  function makeArrangeBox(name) {
    var box = document.createElement('div'), label = document.createElement('div'), grip = document.createElement('div');
    var words = document.createElement('span');
    var reset = iconButton('undo', 'Put back', 'Put ' + ARRANGE[name].toLowerCase() + ' back');
    box.className = 'arrange-box';
    box.tabIndex = 0;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', ARRANGE[name] + '. Arrow keys move it, plus and minus resize it.');
    label.className = 'arrange-name';
    words.textContent = ARRANGE[name];
    grip.className = 'arrange-size';
    reset.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); });
    reset.addEventListener('click', function () { sendPlace(name, null, true); renderArrange(); });
    label.append(words, reset);
    box.append(label, grip);

    box.addEventListener('pointerdown', function (ev) {
      if (held || paused || (ev.button !== 0 && ev.pointerType === 'mouse')) return;
      ev.preventDefault();
      box.focus({ preventScroll: true });
      box.setPointerCapture(ev.pointerId);
      var b = boxOf(name);
      held = { name: name, pointer: ev.pointerId, resize: ev.target === grip, x: ev.clientX, y: ev.clientY, from: b, now: b, start: placeOf(name), place: null };
    });
    box.addEventListener('pointermove', function (ev) {
      if (!held || held.pointer !== ev.pointerId) return;
      var r = activeRect(), dx = (ev.clientX - held.x) / r.w, dy = (ev.clientY - held.y) / r.h;
      if (!held.place && Math.hypot(ev.clientX - held.x, ev.clientY - held.y) < 3) return;
      var s = held.start, f = held.from;
      if (held.resize) {
        // The middle stays where it is, so the corner follows the pointer.
        var half = Math.hypot(f[2] * r.w, f[3] * r.h) / 2;
        var reach = Math.hypot(f[2] / 2 * r.w + dx * r.w, f[3] / 2 * r.h + dy * r.h);
        held.place = clampPlace({ x: s.x, y: s.y, size: s.size * reach / half });
        var k = held.place.size / s.size;
        held.now = [s.x - f[2] * k / 2, s.y - f[3] * k / 2, f[2] * k, f[3] * k];
      } else {
        var x = Math.max(0, Math.min(1 - f[2], f[0] + dx)), y = Math.max(0, Math.min(1 - f[3], f[1] + dy));
        held.place = clampPlace({ x: x + f[2] / 2, y: y + f[3] / 2, size: s.size });
        held.now = [x, y, f[2], f[3]];
      }
      sendPlace(name, held.place, false);
      renderArrange();
    });
    var drop = function (ev) {
      if (!held || held.pointer !== ev.pointerId) return;
      var place = held.place;
      held = null;
      if (place) sendPlace(name, place, true);
      renderArrange();
    };
    box.addEventListener('pointerup', drop);
    box.addEventListener('pointercancel', drop);
    box.addEventListener('keydown', function (ev) {
      if (ev.target !== box || held) return;
      var move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
      var grow = { '+': 1.1, '=': 1.1, '-': 1 / 1.1 }[ev.key];
      if (!move && !grow) return;
      ev.preventDefault();
      var p = placeOf(name);
      sendPlace(name, clampPlace({ x: p.x + (move ? move[0] * 0.01 : 0), y: p.y + (move ? move[1] * 0.01 : 0), size: p.size * (grow || 1) }), true);
    });
    arrangeEl.appendChild(box);
    return box;
  }

  function renderArrange() {
    var on = tool === 'move' && !paused && connected && !secondScreen;
    arrangeEl.hidden = !on;
    drawCanvas.style.cursor = on ? 'default' : '';
    if (!on) { held = null; return; }
    var r = activeRect();
    Object.keys(ARRANGE).forEach(function (name) {
      var b = boxOf(name), el = arrangeBoxes[name] || (arrangeBoxes[name] = makeArrangeBox(name));
      el.hidden = !b;
      if (!b) return;
      el.classList.toggle('high', b[1] < 0.07);
      el.classList.toggle('empty', !realBoxes[name]);
      el.querySelector('.icon-btn').hidden = !layout[name];
      el.style.left = r.x + b[0] * r.w + 'px';
      el.style.top = r.y + b[1] * r.h + 'px';
      el.style.width = b[2] * r.w + 'px';
      el.style.height = b[3] * r.h + 'px';
    });
  }

  document.querySelectorAll('[data-arrange]').forEach(function (b) {
    b.addEventListener('click', function () {
      panels.forEach(function (p) { setPanel(p[0], p[1], false); });
      setTool('move');
      toast('Drag a box to move it. Pull its corner to resize it.');
    });
  });

  // The helper's own colours are kept on this device, next to the fixed ones.
  var COLORS_KEY = 'navi.colors';
  var MAX_COLORS = 8;
  var colorPick = document.getElementById('color-pick');
  var myColors = [];
  try {
    myColors = JSON.parse(localStorage.getItem(COLORS_KEY)).filter(function (c) { return /^#[0-9a-f]{6}$/.test(c); }).slice(0, MAX_COLORS);
  } catch (_) {}
  function setColor(next) {
    color = next;
    btnColor.style.setProperty('--paint', color);
    var known = false;
    document.querySelectorAll('.color-btn[data-color]').forEach(function (b) {
      var on = b.dataset.color === color;
      known = known || on;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    colorPick.classList.toggle('on', !known);
  }
  function paintButton(c, label) {
    var b = document.createElement('button'), swatch = document.createElement('span');
    b.type = 'button';
    b.className = 'color-btn';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.style.setProperty('--paint', c);
    swatch.className = 'swatch';
    b.appendChild(swatch);
    return b;
  }
  function renderColors() {
    document.getElementById('my-colors').replaceChildren.apply(document.getElementById('my-colors'), myColors.map(function (c) {
      var b = paintButton(c, 'Your colour ' + c);
      b.dataset.color = c;
      return b;
    }));
    document.getElementById('my-colors-box').hidden = !myColors.length;
    document.getElementById('my-colors-list').replaceChildren.apply(document.getElementById('my-colors-list'), myColors.map(function (c) {
      var b = paintButton(c, 'Remove ' + c);
      b.addEventListener('click', function () { keepColors(myColors.filter(function (m) { return m !== c; })); });
      return b;
    }));
    setColor(color);
  }
  function keepColors(next) {
    myColors = next;
    try { localStorage.setItem(COLORS_KEY, JSON.stringify(myColors)); } catch (_) {}
    renderColors();
  }
  document.getElementById('colors').addEventListener('click', function (ev) {
    var btn = ev.target.closest('[data-color]');
    if (!btn) return;
    setColor(btn.dataset.color);
    showColors(false);
  });
  colorPick.addEventListener('input', function () { setColor(colorPick.value); });
  colorPick.addEventListener('change', function () {
    var c = colorPick.value;
    setColor(c);
    if (document.querySelector('#colors [data-color="' + c + '"]')) return;
    if (myColors.length >= MAX_COLORS) toast('You can keep ' + MAX_COLORS + ' colours. Remove one under More to save this one.');
    else keepColors(myColors.concat(c));
  });

  // On a phone the colours are behind one button.
  var btnColor = document.getElementById('btn-color');
  var colorGroup = document.getElementById('colors');
  function showColors(on) {
    colorGroup.classList.toggle('open', on);
    btnColor.setAttribute('aria-expanded', on ? 'true' : 'false');
  }
  renderColors();
  btnColor.addEventListener('click', function () { showColors(!colorGroup.classList.contains('open')); });
  document.addEventListener('pointerdown', function (ev) {
    if (!btnColor.parentElement.contains(ev.target)) showColors(false);
  });

  btnPin.addEventListener('click', function () {
    pinned = !pinned;
    btnPin.setAttribute('aria-pressed', pinned ? 'true' : 'false');
  });

  btnUndo.addEventListener('click', function () {
    var targetId = null;
    while (myStrokeIds.length > 0) {
      var candidate = myStrokeIds.pop();
      if (strokes.has(candidate)) {
        targetId = candidate;
        break;
      }
    }
    if (!targetId && strokes.size > 0) {
      var keys = Array.from(strokes.keys());
      targetId = keys[keys.length - 1];
    }
    if (!targetId) return;
    strokes.delete(targetId);
    if (conn) conn.send({ t: 'remove', id: targetId });
    kickDraw();
  });

  btnClear.addEventListener('click', function () {
    strokes.clear();
    myStrokeIds = [];
    if (conn) conn.send({ t: 'clear' });
    renderStrokes(performance.now());
  });

  // Over the game, the bar goes where the helper drags it, and fades while nobody uses it.
  if (isOver) {
    var BAR_KEY = 'navi.bar';
    var DIM_MS = 10000;
    var hud = document.getElementById('hud');
    var bar = document.querySelector('.dock');
    var grip = document.getElementById('btn-grip');
    var barAt = [0.5, 0]; // parts of the room that is left over, so it never ends up outside the window
    try {
      var savedBar = JSON.parse(localStorage.getItem(BAR_KEY));
      if (Array.isArray(savedBar) && savedBar.length === 2 && savedBar.every(function (n) { return n >= 0 && n <= 1; })) barAt = savedBar;
    } catch (_) {}
    var placeBar = function () {
      hud.style.setProperty('--bar-x', barAt[0]);
      hud.style.setProperty('--bar-y', barAt[1]);
      var r = bar.getBoundingClientRect();
      var above = r.top, below = window.innerHeight - r.bottom;
      hud.classList.toggle('low', above > below);
      hud.style.setProperty('--room', Math.max(above, below) / (parseFloat(getComputedStyle(hud).zoom) || 1) - 16 + 'px');
      if (tool === 'control') tellParts();
    };
    var moveBar = function (x, y, done) {
      barAt = [round4(Math.max(0, Math.min(1, x))), round4(Math.max(0, Math.min(1, y)))];
      placeBar();
      if (done) try { localStorage.setItem(BAR_KEY, JSON.stringify(barAt)); } catch (_) {}
    };

    // The order of the buttons and which ones show, as the helper left them.
    var TOOLS_KEY = 'navi.tools';
    var ALWAYS = ['btn-stream', 'btn-exit']; // the way to this, and the way out
    var nameOf = function (el) { return el.id || el.dataset.tool; };
    var items = Array.from(bar.querySelectorAll('.tool-group > button, #color-box, #hint-form, .topbar-actions > button'));
    var usual = items.map(nameOf);
    var arranging = false;
    var away = [];
    var barItems = function () { return Array.from(bar.children).filter(function (el) { return items.indexOf(el) !== -1; }); };
    var putInOrder = function (order, hidden) {
      // One that this list does not know yet, from a newer Navi, goes to the end.
      items.slice().sort(function (a, b) {
        var i = order.indexOf(nameOf(a)), j = order.indexOf(nameOf(b));
        return (i < 0 ? 999 : i) - (j < 0 ? 999 : j);
      }).forEach(function (el) { bar.appendChild(el); });
      away = hidden.filter(function (n) { return usual.indexOf(n) !== -1 && ALWAYS.indexOf(n) === -1; });
      items.forEach(function (el) { el.classList.toggle('away', away.indexOf(nameOf(el)) !== -1); });
    };
    var saveTools = function () {
      try { localStorage.setItem(TOOLS_KEY, JSON.stringify({ order: barItems().map(nameOf), away: away })); } catch (_) {}
    };
    var savedTools = null;
    try { savedTools = JSON.parse(localStorage.getItem(TOOLS_KEY)); } catch (_) {}
    putInOrder(savedTools && Array.isArray(savedTools.order) ? savedTools.order : usual, savedTools && Array.isArray(savedTools.away) ? savedTools.away : []);
    bar.querySelectorAll('.toolbar, .topbar-actions').forEach(function (el) { el.remove(); });

    var editBar = document.getElementById('edit-bar');
    var editOnly = params.get('edit') === '1';
    var setArranging = function (on) {
      if (on && tool === 'control') setTool('none');
      arranging = on;
      panels.forEach(function (p) { setPanel(p[0], p[1], false); });
      document.documentElement.classList.toggle('is-arranging', on);
      editBar.hidden = !on;
      items.forEach(function (el) {
        if (el.tagName === 'BUTTON') return;
        Array.from(el.children).forEach(function (c) { c.inert = on; });
        if (on) el.tabIndex = 0; else el.removeAttribute('tabindex');
      });
      placeBar();
      wake();
    };
    var carried = null; // { el, x, y, moved }
    bar.addEventListener('pointerdown', function (ev) {
      var el = arranging && ev.button === 0 && items.find(function (i) { return i.contains(ev.target); });
      if (!el) return;
      ev.preventDefault();
      carried = { el: el, x: ev.clientX, y: ev.clientY, moved: false };
    });
    document.addEventListener('pointermove', function (ev) {
      if (!carried) return;
      if (!carried.moved && Math.hypot(ev.clientX - carried.x, ev.clientY - carried.y) < 6) return;
      carried.moved = true;
      carried.el.classList.add('carried');
      var over = barItems().find(function (i) {
        var r = i.getBoundingClientRect();
        return i !== carried.el && ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      });
      if (!over) return;
      var box = over.getBoundingClientRect();
      var next = ev.clientX > box.left + box.width / 2 ? over.nextSibling : over;
      if (next !== carried.el && next !== carried.el.nextSibling) bar.insertBefore(carried.el, next);
    });
    var putDown = function () {
      if (!carried) return;
      carried.el.classList.remove('carried');
      var was = carried;
      carried = null;
      if (!was.moved) return;
      saveTools();
      bar.dataset.dropped = '1'; // the click that follows is part of the drag
      setTimeout(function () { delete bar.dataset.dropped; }, 0);
    };
    document.addEventListener('pointerup', putDown);
    document.addEventListener('pointercancel', putDown);
    bar.addEventListener('click', function (ev) {
      if (!arranging) return;
      ev.preventDefault();
      ev.stopPropagation();
      var el = items.find(function (i) { return i.contains(ev.target); });
      if (!el || bar.dataset.dropped) return;
      var name = nameOf(el);
      if (ALWAYS.indexOf(name) !== -1) { toast('This one always shows.'); return; }
      away = away.indexOf(name) === -1 ? away.concat(name) : away.filter(function (n) { return n !== name; });
      el.classList.toggle('away', away.indexOf(name) !== -1);
      saveTools();
    }, true);
    bar.addEventListener('keydown', function (ev) {
      if (!arranging || items.indexOf(ev.target) === -1) return;
      var el = ev.target, all = barItems().filter(function (i) { return !i.hidden; }), at = all.indexOf(el);
      if (ev.key === 'ArrowLeft' && at > 0) bar.insertBefore(el, all[at - 1]);
      else if (ev.key === 'ArrowRight' && at < all.length - 1) bar.insertBefore(el, all[at + 1].nextSibling);
      else if ((ev.key === 'Enter' || ev.key === ' ') && el.tagName !== 'BUTTON') el.click();
      else return;
      ev.preventDefault();
      el.focus();
      saveTools();
    });
    document.getElementById('btn-edit-bar').hidden = false;
    document.getElementById('btn-edit-bar').addEventListener('click', function () { setArranging(true); });
    document.getElementById('btn-edit-reset').addEventListener('click', function () {
      putInOrder(usual, []);
      saveTools();
      moveBar(0.5, 0, true);
    });
    document.getElementById('btn-edit-done').addEventListener('click', function () { if (editOnly) window.close(); else setArranging(false); });
    if (window.naviApp && window.naviApp.onEdit) window.naviApp.onEdit(function () { setArranging(true); });

    var grab = null;
    grip.hidden = false;
    grip.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return;
      grip.setPointerCapture(ev.pointerId);
      grab = { x: ev.clientX, y: ev.clientY, at: barAt };
    });
    grip.addEventListener('pointermove', function (ev) {
      if (!grab || !grip.hasPointerCapture(ev.pointerId)) return;
      var r = bar.getBoundingClientRect();
      moveBar(grab.at[0] + (ev.clientX - grab.x) / Math.max(1, window.innerWidth - r.width - 16),
        grab.at[1] + (ev.clientY - grab.y) / Math.max(1, window.innerHeight - r.height - 16));
    });
    var letGo = function () { if (grab) moveBar(barAt[0], barAt[1], true); grab = null; };
    grip.addEventListener('pointerup', letGo);
    grip.addEventListener('pointercancel', letGo);
    grip.addEventListener('dblclick', function () { moveBar(0.5, 0, true); });
    grip.addEventListener('keydown', function (ev) {
      var step = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] }[ev.key];
      if (!step) return;
      ev.preventDefault();
      moveBar(barAt[0] + step[0], barAt[1] + step[1], true);
    });
    window.addEventListener('resize', placeBar);
    new ResizeObserver(placeBar).observe(bar);

    var dimTimer = 0;
    var wake = function () {
      clearTimeout(dimTimer);
      hud.classList.remove('dim');
      dimTimer = setTimeout(function () {
        // Not under the pointer, with a panel open, or in the middle of a hint.
        if (arranging || grab || bar.matches(':hover') || hintInput.value || panels.some(function (p) { return !p[1].hidden; })) wake();
        else hud.classList.add('dim');
      }, DIM_MS);
    };
    ['pointerenter', 'pointermove', 'pointerdown', 'pointerleave', 'keydown', 'focusin'].forEach(function (name) { hud.addEventListener(name, wake); });
    wake();
    if (editOnly) {
      document.documentElement.classList.add('is-edit-only');
      setTimeout(function () { setArranging(true); }, 0); // after the rest of this file
    }
  }

  // Right-click opens the tools in a ring around the pointer.
  var ring = document.getElementById('ring');
  [['Point', '[data-tool=ping]'], ['Circle', '[data-tool=circle]'], ['Arrow', '[data-tool=arrow]'],
    ['Button', '#btn-keys'], ['Notes', '#btn-notes'], ['Draw', '[data-tool=pen]']].forEach(function (item) {
    var target = document.querySelector(item[1]);
    var b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.append(target.querySelector('svg').cloneNode(true), item[0]);
    b.addEventListener('click', function () { ring.hidden = true; if (target.dataset.tool) setTool(target.dataset.tool); else target.click(); });
    ring.appendChild(b);
  });
  drawCanvas.addEventListener('contextmenu', function (ev) {
    ev.preventDefault();
    if (ev.pointerType && ev.pointerType !== 'mouse') return; // a long press is a ping, not a menu
    var half = 120;
    ring.style.left = Math.max(half, Math.min(window.innerWidth - half, ev.clientX)) + 'px';
    ring.style.top = Math.max(half, Math.min(window.innerHeight - half, ev.clientY)) + 'px';
    ring.hidden = false;
    ring.querySelector('button').focus({ preventScroll: true });
  });
  document.addEventListener('pointerdown', function (ev) {
    if (!ring.contains(ev.target)) ring.hidden = true;
  });
  ring.addEventListener('keydown', function (ev) {
    var all = Array.from(ring.querySelectorAll('button'));
    var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
    if (ev.key === 'Escape') { ev.preventDefault(); ring.hidden = true; }
    if (!step) return;
    ev.preventDefault();
    all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
  });

  // Hint sending
  var btnHintTop = document.getElementById('btn-hint-top');
  btnHintTop.addEventListener('click', function () {
    var on = btnHintTop.getAttribute('aria-pressed') !== 'true';
    if (conn && conn.send({ t: 'hintTop', on: on })) toast('Hints now show at the ' + (on ? 'top' : 'bottom') + ' of their screen');
  });

  function sendHint(raw) {
    var text = Keys.tag(String(raw || '').trim().slice(0, 200), keysDevice.value);
    if (!text || paused || !conn) return false;
    return conn.send({ t: 'say', text: text });
  }

  hintForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (sendHint(hintInput.value)) {
      hintInput.value = '';
    }
  });

  // Short news from the player's side
  var toastEl = document.getElementById('toast');
  var toastTimer = 0;
  function toast(text) {
    clearTimeout(toastTimer);
    toastEl.textContent = text;
    toastEl.hidden = false;
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 5000);
  }

  // Controller and keyboard picker
  var DEVICE_KEY = 'navi.device';
  var btnKeys = document.getElementById('btn-keys');
  var keysPanel = document.getElementById('keys-panel');
  var keysDevice = document.getElementById('keys-device');
  var keysPick = document.getElementById('keys-pick');
  var btnCombo = document.getElementById('btn-combo');
  var keysNote = document.getElementById('keys-note');
  function setCombo(on) {
    btnCombo.setAttribute('aria-pressed', on ? 'true' : 'false');
    keysNote.textContent = on
      ? 'Each press adds a step to the hint. Press Send when it is ready.'
      : 'Press one to light it up on their screen. Words in the hint field go with it, and a word in *stars* gets a colour.';
  }
  btnCombo.addEventListener('click', function () { setCombo(btnCombo.getAttribute('aria-pressed') !== 'true'); });
  setCombo(false);

  function renderKeys() {
    var spec = { device: keysDevice.value === 'key' ? 'key' : 'pad', ps: keysDevice.value === 'ps', lit: [] };
    keysPick.replaceChildren(Keys.svg(spec, function (token) {
      if (btnCombo.getAttribute('aria-pressed') === 'true') {
        var sofar = hintInput.value.trim();
        hintInput.value = ((sofar ? sofar + ' > ' : '') + token.replace(/^\[\w+:/, '[')).slice(0, 200);
        return;
      }
      if (sendHint((token + ' ' + hintInput.value).slice(0, 200))) hintInput.value = '';
    }));
  }

  try {
    if (/^(pad|ps|key)$/.test(localStorage.getItem(DEVICE_KEY))) keysDevice.value = localStorage.getItem(DEVICE_KEY);
  } catch (_) {}
  keysDevice.addEventListener('change', function () {
    try { localStorage.setItem(DEVICE_KEY, keysDevice.value); } catch (_) {}
    renderKeys();
  });
  renderKeys();

  // Help banner
  function showHelp() {
    helpActive = true;
    helpBanner.hidden = false;
    document.title = '(HELP!) ' + BASE_TITLE;
    try {
      if (navigator.vibrate) navigator.vibrate([160, 80, 160]);
    } catch (_) {}
  }

  btnHelpDismiss.addEventListener('click', function () {
    helpActive = false;
    helpBanner.hidden = true;
    document.title = BASE_TITLE;
  });

  // Panels
  function setPanel(btn, panel, open) {
    panel.hidden = !open;
    btn.setAttribute('aria-pressed', open ? 'true' : 'false');
  }

  var btnQuests = document.getElementById('btn-quests');
  var questsPanel = document.getElementById('quests-panel');
  var btnMore = document.getElementById('btn-more');
  var morePanel = document.getElementById('more-panel');
  var panels = [[btnNotes, notesPanel], [btnStream, streamPanel], [btnKeys, keysPanel], [btnQuests, questsPanel], [btnMore, morePanel]];
  function toggleOnly(panel) {
    var open = panel.hidden;
    panels.forEach(function (p) { setPanel(p[0], p[1], open && p[1] === panel); });
  }

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape' || ev.defaultPrevented || !ring.hidden) return;
    panels.forEach(function (p) {
      if (p[1].hidden) return;
      if (p[1].contains(document.activeElement)) p[0].focus();
      setPanel(p[0], p[1], false);
    });
  });

  btnNotes.addEventListener('click', function () { toggleOnly(notesPanel); });
  btnKeys.addEventListener('click', function () { toggleOnly(keysPanel); });
  btnStream.addEventListener('click', function () {
    toggleOnly(streamPanel);
    syncStreamInputs();
  });

  btnQuests.addEventListener('click', function () { toggleOnly(questsPanel); });
  btnMore.addEventListener('click', function () { toggleOnly(morePanel); });
  document.getElementById('btn-quests-close').addEventListener('click', function () { setPanel(btnQuests, questsPanel, false); });
  document.getElementById('btn-more-close').addEventListener('click', function () { setPanel(btnMore, morePanel, false); });

  btnNotesClose.addEventListener('click', function () {
    setPanel(btnNotes, notesPanel, false);
  });

  document.getElementById('btn-keys-close').addEventListener('click', function () {
    setPanel(btnKeys, keysPanel, false);
  });

  btnStreamClose.addEventListener('click', function () {
    setPanel(btnStream, streamPanel, false);
  });

  streamPreset.addEventListener('change', function () {
    var val = streamPreset.value;
    streamCustom.hidden = val !== 'custom';
    if (val === 'auto') {
      saveStreamSize(null);
      syncStreamInputs();
      renderStrokes(performance.now());
      return;
    }
    if (val === 'custom') return;
    var parts = val.split('x');
    var w = parseInt(parts[0], 10);
    var h = parseInt(parts[1], 10);
    if (w >= 160 && h >= 120) {
      saveStreamSize({ w: w, h: h });
      syncStreamInputs();
      renderStrokes(performance.now());
    }
  });

  btnStreamApply.addEventListener('click', function () {
    var w = parseInt(streamWInput.value, 10);
    var h = parseInt(streamHInput.value, 10);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 160 || h < 120 || w > 7680 || h > 4320) {
      return;
    }
    saveStreamSize({ w: w, h: h });
    syncStreamInputs();
    renderStrokes(performance.now());
  });

  // Notes management (protects unsaved edits from incoming state messages)
  function setDirty(flag) {
    notesDirty = Boolean(flag);
    notesDirtyBadge.hidden = !notesDirty;
  }

  function cloneItems(items) {
    if (!Array.isArray(items)) return [];
    return items.map(function (it) {
      return {
        key: it && typeof it.key === 'string' ? it.key : '',
        text: it && typeof it.text === 'string' ? it.text : ''
      };
    });
  }

  function formatNoteHint(key, text) {
    var k = String(key || '').trim();
    var t = String(text || '').trim();
    if (k && t) {
      var token = /^\[.+\]$/.test(k) ? k : '[' + k + ']';
      return (token + ' ' + t).slice(0, 200);
    }
    if (k) {
      return (/^\[.+\]$/.test(k) ? k : '[' + k + ']').slice(0, 200);
    }
    return t.slice(0, 200);
  }

  function allGameNames() {
    var names = Object.keys(serverNotes).sort(function (a, b) {
      return a.localeCompare(b);
    });
    if (selectedGame && names.indexOf(selectedGame) === -1) {
      names.push(selectedGame);
    }
    return names;
  }

  function renderGameSelect() {
    while (gameSelect.firstChild) gameSelect.removeChild(gameSelect.firstChild);
    var names = allGameNames();
    if (names.length === 0) {
      var empty = document.createElement('option');
      empty.value = '';
      empty.textContent = 'No games yet';
      gameSelect.appendChild(empty);
      gameSelect.disabled = true;
    } else {
      gameSelect.disabled = false;
      for (var i = 0; i < names.length; i++) {
        var opt = document.createElement('option');
        opt.value = names[i];
        opt.textContent = names[i];
        gameSelect.appendChild(opt);
      }
      if (names.indexOf(selectedGame) === -1) {
        selectedGame = names[0];
        draftItems = cloneItems(serverNotes[selectedGame]);
        draftIsNew = false;
        setDirty(false);
      }
      gameSelect.value = selectedGame;
    }

    btnDeleteGame.disabled = !selectedGame;
    btnAddRow.disabled = !selectedGame || draftItems.length >= 60;
    btnSaveNotes.disabled = !selectedGame;

    var isShowing = Boolean(selectedGame && cardGame === selectedGame);
    btnShowCard.setAttribute('aria-pressed', isShowing ? 'true' : 'false');
    btnShowCard.disabled = !selectedGame;
    btnNotes.classList.toggle('card-active', Boolean(cardGame));
  }

  function renderNotesRows() {
    while (notesList.firstChild) notesList.removeChild(notesList.firstChild);

    if (!selectedGame) {
      var p = document.createElement('li');
      p.className = 'empty';
      p.textContent = 'Keep the controls of a game here, and send one with a press. Start by adding a game.';
      notesList.appendChild(p);
      return;
    }

    if (draftItems.length === 0) {
      var empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = 'No notes for this game yet.';
      notesList.appendChild(empty);
      return;
    }

    draftItems.forEach(function (item, index) {
      var li = document.createElement('li');
      li.className = 'note-row';

      var keyInput = document.createElement('input');
      keyInput.type = 'text';
      keyInput.className = 'field note-key';
      keyInput.maxLength = 40;
      keyInput.placeholder = 'R3';
      keyInput.setAttribute('aria-label', 'Button');
      keyInput.value = item.key;
      keyInput.addEventListener('input', function () {
        draftItems[index].key = keyInput.value;
        setDirty(true);
      });

      var textInput = document.createElement('input');
      textInput.type = 'text';
      textInput.className = 'field note-text';
      textInput.maxLength = 300;
      textInput.placeholder = 'What it does';
      textInput.setAttribute('aria-label', 'What it does');
      textInput.value = item.text;
      textInput.addEventListener('input', function () {
        draftItems[index].text = textInput.value;
        setDirty(true);
      });

      var actions = document.createElement('div');
      actions.className = 'note-row-actions';

      var sendBtn = iconButton('send', 'Send');
      sendBtn.classList.add('note-send');
      sendBtn.addEventListener('click', function () {
        var msg = formatNoteHint(draftItems[index].key, draftItems[index].text);
        if (msg) sendHint(msg);
      });

      var delBtn = iconButton('trash', 'Remove');
      delBtn.classList.add('danger');
      delBtn.addEventListener('click', function () {
        draftItems.splice(index, 1);
        setDirty(true);
        renderNotesRows();
        btnAddRow.disabled = !selectedGame || draftItems.length >= 60;
      });

      var teachBtn = iconButton('repeat', 'Practice');
      teachBtn.addEventListener('click', function () {
        var msg = Keys.tag(formatNoteHint(draftItems[index].key, draftItems[index].text), keysDevice.value);
        if (msg && !paused && conn && conn.send({ t: 'teach', text: msg })) toast('Navi will repeat this now and then');
      });

      actions.appendChild(sendBtn);
      actions.appendChild(teachBtn);
      actions.appendChild(delBtn);

      li.appendChild(keyInput);
      li.appendChild(textInput);
      li.appendChild(actions);
      notesList.appendChild(li);
    });
  }

  gameSelect.addEventListener('change', function () {
    var next = gameSelect.value;
    if (next === selectedGame) return;
    if (notesDirty && !window.confirm('Discard unsaved changes for ' + selectedGame + '?')) {
      gameSelect.value = selectedGame;
      return;
    }
    selectedGame = next;
    draftItems = cloneItems(serverNotes[selectedGame]);
    draftIsNew = false;
    setDirty(false);
    renderGameSelect();
    renderNotesRows();
  });

  addGameForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = newGameInput.value.trim().slice(0, 80);
    if (!name) return;
    if (notesDirty && name !== selectedGame && !window.confirm('Discard unsaved changes for ' + selectedGame + '?')) {
      return;
    }
    newGameInput.value = '';
    selectedGame = name;
    if (Object.prototype.hasOwnProperty.call(serverNotes, name)) {
      draftItems = cloneItems(serverNotes[name]);
      draftIsNew = false;
      setDirty(false);
    } else {
      draftItems = [{ key: '', text: '' }];
      draftIsNew = true;
      setDirty(true);
    }
    renderGameSelect();
    renderNotesRows();
  });

  btnAddRow.addEventListener('click', function () {
    if (!selectedGame || draftItems.length >= 60) return;
    draftItems.push({ key: '', text: '' });
    setDirty(true);
    renderNotesRows();
    btnAddRow.disabled = draftItems.length >= 60;
  });

  btnSaveNotes.addEventListener('click', function () {
    if (!selectedGame || !conn) return;
    var cleaned = draftItems
      .map(function (it) {
        return {
          key: String(it.key || '').trim().slice(0, 40),
          text: String(it.text || '').trim().slice(0, 300)
        };
      })
      .filter(function (it) { return it.key || it.text; })
      .slice(0, 60);

    if (conn.send({ t: 'notes.save', game: selectedGame, items: cleaned })) {
      draftItems = cloneItems(cleaned);
      draftIsNew = false;
      setDirty(false);
      renderNotesRows();
    }
  });

  btnDeleteGame.addEventListener('click', function () {
    if (!selectedGame) return;
    if (!window.confirm('Delete notes for "' + selectedGame + '"?')) return;
    var toDelete = selectedGame;
    if (!draftIsNew && conn) {
      conn.send({ t: 'notes.delete', game: toDelete });
    }
    delete serverNotes[toDelete];
    selectedGame = '';
    draftItems = [];
    draftIsNew = false;
    setDirty(false);
    renderGameSelect();
    renderNotesRows();
  });

  btnShowCard.addEventListener('click', function () {
    if (!selectedGame || !conn) return;
    var turnOn = cardGame !== selectedGame;
    conn.send({ t: 'card', game: turnOn ? selectedGame : null });
  });

  // Ready-made controls: added to the game's rows, never over them.
  var packSelect = document.getElementById('pack-select');
  Packs.PACKS.forEach(function (pack, i) {
    var opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = pack.game;
    packSelect.appendChild(opt);
  });
  packSelect.addEventListener('change', function () {
    var pack = Packs.PACKS[packSelect.value];
    packSelect.value = '';
    if (!pack) return;
    if (notesDirty && pack.game !== selectedGame && !window.confirm('Discard unsaved changes for ' + selectedGame + '?')) return;
    var saved = Object.prototype.hasOwnProperty.call(serverNotes, pack.game);
    if (pack.game !== selectedGame) {
      selectedGame = pack.game;
      draftItems = cloneItems(serverNotes[pack.game]);
      draftIsNew = !saved;
    }
    Packs.rows(pack, keysDevice.value).forEach(function (row) {
      var have = draftItems.some(function (it) { return it.key === row.key && it.text === row.text; });
      if (!have && draftItems.length < 60) draftItems.push(row);
    });
    setDirty(true);
    renderGameSelect();
    renderNotesRows();
    if (!saved) btnSaveNotes.click(); // a new game has nothing to overwrite
  });

  // Quests
  var questForm = document.getElementById('quest-form');
  var questInput = document.getElementById('quest-input');
  var questsList = document.getElementById('quests-list');
  var btnShowQuests = document.getElementById('btn-show-quests');
  var quests = { show: false, items: [] };

  function sendQuests(show, items) {
    return Boolean(conn && conn.send({ t: 'quests', game: currentGame, show: show, items: items }));
  }

  // The game that is on. Its quests are on show, and the notes follow it.
  var currentGame = '';
  var questGame = document.getElementById('quest-game');
  var questGameForm = document.getElementById('quest-game-form');
  var questGameInput = document.getElementById('quest-game-input');
  var NEW_GAME = '\n';

  function chooseGame(name) {
    questGameForm.hidden = true;
    if (conn) conn.send({ t: 'game', game: name });
  }
  function renderQuestGame(names) {
    var all = names.concat(currentGame && names.indexOf(currentGame) === -1 ? currentGame : []).sort(function (a, b) { return a.localeCompare(b); });
    questGame.replaceChildren(new Option('No game', ''));
    all.forEach(function (name) { questGame.appendChild(new Option(name, name)); });
    questGame.appendChild(new Option('Another game…', NEW_GAME));
    questGame.value = questGameForm.hidden ? currentGame : NEW_GAME;
  }
  questGame.addEventListener('change', function () {
    if (questGame.value !== NEW_GAME) { chooseGame(questGame.value); return; }
    questGameForm.hidden = false;
    questGameInput.focus();
  });
  questGameForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = questGameInput.value.trim();
    if (!name) return;
    questGameInput.value = '';
    chooseGame(name);
  });

  function renderQuests() {
    btnShowQuests.setAttribute('aria-pressed', quests.show ? 'true' : 'false');
    questsList.replaceChildren();
    if (!quests.items.length) {
      var none = document.createElement('li');
      none.className = 'empty';
      none.textContent = (currentGame ? 'No quests for ' + currentGame + ' yet.' : 'No quests yet.') + ' Add the first thing to do.';
      questsList.appendChild(none);
    }
    quests.items.forEach(function (item, index) {
      var li = document.createElement('li');
      li.className = 'quest-row';
      var label = document.createElement('label');
      var box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = item.done;
      box.addEventListener('change', function () {
        sendQuests(quests.show, quests.items.map(function (it, i) {
          return i === index ? { text: it.text, done: box.checked } : it;
        }));
      });
      var words = document.createElement('span');
      words.textContent = item.text;
      if (item.done) words.className = 'done';
      label.append(box, words);
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn danger';
      del.title = 'Remove';
      del.setAttribute('aria-label', 'Remove ' + item.text);
      del.appendChild(icon('close'));
      del.addEventListener('click', function () {
        sendQuests(quests.show, quests.items.filter(function (_, i) { return i !== index; }));
      });
      li.append(label, del);
      questsList.appendChild(li);
    });
  }

  btnShowQuests.addEventListener('click', function () { sendQuests(!quests.show, quests.items); });
  questForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var text = questInput.value.trim();
    if (!text) return;
    if (quests.items.length >= 30) { toast('That is 30 quests. Remove one first.'); return; }
    // The first quest also shows the list.
    if (sendQuests(quests.show || !quests.items.length, quests.items.concat({ text: text, done: false }))) questInput.value = '';
  });

  // Cheers
  ['Nice one!', 'You did it!', 'Great find!', 'So close!'].forEach(function (text) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = text;
    b.addEventListener('click', function () { if (conn) conn.send({ t: 'cheer', text: text }); });
    document.getElementById('cheers').appendChild(b);
  });

  // Pictures are redrawn small, which also drops any location stored in a photo.
  var pictureInput = document.getElementById('picture-input');
  pictureInput.addEventListener('change', function () {
    var file = pictureInput.files[0];
    pictureInput.value = '';
    if (!file) return;
    var url = URL.createObjectURL(file), img = new Image();
    img.onerror = function () { URL.revokeObjectURL(url); toast('That file is not a picture this browser can open'); };
    img.onload = function () {
      var scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      var g = c.getContext('2d');
      g.fillStyle = '#fff'; // JPEG has no transparency
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      var jpeg = '';
      for (var q = 0.85; q > 0.2; q -= 0.15) {
        jpeg = c.toDataURL('image/jpeg', q).split(',')[1];
        if (jpeg.length < 900000) break;
      }
      if (paused) { toast(pausedText); return; }
      if (jpeg.length < 900000 && conn && conn.send({ t: 'picture', jpeg: jpeg, keep: pinned })) toast('Picture sent');
      else toast('Could not send that picture');
    };
    img.src = url;
  });
  document.getElementById('btn-picture-hide').addEventListener('click', function () {
    if (conn) conn.send({ t: 'picture.hide' });
  });

  // Journal
  var journalInput = document.getElementById('journal-input');
  document.getElementById('journal-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (conn && conn.send({ t: 'journal', text: journalInput.value.trim() })) journalInput.value = '';
  });

  // Who I am, and how things look and sound on their PC
  var ME_KEY = 'navi.me';
  var meName = document.getElementById('me-name');
  var meColor = document.getElementById('me-color');
  try {
    var me = JSON.parse(localStorage.getItem(ME_KEY)) || {};
    meName.value = String(me.name || '').slice(0, 20);
    meColor.value = me.color || '';
  } catch (_) {}
  function sendMe() {
    if (conn) conn.send({ t: 'me', name: meName.value.trim(), color: meColor.value || null });
  }
  [meName, meColor].forEach(function (el) {
    el.addEventListener('change', function () {
      try { localStorage.setItem(ME_KEY, JSON.stringify({ name: meName.value.trim(), color: meColor.value })); } catch (_) {}
      sendMe();
    });
  });

  var setTrail = document.getElementById('set-trail');
  var setSound = document.getElementById('set-sound');
  var setVoice = document.getElementById('set-voice');
  setTrail.addEventListener('change', function () { if (conn) conn.send({ t: 'settings', trail: setTrail.value }); });
  setSound.addEventListener('change', function () { if (conn) conn.send({ t: 'settings', sound: setSound.value }); });
  setVoice.addEventListener('click', function () {
    if (conn) conn.send({ t: 'settings', voice: setVoice.getAttribute('aria-pressed') !== 'true' });
  });

  var sizeInputs = document.querySelectorAll('#sizes input');
  sizeInputs.forEach(function (el) {
    el.addEventListener('input', function () {
      el.nextElementSibling.textContent = el.value + '%';
      var msg = { t: 'settings' };
      msg[el.name] = Number(el.value);
      if (conn) conn.send(msg);
    });
  });

  // Updating and restarting the player's Navi. Only for PCs it trusts, and only while the player allows it.
  var theirNavi = null;
  var btnNaviUpdate = document.getElementById('btn-navi-update');
  var btnNaviRestart = document.getElementById('btn-navi-restart');
  function renderNavi() {
    document.getElementById('their-navi').hidden = !theirNavi;
    if (!theirNavi) return;
    var u = theirNavi.update, ready = u.status === 'ready' && !u.manual;
    document.getElementById('navi-words').textContent = {
      '': 'They have ' + theirNavi.version + '.',
      checking: 'Looking for a newer version…',
      loading: 'Downloading ' + u.version + ' on their PC… ' + (u.percent || 0) + '%',
      newest: 'They have the newest version, ' + theirNavi.version + '.',
      failed: 'Their PC could not look or download. Try again in a moment.',
      ready: u.manual ? 'Navi ' + u.version + ' is out, but theirs is the portable version. They have to download it themselves.' : 'Navi ' + u.version + ' is ready on their PC.',
      never: 'They have ' + theirNavi.version + '. That copy cannot update itself.'
    }[u.status];
    btnNaviUpdate.textContent = ready ? 'Update to ' + u.version : 'Check for updates';
    btnNaviUpdate.classList.toggle('primary', ready);
    btnNaviUpdate.hidden = u.status === 'never' || (u.status === 'ready' && u.manual);
    btnNaviUpdate.disabled = paused || u.status === 'checking' || u.status === 'loading';
    btnNaviRestart.disabled = paused;
  }
  btnNaviUpdate.addEventListener('click', function () {
    if (!conn || !theirNavi || !conn.send({ t: 'remote', action: 'update' })) return;
    if (theirNavi.update.status === 'ready') toast('Updating their Navi. You are connected again in about a minute.');
  });
  btnNaviRestart.addEventListener('click', function () {
    if (conn && conn.send({ t: 'remote', action: 'restart' })) toast('Restarting their Navi. You are connected again in a moment.');
  });

  function renderMore(msg) {
    renderNavi();
    var settings = msg.settings || {};
    sizes = settings;
    document.getElementById('sizes').hidden = !settings.boxSize; // their Navi is older
    sizeInputs.forEach(function (el) {
      if (el.matches(':active')) return; // being dragged
      el.value = settings[el.name] || 100;
      el.nextElementSibling.textContent = el.value + '%';
    });
    setTrail.value = settings.trail || 'sparks';
    setSound.value = settings.sound || 'off';
    setVoice.setAttribute('aria-pressed', settings.voice ? 'true' : 'false');

    var guides = msg.guideList || [];
    document.getElementById('helpers').textContent = guides.length > 1
      ? 'Helping now: ' + guides.map(function (g) { return (g.name || 'Someone') + ' (' + g.color + ')'; }).join(', ')
      : 'Others can help too: they scan the same QR code.';

    var list = document.getElementById('teach-list');
    list.replaceChildren();
    (msg.teaching || []).forEach(function (lesson) {
      var li = document.createElement('li');
      li.className = 'quest-row';
      var words = document.createElement('label');
      words.textContent = Keys.spoken(lesson.text);
      var left = document.createElement('span');
      left.className = 'left';
      left.textContent = lesson.left + ' left';
      var stop = document.createElement('button');
      stop.type = 'button';
      stop.className = 'btn ghost';
      stop.textContent = 'Stop';
      stop.addEventListener('click', function () { if (conn) conn.send({ t: 'teach.stop', text: lesson.text }); });
      li.append(words, left, stop);
      list.appendChild(li);
    });
  }

  // The stage also changes size when a banner appears, not only with the window.
  new ResizeObserver(resize).observe(stageEl);
  // Open panels stop above the dock, so Send stays in reach.
  var dock = document.querySelector('.dock');
  new ResizeObserver(function () {
    document.documentElement.style.setProperty('--dock', dock.offsetHeight + 'px');
  }).observe(dock);
  resize();
  renderGameSelect();
  renderNotesRows();

  if (params.get('edit') === '1') return; // nobody to connect to
  conn = Navi.connect('guide', {
    onOpen: function () {
      connected = true;
      theirNavi = null; // told again if this is still allowed
      fatalError = false;
      errorBanner.hidden = true;
      sendMe();
      setStatus(paused ? pausedText : 'Connected', paused ? 'warn' : 'ok');
      updateStageMessage();
      framePending = false;
      scheduleNextFrame();
    },
    onState: function (msg) {
      connected = true;
      var wasPaused = paused;
      paused = Boolean(msg.paused);
      pausedText = msg.blocked ? 'Safe mode: ' + msg.blocked + ' is running on their PC' : 'They paused Navi';
      secondScreen = Boolean(msg.secondScreen);
      if (secondScreen) document.getElementById('journal-note').textContent = 'Keeps a picture of the game, without drawings, on the PC that runs Navi.';
      if (msg.screen && msg.screen.w > 0 && msg.screen.h > 0) {
        screen = { w: msg.screen.w, h: msg.screen.h };
        if (isOver && !customStream && streamPreset.value !== 'custom') syncStreamInputs();
      }
      cardGame = typeof msg.card === 'string' ? msg.card : null;
      btnHintTop.setAttribute('aria-pressed', msg.hintTop ? 'true' : 'false');
      serverNotes = (msg.notes && typeof msg.notes === 'object') ? msg.notes : {};

      if (paused) {
        noFrameReason = 'paused';
        revokeFrame();
        stopFrameTimer();
        setStatus(pausedText, 'warn');
      } else {
        if (wasPaused) {
          noFrameReason = null;
          framePending = false;
        }
        setStatus('Connected', 'ok');
        scheduleNextFrame();
      }

      if (!held) layout = msg.layout || {};
      if (secondScreen) document.querySelectorAll('#btn-move, [data-arrange]').forEach(function (b) { b.hidden = true; });
      if (secondScreen) document.getElementById('quest-game-note').textContent = 'Each game has its own quests. Pick the game they play.';
      var newGame = (msg.game || '') !== currentGame;
      if (newGame && !firstState && msg.game) toast('Now showing notes and quests for ' + msg.game);
      currentGame = msg.game || '';
      quests = msg.quests || { show: false, items: [] };
      renderQuestGame(msg.games || []);
      renderQuests();
      renderMore(msg);

      if (!notesDirty) {
        // The notes follow the game, unless something there is not saved yet.
        if (newGame && currentGame) {
          selectedGame = currentGame;
          draftItems = [];
          draftIsNew = !Object.prototype.hasOwnProperty.call(serverNotes, currentGame);
        }
        if (!selectedGame && cardGame && Object.prototype.hasOwnProperty.call(serverNotes, cardGame)) {
          selectedGame = cardGame;
        }
        if (selectedGame && Object.prototype.hasOwnProperty.call(serverNotes, selectedGame)) {
          draftItems = cloneItems(serverNotes[selectedGame]);
          draftIsNew = false;
        } else if (selectedGame && !draftIsNew) {
          selectedGame = '';
          draftItems = [];
        }
        renderNotesRows();
      }
      renderGameSelect();
      firstState = false;
      renderArrange();
      renderBg();
      renderStrokes(performance.now());
      updateStageMessage();
    },
    onDrawn: showDelay,
    onNavi: function (navi) { theirNavi = navi; renderNavi(); },
    onStroke: function (msg) {
      if (paused || !msg.id) return;
      strokes.set(msg.id, { stroke: msg, updatedAt: performance.now() });
      kickDraw();
    },
    onBoxes: function (boxes) {
      realBoxes = boxes || {};
      renderArrange();
    },
    onRemove: function (id) {
      if (strokes.delete(id)) {
        kickDraw();
      }
    },
    onClear: function () {
      strokes.clear();
      myStrokeIds = [];
      renderStrokes(performance.now());
    },
    onHelp: function () {
      showHelp();
    },
    onReply: function (kind) {
      toast({ ok: 'They got it', again: 'They asked to see it again. Navi replayed it.', where: 'They asked where. Point to it!' }[kind]);
      try { if (kind === 'where' && navigator.vibrate) navigator.vibrate(120); } catch (_) {}
    },
    onSaved: function (ok) {
      toast(ok ? 'Saved to the journal' : 'Could not save this moment');
    },
    onFrame: function (blob) {
      framePending = false;
      noFrameReason = null;
      if (isOver) return;
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var old = currentBlobUrl;
        currentBlobUrl = url;
        currentImg = img;
        if (old) URL.revokeObjectURL(old);
        renderBg();
        updateStageMessage();
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
      };
      img.src = url;
      scheduleNextFrame();
    },
    onNoFrame: function (reason) {
      framePending = false;
      noFrameReason = reason || 'unavailable';
      if (noFrameReason === 'paused') {
        revokeFrame();
        stopFrameTimer();
      } else {
        scheduleNextFrame();
      }
      updateStageMessage();
    },
    onError: function (message) {
      fatalError = true;
      connected = false;
      stopFrameTimer();
      framePending = false;
      errorBanner.textContent = message === 'bad pairing link'
        ? 'This link no longer works. Open the new one from the player\'s PC.'
        : message;
      codeForm.hidden = isApp || isOver || window.location.protocol === 'navi:';
      errorBanner.hidden = !codeForm.hidden;
      setStatus('Not connected', 'bad');
      updateStageMessage();
    },
    onClose: function (info) {
      connected = false;
      framePending = false;
      stopFrameTimer();
      realBoxes = {};
      renderArrange();
      if (helpActive) {
        document.title = '(HELP!) ' + BASE_TITLE;
      }
      if (!info || !info.fatal) {
        setStatus('Connection lost. Trying again…', 'warn');
      }
      updateStageMessage();
    }
  });
})();
