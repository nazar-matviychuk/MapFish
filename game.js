(() => {
  'use strict';

  const { fish: FISH, baits: BAITS, config: CFG } = GAME_DATA;
  const SAVE_KEY = 'fishing-sat-game-v1';
  const TYPE_NAMES = { river: 'Річка', lake: 'Озеро / Ставок', sea: 'Море' };
  const DEPTH_NAMES = { shallow: 'Мілка', medium: 'Середня', deep: 'Глибока' };
  const BITE_TIME = { shallow: [3, 6], medium: [6, 12], deep: [10, 18] };
  const KINDS = ['rod', 'reel', 'line'];
  const KIND_NAMES = { rod: 'Вудилище', reel: 'Котушка', line: 'Ліска' };
  const KIND_BROKE = { rod: 'Вудилище зламалося!', reel: 'Котушка зламалась!', line: 'Обрив! Ліска порвалась' };
  const NO_POND_MSG = 'Тут суша або неокреслена вода! Натисни "Окреслити водойму", щоб створити місце для риболовлі';
  const LINE_BUFFER = 35; // скільки метрів ліски котушка може стравити понад дальність закиду

  const $ = (id) => document.getElementById(id);
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const rad = (d) => d * Math.PI / 180;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => String(Math.round(n * 10) / 10).replace('.', ',');
  const fmtKg = (n) => n.toFixed(2).replace('.', ',') + ' кг';
  const fmtArea = (m2) => {
    const ha = (m2 / 10000).toFixed(2).replace('.', ',');
    return `${Math.round(m2).toLocaleString('uk-UA')} м² (${ha} га)`;
  };
  const uid = () => 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // ---------- стан ----------
  const state = {
    mode: 'place',      // place | cast | wait | fight | draw
    angler: null,
    money: 0,
    keepnet: [],
    ponds: [],
    pondSeq: 0,
    // снасті
    gear: [],           // [{ uid, id }] — усі компоненти гравця (в т.ч. встановлені)
    equipped: {},       // { rod: uid, reel: uid, line: uid }
    // наживки
    bait: CFG.freeBaitId,
    baitStock: {},      // { worm: 14, wobbler: 2, ... }
    friction: CFG.frictionDefault,
    // службове
    shopTab: 'rods',
    castPondId: null,
    biteTimer: null,
    hooked: null,
    fight: null
  };
  let fricRaw = CFG.frictionDefault;
  const layers = { angler: null, float: null, line: null };
  const pondLayers = new Map();
  const draw = { pts: [], poly: null, dots: null, pending: null };

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY));
      if (!s) return;
      state.money = Number(s.money) || 0;
      state.keepnet = Array.isArray(s.keepnet) ? s.keepnet : [];
      state.ponds = Array.isArray(s.ponds) ? s.ponds.filter((p) =>
        p && Array.isArray(p.latlngs) && p.latlngs.length >= 3 && p.pop) : [];
      state.pondSeq = Number(s.pondSeq) || state.ponds.length;
      state.gear = Array.isArray(s.gear) ? s.gear.filter((g) => g && g.uid && GAME_DATA.findGear(g.id)) : [];
      state.equipped = s.equipped && typeof s.equipped === 'object' ? s.equipped : {};
      if (s.baitStock && typeof s.baitStock === 'object') {
        BAITS.forEach((b) => { const n = Number(s.baitStock[b.id]); if (n > 0) state.baitStock[b.id] = Math.floor(n); });
      }
      if (typeof s.bait === 'string') state.bait = s.bait;
      if (s.friction !== undefined) state.friction = clamp(Math.round(Number(s.friction)) || 0, 0, 100);
      fricRaw = state.friction;
    } catch (e) { /* пошкоджене збереження — ігноруємо */ }
  }
  function save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        money: state.money, keepnet: state.keepnet, ponds: state.ponds, pondSeq: state.pondSeq,
        gear: state.gear, equipped: state.equipped, bait: state.bait,
        baitStock: state.baitStock, friction: state.friction
      }));
    } catch (e) { /* localStorage недоступний */ }
  }

  // ---------- карта (чистий супутник Esri) ----------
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

  // ---------- снасті ----------
  const defOf = (inst) => GAME_DATA.findGear(inst.id);
  const catalog = (kind) => GAME_DATA[kind + 's'];
  const equippedInst = (kind) => state.gear.find((g) => g.uid === state.equipped[kind]) || null;
  const equippedDef = (kind) => { const i = equippedInst(kind); return i ? defOf(i) : null; };
  function tackle() {
    const t = { rod: equippedDef('rod'), reel: equippedDef('reel'), line: equippedDef('line') };
    t.ok = !!(t.rod && t.reel && t.line);
    return t;
  }
  const maxCast = () => { const r = equippedDef('rod'); return r ? r.maxCast : 0; };
  const cheapestPrice = (kind) =>
    Math.min(...catalog(kind).filter((g) => !g.starter && g.price > 0).map((g) => g.price));

  function addGear(id) {
    const inst = { uid: uid(), id };
    state.gear.push(inst);
    return inst;
  }
  function autoEquip(kind) {
    if (equippedInst(kind)) return;
    delete state.equipped[kind];
    const best = state.gear
      .filter((g) => defOf(g).kind === kind)
      .sort((a, b) => defOf(b).power - defOf(a).power)[0];
    if (best) state.equipped[kind] = best.uid;
  }
  // Якщо немає жодного компонента типу і не вистачає грошей на найдешевший — безкоштовний 1,5 кг.
  // Повертає назви виданих компонентів.
  function checkEmergency() {
    const given = [];
    KINDS.forEach((k) => {
      if (!state.gear.some((g) => defOf(g).kind === k) && state.money < cheapestPrice(k)) {
        const e = GAME_DATA.emergency[k];
        state.equipped[k] = addGear(e.id).uid;
        given.push(e.name);
      }
    });
    if (given.length) toast(`Видано безкоштовно (${CFG.emergencyPower} кг): ${given.join(', ')}`, 'good', 4200);
    return given;
  }
  function ensureGear() {
    if (!state.gear.length) KINDS.forEach((k) => addGear(GAME_DATA.starter[k]));
    KINDS.forEach(autoEquip);
    checkEmergency();
  }
  function removeGear(uidToRemove) {
    state.gear = state.gear.filter((g) => g.uid !== uidToRemove);
    KINDS.forEach((k) => { if (state.equipped[k] === uidToRemove) delete state.equipped[k]; });
    KINDS.forEach(autoEquip);
    return checkEmergency();
  }
  function missingKind() { return KINDS.find((k) => !equippedDef(k)) || null; }

  // ---------- наживки та приманки ----------
  const baitDef = (id) => BAITS.find((b) => b.id === id);
  const baitCount = (id) => {
    const b = baitDef(id);
    if (!b) return 0;
    return b.kind === 'free' ? Infinity : (state.baitStock[id] || 0);
  };
  const countText = (id) => (baitCount(id) === Infinity ? '∞' : String(baitCount(id)));
  function validateBait() {
    if (!baitDef(state.bait) || baitCount(state.bait) <= 0) state.bait = CFG.freeBaitId;
  }
  function useBait(id, n = 1) {
    const b = baitDef(id);
    if (!b || b.kind === 'free') return;
    state.baitStock[id] = Math.max(0, (state.baitStock[id] || 0) - n);
  }

  function renderBaitTab() {
    const b = baitDef(state.bait);
    $('bait-tab-icon').textContent = b.icon;
    $('bait-tab-count').textContent = countText(b.id);
    $('bait-tab').title = `${b.name}: ${b.desc}`;
  }
  function renderBaits() {
    const groups = [['free', 'Безкоштовна'], ['natural', 'Наживки (витрачаються)'], ['lure', 'Приманки']];
    let html = groups.map(([kind, title]) => {
      const items = BAITS.filter((b) => b.kind === kind && baitCount(b.id) > 0);
      if (!items.length) return '';
      return `<div class="bait-group">${title}</div>` + items.map((b) =>
        `<button type="button" class="bait" role="radio" data-id="${b.id}" title="${esc(b.desc)}" ` +
        `aria-checked="${b.id === state.bait}"><span class="ico">${b.icon}</span>` +
        `<span class="txt"><span>${esc(b.name)}</span><span class="cnt">${countText(b.id)}</span></span></button>`
      ).join('');
    }).join('');
    if (!BAITS.some((b) => b.kind !== 'free' && baitCount(b.id) > 0)) {
      html += '<div class="bait-group">Докупи наживки й приманки в магазині 🛒</div>';
    }
    $('baits').innerHTML = html;
  }
  function setDrawer(open) {
    $('bait-drawer').classList.toggle('open', open);
    $('bait-drawer').setAttribute('aria-hidden', String(!open));
    $('bait-tab').setAttribute('aria-expanded', String(open));
  }
  $('bait-tab').addEventListener('click', () => {
    setDrawer(!$('bait-drawer').classList.contains('open'));
  });
  $('baits').addEventListener('click', (e) => {
    const btn = e.target.closest('.bait');
    if (!btn) return;
    const b = baitDef(btn.dataset.id);
    if (!b || baitCount(b.id) <= 0) return;
    state.bait = b.id;
    renderBaitTab(); renderBaits(); save();
    setDrawer(false);
    toast(`${b.icon} ${b.name}: ${b.desc}`, '', 2600);
  });

  // ---------- статус ----------
  function statusForMode() {
    if (state.mode === 'place') {
      setStatus(state.ponds.length
        ? 'Торкнись берега, щоб поставити рибалку'
        : 'Спершу натисни «Окреслити водойму» і обведи воду на карті');
    } else if (state.mode === 'cast') {
      const miss = missingKind();
      setStatus(miss
        ? `Немає: ${KIND_NAMES[miss].toLowerCase()}. Купи в магазині або встанови в інвентарі`
        : `Торкнись окресленої води (до ${maxCast()} м від рибалки), щоб закинути`);
    } else if (state.mode === 'wait') setStatus('Чекаємо на клювання…');
  }
  function refreshAll() {
    validateBait();
    updateMoney(); updateCount();
    renderBaitTab(); renderBaits();
    statusForMode();
  }

  // ---------- круглий регулятор фрикціону ----------
  const knobs = Array.from(document.querySelectorAll('[data-knob]'));
  let lastVib = 0;

  function renderKnobs() {
    const p = state.friction / 100;
    knobs.forEach((el) => {
      el.querySelector('.knob-num').textContent = state.friction;
      el.setAttribute('aria-valuenow', state.friction);
      el.querySelector('.knob-arc').style.strokeDasharray = `${188.5 * p} 251.3`;
      el.querySelector('.knob-needle').style.transform = `rotate(${-135 + 270 * p}deg)`;
    });
    if (state.fight) $('fight-brake').textContent = num(brakeKg());
  }
  function setFriction(v) {
    fricRaw = clamp(v, 0, 100);
    const n = Math.round(fricRaw);
    if (n === state.friction) return;
    state.friction = n;
    renderKnobs();
    const now = performance.now();
    if (now - lastVib > 30) { lastVib = now; vibrate(10); }
  }
  function brakeKg() {
    const t = state.fight ? state.fight.gear : tackle();
    return t && t.reel ? (state.friction / 100) * t.reel.power : 0;
  }

  knobs.forEach((el) => {
    const st = { active: false, mode: 'rot', lastAngle: 0, lastY: 0, cx: 0, cy: 0 };
    const angleAt = (e) => Math.atan2(e.clientX - st.cx, -(e.clientY - st.cy)) * 180 / Math.PI;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      const r = el.getBoundingClientRect();
      st.cx = r.left + r.width / 2; st.cy = r.top + r.height / 2;
      st.active = true;
      st.mode = Math.hypot(e.clientX - st.cx, e.clientY - st.cy) > r.width * 0.18 ? 'rot' : 'vert';
      st.lastAngle = angleAt(e);
      st.lastY = e.clientY;
    });
    el.addEventListener('pointermove', (e) => {
      if (!st.active) return;
      e.preventDefault();
      if (st.mode === 'rot') {
        const a = angleAt(e);
        let d = a - st.lastAngle;
        if (d > 180) d -= 360;
        if (d < -180) d += 360;
        st.lastAngle = a;
        setFriction(fricRaw + d * 100 / 270);
      } else {
        const dy = e.clientY - st.lastY;
        st.lastY = e.clientY;
        setFriction(fricRaw - dy * 100 / 110); // свайп вгору збільшує
      }
    });
    const end = () => { if (st.active) { st.active = false; save(); } };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => el.addEventListener(ev, end));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      setFriction(fricRaw + (e.deltaY < 0 ? 2 : -2));
      save();
    }, { passive: false });
    el.addEventListener('keydown', (e) => {
      const up = e.key === 'ArrowUp' || e.key === 'ArrowRight';
      const down = e.key === 'ArrowDown' || e.key === 'ArrowLeft';
      if (!up && !down) return;
      e.preventDefault();
      setFriction(fricRaw + (up ? 5 : -5));
      save();
    });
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

  function polygonArea(pts) {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      sum += rad(b.lng - a.lng) * (2 + Math.sin(rad(a.lat)) + Math.sin(rad(b.lat)));
    }
    return Math.abs(sum * EARTH_R * EARTH_R / 2);
  }

  function pointInPolygon(lat, lng, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const yi = poly[i][0], xi = poly[i][1], yj = poly[j][0], xj = poly[j][1];
      if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function findPond(latlng) {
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
      let c = 100 / f.pricePerKg;
      const cheap = f.pricePerKg <= 70;
      const rich = f.pricePerKg >= 150;
      const big = rich || f.maxWeight >= 10 || f.baits.includes('wobbler');
      if (size === 'small') {
        if (cheap) c *= 1.5;
        if (rich) c *= 0.2; else if (big) c *= 0.5;
      } else if (size === 'large') {
        if (big) c *= 2.2; else if (cheap) c *= 0.8;
      }
      if (eldorado && rich) c *= 4;
      c *= rand(0.6, 1.4);
      pop[f.name] = Math.round(c * 1000) / 1000;
    });
    Object.keys(pop).forEach((n) => {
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
      * (f.depthZone === 'deep' ? 1 + dist / 100 : 1));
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
    setDrawer(false);
    state.mode = 'draw';
    draw.pts = [];
    draw.poly = L.polygon([], {
      color: '#ffd166', weight: 2, dashArray: '6 4', fillColor: '#ffd166', fillOpacity: 0.15, interactive: false
    }).addTo(map);
    draw.dots = L.layerGroup().addTo(map);
    document.body.classList.add('drawing');
    updateDraw();
  }

  function exitDraw() {
    if (draw.poly) map.removeLayer(draw.poly);
    if (draw.dots) map.removeLayer(draw.dots);
    draw.poly = draw.dots = null;
    draw.pts = [];
    draw.pending = null;
    document.body.classList.remove('drawing');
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
    if (state.castPondId === id && state.mode === 'wait') { clearCast(); state.mode = 'cast'; resetWaterInfo(); }
    const l = pondLayers.get(id);
    if (l) { map.removeLayer(l.poly); map.removeLayer(l.label); pondLayers.delete(id); }
    state.ponds.splice(i, 1);
    save();
    renderPonds();
    statusForMode();
  }

  $('btn-ponds').addEventListener('click', () => { setDrawer(false); renderPonds(); show('modal-ponds'); });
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

  // ---------- магазин (4 вкладки) ----------
  const gearStat = (g) => g.kind === 'rod'
    ? `Потужність ${num(g.power)} кг · Закид до ${g.maxCast} м`
    : `Потужність ${num(g.power)} кг`;
  const ownedCount = (id) => state.gear.filter((g) => g.id === id).length;

  function renderShop() {
    $('shop-balance').textContent = `💰 Баланс: ${state.money.toLocaleString('uk-UA')}`;
    document.querySelectorAll('#shop-tabs .tab-btn').forEach((b) =>
      b.setAttribute('aria-selected', String(b.dataset.tab === state.shopTab)));
    const list = $('shop-list');
    if (state.shopTab === 'baits') {
      list.innerHTML = BAITS.filter((b) => b.kind !== 'free').map((b) => {
        const packTxt = b.kind === 'natural' ? `Пачка ${b.pack} шт.` : '1 шт.';
        const note = b.kind === 'natural'
          ? 'Витрачається 1 шт. на кожне клювання'
          : 'Не витрачається при улові; ризик втратити при обриві або поломці';
        return `<li><div class="item-head">
          <div class="item-main">
            <div class="item-name">${b.icon} ${esc(b.name)} <span class="badge">У вас: ${state.baitStock[b.id] || 0}</span></div>
            <div class="item-meta">${packTxt} · ${note}</div>
          </div>
          <button type="button" class="btn primary" data-buy-bait="${b.id}" ${state.money < b.price ? 'disabled' : ''}>${b.price} 💰</button>
        </div></li>`;
      }).join('');
      return;
    }
    list.innerHTML = catalog(state.shopTab.slice(0, -1)).filter((g) => !g.starter).map((g) =>
      `<li><div class="item-head">
        <div class="item-main">
          <div class="item-name">${g.icon} ${esc(g.name)} <span class="badge">У вас: ${ownedCount(g.id)}</span></div>
          <div class="item-meta">${gearStat(g)}</div>
        </div>
        <button type="button" class="btn primary" data-buy-gear="${g.id}" ${state.money < g.price ? 'disabled' : ''}>${g.price.toLocaleString('uk-UA')} 💰</button>
      </div></li>`).join('');
  }

  $('btn-shop').addEventListener('click', () => { setDrawer(false); renderShop(); show('modal-shop'); });
  $('btn-close-shop').addEventListener('click', () => hide('modal-shop'));
  $('modal-shop').addEventListener('click', (e) => { if (e.target.id === 'modal-shop') hide('modal-shop'); });
  $('shop-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.tab-btn');
    if (!tab) return;
    state.shopTab = tab.dataset.tab;
    renderShop();
    $('shop-list').scrollTop = 0;
  });
  $('shop-list').addEventListener('click', (e) => {
    const gb = e.target.closest('[data-buy-gear]');
    if (gb) {
      const g = GAME_DATA.findGear(gb.dataset.buyGear);
      if (!g || g.starter || g.free) return;
      if (state.money < g.price) { toast('Не вистачає грошей', 'bad'); return; }
      state.money -= g.price;
      addGear(g.id);
      KINDS.forEach(autoEquip);
      checkEmergency();
      save(); refreshAll(); renderShop();
      toast(`Куплено: ${g.name}. Встанови її в інвентарі`, 'good', 3200);
      return;
    }
    const bb = e.target.closest('[data-buy-bait]');
    if (!bb) return;
    const b = baitDef(bb.dataset.buyBait);
    if (!b || b.kind === 'free') return;
    if (state.money < b.price) { toast('Не вистачає грошей', 'bad'); return; }
    state.money -= b.price;
    state.baitStock[b.id] = (state.baitStock[b.id] || 0) + (b.pack || 1);
    checkEmergency();
    save(); refreshAll(); renderShop();
    toast(`Куплено: ${b.icon} ${b.name} (+${b.pack || 1} шт.)`, 'good', 2600);
  });

  // ---------- інвентар (збірка снасті) ----------
  function renderInventory() {
    const t = tackle();
    const powers = KINDS.map((k) => (t[k] ? t[k].power : Infinity));
    const minP = Math.min(...powers);
    $('gear-slots').innerHTML = KINDS.map((k) => {
      const d = t[k];
      if (!d) return `<div class="slot"><span class="s-kind">${KIND_NAMES[k]}</span><span class="s-ico">❔</span><span class="s-name">Порожньо</span></div>`;
      return `<div class="slot ${d.power === minP ? 'weak' : ''}">
        <span class="s-kind">${KIND_NAMES[k]}</span><span class="s-ico">${d.icon}</span>
        <span class="s-name">${esc(d.name)}</span>
        <span class="s-stat">${num(d.power)} кг${k === 'rod' ? ' · ' + d.maxCast + ' м' : ''}</span></div>`;
    }).join('');

    if (t.ok) {
      const maxBrake = t.reel.power;
      const warn = t.reel.power > Math.min(t.rod.power, t.line.power)
        ? `<br>⚠ Котушка потужніша за слабку ланку: високий фрикціон небезпечний (понад ${Math.floor(Math.min(t.rod.power, t.line.power) / t.reel.power * 100)}% снасть перевантажується).`
        : '';
      $('gear-summary').innerHTML =
        `Дальність закиду: <b>${t.rod.maxCast} м</b> · Слабка ланка: <b>${num(minP)} кг</b> · ` +
        `Гальмо при ${state.friction}%: <b>${num(state.friction / 100 * maxBrake)} кг</b>${warn}`;
    } else {
      $('gear-summary').textContent = 'Снасть неповна: встанови або купи відсутній компонент.';
    }

    const items = [...state.gear].sort((a, b) => {
      const da = defOf(a), db = defOf(b);
      return KINDS.indexOf(da.kind) - KINDS.indexOf(db.kind) || da.power - db.power;
    });
    $('inv-list').innerHTML = items.length ? items.map((inst) => {
      const d = defOf(inst);
      const on = state.equipped[d.kind] === inst.uid;
      return `<li><div class="item-head">
        <div class="item-main">
          <div class="item-name">${d.icon} ${esc(d.name)}</div>
          <div class="item-meta">${KIND_NAMES[d.kind]} · ${gearStat(d)}</div>
        </div>
        ${on ? '<span class="badge on">Встановлено</span>'
             : `<button type="button" class="btn" data-equip="${esc(inst.uid)}">Встановити</button>`}
      </div></li>`;
    }).join('') : '<li class="empty">Інвентар порожній.</li>';
  }

  $('btn-inventory').addEventListener('click', () => { setDrawer(false); renderInventory(); show('modal-inventory'); });
  $('btn-close-inventory').addEventListener('click', () => hide('modal-inventory'));
  $('modal-inventory').addEventListener('click', (e) => { if (e.target.id === 'modal-inventory') hide('modal-inventory'); });
  $('inv-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-equip]');
    if (!btn) return;
    const inst = state.gear.find((g) => g.uid === btn.dataset.equip);
    if (!inst) return;
    state.equipped[defOf(inst).kind] = inst.uid;
    save(); renderInventory(); statusForMode();
  });

  // ---------- закид (офлайн: Point-in-Polygon) ----------
  function cast(latlng) {
    const miss = missingKind();
    if (miss) {
      toast(`Немає: ${KIND_NAMES[miss].toLowerCase()}. Купи в магазині або встанови в інвентарі`, 'bad', 3800);
      return;
    }
    const dist = state.angler.distanceTo(latlng);
    if (dist < 2) { toast('Закидай трохи далі від себе', 'bad'); return; }
    const max = maxCast();
    if (dist > max) {
      toast(`Не вистачило ${Math.ceil(dist - max)} м (дальність ${max} м). Купи краще вудилище в магазині`, 'bad', 4200);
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
    if (!tackle().ok) { clearCast(); state.mode = 'cast'; statusForMode(); return; }
    const baitId = state.bait;
    const fish = pickFish(pond, dist, baitId);
    const roll = rollWeight(fish, pond);
    state.hooked = { fish, ...roll, pond, dist, baitId };

    // живі/рослинні наживки витрачаються при кожному клюванні
    const bd = baitDef(baitId);
    if (bd.kind === 'natural') {
      useBait(baitId);
      if (baitCount(baitId) <= 0) {
        state.bait = CFG.freeBaitId;
        toast(`${bd.icon} ${bd.name} закінчилась. Перемикаю на Хліб 🥖`, 'bad', 3500);
      }
      save(); refreshAll();
    }

    const el = layers.float && layers.float.getElement();
    if (el && el.firstChild) el.firstChild.classList.add('bite');
    setDrawer(false);
    vibrate([200, 100, 200]);
    startFight();
  }

  // ---------- мінігра виважування ----------
  // Сила риби F = strengthMax × енергія × (ривок ×1,5).
  // Гальмо фрикціону B = фрикціон% × потужність котушки.
  // Навантаження снасті T = min(F + зусилля намотування, B): понад B котушка стравлює ліску.
  // Кожна деталь: ratio = T / power; ratio > 1 → шкала навантаження росте (чим слабша деталь, тим швидше).
  const fightEls = {};
  function cacheFightEls() {
    ['fight-title', 'fish-force', 'fight-brake', 'energy-fill', 'energy-text', 'dist-fill', 'dist-text']
      .forEach((id) => { fightEls[id] = $(id); });
    KINDS.forEach((k) => {
      fightEls['fill-' + k] = $('load-' + k + '-fill');
      fightEls['text-' + k] = $('load-' + k + '-text');
      fightEls['box-' + k] = $('load-' + k);
    });
  }

  function startFight() {
    const h = state.hooked;
    const t = tackle();
    const now = performance.now();
    state.mode = 'fight';
    state.fight = {
      gear: t,
      uids: { rod: state.equipped.rod, reel: state.equipped.reel, line: state.equipped.line },
      strengthMax: GAME_DATA.fishStrength(h.fish, h.weight),
      energy: 100,
      dist: h.dist,
      distMax: h.dist + LINE_BUFFER,
      load: { rod: 0, reel: 0, line: 0 },
      holding: false,
      surgeUntil: 0,
      nextSurge: now + rand(900, 2200),
      last: now, raf: 0, vibeAt: 0
    };
    const minP = Math.min(t.rod.power, t.reel.power, t.line.power);
    KINDS.forEach((k) => fightEls['box-' + k].classList.toggle('weakest', t[k].power === minP));
    $('fight').hidden = false;
    renderFight(false, 0);
    state.fight.raf = requestAnimationFrame(fightLoop);
  }

  function fightLoop(now) {
    const f = state.fight;
    if (!f) return;
    const dt = Math.min(0.05, (now - f.last) / 1000);
    f.last = now;
    const g = f.gear;

    if (now >= f.nextSurge) {
      f.surgeUntil = now + rand(350, 750);
      f.nextSurge = now + rand(1200, 3000);
    }
    const surge = now < f.surgeUntil;

    const F = f.strengthMax * (f.energy / 100) * (surge ? 1.5 : 1);
    const B = (state.friction / 100) * g.reel.power;
    const T = Math.min(F + (f.holding ? 0.2 * g.reel.power : 0), B);

    // енергія: падає, поки риба під натягом
    if (T > 0.001) f.energy -= (2 + 10 * clamp(T / f.strengthMax, 0, 1.5)) * dt;
    else f.energy += 1 * dt;
    f.energy = clamp(f.energy, 0, 100);

    // відстань: стравлювання понад поріг / намотування
    const slip = Math.max(0, F - B) * 0.25;
    const gain = f.holding && F <= B ? 3 * clamp(1 - F / g.reel.power, 0, 1) : 0;
    f.dist = Math.max(0, f.dist + (slip - gain) * dt);

    // навантаження 3 компонентів
    let worst = null, worstRatio = 0, maxLoad = 0;
    KINDS.forEach((k) => {
      const r = T / g[k].power;
      if (r > 1) f.load[k] += (8 + 60 * (r - 1)) * dt;
      else f.load[k] -= 12 * dt;
      f.load[k] = clamp(f.load[k], 0, 100);
      maxLoad = Math.max(maxLoad, f.load[k]);
      if (f.load[k] >= 100 && r >= worstRatio) { worst = k; worstRatio = r; }
    });

    renderFight(surge, F, B);
    if (maxLoad >= 75 && now - f.vibeAt > 450) { f.vibeAt = now; vibrate(40); }

    if (worst) return endFight('break', worst);
    if (f.dist >= f.distMax) return endFight('escape');
    if (f.dist <= 0.5) return endFight('win');
    f.raf = requestAnimationFrame(fightLoop);
  }

  function renderFight(surge, F = 0, B = brakeKg()) {
    const f = state.fight;
    fightEls['fish-force'].textContent = num(F);
    fightEls['fight-brake'].textContent = num(B);
    fightEls['energy-fill'].style.width = f.energy + '%';
    fightEls['energy-text'].textContent = Math.round(f.energy) + '%';
    const far = f.dist / f.distMax;
    fightEls['dist-fill'].style.width = clamp(far * 100, 0, 100) + '%';
    fightEls['dist-fill'].style.background = far > 0.8 ? 'var(--danger)' : '';
    fightEls['dist-text'].textContent = Math.round(f.dist) + ' м';
    KINDS.forEach((k) => {
      fightEls['fill-' + k].style.width = f.load[k] + '%';
      fightEls['text-' + k].textContent = Math.round(f.load[k]) + '%';
      fightEls['box-' + k].classList.toggle('critical', f.load[k] >= 75);
    });
    document.querySelector('.fight-card').classList.toggle('surge', surge);
    fightEls['fight-title'].textContent = surge ? 'Риба смикає!'
      : F > B ? 'Котушка стравлює ліску!'
      : f.holding ? 'Виважуєш рибу…' : 'Тримай «Тягнути»';
  }

  function setHolding(v) {
    if (!state.fight) return;
    state.fight.holding = v;
    $('btn-pull').classList.toggle('held', v);
  }

  // Приманка при обриві / поломці: 25% шанс врятувати
  function lureAfterBreak(baitId) {
    const b = baitDef(baitId);
    if (!b || b.kind !== 'lure') return '';
    if (Math.random() < CFG.lureSaveChance) return ` Приманку ${b.icon} вдалося врятувати!`;
    useBait(baitId);
    let msg = ` Приманку ${b.icon} ${b.name} втрачено.`;
    if (state.bait === baitId && baitCount(baitId) <= 0) {
      state.bait = CFG.freeBaitId;
      msg += ' Перемикаю на Хліб 🥖.';
    }
    return msg;
  }

  function endFight(result, part) {
    const f = state.fight;
    cancelAnimationFrame(f.raf);
    state.fight = null;
    $('fight').hidden = true;
    $('btn-pull').classList.remove('held');
    document.querySelector('.fight-card').classList.remove('surge');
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
      if (live) live.caught[h.fish.name] = (live.caught[h.fish.name] || 0) + 1;
      vibrate(120);
      toast(`${h.trophy ? '🏆 Трофей! ' : '🎣 '}${h.fish.name}, ${fmtKg(h.weight)} · ${price} 💰`, 'good', 4200);
    } else if (result === 'break') {
      const def = f.gear[part];
      const given = removeGear(f.uids[part]);
      vibrate([300, 80, 300]);
      toast(`${KIND_BROKE[part]} «${def.name}» втрачено, риба зірвалась.${lureAfterBreak(h.baitId)}` +
        (given.length ? ` Видано безкоштовно: ${given.join(', ')}.` : ''), 'bad', 6500);
    } else {
      toast('Риба пішла: ліска закінчилась. Підніми фрикціон або тягни частіше', 'bad', 4000);
    }
    save();
    refreshAll();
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
  function openKeepnet() { setDrawer(false); renderKeepnet(); show('modal-keepnet'); }
  function closeKeepnet() { hide('modal-keepnet'); }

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
    save(); refreshAll(); renderKeepnet();
  });
  $('btn-sell-all').addEventListener('click', () => {
    const total = state.keepnet.reduce((s, f) => s + f.price, 0);
    if (!total) return;
    state.money += total;
    state.keepnet = [];
    save(); refreshAll(); renderKeepnet();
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
    setDrawer(false);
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
  ensureGear();
  validateBait();
  cacheFightEls();
  state.ponds.forEach(renderPond);
  renderKnobs();
  refreshAll();
  save();
})();
