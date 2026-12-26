'use strict';

// Finds running anti-cheat software by program name, so Navi can step aside. It only reads the
// list of running programs. Some anti-cheats run all day (Vanguard) or have no program of their
// own (Ricochet), so for those the games are listed instead.
const { execFile } = require('child_process');

const PROGRAMS = {
  'Easy Anti-Cheat': ['easyanticheat.exe', 'easyanticheat_eos.exe'],
  BattlEye: ['beservice.exe', 'beservice_x64.exe'],
  'EA anticheat': ['eaanticheat.gameservice.exe'],
  'nProtect GameGuard': ['gamemon.des', 'gamemon64.des'],
  'Anti-Cheat Expert': ['sguard64.exe'],
  FACEIT: ['faceitclient.exe'],
  Vanguard: ['valorant-win64-shipping.exe', 'league of legends.exe'],
  Ricochet: ['cod.exe'],
  'Counter-Strike 2': ['cs2.exe'],
  'Overwatch 2': ['overwatch.exe'],
};
const BY_PROGRAM = new Map(Object.entries(PROGRAMS).flatMap(([name, list]) => list.map((p) => [p, name])));

// Takes what `tasklist` (CSV) or `ps` printed. Under Proton the arguments hold a Windows path.
function findAntiCheat(output, platform = process.platform) {
  for (const line of String(output).split('\n')) {
    let program;
    if (platform === 'win32') program = (/^"([^"]+)"/.exec(line) || [])[1];
    else program = (/(?:^|[\\/])([^\\/]+\.(?:exe|des))(?=\s|"|$)/i.exec(line) || [])[1];
    const name = program && BY_PROGRAM.get(program.toLowerCase());
    if (name) return name;
  }
  return null;
}

// -> name of a running anti-cheat, null for none, undefined when the list could not be read
function checkAntiCheat() {
  const [cmd, args] = process.platform === 'win32' ? ['tasklist', ['/fo', 'csv', '/nh']] : ['ps', ['-eo', 'args=']];
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 8000 }, (err, stdout) => {
      if (err) console.warn('Could not look for anti-cheat software:', err.message);
      resolve(err ? undefined : findAntiCheat(stdout));
    });
  });
}

module.exports = { findAntiCheat, checkAntiCheat };
