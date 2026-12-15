(() => {
  'use strict';

  const { fish: FISH, baits: BAITS } = GAME_DATA;
  const MAX_CAST = 50;
  const SAVE_KEY = 'fishing-sat-game-v1';
  const TYPE_NAMES = { river: 'Річка', lake: 'Озеро', sea: 'Море' };
  const ZONE_NAMES = { shallow: 'мілина', medium: 'середня глибина', deep: 'глибина' };
  const BITE_TIME = { shallow: [3, 6], medium: [6, 12], deep: [10, 18] };

  const $ = (id) => document.getElementById(id);
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtKg = (n) => n.toFixed(2).replace('.', ',') + ' кг';

  // ---------- стан ----------
  const state = {
    mode: 'place',      // place | cast | wait | fight
    busy: false,        // триває перевірка води
    angler: null,       // L.LatLng рибалки
    bait: 'worm',
    money: 0,
    keepnet: [],
    biteTimer: null,
    hooked: null,
    fight: null
  };
  const layers = { angler: null, float: null, line: null };
  const waterCache = new Map();

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY));
      if (!s) return;
      state.money = Number(s.money) || 0;
      state.keepnet = Array.isArray(s.keepnet) ? s.keepnet : [];
      if (BAITS.some((b) => b.id === s.bait)) state.bait = s.bait;
    } catch (e) { /* пошкоджене збереження — ігноруємо */ }
  }
  function save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        money: state.money, keepnet: state.keepnet, bait: state.bait
      }));
    } catch (e) { /* localStorage недоступний */ }
  }

  // ---------- карта (чистий супутник Esri без сторонніх шарів із ключами) ----------
  const map = L.map('map', { zoomControl: true, maxZoom: 19 }).setView([50.30, 26.87], 16);
  L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxNativeZoom: 17, maxZoom: 19, attribution: 'Tiles © Esri' }
  ).addTo(map);

  const anglerIcon = L.divIcon({
    className: '', html: '<div class="angler">🎣</div>', iconSize: [40, 40], iconAnchor: [20, 20]
  });
  const floatIcon = L.divIcon({
    className: '', html: '<div class="float"><i></i></div>', iconSize: [30, 30], iconAnchor: [15, 15]
  });

  // ---------- UI-допоміжні ----------
  let toastTimer = null;
  function toast(msg, kind = '', ms = 2800) {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'show ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = ''; }, ms);
  }
  function setStatus(text) { $('status').textContent = text; }
  function updateMoney() { $('money-value').textContent = state.money.toLocaleString('uk-UA'); }
  function updateCount() { $('keepnet-count').textContent = state.keepnet.length; }
  function vibrate(p) { if (navigator.vibrate) { try { navigator.vibrate(p); } catch (e) { /* ignore */ } } }

  function statusForMode() {
    if (state.mode === 'place') setStatus('Торкнись берега, щоб поставити рибалку');
    else if (state.mode === 'cast') setStatus('Торкнись води (до 50 м від рибалки), щоб закинути');
    else if (state.mode === 'wait') setStatus('Чекаємо на клювання…');
  }

  function renderBaits() {
    const box = $('baits');
    box.innerHTML = BAITS.map((b) =>
      `<button type="button" class="bait" role="radio" data-id="${b.id}" title="${esc(b.desc)}" ` +
      `aria-checked="${b.id === state.bait}"><span class="ico">${b.icon}</span>${esc(b.name)}</button>`
    ).join('');
  }
  $('baits').addEventListener('click', (e) => {
    const btn = e.target.closest('.bait');
    if (!btn) return;
    state.bait = btn.dataset.id;
    document.querySelectorAll('.bait').forEach((b) => b.setAttribute('aria-checked', b === btn));
    const bait = BAITS.find((b) => b.id === state.bait);
    toast(`${bait.icon} ${bait.name}: ${bait.desc}`, '', 3200);
    save();
  });

  // ---------- маркери ----------
  function clearCast() {
    clearTimeout(state.biteTimer);
    state.biteTimer = null;
    state.hooked = null;
    if (layers.float) { map.removeLayer(layers.float); layers.float = null; }
    if (layers.line) { map.removeLayer(layers.line); layers.line = null; }
  }

  function placeAngler(latlng) {
    clearCast();
    if (layers.angler) map.removeLayer(layers.angler);
    state.angler = latlng;
    layers.angler = L.marker(latlng, { icon: anglerIcon, interactive: false, keyboard: false }).addTo(map);
    state.mode = 'cast';
    statusForMode();
  }

  // ---------- детектор водойми (Nominatim Reverse + Overpass запасний) ----------
  function classifyText(str, category = '', type = '') {
    const s = (str + ' ' + category + ' ' + type).toLowerCase();
    if (/sea|ocean|bay|strait|море|океан|затока|лиман/.test(s)) return 'sea';
    if (/river|stream|canal|waterway|річка|ріка|струмок|канал|рукав/.test(s)) return 'river';
    return 'lake';
  }

  function isWaterNominatim(d) {
    if (!d) return false;
    const cat = (d.category || d.class || '').toLowerCase();
    const type = (d.type || '').toLowerCase();
    const addresstype = (d.addresstype || '').toLowerCase();
    const name = (d.name || d.display_name || '').toLowerCase();
    if (cat === 'waterway' || cat === 'natural' && ['water', 'bay', 'strait', 'coastline', 'wetland'].includes(type)) return true;
    if (['water', 'river', 'stream', 'canal', 'lake', 'pond', 'reservoir', 'sea', 'ocean', 'bay'].includes(type)) return true;
    if (['water', 'waterway', 'sea', 'ocean'].includes(addresstype)) return true;
    if (/^(річка|озеро|ставок|водосховище|море|затока|лиман|канал)/.test(name)) return true;
    return false;
  }

  async function tryNominatim(lat, lng) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=17&accept-language=uk`;
      const res = await fetch(url, { signal: ctl.signal });
      clearTimeout(timer);
      if (!res.ok) return { ok: false };
      const d = await res.json();
      if (d.error) return { ok: true, water: { name: 'Відкрите море / океан', type: 'sea' } };
      if (isWaterNominatim(d)) {
        const rawName = d.name || (d.address && (d.address.water || d.address.river || d.address.lake || d.address.sea)) || 'Безіменна водойма';
        return { ok: true, water: { name: rawName, type: classifyText(rawName, d.category, d.type) } };
      }
      return { ok: true, water: null, raw: d };
    } catch (e) {
      clearTimeout(timer);
      return { ok: false };
    }
  }

  async function tryOverpassFast(lat, lng) {
    const q = `[out:json][timeout:4];(way(around:45,${lat},${lng})["natural"="water"];relation(around:45,${lat},${lng})["natural"="water"];way(around:45,${lat},${lng})["waterway"~"^(river|stream|canal)$"];);out tags 3;`;
    const urls = [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter'
    ];
    for (const url of urls) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 4500);
      try {
        const res = await fetch(url + '?data=' + encodeURIComponent(q), { signal: ctl.signal });
        clearTimeout(timer);
        if (!res.ok) continue;
        const json = await res.json();
        const els = (json.elements || []).filter((e) => e.tags);
        if (els.length) {
          const best = els.find((e) => e.tags.name) || els[0];
          const t = best.tags;
          const type = t.waterway || ['river', 'canal', 'stream'].includes(t.water) ? 'river' : 'lake';
          return { ok: true, water: { name: t.name || 'Безіменна водойма', type } };
        }
        return { ok: true, water: null };
      } catch (e) {
        clearTimeout(timer);
      }
    }
    return { ok: false };
  }

  async function detectWater(latlng) {
    const key = latlng.lat.toFixed(4) + ',' + latlng.lng.toFixed(4);
    if (waterCache.has(key)) return waterCache.get(key);
    const { lat, lng } = latlng;

    const nom = await tryNominatim(lat, lng);
    if (nom.ok && nom.water) {
      waterCache.set(key, nom.water);
      return nom.water;
    }

    const ovp = await tryOverpassFast(lat, lng);
    if (ovp.ok) {
      waterCache.set(key, ovp.water);
      return ovp.water;
    }

    if (nom.ok && !nom.water) {
      waterCache.set(key, null);
      return null;
    }

    toast('Сервери карт не відповідають — автономний режим', '', 3000);
    return { name: 'Невідома водойма', type: 'lake' };
  }

  // ---------- вибір риби ----------
  const AFFINITY = {
    shallow: { shallow: 6, medium: 1.5, deep: 0.3 },
    medium:  { shallow: 1.5, medium: 6, deep: 1.5 },
    deep:    { shallow: 0.3, medium: 1.5, deep: 6 }
  };
  function climate(lat) {
    const a = Math.abs(lat);
    if (a >= 58) return 'northern';
    if (a <= 23.5) return 'tropical';
    return 'temperate';
  }
  function pickFish(type, lat, zone, bait) {
    const byType = FISH[type] || FISH.lake;
    const list = byType[climate(lat)] || byType.temperate;
    const w = list.map((f) =>
      AFFINITY[zone][f.depthZone] * (f.baits.includes(bait) ? 1 : 0.2) * (f.chance ?? 1));
    let r = Math.random() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i]; }
    return list[list.length - 1];
  }
  function rollWeight(f) {
    let w = f.minWeight + (f.maxWeight - f.minWeight) * Math.pow(Math.random(), 2.2);
    const trophy = Math.random() < 0.06;
    if (trophy) w *= 1.3;
    return { weight: Math.max(0.01, Math.round(w * 100) / 100), trophy };
  }

  // ---------- закид ----------
  async function cast(latlng) {
    if (state.busy) return;
    const dist = state.angler.distanceTo(latlng);
    if (dist < 2) { toast('Закидай трохи далі від себе', 'bad'); return; }
    if (dist > MAX_CAST) {
      toast(`Занадто далеко: ${Math.round(dist)} м. Максимум ${MAX_CAST} м`, 'bad');
      return;
    }
    clearCast();
    state.busy = true;
    setStatus('Перевіряю, що там: вода чи суша…');
    let water;
    try {
      water = await detectWater(latlng);
    } catch (e) {
      state.busy = false;
      toast('Помилка перевірки води', 'bad', 3000);
      statusForMode();
      return;
    }
    state.busy = false;
    if (state.mode === 'place') return;
    if (!water) {
      toast('Тут суша, закидай у воду!', 'bad');
      statusForMode();
      return;
    }

    $('water-name').textContent = water.name;
    const zone = dist < 12 ? 'shallow' : dist < 30 ? 'medium' : 'deep';
    $('water-type').textContent = `${TYPE_NAMES[water.type]} · ${Math.round(dist)} м · ${ZONE_NAMES[zone]}`;

    layers.float = L.marker(latlng, { icon: floatIcon, interactive: false, keyboard: false }).addTo(map);
    layers.line = L.polyline([state.angler, latlng], {
      color: '#fff', weight: 1.5, opacity: 0.7, dashArray: '4 4', interactive: false
    }).addTo(map);

    state.mode = 'wait';
    statusForMode();
    const [a, b] = BITE_TIME[zone];
    state.biteTimer = setTimeout(
      () => onBite({ water, zone, lat: latlng.lat }), rand(a, b) * 1000);
  }

  // ---------- клювання ----------
  function onBite(ctx) {
    const fish = pickFish(ctx.water.type, ctx.lat, ctx.zone, state.bait);
    const roll = rollWeight(fish);
    state.hooked = { fish, ...roll, water: ctx.water };
    const el = layers.float && layers.float.getElement();
    if (el && el.firstChild) el.firstChild.classList.add('bite');
    vibrate([200, 100, 200]);
    toast('Клює! Тягни!', 'good', 1800);
    startFight();
  }

  // ---------- мінігра виважування ----------
  function startFight() {
    const h = state.hooked;
    const p = clamp((h.weight - h.fish.minWeight) / Math.max(0.01, h.fish.maxWeight - h.fish.minWeight), 0, 1.3);
    const power = clamp(h.fish.fightPower * (0.8 + 0.4 * p), 0.5, 2.4);
    state.mode = 'fight';
    state.fight = {
      tension: 35, progress: 20, holding: false, power,
      surgeUntil: 0, nextSurge: performance.now() + rand(800, 2000),
      last: performance.now(), raf: 0, vibeAt: 0
    };
    $('fight').hidden = false;
    $('fight-title').textContent = 'Клює! Щось є на гачку';
    renderFight();
    state.fight.raf = requestAnimationFrame(fightLoop);
  }

  function fightLoop(now) {
    const f = state.fight;
    if (!f) return;
    const dt = Math.min(0.05, (now - f.last) / 1000);
    f.last = now;

    if (now >= f.nextSurge) {
      f.surgeUntil = now + rand(350, 700);
      f.nextSurge = now + rand(1000, 2400);
    }
    const surge = now < f.surgeUntil;
    const pw = f.power;

    if (f.holding) {
      f.tension += (20 + 12 * pw) * dt * (surge ? 1.4 : 1);
      f.progress += (20 / (0.5 + 0.5 * pw)) * dt;
    } else {
      f.tension -= 32 * dt;
      f.progress -= (3 + 2.5 * pw) * dt * (surge ? 1.5 : 1);
    }
    f.tension = clamp(f.tension, 0, 100);
    f.progress = clamp(f.progress, 0, 100);

    renderFight(surge);
    if (f.tension >= 85 && now - f.vibeAt > 450) { f.vibeAt = now; vibrate(40); }

    if (f.tension >= 100) return endFight('snap');
    if (f.tension <= 0) return endFight('escape');
    if (f.progress >= 100) return endFight('win');
    f.raf = requestAnimationFrame(fightLoop);
  }

  function renderFight(surge = false) {
    const f = state.fight;
    $('tension-fill').style.width = f.tension + '%';
    $('progress-fill').style.width = f.progress + '%';
    $('tension-text').textContent = Math.round(f.tension) + '%';
    $('progress-text').textContent = Math.round(f.progress) + '%';
    document.querySelector('.bar.tension').classList.toggle('critical', f.tension >= 80);
    document.querySelector('.fight-card').classList.toggle('surge', surge);
    $('fight-title').textContent = surge ? 'Риба смикає!' : f.tension >= 80 ? 'Ослаб волосінь!' : 'Виважуй рибу';
  }

  function setHolding(v) {
    if (!state.fight) return;
    state.fight.holding = v;
    $('btn-pull').classList.toggle('held', v);
  }

  function endFight(result) {
    const f = state.fight;
    cancelAnimationFrame(f.raf);
    state.fight = null;
    $('fight').hidden = true;
    $('btn-pull').classList.remove('held');
    const h = state.hooked;
    clearCast();
    state.mode = 'cast';

    if (result === 'win') {
      const price = Math.max(1, Math.round(h.weight * h.fish.pricePerKg));
      state.keepnet.push({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name: h.fish.name, weight: h.weight, trophy: h.trophy,
        water: h.water.name, price
      });
      save(); updateCount();
      vibrate(120);
      toast(`${h.trophy ? '🏆 Трофей! ' : '🎣 '}${h.fish.name}, ${fmtKg(h.weight)} · ${price} 💰`, 'good', 4200);
    } else if (result === 'snap') {
      vibrate([300, 80, 300]);
      toast('Обрив! Волосінь не витримала', 'bad', 3500);
    } else {
      toast('Риба зійшла: натяг упав до нуля', 'bad', 3500);
    }
    statusForMode();
  }

  const pull = $('btn-pull');
  pull.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { pull.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    setHolding(true);
  });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) =>
    pull.addEventListener(ev, () => setHolding(false)));
  pull.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && state.fight) { e.preventDefault(); setHolding(true); }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') setHolding(false);
  });

  // ---------- садок ----------
  function renderKeepnet() {
    const list = $('keepnet-list');
    const totalW = state.keepnet.reduce((s, f) => s + f.weight, 0);
    const totalP = state.keepnet.reduce((s, f) => s + f.price, 0);
    $('keepnet-summary').innerHTML =
      `<span>Загальна вага: <b>${fmtKg(totalW)}</b></span><span>Вартість: <b>${totalP} 💰</b></span>`;
    $('btn-sell-all').disabled = !state.keepnet.length;
    if (!state.keepnet.length) {
      list.innerHTML = '<li class="empty">Садок порожній. Закинь вудку!</li>';
      return;
    }
    list.innerHTML = state.keepnet.map((f) =>
      `<li><div class="fish-main">
        <div class="fish-name">${f.trophy ? '<span class="trophy">🏆</span> ' : ''}${esc(f.name)}</div>
        <div class="fish-meta">${fmtKg(f.weight)} · ${esc(f.water)} · ${f.price} 💰</div>
      </div><button type="button" class="btn" data-sell="${esc(f.id)}">Продати</button></li>`
    ).join('');
  }
  function openKeepnet() { renderKeepnet(); $('modal-keepnet').hidden = false; }
  function closeKeepnet() { $('modal-keepnet').hidden = true; }

  $('btn-keepnet').addEventListener('click', openKeepnet);
  $('btn-close-keepnet').addEventListener('click', closeKeepnet);
  $('modal-keepnet').addEventListener('click', (e) => { if (e.target.id === 'modal-keepnet') closeKeepnet(); });
  $('keepnet-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sell]');
    if (!btn) return;
    const i = state.keepnet.findIndex((f) => f.id === btn.dataset.sell);
    if (i < 0) return;
    state.money += state.keepnet[i].price;
    state.keepnet.splice(i, 1);
    save(); updateMoney(); updateCount(); renderKeepnet();
  });
  $('btn-sell-all').addEventListener('click', () => {
    const total = state.keepnet.reduce((s, f) => s + f.price, 0);
    if (!total) return;
    state.money += total;
    state.keepnet = [];
    save(); updateMoney(); updateCount(); renderKeepnet();
    toast(`Продано весь улов: +${total} 💰`, 'good');
  });

  // ---------- керування ----------
  $('btn-relocate').addEventListener('click', () => {
    if (state.fight) return;
    clearCast();
    if (layers.angler) { map.removeLayer(layers.angler); layers.angler = null; }
    state.angler = null;
    state.mode = 'place';
    $('water-name').textContent = 'Водойма не вибрана';
    $('water-type').textContent = 'Постав рибалку на березі';
    statusForMode();
  });

  map.on('click', (e) => {
    if (state.fight || state.busy) return;
    if (state.mode === 'place') placeAngler(e.latlng);
    else cast(e.latlng);
  });

  // ---------- пошук (Nominatim) та геолокація ----------
  $('search-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('search-input').value.trim();
    if (!q) return;
    $('search-input').blur();
    try {
      const res = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=uk&q=' +
        encodeURIComponent(q));
      const data = await res.json();
      if (!data.length) { toast('Нічого не знайдено', 'bad'); return; }
      map.flyTo([+data[0].lat, +data[0].lon], 17, { duration: 1.2 });
      toast(data[0].display_name.split(',').slice(0, 2).join(','), '', 2500);
    } catch (err) {
      toast('Пошук недоступний. Перевір з\u02BCєднання', 'bad');
    }
  });

  let geoMarker = null;
  $('btn-geo').addEventListener('click', () => {
    if (!navigator.geolocation) { toast('Геолокація недоступна у цьому браузері', 'bad'); return; }
    toast('Визначаю місцезнаходження…');
    navigator.geolocation.getCurrentPosition((pos) => {
      const ll = [pos.coords.latitude, pos.coords.longitude];
      map.flyTo(ll, 18, { duration: 1.2 });
      if (geoMarker) map.removeLayer(geoMarker);
      geoMarker = L.circleMarker(ll, { radius: 7, color: '#fff', weight: 2, fillColor: '#46d6c2', fillOpacity: 1, interactive: false }).addTo(map);
    }, () => toast('Не вдалося отримати геолокацію. Дозволь доступ у браузері', 'bad', 3800),
    { enableHighAccuracy: true, timeout: 10000 });
  });

  // ---------- старт ----------
  load();
  renderBaits();
  updateMoney();
  updateCount();
  statusForMode();
})();
