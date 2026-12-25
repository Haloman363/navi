# Navi design

Navi is a companion app that runs **beside** Moonlight and Sunshine. It contains no streaming code.

```
 player's PC                                       guide
 ┌──────────────────────────────┐                  ┌──────────────────────────┐
 │ game                         │  Sunshine video  │ Moonlight (unmodified)   │
 │ Navi overlay (click-through) │ ───────────────> │ sees game + drawings     │
 │ Navi server :47800           │ <─────────────── │ Navi: phone page, or a   │
 └──────────────────────────────┘  WebSocket, LAN  │ clear window over video  │
                                                   └──────────────────────────┘
```

## Decisions

- **Separate app.** Neither moonlight-qt nor Sunshine has a plugin mechanism, and the drawing has to
  appear on the player's PC, which a Moonlight fork would not do by itself.
- **One Electron app, one runtime protocol.** The overlay, phone page and desktop guide window are web pages
  on the same WebSocket. Runtime dependencies: `ws` and `qrcode`.
- **No injection.** The overlay is an ordinary topmost window. Games must run borderless or windowed.
  The overlay is hidden whenever it has nothing to show.
- **The player is in charge.** The player can pause Navi at any time. While paused, nothing is drawn and no
  screen image is sent.

## Files

| Path | Role |
|---|---|
| `src/server.js` | HTTP static files, WebSocket, validation, notes storage. No Electron imports. |
| `src/main.js` | Electron: overlay window, tray, hotkeys, screen capture, pairing window, guide mode. |
| `public/navi.js` | Shared browser code: connection, coordinate mapping, drawing. |
| `public/guide.html`, `guide.js` | Guide page, for a phone or as the window over Moonlight. |
| `public/keys.js`, `keys.css` | Finds button names in a hint and draws a controller or keyboard with them lit. |
| `public/theme.css`, `fairy.svg`, `frame.svg`, `fonts/` | The look shared by overlay, guide and website. |
| `public/overlay.html`, `overlay.js` | What the player sees. |
| `test/*.test.js` | `node --test`. |

## Server API (`src/server.js`, CommonJS)

`createServer({ dataDir, token, port = 47800, host = '0.0.0.0', getFrame, screen })` resolves to an EventEmitter:

- `port`, `token`, `close()`
- `setPaused(bool)`, `paused`
- `help()` sends `help` to guides
- `setScreen({w,h})`
- event `visible` (bool): the overlay has or does not have something to show

`getFrame()` is async and returns a JPEG Buffer, or null if capture is unavailable. `port: 0` picks a free port.
If `token` is omitted it is loaded from `dataDir/token`, or created there (32 hex chars, file mode 0600).

## HTTP

`GET /` serves guide.html, `GET /overlay` serves overlay.html, other paths serve files inside `public/` only.
No secret or screen data is ever available over plain HTTP routes. The pairing link is `http://<ip>:<port>/#<token>`;
the fragment is never sent in an HTTP request.

## WebSocket `/ws`

JSON text messages with a type `t`. Coordinates are fractions 0..1 of the player's screen.
The first message must be `hello` with a valid token (constant-time compare) within 5 s, else close 4001.
Max payload 128 KB. Invalid messages are dropped and never crash the server.

Client to server:

| Message | Meaning |
|---|---|
| `{t:'hello', token, role:'guide'\|'overlay'}` | Authenticate |
| `{t:'stroke', id, kind:'pen'\|'circle'\|'arrow'\|'ping', color, points:[[x,y],...], pin}` | Add, or replace by id. Resent whole while dragging. circle: centre then edge point; arrow: tail then head; ping: 1 point; pen: 1 to 500 points |
| `{t:'remove', id}`, `{t:'clear'}` | Undo one, clear all |
| `{t:'say', text}` | Short hint shown on the player's screen, max 200 chars |
| `{t:'card', game}` | Show that game's notes on the player's screen; `null` hides them |
| `{t:'hintTop', on}` | Show hints at the top of the player's screen instead of the bottom |
| `{t:'notes.save', game, items:[{key,text}]}`, `{t:'notes.delete', game}` | Edit notes. game 1..80 chars, up to 60 items, key max 40, text max 300 |
| `{t:'frame'}` | Ask for one screen image; at most one outstanding per client |
| `{t:'visible', on}` | Overlay role only |

`id` is 1..64 chars, `color` is `#rrggbb`. Only role `guide` may send anything other than `visible`.

Server to client:

| Message | Meaning |
|---|---|
| `{t:'state', paused, card, hintTop, notes:{game:[{key,text}]}, screen:{w,h}, guides}` | After hello and after every change |
| `stroke`, `remove`, `clear`, `say` | Relayed to every other authenticated client |
| `{t:'help'}` | The player pressed the help key; guides only |
| binary message | JPEG answering `frame` |
| `{t:'noframe', reason:'paused'\|'unavailable'}` | No image |

While paused the server drops `stroke` and `say`, answers `frame` with `noframe`, and sends `clear` on entering pause.
Notes are stored in `dataDir/notes.json`, written to a temp file and then renamed. A corrupt file is kept as
`notes.json.bad` and not overwritten silently.

## Shared browser code (`public/navi.js`)

Plain script defining `Navi` on `globalThis`, also `module.exports` when present so tests can load it.

- `Navi.connect(role, handlers)`: token from `location.hash`, saved to localStorage, reconnects by itself; returns `{send}`
- `Navi.fit(outerW, outerH, innerW, innerH)` returns `{x,y,w,h}`, centred aspect-preserving scale-to-fit
- `Navi.toScreen(px, py, viewW, viewH, stream, screen)` returns `[x,y]` or null when in the black bars.
  Moonlight fits the stream inside the window, and Sunshine fits the screen inside the stream, so `fit` applies twice.
- `Navi.fromScreen(...)` is the inverse
- `Navi.draw(ctx, stroke, rect, age)`: one renderer used by both overlay and guide

## Behaviour

- Tap pings, drag draws. Unpinned strokes fade out over the last second of a 5 s life, counted from their latest
  update. Pinned strokes stay until removed or cleared.
- Hints stay for 8 s. No sound on the player's PC.
- A fairy flies to the newest mark, or to the hint box when there is none. A ping is four arrowheads closing in.
- Text between stars, such as `*crystal*`, is coloured in hints and notes.
- Text in square brackets, such as `[R3]` or `[Shift]`, is shown as a keycap in hints and notes.
- A hint that names a known button also shows a controller or keyboard with it lit. The device is worked out from
  the names: `[R3]` is a controller, `[Shift]` a keyboard. For names on both, such as `[A]`, the guide page marks the
  device the player uses: `[pad:A]`, `[ps:Cross]` or `[key:A]`. The mark is never displayed.
- Tapping a saved note on the guide page sends it to the player as a hint.
- All text from the network is inserted with `textContent`, never as HTML.
- Artwork is original. No Nintendo names, images or sounds other than the project name.
