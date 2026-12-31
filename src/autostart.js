'use strict';

// Starting Navi together with the PC. It then opens without its window (--quiet).
const fs = require('fs');
const os = require('os');
const path = require('path');

const ARGS = ['--quiet'];
const file = () => process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
const desktopFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'navi-companion.desktop');

// The rules for Exec= in a .desktop file: quoted, with these four escaped, once more for the file itself, and % doubled.
function desktopEntry(program) {
  const quoted = program.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%');
  return `[Desktop Entry]\nType=Application\nName=Navi\nComment=Lets your helper see this screen\nExec="${quoted}" --no-sandbox ${ARGS.join(' ')}\nX-GNOME-Autostart-enabled=true\n`;
}

// app is Electron's. Only an installed Navi can do this.
function createAutostart(app) {
  if (!app.isPackaged || !['win32', 'linux'].includes(process.platform)) return { on: undefined, set() {} };
  const windows = process.platform === 'win32';
  const item = () => ({ name: 'Navi', path: file(), args: ARGS });

  const self = {
    on: windows ? app.getLoginItemSettings(item()).executableWillLaunchAtLogin === true : fs.existsSync(desktopFile()),
    set(on) {
      try {
        if (windows) app.setLoginItemSettings({ ...item(), openAtLogin: on, enabled: on });
        else if (!on) fs.rmSync(desktopFile(), { force: true });
        else {
          fs.mkdirSync(path.dirname(desktopFile()), { recursive: true });
          fs.writeFileSync(desktopFile(), desktopEntry(file()));
        }
        self.on = on;
      } catch (err) {
        console.warn('Could not change what starts with this PC:', err.message);
      }
    },
  };
  if (self.on) self.set(true); // Navi's file may have moved
  return self;
}

module.exports = { createAutostart, desktopEntry };
