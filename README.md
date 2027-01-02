<div align="center">

<img src="assets/icon.svg" width="96" height="96" alt="">

# Navi

**Every hero needs a guide.** Watch a friend play over Moonlight, and point the way on their screen.

[![Build](https://github.com/Haloman363/navi/actions/workflows/build.yml/badge.svg)](https://github.com/Haloman363/navi/actions/workflows/build.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-123a2c)](LICENSE)
![Windows and Linux](https://img.shields.io/badge/runs%20on-Windows%20%7C%20Linux-123a2c)

[Website and live demo](https://haloman363.github.io/navi/) · [Download](https://github.com/Haloman363/navi/releases) · [Report a problem](https://github.com/Haloman363/navi/issues)

<img src="assets/banner.png" alt="A forest temple scene. A fairy hovers by a glowing crystal with four gold arrows around it. The hint box says: X, strike the crystal to open the door, and shows the X button lit on a controller.">

</div>

Navi is for the person on the sofa, or in the other room, helping someone newer to games. Mark what you
mean, and a fairy flies to that spot on their screen. It runs beside [Moonlight](https://moonlight-stream.org) and
[Sunshine](https://github.com/LizardByte/Sunshine), can start the stream for you, and changes neither.

> [!NOTE]
> Early preview. It has not been tested over real games on Windows, or on a Steam Deck, yet.

## What it does

- **Point and draw.** Tap to send the fairy to a spot; drag for a pen line, circle or arrow. Marks fade unless pinned.
  On a PC, right-click for a ring of tools around your pointer.
- **Show the button.** Put `[R3]` or `[Shift]` in a hint, and a controller or keyboard lights it up on their screen
  and says where it is. Put a word in `*stars*` to colour it.
  Build a combo such as `[LT] > [A]` and the steps light up in turn.
- **Start with ready-made controls** for games such as Stardew Valley, Elden Ring and Minecraft, then add your own notes.
- **Make it stick.** Practice repeats a hint after 2, 5, 12 and 30 minutes, and less often once they've got it.
- **Hear back.** They answer "Got it", "Show me again" or "Where?" from the keyboard or controller.
- **Follow the game.** Every game has its own notes and quests. Navi notices which one is played full screen and switches
  to it.
- **Keep the view clear.** Move and resize the hints, notes, quests and pictures on their screen, with the Move tool.
- **Take over for a moment.** Control hands your mouse and keyboard to Moonlight; `Ctrl+Alt+D` brings the tools back.
- **Share the adventure.** Send a map or photo, cheer with a burst of sparkles, and save moments to a
  picture journal on their PC.
- **Help together.** Each helper gets a name and a fairy of their own colour.
- **Leave the player in charge.** A notice tells them when a helper starts watching. They can ask for help, stop sharing
  with a shortcut, or turn Navi off.

| Start the stream from Navi | Draw right over it |
|:---:|:---:|
| <img src="assets/app-watch.png" width="380" alt="Navi's window on the helper's PC, with a Watch and draw button."> | <img src="assets/app-draw.png" width="420" alt="A slim bar of drawing tools over a game, with the notes open."> |

| Draw from your phone | Pick a button | Notes for each game |
|:---:|:---:|:---:|
| <img src="assets/phone-draw.png" width="240" alt="The phone page, with a circle drawn on the player's game."> | <img src="assets/phone-buttons.png" width="240" alt="A controller on the phone page. Every button can be tapped."> | <img src="assets/phone-notes.png" width="240" alt="Saved notes for a game, with a Send button on each."> |

## Get started

**On the player's PC**, the one running Sunshine:

1. [Download](https://github.com/Haloman363/navi/releases) and start Navi. Choose **I am playing**. A short introduction
   shows a 6-digit code, or a QR code for a phone.
2. If the firewall asks, allow Navi on **private** networks.
3. Set the game to **borderless** or **windowed**. Nothing can draw over exclusive fullscreen.

**As the guide**, choose one:

- **Phone, tablet or any browser:** scan the QR code, or open [Navi in a browser](https://haloman363.github.io/navi/app/)
  and type the address and numbers. In Chrome and Edge you can install it, and it asks once to reach your home network.
  Safari and Firefox go on to a page on the player's PC instead.
- **PC:** start Navi there too, and choose **I am supporting**. Pick the player's PC, type the code, and press
  **Watch and draw**, full screen or in a window. Navi starts Moonlight and puts the drawing tools over it. You need the code only the first time: the player's PC then trusts
  yours, even when its address changes.

Moonlight must be installed, and paired with that PC once in Moonlight itself. If you start a stream on your own, use a
borderless window, not fullscreen.

### Online games

For games with anti-cheat, use **second-screen mode**, where nothing of Navi runs on the player's PC:

1. Quit Navi on the player's PC. Start it on **your** PC instead, next to Moonlight.
2. In Navi's settings, under **For online games**, choose **Use a phone or tablet**.
3. The player scans the first code with a phone or tablet and puts it beside their screen. You scan the second, or pick
   **Draw over Moonlight** on Navi's Devices page.

Navi shares only the Moonlight window. On Linux with Wayland, the system asks you which window to share.

If Navi does run on the player's PC, **safe mode** ("Stop in games that don't allow helpers" in settings) closes the overlay and stops screen capture and controller reading
when it finds a known anti-cheat. It checks every 10 seconds and cannot know them all, so it is a safety net: quit Navi
before you start the game. Some games ban outside help of any kind, so check their rules too.

| Shortcut | Who | What it does |
|---|---|---|
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd> | Player | Ask for help |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd> | Player | Got it |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>A</kbd> | Player | Show me again |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>W</kbd> | Player | Where? |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd> | Player | Save this moment to the journal |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>N</kbd> | Player | Pause or resume Navi |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>D</kbd> | Guide on a PC | Hide or show the drawing window |

On a controller, hold **View** and press the D-pad: up for "Got it", right for "Show me again", down for "Where?", left
for help. The game sees those presses too, so you can turn this off in Navi's settings. The fairy's colour, trail and
sound are there as well.

Helpers can pick their own drawing colours, which are kept next to the fixed ones. Over the stream, the bar of tools goes
where you drag it by its dots, and fades after ten seconds without use. **Edit** in Navi's settings, or under **Picture**
in the bar, changes the order of its buttons and hides the ones you do not need. That needs no stream.

Pop-ups, the fairy and drawings each have a size. Players change it in Navi's settings, helpers under **More** in the
drawing tools.

Navi can start together with the PC, out of sight. You choose that during setup or in Settings.

<details>
<summary><strong>Stop your mouse moving theirs</strong></summary>

Moonlight sends your mouse and keyboard to the player's PC. If you only watch, set `mouse`, `keyboard` and
`controller` to disabled in Sunshine's Input settings. This applies to everyone who connects to that PC.
</details>

## Safety

- **The app on the website** talks to the player's PC directly. The website never gets its address, its key or anything you
  draw. Only that one site may pair from outside, and only with the numbers on the player's screen.
- **Network:** keep Navi on a trusted home network or a VPN. Traffic is not encrypted, and anyone with the pairing
  link can see and draw on the player's screen. Do not forward its port to the internet.
- **Pairing codes** work once, for 10 minutes, and stop after five wrong tries. The player sees every trusted PC in
  Navi and can remove it.
- **Which game is on:** Navi asks the system for the name and size of the window in front. Only connected helpers get the
  name, and only of a full-screen game.
- **Anti-cheat:** Navi never injects into games, reads their memory or presses buttons. No overlay is safe in every
  game, though, so read [Online games](#online-games) first.
- **Updates:** Press **Check for updates** in Settings at any time. Navi also asks GitHub for a newer version when it
  starts and every few hours while nobody is watching, and
  installs it when it closes. The player can turn
  this off in Navi's settings. Helpers the player has paired with can update or restart the player's Navi under **More**,
  unless the player turns that off. The portable version only tells you that there is a new one.
- **Linux:** desktops need XWayland. Steam game mode support is experimental and needs `xprop`.

## Develop

```sh
npm install
npm test
npm start                            # asks who you are, then remembers
npm run guide -- "<pairing link>"    # straight to drawing
npm run site                         # builds the website into _site/
```

There is no build step and no framework: Electron, plain JavaScript, `ws`, `qrcode` and
`electron-updater`.
[docs/DESIGN.md](docs/DESIGN.md) covers the design and the protocol.

## Licence

[MIT](LICENSE). The bundled fonts, Almendra and Alegreya Sans, use the SIL Open Font License; see `public/fonts/`.
All artwork is original. A hobby project, not affiliated with Nintendo, Moonlight or Sunshine.
