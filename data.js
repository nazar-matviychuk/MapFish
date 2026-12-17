'use strict';

// Скорочення ID наживок, що використовуються в базі риб
const W = 'worm', C = 'corn', D = 'dough', S = 'silicone', O = 'wobbler';

// F(назва, minКг, maxКг, ціна/кг, зона глибини, наживки, сила опору, шанс появи)
const F = (name, min, max, price, depth, baits, fight, chance = 1) => ({
  name, minWeight: min, maxWeight: max, pricePerKg: price,
  depthZone: depth, baits, fightPower: fight, chance
});

const GAME_DATA = {
  // ---------- загальні налаштування ----------
  config: {
    frictionDefault: 50,          // стартове значення фрикціону, %
    lureSaveChance: 0.25,         // шанс «Врятувати приманку» при обриві / поломці
    emergencyPower: 1.5,          // потужність безкоштовного аварійного компонента, кг
    freeBaitId: 'bread'           // безкоштовна нескінченна наживка
  },

  // ---------- наживки та приманки ----------
  // kind: 'free'    — безкоштовна, нескінченна (∞)
  //       'natural' — купується пачками (pack шт.), витрачається 1 шт. на кожне клювання
  //       'lure'    — штучна приманка, купується поштучно, не витрачається при улові,
  //                   втрачається при обриві ліски / поломці снасті (з шансом 25% врятувати)
  baits: [
    { id: 'bread',    kind: 'free',    name: 'Хліб',       icon: '🥖', price: 0,  pack: 0,
      desc: 'Безкоштовна наживка без обмежень. Дрібна та мирна риба.' },
    { id: 'worm',     kind: 'natural', name: 'Черв\u02BCяк', icon: '🪱', price: 40, pack: 15,
      desc: 'Універсальна наживка: окунь, лин, сом, камбала.' },
    { id: 'corn',     kind: 'natural', name: 'Кукурудза',  icon: '🌽', price: 30, pack: 15,
      desc: 'Улюблена їжа коропа, амура та тилапії.' },
    { id: 'dough',    kind: 'natural', name: 'Тісто',      icon: '🍞', price: 25, pack: 15,
      desc: 'Для карася, плітки, ляща, товстолоба та кефалі.' },
    { id: 'maggot',   kind: 'natural', name: 'Опариш',     icon: '🪰', price: 35, pack: 15,
      desc: 'Для дрібної та середньої риби: плітка, лящ, головень.' },
    { id: 'silicone', kind: 'lure',    name: 'Силікон',    icon: '🐛', price: 35, pack: 1,
      desc: 'М\u02BCяка приманка для хижаків: судак, щука, окунь.' },
    { id: 'wobbler',  kind: 'lure',    name: 'Воблер',     icon: '🐟', price: 90, pack: 1,
      desc: 'Імітує малька. Щука, жерех, барракуда, тунець.' },
    { id: 'spinner',  kind: 'lure',    name: 'Блешня',     icon: '🥄', price: 60, pack: 1,
      desc: 'Блискуча обертова приманка для активних хижаків.' }
  ],

  // ---------- снасті: 3 компоненти ----------
  // power — потужність у кг; maxCast — дальність закиду (лише вудилище);
  // starter: true — є з початку гри, у магазині не продається.
  rods: [
    { id: 'rod_basic',  kind: 'rod', name: 'Базове вудилище',        icon: '🎣', power: 2,  maxCast: 25,  price: 0,    starter: true },
    { id: 'rod_tele',   kind: 'rod', name: 'Телескопічне вудилище',  icon: '🎣', power: 4,  maxCast: 45,  price: 150 },
    { id: 'rod_match',  kind: 'rod', name: 'Матчеве / джигове',      icon: '🎣', power: 6,  maxCast: 70,  price: 500 },
    { id: 'rod_feeder', kind: 'rod', name: 'Карповий фідер',         icon: '🎣', power: 10, maxCast: 100, price: 1500 },
    { id: 'rod_surf',   kind: 'rod', name: 'Серфове далекобійне',    icon: '🎣', power: 16, maxCast: 150, price: 4000 },
    { id: 'rod_sea',    kind: 'rod', name: 'Морське силове',         icon: '🎣', power: 30, maxCast: 150, price: 9000 }
  ],
  reels: [
    { id: 'reel_basic', kind: 'reel', name: 'Базова котушка',        icon: '⚙️', power: 2,  price: 0,    starter: true },
    { id: 'reel_s',     kind: 'reel', name: 'Котушка 1000',          icon: '⚙️', power: 4,  price: 80 },
    { id: 'reel_m',     kind: 'reel', name: 'Котушка 2500',          icon: '⚙️', power: 7,  price: 250 },
    { id: 'reel_l',     kind: 'reel', name: 'Котушка 4000',          icon: '⚙️', power: 12, price: 800 },
    { id: 'reel_xl',    kind: 'reel', name: 'Котушка 6000',          icon: '⚙️', power: 20, price: 2200 },
    { id: 'reel_sea',   kind: 'reel', name: 'Морська мультиплікаторна', icon: '⚙️', power: 35, price: 6000 }
  ],
  lines: [
    { id: 'line_basic', kind: 'line', name: 'Базова ліска',          icon: '🧵', power: 2,  price: 0,    starter: true },
    { id: 'line_4',     kind: 'line', name: 'Ліска 0,25 мм',         icon: '🧵', power: 4,  price: 60 },
    { id: 'line_7',     kind: 'line', name: 'Ліска 0,30 мм',         icon: '🧵', power: 7,  price: 180 },
    { id: 'line_12',    kind: 'line', name: 'Плетінка 12 кг',        icon: '🧵', power: 12, price: 550 },
    { id: 'line_20',    kind: 'line', name: 'Плетінка 20 кг',        icon: '🧵', power: 20, price: 1500 },
    { id: 'line_35',    kind: 'line', name: 'Плетінка 35 кг',        icon: '🧵', power: 35, price: 4000 }
  ],

  // Стартовий комплект (id з масивів вище)
  starter: { rod: 'rod_basic', reel: 'reel_basic', line: 'line_basic' },

  // Безкоштовні аварійні компоненти: видаються, якщо в гравця не лишилось жодного
  // компонента певного типу і немає грошей на новий. Потужність 1,5 кг.
  emergency: {
    rod:  { id: 'rod_free',  kind: 'rod',  name: 'Саморобне вудилище', icon: '🪵', power: 1.5, maxCast: 20, price: 0, free: true },
    reel: { id: 'reel_free', kind: 'reel', name: 'Стара котушка',      icon: '⚙️', power: 1.5, price: 0, free: true },
    line: { id: 'line_free', kind: 'line', name: 'Тонка ліска',        icon: '🧵', power: 1.5, price: 0, free: true }
  },

  // Мінімальна ціна найдешевшого компонента кожного типу (для перевірки «немає грошей»)
  // обчислюється в game.js із price відповідних масивів.

  // fish[тип води][кліматична зона] = масив риб
  fish: {
    river: {
      temperate: [
        F('Йорж', 0.05, 0.3, 25, 'shallow', [W], 0.5),
        F('Плітка', 0.1, 0.6, 35, 'shallow', [W, D, C], 0.6),
        F('Окунь річковий', 0.1, 1.2, 70, 'shallow', [W, S, O], 0.8),
        F('Головень', 0.3, 2.5, 60, 'medium', [W, C, D], 0.9),
        F('Лящ', 0.4, 4, 80, 'medium', [W, C, D], 1.0),
        F('Короп', 1, 15, 95, 'medium', [C, D], 1.4),
        F('Жерех', 1, 6, 130, 'medium', [O, S], 1.5, 0.6),
        F('Щука', 1, 12, 140, 'deep', [O, S], 1.5, 0.8),
        F('Судак', 1, 10, 170, 'deep', [S, O], 1.4, 0.7),
        F('Сом', 5, 40, 110, 'deep', [W, S], 2.0, 0.4)
      ],
      northern: [
        F('Харіус', 0.2, 1.5, 120, 'shallow', [W, O], 0.8),
        F('Окунь', 0.1, 1.2, 70, 'shallow', [W, S], 0.8),
        F('Форель струмкова', 0.3, 3, 160, 'medium', [W, S, O], 1.1),
        F('Сиг', 0.5, 3, 150, 'medium', [W, D], 0.9),
        F('Щука', 1, 12, 140, 'deep', [O, S], 1.5, 0.8),
        F('Сьомга', 2, 15, 240, 'deep', [O, S], 1.7, 0.5),
        F('Таймень', 5, 40, 260, 'deep', [O, S], 2.1, 0.3)
      ],
      tropical: [
        F('Тилапія', 0.2, 3, 60, 'shallow', [C, D, W], 0.7),
        F('Піранья', 0.2, 1.5, 80, 'shallow', [W, S], 1.0),
        F('Тукунаре', 0.5, 6, 150, 'medium', [O, S], 1.4),
        F('Дорадо річкове', 1, 12, 180, 'medium', [O, S], 1.6, 0.6),
        F('Сом тропічний', 3, 60, 120, 'deep', [W, S], 2.0, 0.5),
        F('Пірарушу', 10, 150, 220, 'deep', [W, O], 2.3, 0.2)
      ]
    },
    lake: {
      temperate: [
        F('Краснопірка', 0.1, 0.5, 30, 'shallow', [D, C, W], 0.5),
        F('Карась сріблястий', 0.1, 1.5, 45, 'shallow', [W, D, C], 0.7),
        F('Плітка', 0.1, 0.6, 35, 'shallow', [W, D], 0.6),
        F('Окунь', 0.1, 1.2, 70, 'shallow', [W, S, O], 0.8),
        F('Лин', 0.3, 3, 90, 'medium', [W, C], 1.0),
        F('Лящ', 0.4, 4, 80, 'medium', [W, C, D], 1.0),
        F('Короп', 1, 15, 95, 'deep', [C, D], 1.4),
        F('Амур білий', 2, 20, 100, 'deep', [C], 1.6, 0.6),
        F('Товстолоб', 2, 25, 60, 'deep', [D], 1.3, 0.6),
        F('Щука', 1, 12, 140, 'deep', [O, S], 1.5, 0.8),
        F('Сом', 5, 40, 110, 'deep', [W, S], 2.0, 0.3)
      ],
      northern: [
        F('Ряпушка', 0.1, 0.4, 50, 'shallow', [D, W], 0.5),
        F('Окунь', 0.1, 1.2, 70, 'shallow', [W, S], 0.8),
        F('Плітка', 0.1, 0.6, 35, 'shallow', [W, D], 0.6),
        F('Сиг', 0.5, 3, 150, 'medium', [W, D], 0.9),
        F('Щука', 1, 12, 140, 'medium', [O, S], 1.5),
        F('Налим', 0.5, 6, 100, 'deep', [W], 1.2),
        F('Голець', 0.5, 5, 170, 'deep', [W, O], 1.3, 0.6)
      ],
      tropical: [
        F('Тилапія', 0.2, 3, 60, 'shallow', [C, D, W], 0.7),
        F('Піранья', 0.2, 1.5, 80, 'shallow', [W, S], 1.0),
        F('Тукунаре', 0.5, 6, 150, 'medium', [O, S], 1.4),
        F('Африканський сом', 2, 25, 100, 'deep', [W, S], 1.8),
        F('Нільський окунь', 5, 100, 140, 'deep', [S, O], 2.2, 0.3)
      ]
    },
    sea: {
      temperate: [
        F('Бичок', 0.05, 0.4, 30, 'shallow', [W], 0.5),
        F('Кефаль', 0.3, 3, 75, 'shallow', [D, W], 1.0),
        F('Ставрида', 0.1, 0.6, 55, 'medium', [S, W], 0.8),
        F('Скумбрія', 0.3, 1.5, 70, 'medium', [S, O], 1.1),
        F('Камбала', 0.3, 3, 120, 'medium', [W], 1.0),
        F('Лобань', 1, 6, 110, 'medium', [W, D], 1.3),
        F('Дорада', 0.5, 4, 210, 'deep', [W, S], 1.3, 0.6),
        F('Лаврак', 1, 10, 190, 'deep', [O, S], 1.6, 0.6)
      ],
      northern: [
        F('Оселедець', 0.1, 0.5, 40, 'shallow', [S, W], 0.5),
        F('Скумбрія', 0.3, 1.5, 70, 'medium', [S, O], 1.1),
        F('Пікша', 0.5, 5, 110, 'medium', [W, S], 1.1),
        F('Окунь морський', 0.5, 5, 150, 'medium', [W, S], 1.2),
        F('Тріска', 1, 25, 120, 'deep', [W, S], 1.5),
        F('Палтус', 5, 60, 280, 'deep', [W, S], 2.2, 0.3)
      ],
      tropical: [
        F('Сардина', 0.05, 0.2, 25, 'shallow', [D, W], 0.4),
        F('Каранкс', 0.5, 8, 130, 'medium', [S, O], 1.5),
        F('Дорадо (махі-махі)', 3, 20, 210, 'medium', [O, S], 1.7, 0.7),
        F('Барракуда', 2, 25, 200, 'deep', [O], 1.8, 0.6),
        F('Групер', 3, 40, 240, 'deep', [W, S], 1.9, 0.5),
        F('Тунець жовтоперий', 10, 100, 300, 'deep', [O, S], 2.3, 0.3)
      ]
    }
  }
};

