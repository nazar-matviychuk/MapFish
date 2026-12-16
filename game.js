(() => {
  'use strict';

  const { fish: FISH, baits: BAITS } = GAME_DATA;
  const SAVE_KEY = 'fishing-sat-game-v1';
  const TYPE_NAMES = { river: 'Річка', lake: 'Озеро / Ставок', sea: 'Море' };
  const DEPTH_NAMES = { shallow: 'Мілка', medium: 'Середня', deep: 'Глибока' };
  const BITE_TIME = { shallow: [3, 6], medium: [6, 12], deep: [10, 18] };
  const RODS = [
    { lvl: 1, name: 'Базова махова вудка',          range: 25,  price: 0 },
    { lvl: 2, name: 'Телескопічна вудка',           range: 45,  price: 150 },
    { lvl: 3, name: 'Матчева / джигова снасть',     range: 70,  price: 500 },
    { lvl: 4, name: 'Карповий фідер',               range: 100, price: 1500 },
    { lvl: 5, name: 'Серфова далекобійна снасть',   range: 150, price: 4000 }
  ];
  const NO_POND_MSG = 'Тут суша або неокреслена вода! Натисни "Окреслити водойму", щоб створити місце для риболовлі';

  const $ = (id) => document.getElementById(id);
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const rad = (d) => d * Math.PI / 180;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtKg = (n) => n.toFixed(2).replace('.', ',') + ' кг';
  const fmtArea = (m2) => {
    const ha = (m2 / 10000).toFixed(2).replace('.', ',');
    return `${Math.round(m2).toLocaleString('uk-UA')} м² (${ha} га)`;
  };
  const maxCast = () => RODS[state.rod - 1].range;

  // ---------- стан ----------
  const state = {
    mode: 'place',      // place | cast | wait | fight | draw
    angler: null,       // L.LatLng рибалки
    bait: 'worm',
    money: 0,
    keepnet: [],
    ponds: [],          // створені гравцем водойми
    pondSeq: 0,
    rod: 1,
    castPondId: null,
    biteTimer: null,
    hooked: null,
    fight: null
  };
  const layers = { angler: null, float: null, line: null };
  const pondLayers = new Map(); // id -> { poly, label }
  const draw = { pts: [], poly: null, dots: null, pending: null };

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY));
      if (!s) return;
      state.money = Number(s.money) || 0;
      state.keepnet = Array.isArray(s.keepnet) ? s.keepnet : [];
      if (BAITS.some((b) => b.id === s.bait)) state.bait = s.bait;
      state.ponds = Array.isArray(s.ponds) ? s.ponds.filter((p) =>
        p && Array.isArray(p.latlngs) && p.latlngs.length >= 3 && p.pop) : [];
      state.pondSeq = Number(s.pondSeq) || state.ponds.length;
      const r = Number(s.rod);
      state.rod = r >= 1 && r <= RODS.length ? Math.floor(r) : 1;
    } catch (e) { /* пошкоджене збереження — ігноруємо */ }
  }
  function save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        money: state.money, keepnet: state.keepnet, bait: state.bait,
        ponds: state.ponds, pondSeq: state.pondSeq, rod: state.rod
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
  const show = (id) => { $(id).hidden = false; };
  const hide = (id) => { $(id).hidden = true; };

  function resetWaterInfo() {
    $('water-name').textContent = 'Водойма не вибрана';
    $('water-type').textContent = state.angler ? 'Закинь поплавок у свою водойму' : 'Постав рибалку на березі';
  }

  function statusForMode() {
    if (state.mode === 'place') {
      setStatus(state.ponds.length
        ? 'Торкнись берега, щоб поставити рибалку'
        : 'Спершу натисни «Окреслити водойму» і обведи воду на карті');
    } else if (state.mode === 'cast') {
      setStatus(`Торкнись окресленої води (до ${maxCast()} м від рибалки), щоб закинути`);
    } else if (state.mode === 'wait') setStatus('Чекаємо на клювання…');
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
    state.castPondId = null;
    if (layers.float) { map.removeLayer(layers.float); layers.float = null; }
    if (layers.line) { map.removeLayer(layers.line); layers.line = null; }
  }

  function placeAngler(latlng) {
    clearCast();
    if (layers.angler) map.removeLayer(layers.angler);
    state.angler = latlng;
    layers.angler = L.marker(latlng, { icon: anglerIcon, interactive: false, keyboard: false }).addTo(map);
    state.mode = 'cast';
    resetWaterInfo();
    statusForMode();
  }

  // ---------- геометрія: площа та Point-in-Polygon ----------
  const EARTH_R = 6378137;

  // Сферична формула площі (Chamberlain–Duquette), точки: [{lat, lng}]
  function polygonArea(pts) {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      sum += rad(b.lng - a.lng) * (2 + Math.sin(rad(a.lat)) + Math.sin(rad(b.lat)));
    }
    return Math.abs(sum * EARTH_R * EARTH_R / 2);
  }

  // Ray casting; полігон: [[lat, lng], ...]
  function pointInPolygon(lat, lng, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const yi = poly[i][0], xi = poly[i][1], yj = poly[j][0], xj = poly[j][1];
      if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function findPond(latlng) {
    // менша водойма має пріоритет, якщо контури перекриваються
    return state.ponds
      .filter((p) => pointInPolygon(latlng.lat, latlng.lng, p.latlngs))
      .sort((a, b) => a.area - b.area)[0] || null;
  }

  // ---------- процедурна екосистема ----------
  function climate(lat) {
    const a = Math.abs(lat);
    if (a >= 58) return 'northern';
    if (a <= 23.5) return 'tropical';
    return 'temperate';
  }
  const sizeClass = (area) => (area < 5000 ? 'small' : area > 50000 ? 'large' : 'medium');

  function speciesList(pond) {
    const byType = FISH[pond.type] || FISH.lake;
    return byType[pond.climate] || byType.temperate;
  }

  function generatePopulation(list, area, eldorado) {
    const size = sizeClass(area);
    const pop = {};
    list.forEach((f) => {
      let c = 100 / f.pricePerKg;                       // дешева риба = висока популяція
      const cheap = f.pricePerKg <= 70;
      const rich = f.pricePerKg >= 150;
      const big = rich || f.maxWeight >= 10 || f.baits.includes('wobbler');
      if (size === 'small') {
        if (cheap) c *= 1.5;
        if (rich) c *= 0.2; else if (big) c *= 0.5;
      } else if (size === 'large') {
        if (big) c *= 2.2; else if (cheap) c *= 0.8;
      }
      if (eldorado && rich) c *= 4;                     // «Ельдорадо»
      c *= rand(0.6, 1.4);                              // унікальність водойми
      pop[f.name] = Math.round(c * 1000) / 1000;
    });
    Object.keys(pop).forEach((n) => {                   // деякі види можуть бути відсутні
      if (Object.keys(pop).length > 3 && Math.random() < 0.12) delete pop[n];
    });
    return pop;
  }

  const AFFINITY = {
    shallow: { shallow: 6, medium: 1.5, deep: 0.3 },
    medium:  { shallow: 1.5, medium: 6, deep: 1.5 },
    deep:    { shallow: 0.3, medium: 1.5, deep: 6 }
  };

  function pickFish(pond, dist, bait) {
    const list = speciesList(pond).filter((f) => pond.pop[f.name] > 0);
    if (!list.length) return speciesList(pond)[0];
    const w = list.map((f) => pond.pop[f.name]
      * AFFINITY[pond.depth][f.depthZone]
      * (f.baits.includes(bait) ? 1 : 0.2)
      * (f.depthZone === 'deep' ? 1 + dist / 100 : 1));   // далі від берега — більше глибинної риби
    let r = Math.random() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i]; }
    return list[list.length - 1];
  }

  function rollWeight(f, pond) {
    const size = sizeClass(pond.area);
    const exp = size === 'small' ? 3 : size === 'large' ? 1.6 : 2.2;
    let w = f.minWeight + (f.maxWeight - f.minWeight) * Math.pow(Math.random(), exp);
    let chance = 0.06 * (size === 'small' ? 0.3 : size === 'large' ? 1.8 : 1);
    if (pond.eldorado) chance *= 1.5;
    const trophy = Math.random() < chance;
    if (trophy) w *= 1.3;
    return { weight: Math.max(0.01, Math.round(w * 100) / 100), trophy };
  }

  // ---------- водойми: малювання ----------
  function renderPond(p) {
    const poly = L.polygon(p.latlngs, {
      color: '#4aa8ff', weight: 2, fillColor: '#2f80ff', fillOpacity: 0.28, interactive: false
    }).addTo(map);
    const label = L.marker(poly.getBounds().getCenter(), {
      icon: L.divIcon({ className: 'pond-label', html: esc(p.name), iconSize: null }),
      interactive: false, keyboard: false
    }).addTo(map);
    pondLayers.set(p.id, { poly, label });
  }

  function updateDraw() {
    if (!draw.poly) return;
    draw.poly.setLatLngs(draw.pts);
    draw.dots.clearLayers();
    draw.pts.forEach((ll, i) => L.circleMarker(ll, {
      radius: i === 0 ? 8 : 5, color: '#fff', weight: 2, fillColor: '#ffd166', fillOpacity: 1, interactive: false
    }).addTo(draw.dots));
    const n = draw.pts.length;
    if (n < 3) setStatus(`Точок: ${n}. Торкайся карти по краю води (мінімум 3)`);
    else setStatus(`Точок: ${n} · площа ≈ ${fmtArea(polygonArea(draw.pts))}`);
  }

  function startDraw() {
    if (state.fight) return;
    clearCast();
    state.mode = 'draw';
    draw.pts = [];
    draw.poly = L.polygon([], {
      color: '#ffd166', weight: 2, dashArray: '6 4', fillColor: '#ffd166', fillOpacity: 0.15, interactive: false
    }).addTo(map);
    draw.dots = L.layerGroup().addTo(map);
    $('panel').classList.add('drawing');
    updateDraw();
  }

  function exitDraw() {
    if (draw.poly) map.removeLayer(draw.poly);
    if (draw.dots) map.removeLayer(draw.dots);
    draw.poly = draw.dots = null;
    draw.pts = [];
    draw.pending = null;
    $('panel').classList.remove('drawing');
    state.mode = state.angler ? 'cast' : 'place';
    statusForMode();
  }

  $('btn-draw').addEventListener('click', startDraw);
  $('btn-draw-undo').addEventListener('click', () => { draw.pts.pop(); updateDraw(); });
  $('btn-draw-reset').addEventListener('click', () => { draw.pts = []; updateDraw(); });
  $('btn-draw-exit').addEventListener('click', exitDraw);
  $('btn-draw-done').addEventListener('click', () => {
    if (draw.pts.length < 3) { toast('Потрібно щонайменше 3 точки', 'bad'); return; }
    draw.pending = draw.pts.map((ll) => ({ lat: ll.lat, lng: ll.lng }));
    const area = polygonArea(draw.pending);
    $('pond-area').innerHTML = `${fmtArea(area)}<small>Реальна площа окресленої ділянки</small>`;
    $('pond-name').value = `Водойма #${state.pondSeq + 1}`;
    $('pond-type').value = 'lake';
    $('pond-depth').value = 'medium';
    show('modal-pond');
  });
  $('btn-pond-cancel').addEventListener('click', () => hide('modal-pond'));
  $('btn-pond-create').addEventListener('click', () => {
    if (!draw.pending) return;
    const pts = draw.pending;
    const area = polygonArea(pts);
    const type = $('pond-type').value;
    const avgLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
    const clim = climate(avgLat);
    const eldorado = Math.random() < 0.12;
    state.pondSeq += 1;
    const pond = {
      id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: $('pond-name').value.trim().slice(0, 40) || `Водойма #${state.pondSeq}`,
      type, depth: $('pond-depth').value, climate: clim, area, eldorado,
      latlngs: pts.map((p) => [p.lat, p.lng]),
      pop: generatePopulation((FISH[type] || FISH.lake)[clim] || FISH.lake.temperate, area, eldorado),
      caught: {}
    };
    state.ponds.push(pond);
    save();
    renderPond(pond);
    hide('modal-pond');
    exitDraw();
    toast(eldorado
      ? `✨ «${pond.name}» — Ельдорадо! Надзвичайно багата водойма!`
      : `Водойму «${pond.name}» створено · ${fmtArea(area)}`, 'good', 4200);
  });

  // ---------- мої водойми ----------
  function densityLabel(pond, name) {
    const total = Object.values(pond.pop).reduce((a, b) => a + b, 0);
    const n = Object.keys(pond.pop).length;
    const r = (pond.pop[name] / total) * n;
    return r >= 1.4 ? ['Багато', 'many'] : r >= 0.6 ? ['Середньо', ''] : ['Рідко', 'rare'];
  }

  function renderPonds() {
    const list = $('ponds-list');
    if (!state.ponds.length) {
      list.innerHTML = '<li class="empty">Водойм ще немає. Натисни «Окреслити водойму».</li>';
      return;
    }
    list.innerHTML = state.ponds.map((p) => {
      const chips = Object.keys(p.pop).map((name) => {
        if (!p.caught[name]) return '<span class="chip unk">??? (не розвідано)</span>';
        const [lab, cls] = densityLabel(p, name);
        return `<span class="chip ${cls}">${esc(name)} · ${lab} (піймано ${p.caught[name]})</span>`;
      }).join('');
      return `<li>
        <div class="item-head">
          <div class="item-main">
            <div class="item-name">${esc(p.name)} ${p.eldorado ? '<span class="eldo">✨ Ельдорадо</span>' : ''}</div>
            <div class="item-meta">${TYPE_NAMES[p.type]} · ${DEPTH_NAMES[p.depth]} · ${fmtArea(p.area)}</div>
          </div>
          <div class="item-btns">
            <button type="button" class="btn" data-go="${esc(p.id)}" aria-label="Показати на карті">📍</button>
            <button type="button" class="btn" data-del="${esc(p.id)}" aria-label="Видалити">🗑</button>
          </div>
        </div>
        <div class="pop">${chips}</div>
      </li>`;
    }).join('');
  }

  function deletePond(id) {
    const i = state.ponds.findIndex((p) => p.id === id);
    if (i < 0) return;
    if (state.castPondId === id && state.mode === 'wait') { clearCast(); state.mode = 'cast'; statusForMode(); resetWaterInfo(); }
    const l = pondLayers.get(id);
    if (l) { map.removeLayer(l.poly); map.removeLayer(l.label); pondLayers.delete(id); }
    state.ponds.splice(i, 1);
    save();
    renderPonds();
    statusForMode();
  }

  $('btn-ponds').addEventListener('click', () => { renderPonds(); show('modal-ponds'); });
  $('btn-close-ponds').addEventListener('click', () => hide('modal-ponds'));
  $('modal-ponds').addEventListener('click', (e) => { if (e.target.id === 'modal-ponds') hide('modal-ponds'); });
  $('ponds-list').addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (go) {
      const l = pondLayers.get(go.dataset.go);
      if (l) { hide('modal-ponds'); map.fitBounds(l.poly.getBounds(), { maxZoom: 18, padding: [30, 30] }); }
      return;
    }
    const del = e.target.closest('[data-del]');
    if (!del) return;
    if (del.classList.contains('armed')) { deletePond(del.dataset.del); return; }
    del.classList.add('armed');
    del.textContent = 'Точно?';
    setTimeout(() => { if (del.isConnected) { del.classList.remove('armed'); del.textContent = '🗑'; } }, 3000);
  });

  // ---------- магазин ----------
  function renderShop() {
    $('shop-balance').textContent = `💰 Баланс: ${state.money.toLocaleString('uk-UA')} · Дальність закиду: ${maxCast()} м`;
    $('shop-list').innerHTML = RODS.map((r) => {
      let action;
      if (r.lvl === state.rod) action = '<span class="rod-on">✔ Ваша</span>';
      else if (r.lvl < state.rod) action = '<span class="item-meta">Є кращa</span>';
      else action = `<button type="button" class="btn primary" data-buy="${r.lvl}" ${state.money < r.price ? 'disabled' : ''}>${r.price.toLocaleString('uk-UA')} 💰</button>`;
      return `<li><div class="item-head">
        <div class="item-main">
          <div class="item-name">Рівень ${r.lvl}: ${esc(r.name)}</div>
          <div class="item-meta">Дальність закиду до ${r.range} м</div>
        </div>${action}</div></li>`;
    }).join('');
  }

  $('btn-shop').addEventListener('click', () => { renderShop(); show('modal-shop'); });
  $('btn-close-shop').addEventListener('click', () => hide('modal-shop'));
  $('modal-shop').addEventListener('click', (e) => { if (e.target.id === 'modal-shop') hide('modal-shop'); });
  $('shop-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-buy]');
    if (!btn) return;
    const rod = RODS[Number(btn.dataset.buy) - 1];
    if (!rod || rod.lvl <= state.rod) return;
    if (state.money < rod.price) { toast('Не вистачає грошей', 'bad'); return; }
    state.money -= rod.price;
    state.rod = rod.lvl;
    save(); updateMoney(); renderShop(); statusForMode();
    toast(`Куплено: ${rod.name}. Дальність ${rod.range} м`, 'good');
  });

  // ---------- закид (повністю офлайн: Point-in-Polygon) ----------
  function cast(latlng) {
    const dist = state.angler.distanceTo(latlng);
    if (dist < 2) { toast('Закидай трохи далі від себе', 'bad'); return; }
    const max = maxCast();
    if (dist > max) {
      toast(`Не вистачило ${Math.ceil(dist - max)} м (дальність ${max} м). Прокачай вудку в магазині`, 'bad', 4200);
      return;
    }
    const pond = findPond(latlng);
    if (!pond) { toast(NO_POND_MSG, 'bad', 4500); return; }

    clearCast();
    $('water-name').textContent = pond.name;
    $('water-type').textContent =
      `${TYPE_NAMES[pond.type]} · ${fmtArea(pond.area)} · ${DEPTH_NAMES[pond.depth]} · ${Math.round(dist)} м`;

    layers.float = L.marker(latlng, { icon: floatIcon, interactive: false, keyboard: false }).addTo(map);
    layers.line = L.polyline([state.angler, latlng], {
      color: '#fff', weight: 1.5, opacity: 0.7, dashArray: '4 4', interactive: false
    }).addTo(map);

    state.castPondId = pond.id;
    state.mode = 'wait';
    statusForMode();
    const [a, b] = BITE_TIME[pond.depth];
    state.biteTimer = setTimeout(() => onBite(pond, dist), rand(a, b) * (1 + dist / 150) * 1000);
  }

  // ---------- клювання ----------
  function onBite(pond, dist) {
    const fish = pickFish(pond, dist, state.bait);
    const roll = rollWeight(fish, pond);
    state.hooked = { fish, ...roll, pond };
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
        water: h.pond.name, price
      });
      const live = state.ponds.find((p) => p.id === h.pond.id);
      if (live) live.caught[h.fish.name] = (live.caught[h.fish.name] || 0) + 1; // розвідка популяції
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
    if (state.fight || state.mode === 'draw') return;
    clearCast();
    if (layers.angler) { map.removeLayer(layers.angler); layers.angler = null; }
    state.angler = null;
    state.mode = 'place';
    resetWaterInfo();
    statusForMode();
  });

  map.on('click', (e) => {
    if (state.fight) return;
    if (state.mode === 'draw') { draw.pts.push(e.latlng); updateDraw(); return; }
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
  state.ponds.forEach(renderPond);
  renderBaits();
  updateMoney();
  updateCount();
  statusForMode();
})();
