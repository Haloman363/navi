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
  on the same WebSocket. Runtime dependencies: `ws`, `qrcode` and `electron-updater`.
- **No injection.** The overlay is an ordinary topmost window. Games must run borderless or windowed.
  The overlay is hidden whenever it has nothing to show.
- **Never hide.** Navi does not disguise itself or avoid screen capture. With anti-cheat around, it steps aside.
- **Second-screen mode** (`settings.second`) runs the same server on the helper's PC, without an overlay window. The
  picture comes from the Moonlight window only, never the whole desktop, unless the helper picks that on Wayland.
- **A stream in a window** (`src/follow.js`): Moonlight opens windowed, and the drawing window follows it. Windows is asked
  through PowerShell, Linux through `xwininfo`, for which Moonlight is started under XWayland. If the window is not found
  in 8 s, the tools cover the screen and are lined up by hand.
- **Speed on Windows:** nothing of Navi is in front while someone plays, so the player's side asks for high priority
  (`comeFirst` in `src/main.js`). `test/windows-speed.test.js` times marks while every core is busy.
- **Safe mode** (`settings.safe`, on by default) looks at the list of running programs at start and every 10 s. While a
  known anti-cheat runs, the overlay window is destroyed, shortcuts are released, and the server acts as if paused.
- **One app, two roles.** The first start asks who you are and keeps the answer in `role.json`. The helper's side runs no
  server. `guide.json` holds the PC it is paired with.
- **Moonlight is started, not embedded.** Navi runs the installed Moonlight through its command line (`list`, `stream`),
  waits for the first video packet in its log, then opens the drawing window over it. Closing either closes the other.
  It never sends `quit`, because the game belongs to the player.
- **X11 on Linux.** Only an X11 window can stay above others, so under Wayland Navi starts itself again with
  `--ozone-platform=x11`. An active fullscreen window still ranks higher, so the drawing window takes the focus.
- **Own pairing.** Moonlight's pairing is private to Moonlight and Sunshine, and gives no way to share it.
- **The player is in charge.** The player can pause Navi at any time. While paused, nothing is drawn and no
  screen image is sent.

## Files

| Path | Role |
|---|---|
| `src/server.js` | HTTP static files, WebSocket, validation, notes storage. No Electron imports. |
| `src/main.js` | Electron: overlay window, tray, hotkeys, screen capture, Navi's window for both roles, and the drawing window. |
| `src/home.html`, `home.js`, `home.css`, `home-preload.js` | Navi's window: "Who are you?", then pages for the player or the helper. `main.js` holds its state. |
| `src/find.js` | The helper's side of pairing. |
| `site/app/`, `scripts/site.js` | The installable web app: a list of PCs, and `public/guide.html` built to run away from the player's PC. |
| `src/game.js` | Notices which game is in front and full screen: a small PowerShell loop on Windows, `xprop` on Linux. |
| `src/moonlight.js` | Finds, starts and stops the installed Moonlight. |
| `src/guide-preload.js` | The few app buttons the drawing page gets: hide, other monitor, restart, stop. |
| `public/navi.js` | Shared browser code: connection, coordinate mapping, drawing. |
| `public/guide.html`, `guide.js` | Guide page, for a phone or as the window over Moonlight. |
| `public/keys.js`, `keys.css` | Finds button names in a hint and draws a controller or keyboard with them lit. |
| `public/packs.js` | Ready-made controls for popular games. |
| `src/anticheat.js` | Finds running anti-cheat software by program name. |
| `src/capture.js`, `capture.html` | Second-screen mode: pictures of the Moonlight window on the helper's PC. |
| `public/player.html`, `player.css` | Second-screen mode: the player's page. Runs `overlay.js`. |
| `src/journal.js` | Saves screenshots with captions, and the page that shows them. |
| `public/ui.css` | The look of the app itself: Navi's window, the drawing tools and the phone pages. Inter, neutral surfaces, one green accent. |
| `public/theme.css`, `fairy.svg`, `frame.svg`, `fonts/` | The look of what appears in the game, and of the website. |
| `public/overlay.html`, `overlay.js` | What the player sees. |
| `test/*.test.js` | `node --test`. |

## Server API (`src/server.js`, CommonJS)

`createServer({ dataDir, token, port = 47800, host = '0.0.0.0', getFrame, saveMoment, screen })` resolves to an EventEmitter:

- `port`, `token`, `close()`
- `setPaused(bool)`, `paused`
- `help()` sends `help` to guides; `reply(kind)` sends an answer, `ok`, `again`, `where` or `help`
- `settings`, `setSettings(partial)`, and event `settings` after a change
- `setBlocked(name or null)` turns safe mode on or off; option `secondScreen` says which mode this is
- `keepMoment()` saves the screen to the journal through `saveMoment({text, game})`, which resolves to true or false
- `setScreen({w,h})`
- `guides` is the list of connected guides, as in `guideList`; event `state` follows every change clients are told of
- `openPairing()` returns a new 6-digit code, `closePairing()` ends it; event `pairing` is `paired`, `locked` or `expired`
- event `visible` (bool): the overlay has or does not have something to show

`getFrame()` is async and returns a JPEG Buffer, or null if capture is unavailable. `port: 0` picks a free port.
If `token` is omitted it is loaded from `dataDir/token`, or created there (32 hex chars, file mode 0600).

## HTTP

`GET /` serves guide.html, `GET /overlay` serves overlay.html, `GET /player` serves player.html, other paths serve files inside `public/` only.

`GET /pair` answers 404 unless the player's Helpers page is on show. Without a code it returns `{app:'navi', name}`, which is
how helpers find the PC: they try port 47800 on the 254 addresses next to their own. With the right code in the
`X-Navi-Code` header it also returns `token`. A code works once, for 10 minutes, and stops after five wrong tries.
The header makes browsers refuse such requests from other websites.

A helper that also sends `X-Navi-Device` (its own random id, 16 hex) and `X-Navi-Name` becomes *trusted*: it gets a token
of its own, kept in `trusted.json`. The player can remove one, which closes its connections. Such a token only opens the
guide role. `GET /trust` with `X-Navi-Device` and a random `X-Navi-Nonce` returns
`{app, proof}`, where proof is HMAC-SHA256 of `navi-trust:<nonce>` with that helper's token, or 404. Helpers use it to find
the PC again after its address changed; the token itself is never sent for this.

No other secret or screen data is available over plain HTTP routes. The pairing link is `http://<ip>:<port>/#<token>`;
the fragment is never sent in an HTTP request.

## WebSocket `/ws`

JSON text messages with a type `t`. Coordinates are fractions 0..1 of the player's screen.
The first message must be `hello` with a valid token (constant-time compare) within 5 s, else close 4001.
Max payload 1 MB, for pictures. Invalid messages are dropped and never crash the server.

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
| `{t:'cheer', text}` | Sparkles with a few words, max 40 |
| `{t:'picture', jpeg, keep}`, `{t:'picture.hide'}` | Base64 JPEG, sent to overlays only. Shown 12 s, or until hidden with `keep` |
| `{t:'quests', game, show, items:[{text,done}]}` | Replace a game's quest list; without `game`, the current one's. Up to 30, text max 100 |
| `{t:'game', game}` | Choose the current game, `''` for none. Navi remembers it for the program that is in front |
| `{t:'layout', item, place:{x,y,size}\|null, done}` | Move `hint`, `card`, `quests` or `picture`: its middle, and size 0.5 to 2.5. `null` puts it back. Saved with `done`, else only shown |
| `{t:'teach', text}`, `{t:'teach.stop', text}` | Say it now, then again after 2, 5, 12 and 30 minutes. Up to 10 at a time, in memory only |
| `{t:'me', name, color}` | Guide's name, max 20, and fairy colour or `null` for automatic |
| `{t:'settings', color, trail, sound, voice, boxSize, fairySize, markSize}` | Any subset. Sizes are 50 to 250 percent in tens. Guides cannot change `pad`, `updates`, `remote`, `safe` or `second` |
| `{t:'remote', action:'update'\|'restart'}` | Trusted helpers only, while `remote` is on and Navi is not paused. `update` looks for a new version, or installs the one that is ready |
| `{t:'journal', text}` | Save the player's screen with a caption, max 120 |
| `{t:'reply', kind}`, `{t:'pause', on}` | Overlay role only: the player's answer, and their Pause button |
| `{t:'frame'}` | Ask for one screen image; at most one outstanding per client |
| `{t:'visible', on}` | Overlay role only |
| `{t:'drawn', id}` | Overlay role only: a new mark is on the screen. Passed on to guides, which time it |
| `{t:'boxes', boxes:{item:[x,y,w,h]}}` | Overlay role only: where things are now. Passed on to guides, for the Move tool |

`id` is 1..64 chars, `color` is `#rrggbb`. Only role `guide` may send anything other than `visible`, `reply` and `pause`, plus `frame` in second-screen mode.

Server to client:

