'use strict';

// Pictures of the Moonlight window on the helper's own PC, for second-screen mode.
const path = require('path');
const { BrowserWindow, desktopCapturer } = require('electron');

// "Moonlight" is its menu, "Living room - Moonlight" a stream. Never the whole desktop.
const TITLE = /(^|- )Moonlight$/;
const WAYLAND = process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY));

function createCapture(onSize) {
  let win = null;
  let ready = null;
  let source = null;
  let starting = false;
  let nextTry = 0;
  let size = '';

  function open() {
    win = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, partition: 'capture' },
    });
    win.webContents.session.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        // On Wayland the system asks which window to share; this is the one place that triggers it.
        const chosen = source || (await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 } }))[0];
        callback(chosen ? { video: chosen } : {});
      } catch {
        try { callback({}); } catch { /* start() rejects */ }
      }
    });
    ready = win.loadFile(path.join(__dirname, 'capture.html'));
  }

  async function start() {
    if (starting || Date.now() < nextTry) return;
    starting = true;
    nextTry = Date.now() + 3000;
    try {
      if (!win) open();
      await ready;
      if (!WAYLAND) {
        const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
        source = windows.find((w) => TITLE.test(w.name) && w.name !== 'Moonlight') || windows.find((w) => TITLE.test(w.name)) || null;
        if (!source) return;
      }
      await win.webContents.executeJavaScript('start()', true);
    } catch (err) {
      if (WAYLAND) nextTry = Infinity; // declined: do not keep asking
      console.warn('Could not capture the game window:', err && err.message);
    } finally {
      starting = false;
    }
  }

  return {
    async frame(maxWidth = 1280, quality = 0.7) {
      const shot = win && !starting ? await win.webContents.executeJavaScript(`grab(${Number(maxWidth)}, ${Number(quality)})`) : null;
      if (!shot) {
        start();
        return null;
      }
      if (size !== `${shot.w}x${shot.h}`) {
        size = `${shot.w}x${shot.h}`;
        onSize({ w: shot.w, h: shot.h });
      }
      return Buffer.from(shot.jpeg, 'base64');
    },
    // Forget the current window, and find or ask for one again.
    choose() {
      if (win) win.destroy();
      win = null;
      source = null;
      nextTry = 0;
      start();
    },
  };
}

module.exports = { createCapture };
