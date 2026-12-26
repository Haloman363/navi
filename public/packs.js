// Ready-made default PC control hints for popular games, using names keys.js recognises.
(function (root) {
  'use strict';

  var PS = {
    a: 'Cross', b: 'Circle', x: 'Square', y: 'Triangle',
    lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2',
    menu: 'Options', view: 'Share'
  };

  var PACKS = [
    {
      game: 'Elden Ring',
      pad: [
        ['B', 'Dodge roll, or hold to sprint'],
        ['A', 'Jump'],
        ['X', 'Drink healing flask or use selected item'],
        ['Y', 'Talk, pick up items, or open doors'],
        ['RB', 'Light attack'],
        ['RT', 'Heavy attack'],
        ['LB', 'Hold up shield or block'],
        ['LT', 'Use your weapon skill'],
        ['R3', 'Lock camera onto an enemy'],
        ['L3', 'Crouch down to sneak'],
        ['Y+RB', 'Hold your weapon with both hands'],
        ['D-pad down', 'Switch healing flask or quick item'],
        ['View', 'Open the world map'],
        ['Menu', 'Open menu and inventory']
      ],
      key: [
        ['Space', 'Dodge roll, or hold to sprint'],
        ['F', 'Jump'],
        ['R', 'Drink healing flask or use selected item'],
        ['E', 'Talk, pick up items, or open doors'],
        ['Left click', 'Light attack'],
        ['Shift+Left click', 'Heavy attack'],
        ['Right click', 'Hold up shield or block'],
        ['Shift+Right click', 'Use your weapon skill'],
        ['Q', 'Lock camera onto an enemy'],
        ['X', 'Crouch down to sneak'],
        ['E+Left click', 'Hold your weapon with both hands'],
        ['Down', 'Switch healing flask or quick item'],
        ['G', 'Open the world map'],
        ['Esc', 'Open menu and inventory']
      ]
    },
    {
      game: 'Hogwarts Legacy',
      pad: [
        ['RT', 'Basic attack, or hold with face buttons for spells'],
        ['Y', 'Block incoming spells (hold to counter)'],
        ['B', 'Dodge roll out of danger'],
        ['A', 'Jump'],
        ['X', 'Talk, open doors, or interact'],
        ['D-pad left', 'Scan nearby area for hidden items and clues'],
        ['LT', 'Hold to aim spells'],
        ['RB', 'Throw a nearby object at an enemy'],
        ['LB', 'Use quick potion (hold to open potion wheel)'],
        ['LB+RB', 'Unleash full-meter magic finisher'],
        ['L3', 'Sprint while moving'],
        ['R3', 'Lock camera onto an enemy'],
        ['View', 'Open the map'],
        ['Menu', 'Open the field guide and pause menu']
      ],
      key: [
        ['Left click', 'Basic spell attack'],
        ['Right click', 'Hold to aim spells'],
        ['Q', 'Block incoming spells'],
        ['Ctrl', 'Dodge roll out of danger'],
        ['Space', 'Jump'],
        ['Shift', 'Sprint while moving'],
        ['F', 'Talk, open doors, or interact'],
        ['R', 'Scan nearby area for hidden items and clues'],
        ['1', 'Cast spell in slot 1 (keys 1 to 4)'],
        ['Z', 'Throw a nearby object at an enemy'],
        ['X', 'Unleash full-meter magic finisher'],
        ['Tab', 'Hold to open the potion and plant wheel'],
        ['M', 'Open the map'],
        ['Esc', 'Open the field guide and pause menu']
      ]
    },
    {
      game: 'Hollow Knight',
      pad: [
        ['A', 'Jump (hold longer for a higher jump)'],
        ['X', 'Swing your blade (hold up or down to aim)'],
        ['B', 'Hold to heal yourself, or tap to cast a spell'],
        ['RB', 'Cast a spell right away'],
        ['RT', 'Dash forward (once unlocked)'],
        ['LT', 'Charge up a super dash (once unlocked)'],
        ['Y', 'Use special dream blade (once unlocked)'],
        ['LB', 'Peek at the quick map'],
        ['View', 'Open your inventory, map, and charms'],
        ['Menu', 'Pause the game']
      ],
      key: [
        ['Left', 'Move left (arrow keys move, not WASD)'],
        ['Right', 'Move right (arrow keys move, not WASD)'],
        ['Up', 'Look up, or aim attacks upward'],
        ['Down', 'Look down, or swing downward in mid-air'],
        ['Z', 'Jump (hold longer for a higher jump)'],
        ['X', 'Swing your blade'],
        ['A', 'Hold to heal yourself, or tap to cast a spell'],
        ['F', 'Cast a spell right away'],
        ['C', 'Dash forward (once unlocked)'],
        ['S', 'Charge up a super dash (once unlocked)'],
        ['D', 'Use special dream blade (once unlocked)'],
        ['Tab', 'Peek at the quick map'],
        ['I', 'Open your inventory, map, and charms'],
        ['Esc', 'Pause the game']
      ]
    },
    {
      game: 'It Takes Two',
      pad: [
        ['A', 'Jump (press again mid-air to double jump)'],
        ['Y', 'Interact with objects, levers, and switches'],
        ['X', 'Dash forward'],
        ['B', 'Crouch, or slam down while in mid-air'],
        ['RT', 'Use your chapter tool or fire'],
        ['LT', 'Aim or use secondary tool action'],
        ['L3', 'Hold to sprint faster'],
        ['R3', 'Turn camera toward your partner'],
        ['Menu', 'Pause the game']
      ],
      key: [
        ['Space', 'Jump (press again mid-air to double jump)'],
        ['E', 'Interact with objects, levers, and switches'],
        ['Shift', 'Dash forward'],
        ['Ctrl', 'Crouch, or slam down while in mid-air'],
        ['Left click', 'Use your chapter tool or fire'],
        ['Right click', 'Aim or use secondary tool action'],
        ['Wheel', 'Click wheel to turn camera toward your partner'],
        ['Esc', 'Pause the game']
      ]
    },
    {
      game: 'Minecraft: Java Edition',
      key: [
        ['Left click', 'Break blocks or hit creatures'],
        ['Right click', 'Place blocks, open doors, or eat food'],
        ['Space', 'Jump (double-tap to fly in Creative)'],
        ['Shift', 'Hold to sneak and avoid falling off edges'],
        ['Ctrl', 'Hold while moving to sprint faster'],
        ['E', 'Open your inventory and crafting grid'],
        ['Wheel', 'Scroll hotbar, or click wheel to copy a block'],
        ['1', 'Pick hotbar slot 1 (keys 1 to 9 pick slots)'],
        ['Q', 'Drop the item you are holding'],
        ['F', 'Swap item between your main hand and off-hand'],
        ['Shift+Left click', 'Move a whole stack quickly in chests'],
        ['T', 'Open text chat'],
        ['Esc', 'Pause menu and settings']
      ]
    },
    {
      game: 'Palworld',
      pad: [
        ['A', 'Jump or climb'],
        ['B', 'Dodge roll, or hold to crouch'],
        ['RT', 'Attack, swing tool, or fire weapon'],
        ['LT', 'Hold to aim weapon or throw'],
        ['X', 'Talk, pick up items, or reload weapon'],
        ['LB', 'Summon or call back your active creature'],
        ['RB', 'Throw a capture sphere'],
        ['Y', 'Switch equipped weapon'],
        ['L3', 'Sprint while moving'],
        ['R3', 'Open creature command wheel'],
        ['D-pad down', 'Switch capture sphere type'],
        ['View', 'Open the world map'],
        ['Menu', 'Open inventory and character menu']
      ],
      key: [
        ['Space', 'Jump or climb'],
        ['Ctrl', 'Dodge roll'],
        ['C', 'Crouch or slide'],
        ['Shift', 'Hold to sprint faster'],
        ['Left click', 'Attack, swing tool, or fire weapon'],
        ['Right click', 'Hold to aim weapon or throw'],
        ['F', 'Pick up, talk, craft, or use partner skill'],
        ['E', 'Summon or call back your active creature'],
        ['Q', 'Throw a capture sphere'],
        ['R', 'Reload weapon'],
        ['B', 'Open the building menu'],
        ['4', 'Open creature command wheel'],
        ['Tab', 'Open inventory and character menu'],
        ['M', 'Open the world map']
      ]
    },
    {
      game: 'Portal 2',
      pad: [
        ['RT', 'Shoot blue portal'],
        ['LT', 'Shoot orange portal'],
        ['A', 'Jump'],
        ['B', 'Crouch'],
        ['X', 'Pick up cubes or press buttons'],
        ['RB', 'Zoom camera in'],
        ['LB', 'Point out a spot to your co-op partner'],
        ['Y', 'Open co-op wave and gesture wheel'],
        ['View', 'Peek through your co-op partner camera'],
        ['Menu', 'Pause the game']
      ],
      key: [
        ['Left click', 'Shoot blue portal'],
        ['Right click', 'Shoot orange portal'],
        ['Space', 'Jump'],
        ['Ctrl', 'Crouch'],
        ['E', 'Pick up cubes or press buttons'],
        ['Wheel', 'Zoom camera in'],
        ['F', 'Point out a spot to your co-op partner'],
        ['Q', 'Open co-op wave and gesture wheel'],
        ['Tab', 'Peek through your co-op partner camera'],
        ['T', 'Open co-op text chat'],
        ['Esc', 'Pause the game']
      ]
    },
    {
      game: 'Skyrim',
      pad: [
        ['A', 'Talk, pick up items, or open doors'],
        ['RT', 'Attack or cast with your right hand'],
        ['LT', 'Block, or use your left hand'],
        ['Y', 'Jump'],
        ['B', 'Open inventory, magic, skills, and map'],
        ['X', 'Draw or put away your weapon'],
        ['LB', 'Hold to sprint faster'],
        ['RB', 'Use your dragon shout or special power'],
        ['L3', 'Crouch down to sneak'],
        ['R3', 'Switch between first- and third-person view'],
        ['D-pad up', 'Open your quick-favorites list'],
        ['View', 'Wait to pass time'],
        ['Menu', 'Open pause, quests, and save menu']
      ],
      key: [
        ['E', 'Talk, pick up items, or open doors'],
        ['Left click', 'Attack or cast with your right hand'],
        ['Right click', 'Block, or use your left hand'],
        ['Space', 'Jump'],
        ['Tab', 'Open inventory, magic, skills, and map'],
        ['R', 'Draw or put away your weapon'],
        ['Alt', 'Hold to sprint faster'],
        ['Z', 'Use your dragon shout or special power'],
        ['Ctrl', 'Crouch down to sneak'],
        ['F', 'Switch between first- and third-person view'],
        ['Q', 'Open your quick-favorites list'],
        ['J', 'Open your quest journal'],
        ['T', 'Wait to pass time'],
        ['Esc', 'Open pause and save menu']
      ]
    },
    {
      game: 'Stardew Valley',
      pad: [
        ['X', 'Use your selected tool (hoe, axe, watering can)'],
        ['A', 'Talk, harvest crops, open doors, or eat'],
        ['Y', 'Open the crafting menu'],
        ['B', 'Open inventory and game menu (also closes menus)'],
        ['LT', 'Switch to previous item on your toolbar'],
        ['RT', 'Switch to next item on your toolbar'],
        ['LB', 'Switch to previous backpack row (once upgraded)'],
        ['RB', 'Switch to next backpack row (once upgraded)'],
        ['View', 'Open your quest journal'],
        ['Menu', 'Open inventory and settings menu'],
        ['R3', 'Open chat in multiplayer (hold for emotes)']
      ],
      key: [
        ['Left click', 'Use your selected tool or place an item'],
        ['Right click', 'Talk, harvest crops, open doors, or eat'],
        ['E', 'Open inventory, crafting, and game menu'],
        ['Shift', 'Hold to walk or run (changes with auto-run)'],
        ['Wheel', 'Scroll to switch items on your toolbar'],
        ['Tab', 'Switch backpack rows (once upgraded)'],
        ['F', 'Open your quest journal'],
        ['M', 'Open the valley map'],
        ['Y', 'Open the emote wheel'],
        ['T', 'Open multiplayer text chat'],
        ['Esc', 'Open inventory and game menu']
      ]
    },
    {
      game: 'The Witcher 3',
      pad: [
        ['X', 'Fast sword attack'],
        ['Y', 'Strong sword attack'],
        ['B', 'Dodge step in a fight, or jump'],
        ['LT', 'Hold to block, parry, or look closely for clues'],
        ['RT', 'Cast your selected magic sign'],
        ['LB', 'Hold to pick a magic sign or quick item'],
        ['RB', 'Use your equipped item (crossbow or bomb)'],
        ['A', 'Talk, loot, hold to sprint, or roll in a fight'],
        ['R3', 'Lock camera onto an enemy'],
        ['L3', 'Press twice to call your horse'],
        ['D-pad left', 'Draw or put away your steel sword'],
        ['D-pad right', 'Draw or put away your silver sword'],
        ['D-pad up', 'Use top quick consumable slot'],
        ['View', 'Open the world map and menus']
      ],
      key: [
        ['Left click', 'Fast sword attack'],
        ['Shift+Left click', 'Strong sword attack'],
        ['Right click', 'Hold to block, parry, or look closely for clues'],
        ['Alt', 'Quick dodge step'],
        ['Space', 'Jump, climb, or roll in combat'],
        ['Shift', 'Hold while moving to sprint'],
        ['E', 'Talk, pick up loot, or open doors'],
        ['Q', 'Cast your selected magic sign'],
        ['Tab', 'Hold to pick a magic sign or quick item'],
        ['Wheel', 'Click wheel to use crossbow or bomb'],
        ['1', 'Draw steel sword (for humans and beasts)'],
        ['2', 'Draw silver sword (for monsters)'],
        ['X', 'Call your horse'],
        ['M', 'Open the world map']
      ]
    },
    {
      game: 'Valheim',
      // No controller rows: Valheim has several controller layouts.
      key: [
        ['Left click', 'Attack, swing tool, or place building piece'],
        ['Right click', 'Block, parry, or open hammer build menu'],
        ['E', 'Talk, pick up items, or open doors'],
        ['Space', 'Jump'],
        ['Shift', 'Hold while moving to sprint'],
        ['Ctrl', 'Crouch down to sneak'],
        ['Right click+Space', 'Dodge roll while moving'],
        ['Wheel', 'Click wheel for heavy attack (or remove piece)'],
        ['Tab', 'Open your inventory and crafting menu'],
        ['M', 'Open the world map'],
        ['R', 'Put away or draw your weapon'],
        ['F', 'Activate your boss power'],
        ['Q', 'Toggle auto-run'],
        ['1', 'Use hotbar slot 1 (keys 1 to 8)']
      ]
    }
  ];

  function toPs(key) {
    return key.split('+').map(function (part) {
      var trimmed = part.trim();
      var lower = trimmed.toLowerCase();
      return Object.prototype.hasOwnProperty.call(PS, lower) ? PS[lower] : trimmed;
    }).join('+');
  }

  function rows(pack, device) {
    if (!pack) return [];
    var isKey = device === 'key';
    var list = isKey ? (pack.key || pack.pad) : (pack.pad || pack.key);
    if (!list) return [];
    var translatePs = device === 'ps' && !!pack.pad;
    return list.map(function (pair) {
      return {
        key: translatePs ? toPs(pair[0]) : pair[0],
        text: pair[1]
      };
    });
  }

  var Packs = { PACKS: PACKS, rows: rows };
  root.Packs = Packs;
  if (typeof module !== 'undefined' && module.exports) module.exports = Packs;
})(globalThis);