| Message | Meaning |
|---|---|
| `{t:'state', paused, blocked, secondScreen, card, hintTop, layout, notes:{game:[{key,text}]}, game, games:[name], quests, settings, teaching:[{text,left}], screen:{w,h}, guides, guideList:[{id,name,color}]}` | After hello and after every change |
| `stroke`, `remove`, `clear`, `say`, `cheer` | Relayed to every other authenticated client. All but `remove` and `clear` carry `by`, the guide's id |
| `{t:'reply', kind}` | The player's answer, to everyone |
| `{t:'saved', ok}` | A moment was, or could not be, saved to the journal |
| `{t:'watching'}` | The first helper has connected; overlays only, at most once a minute |
| `{t:'help'}` | The player pressed the help key; guides only |
| binary message | JPEG answering `frame` |
| `{t:'noframe', reason:'paused'\|'unavailable'}` | No image |
| `{t:'navi', navi:{version, update}}` | To guides. `null` when they may not update or restart this Navi |

While paused the server drops `stroke`, `say`, `cheer`, `picture` and `teach`, saves no journal pictures, answers `frame` with `noframe`, and sends `clear` on entering pause.
Notes are stored in `dataDir/notes.json`, written to a temp file and then renamed. A corrupt file is kept as
`notes.json.bad` and not overwritten silently. `quests.json` and `settings.json` start afresh when damaged.

## Shared browser code (`public/navi.js`)

Plain script defining `Navi` on `globalThis`, also `module.exports` when present so tests can load it.

- `Navi.connect(role, handlers)`: token from `location.hash`, saved to localStorage, reconnects by itself; returns `{send}`
- `Navi.fit(outerW, outerH, innerW, innerH)` returns `{x,y,w,h}`, centred aspect-preserving scale-to-fit
- `Navi.toScreen(px, py, viewW, viewH, stream, screen)` returns `[x,y]` or null when in the black bars.
  Moonlight fits the stream inside the window, and Sunshine fits the screen inside the stream, so `fit` applies twice.
- `Navi.fromScreen(...)` is the inverse
- `Navi.draw(ctx, stroke, rect, age)`: one renderer used by both overlay and guide

## Behaviour

- The web app at `haloman363.github.io/navi/app/` is https, and the player's PC is plain http. Chrome and Edge allow that after
  their "local network" question. Safari and Firefox do not have it, so the app sends them on to the page on the PC, which
  takes the six numbers itself. The app only connects to addresses inside a home. Its links are `#token@address,name`.
- `/pair` answers other sites only for the app's origin. Other pages on that same origin could read the app's saved keys.
- The helper's Navi shows its own copy of the drawing page (`navi://app/`), so the toolbar does not depend on the player's
  version. The page then has to cope with an older server, and the other way round.
- Over a stream, the helper's own mark shows only while drawing; after that the real one is in the picture.
- When Navi did not open the stream, the helper drags a frame onto the picture once, so that marks land where they should.
- Control cuts the tool window down to its bar (`setShape`), so the mouse and keyboard reach Moonlight. Navi itself sends no
  input. On KDE a full-screen Moonlight covers the bar after the first click; Ctrl+Alt+D or the tray brings it back.
- A new game in front, seen twice in a row, brings its notes and quests. The helper's own choice stays until the next one.
- Tap pings, drag draws. Unpinned strokes fade out over the last second of a 5 s life, counted from their latest
  update. Pinned strokes stay until removed or cleared.
- Hints stay for 8 s. Sound and spoken hints are off until someone turns them on.
- "Got it" hides the hint and any picture. "Show me again" replays the last hint and the last marks.
- On a controller, View plus a D-pad direction replies. The game sees the same presses, and the player can turn this off.
- "Got it" within a minute of a practised hint skips one repeat, and "Show me again" adds one back.
- Steps in a hint, split by `>` or the word "then", light up in turn. A held button stays lit until "release".
- Each guide has a fairy. Names show when more than one is connected.
- Pictures are redrawn on the guide's device before sending, which drops any location stored in a photo.
- The journal lives in `Navi Journal` in the player's Pictures folder.
- Updates are looked up on GitHub when Navi starts and every 4 hours while nobody is watching, and installed when it closes.
  The portable `.exe` cannot update itself, so it links to the website.
- A fairy flies to the newest mark, or to the hint box when there is none. A ping is four arrowheads closing in.
- Text between stars, such as `*crystal*`, is coloured in hints and notes.
- Text in square brackets, such as `[R3]` or `[Shift]`, is shown as a keycap in hints and notes.
- A hint that names a known button also shows a controller or keyboard with it lit. The device is worked out from
  the names: `[R3]` is a controller, `[Shift]` a keyboard. For names on both, such as `[A]`, the guide page marks the
  device the player uses: `[pad:A]`, `[ps:Cross]` or `[key:A]`. The mark is never displayed.
- Tapping a saved note on the guide page sends it to the player as a hint.
- All text from the network is inserted with `textContent`, never as HTML.
- Artwork is original. No Nintendo names, images or sounds other than the project name.