// ---------- післяобробка бази риб ----------
// 1) Нові наживки/приманки додаються до видів, яким вони підходять за логікою:
//    Хліб — як Тісто; Опариш — дрібна/середня риба, що бере Черв'яка чи Тісто; Блешня — як Воблер.
// 2) Прапорець predator: хижаки мають більшу силу в бою за мирну рибу тієї ж ваги.
(() => {
  const PREDATORS = new Set([
    'Щука', 'Судак', 'Сом', 'Жерех', 'Сом тропічний', 'Африканський сом', 'Піранья', 'Тукунаре',
    'Нільський окунь', 'Таймень', 'Сьомга', 'Форель струмкова', 'Барракуда', 'Тунець жовтоперий',
    'Групер', 'Лаврак', 'Дорадо річкове', 'Дорадо (махі-махі)', 'Каранкс', 'Палтус', 'Тріска',
    'Налим', 'Пірарушу', 'Голець'
  ]);
  Object.values(GAME_DATA.fish).forEach((byClimate) =>
    Object.values(byClimate).forEach((list) => list.forEach((f) => {
      if (f.baits.includes(D)) f.baits.push('bread');
      if ((f.baits.includes(W) || f.baits.includes(D)) && f.maxWeight <= 6) f.baits.push('maggot');
      if (f.baits.includes(O)) f.baits.push('spinner');
      f.predator = PREDATORS.has(f.name);
    })));

  // Сила риби (кг) при повній енергії: залежить від ваги та виду.
  // Хижаки ×1,5; множник (0,6 + 0,4 × fightPower) враховує «характер» виду.
  GAME_DATA.fishStrength = (fish, weight) =>
    Math.max(0.1, Math.round(weight * (fish.predator ? 1.5 : 1) * (0.6 + 0.4 * fish.fightPower) * 100) / 100);

  // Допоміжний пошук предмета за id серед усіх компонентів та аварійних
  GAME_DATA.findGear = (id) =>
    [...GAME_DATA.rods, ...GAME_DATA.reels, ...GAME_DATA.lines, ...Object.values(GAME_DATA.emergency)]
      .find((g) => g.id === id) || null;
})();
