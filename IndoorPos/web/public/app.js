// ===== IndoorPos web: kort, ruter og heatmap =====
// Data: /api/positions (historik) + /api/stream (live). Koordinater i meter med y nedad, som i gatewayen.

const $ = id => document.getElementById(id);

const SAMPLE_S = 2;           // gatewayen regner en position hvert 2. sekund (WINDOW_MS)
const GAP_S    = 20;          // længere pause = ruten brydes (enheden var væk)
const ACTIVE_S = 30;          // set for nylig = aktiv
const SLOTS    = 8;           // farver til enheder. Flere end 8 bliver grå ("andre")
const MAX_TABLE_ROWS = 500;

// ---------- Tilstand ----------
const saved = key => { try { return JSON.parse(localStorage.getItem('indoorpos.' + key)); } catch { return null; } };
const save  = (key, value) => localStorage.setItem('indoorpos.' + key, JSON.stringify(value));

const state = {
  positions: [],                                     // {id, ts, x, y, anchors}, sorteret efter ts
  devices: new Map(),                                // id → {id, slot, total, first, last}
  order: [],                                         // id'er i den rækkefølge, de første gang blev set
  layout: null,
  status: null,
  loaded: false,
  hidden: new Set(saved('hidden') || []),
  names: saved('names') || {},
  focus: null,
  range: saved('range') || '15m',
  custom: saved('custom') || null,
  view: saved('view') || 'trails',
  smooth: saved('smooth') || 1,                      // gatewayen udglatter allerede RSSI: ekstra udglatning = mere forsinkelse
  minPoints: saved('minPoints') ?? 10,               // enheder med færre positioner i alt skjules (støj)
  speed: 60,
  playhead: null,                                    // null = følg slutningen af perioden (live)
  playing: false,
  showTable: false,
  editing: false,
  theme: saved('theme') || 'auto',
};

// ---------- Formattering ----------
const num = (n, d = 2) => {
  const r = Math.round(n * 10 ** d) / 10 ** d || 0;  // || 0: ingen "-0,00"
  return r.toLocaleString('da-DK', { minimumFractionDigits: d, maximumFractionDigits: d });
};
const sameDay = (a, b) => new Date(a * 1000).toDateString() === new Date(b * 1000).toDateString();
function clock(ts, withDate = false) {
  const d = new Date(ts * 1000);
  const t = d.toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return withDate ? `${d.toLocaleDateString('da-DK', { day: 'numeric', month: 'short' })} ${t}` : t;
}
function shortClock(ts, withDate) {
  const d = new Date(ts * 1000);
  const t = d.toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' });
  return withDate ? `${d.toLocaleDateString('da-DK', { day: 'numeric', month: 'short' })} ${t}` : t;
}
function duration(s) {
  s = Math.round(s);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(s / 3600)} t ${Math.floor((s % 3600) / 60)} min`;
}
function ago(s) { return s < 5 ? 'lige nu' : `${duration(s)} siden`; }
const deviceName = id => state.names[id] || id.slice(0, 6);

// ---------- Farver (læses fra CSS, så tema og farver styres ét sted) ----------
let colors;
function readColors() {
  const css = getComputedStyle(document.documentElement);
  const v = name => css.getPropertyValue(name).trim();
  colors = {
    surface: v('--surface-1'), text: v('--text-primary'), text2: v('--text-secondary'),
    grid: v('--grid'), axis: v('--axis'), accent: v('--accent'), area: v('--area-fill'), other: v('--other'),
    series: Array.from({ length: SLOTS }, (_, i) => v(`--series-${i + 1}`)),
    heat: v('--heat').split(',').map(s => hexToRgb(s.trim())),
  };
  $('legendRamp').style.background = `linear-gradient(90deg, ${v('--heat')})`;
}
function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function heatColor(v) {                              // v i 0..1 → farve på rampen
  const r = colors.heat, t = Math.min(1, Math.max(0, v)) * (r.length - 1);
  const i = Math.min(r.length - 2, Math.floor(t)), f = t - i;
  const c = r[i].map((a, k) => Math.round(a + (r[i + 1][k] - a) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
const deviceColor = id => {
  const slot = state.devices.get(id)?.slot ?? -1;
  return slot >= 0 ? colors.series[slot] : colors.other;
};

// ---------- Data ----------
function lowerBound(ts) {                            // første indeks med p.ts >= ts
  let lo = 0, hi = state.positions.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (state.positions[mid].ts < ts) lo = mid + 1; else hi = mid; }
  return lo;
}
function slice(from, to) {
  return state.positions.slice(lowerBound(from), lowerBound(to + 0.001));
}
function registerDevice(p, live = false) {
  let d = state.devices.get(p.id);
  if (!d) {
    d = { id: p.id, slot: -1, total: 0, first: p.ts, last: p.ts };
    state.devices.set(p.id, d);
    state.order.push(p.id);
    if (live) {                                      // ny enhed live: første ledige farve
      const used = new Set([...state.devices.values()].map(x => x.slot));
      for (let s = 0; s < SLOTS; s++) if (!used.has(s)) { d.slot = s; break; }
    }
  }
  d.total++;
  d.first = Math.min(d.first, p.ts);
  d.last  = Math.max(d.last, p.ts);
}
// Efter indlæsning: de 8 enheder med flest positioner får farver (de andre er ofte støj), resten er grå.
// Farven følger enheden resten af tiden, også når filtre ændres.
function assignSlots() {
  [...state.devices.values()]
    .sort((a, b) => b.total - a.total || a.first - b.first)
    .forEach((d, i) => { d.slot = i < SLOTS ? i : -1; });
}
// Enheder med meget få positioner er tit støj (en mobil, der kun lige var forbi): de kan skjules samlet
const shown = id => !state.hidden.has(id) && (state.devices.get(id)?.total ?? 0) >= state.minPoints;
function addPosition(p) {
  const list = state.positions;
  let i = list.length;
  while (i > 0 && list[i - 1].ts > p.ts) i--;
  list.splice(i, 0, p);
  registerDevice(p, true);
}

// ---------- Periode og tidspunkt ----------
function currentRange() {
  const now = Date.now() / 1000;
  const first = state.positions[0]?.ts ?? now - 900;
  const last  = state.positions.at(-1)?.ts ?? now;
  switch (state.range) {
    case '5m':  return { from: now - 300,  to: now, live: true };
    case '15m': return { from: now - 900,  to: now, live: true };
    case '1h':  return { from: now - 3600, to: now, live: true };
    case 'today': { const d = new Date(); d.setHours(0, 0, 0, 0); return { from: d / 1000, to: now, live: true }; }
    case 'all': {
      const to = now - last < 300 ? now : last + 5;  // gamle data: stop ved sidste måling
      return { from: Math.min(first, to - 60), to, live: now - last < 300 };
    }
    case 'custom': {
      const c = state.custom || { from: now - 3600, to: now };
      return { from: c.from, to: Math.max(c.to, c.from + 60), live: false };
    }
  }
  return { from: now - 900, to: now, live: true };
}
function playheadTime(range) {
  if (state.playhead == null) return range.to;
  return Math.min(range.to, Math.max(range.from, state.playhead));
}

// Enhedernes ruter i perioden, op til tidspunktet. Udglatning = gennemsnit af de seneste N punkter (kun fortiden).
function visibleSeries(range, t) {
  const byDevice = new Map();
  for (const p of slice(range.from, t)) {
    if (!shown(p.id)) continue;
    if (!byDevice.has(p.id)) byDevice.set(p.id, []);
    byDevice.get(p.id).push(p);
  }
  const n = Number(state.smooth) || 1;
  for (const [id, raw] of byDevice) {
    if (n <= 1) continue;
    const out = [];
    let start = 0;
    for (let i = 0; i < raw.length; i++) {
      if (i > 0 && raw[i].ts - raw[i - 1].ts > GAP_S) start = i;   // ny rute: start gennemsnittet forfra
      const from = Math.max(start, i - n + 1);
      let sx = 0, sy = 0;
      for (let k = from; k <= i; k++) { sx += raw[k].x; sy += raw[k].y; }
      const c = i - from + 1;
      out.push({ ...raw[i], x: sx / c, y: sy / c, rawX: raw[i].x, rawY: raw[i].y });
    }
    byDevice.set(id, out);
  }
  return byDevice;
}

// ---------- Opstillingen, der vises ----------
// Har gatewayen ikke meldt opstillingen, er ringen kun et gæt fra config.h. Gatewayen holder alle positioner
// inden for rektanglet om ankrene, så positionernes yderpunkter ER arealet: passer gættet ikke, skaleres
// ringen, så den dækker dem (samme antal ankre, anden afstand).
let shownLayout = null;
let extentCache = { n: -1, e: null };
function dataExtent() {
  const list = state.positions;
  if (extentCache.n === list.length) return extentCache.e;
  let e = null;
  for (const p of list) {
    if ((state.devices.get(p.id)?.total ?? 0) < state.minPoints) continue;   // støj tæller ikke med
    if (!e) e = { minX: p.x, maxX: p.x, minY: p.y, maxY: p.y };
    else { e.minX = Math.min(e.minX, p.x); e.maxX = Math.max(e.maxX, p.x); e.minY = Math.min(e.minY, p.y); e.maxY = Math.max(e.maxY, p.y); }
  }
  extentCache = { n: list.length, e };
  return e;
}
function effectiveLayout() {
  const L = state.layout;
  if (!L || L.source !== 'config' || !L.anchors.length) return L;
  const e = dataExtent();
  if (!e) return L;
  const b = boxOf(L.anchors);
  const margin = 0.05;
  if (e.minX >= b.minX - margin && e.maxX <= b.maxX + margin && e.minY >= b.minY - margin && e.maxY <= b.maxY + margin) return L;
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  const scale = Math.max(w ? (e.maxX - e.minX) / w : 0, h ? (e.maxY - e.minY) / h : 0);
  if (!(scale > 0)) return L;
  return {
    ...L,
    source: 'estimate',
    spacing: L.spacing * scale,
    anchors: L.anchors.map(a => ({ ...a, x: e.minX + (a.x - b.minX) * scale, y: e.minY + (a.y - b.minY) * scale })),
  };
}
function boxOf(a) {
  return {
    minX: Math.min(...a.map(p => p.x)), maxX: Math.max(...a.map(p => p.x)),
    minY: Math.min(...a.map(p => p.y)), maxY: Math.max(...a.map(p => p.y)),
  };
}

// ---------- Kortets geometri ----------
function anchorBox() {
  const a = shownLayout?.anchors || [];
  if (!a.length) return null;
  return {
    minX: Math.min(...a.map(p => p.x)), maxX: Math.max(...a.map(p => p.x)),
    minY: Math.min(...a.map(p => p.y)), maxY: Math.max(...a.map(p => p.y)),
  };
}
function niceStep(raw, steps = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50]) {
  return steps.find(s => s >= raw) ?? steps.at(-1);
}

let view = null;                                     // sidste tegning: transformation og hover-mål

function makeTransform(W, H, series) {
  const box = anchorBox();
  let minX = box?.minX ?? Infinity, maxX = box?.maxX ?? -Infinity;
  let minY = box?.minY ?? Infinity, maxY = box?.maxY ?? -Infinity;
  for (const list of series.values()) for (const p of list) {   // data uden for ankrene (fx gammel opstilling)
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) { minX = 0; maxX = 2; minY = 0; maxY = 2; }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  if (maxX - minX < span * 0.3) { const c = (minX + maxX) / 2; minX = c - span * 0.15; maxX = c + span * 0.15; }
  if (maxY - minY < span * 0.3) { const c = (minY + maxY) / 2; minY = c - span * 0.15; maxY = c + span * 0.15; }
  const pad = Math.max(0.4, span * 0.12);
  const v = { minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad };
  const m = { left: 44, top: 26, right: 16, bottom: 30 };
  const s = Math.min((W - m.left - m.right) / (v.maxX - v.minX), (H - m.top - m.bottom) / (v.maxY - v.minY));
  const ox = m.left + ((W - m.left - m.right) - (v.maxX - v.minX) * s) / 2;
  const oy = m.top + ((H - m.top - m.bottom) - (v.maxY - v.minY) * s) / 2;
  return {
    v, s, box,
    dataBox: { minX, maxX, minY, maxY },
    sx: x => ox + (x - v.minX) * s,
    sy: y => oy + (y - v.minY) * s,
    wx: px => v.minX + (px - ox) / s,
    wy: py => v.minY + (py - oy) / s,
  };
}

function setupCanvas(canvas) {
  const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);
  return { ctx, W: r.width, H: r.height };
}

// ---------- Tegning: kort ----------
function drawMap(range, t, series) {
  const { ctx, W, H } = setupCanvas($('map'));
  const T = makeTransform(W, H, series);
  const targets = [];
  view = { T, targets, heat: null };

  // Gitter i meter (diskret)
  const step = niceStep(Math.max(T.v.maxX - T.v.minX, T.v.maxY - T.v.minY) / 10);
  ctx.lineWidth = 1;
  ctx.strokeStyle = colors.grid;
  ctx.fillStyle = colors.text2;
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  for (let x = Math.ceil(T.v.minX / step) * step; x <= T.v.maxX + 1e-9; x += step) {
    const px = Math.round(T.sx(x)) + 0.5;
    ctx.beginPath(); ctx.moveTo(px, T.sy(T.v.minY)); ctx.lineTo(px, T.sy(T.v.maxY)); ctx.stroke();
    ctx.fillText(num(x, step < 1 ? (step < 0.1 ? 2 : 1) : 0), px, T.sy(T.v.minY) - 4);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let y = Math.ceil(T.v.minY / step) * step; y <= T.v.maxY + 1e-9; y += step) {
    const py = Math.round(T.sy(y)) + 0.5;
    ctx.beginPath(); ctx.moveTo(T.sx(T.v.minX), py); ctx.lineTo(T.sx(T.v.maxX), py); ctx.stroke();
    ctx.fillText(num(y, step < 1 ? (step < 0.1 ? 2 : 1) : 0), T.sx(T.v.minX) - 6, py);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText('m', T.sx(T.v.minX) - 30, T.sy(T.v.minY) - 4);

  // Arealet: rektanglet omkring ankrene (gatewayen holder positionerne inden for det)
  const box = T.box;
  if (box) {
    const x0 = T.sx(box.minX), y0 = T.sy(box.minY), x1 = T.sx(box.maxX), y1 = T.sy(box.maxY);
    ctx.fillStyle = colors.area;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = colors.axis;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.setLineDash([]);
    ctx.fillStyle = colors.text2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(`Areal ${num(box.maxX - box.minX)} × ${num(box.maxY - box.minY)} m`, (x0 + x1) / 2, y1 + 8);
  }

  // Heatmap: antal positioner pr. celle (hver position ≈ 2 s ophold)
  const showHeat  = state.view !== 'trails';
  const showTrail = state.view !== 'heat';
  if (showHeat) drawHeat(ctx, T, series);

  // Ruter: nyeste del er stærkest, ældre falmer
  const span = Math.max(1, t - range.from);
  if (showTrail) {
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [id, list] of series) {
      const dim = state.focus && state.focus !== id;
      ctx.strokeStyle = deviceColor(id);
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1], b = list[i];
        if (b.ts - a.ts > GAP_S) continue;
        const age = (t - b.ts) / span;
        ctx.globalAlpha = (1 - 0.82 * age) * (dim ? 0.12 : 1);
        ctx.beginPath(); ctx.moveTo(T.sx(a.x), T.sy(a.y)); ctx.lineTo(T.sx(b.x), T.sy(b.y)); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (!dim) for (const p of list) targets.push({ kind: 'point', x: T.sx(p.x), y: T.sy(p.y), p });
    }
  }

  // Ankre
  for (const a of shownLayout?.anchors || []) {
    const x = T.sx(a.x), y = T.sy(a.y), r = 6;
    ctx.lineWidth = 2;
    ctx.strokeStyle = colors.text;
    ctx.fillStyle = a.online ? colors.text : colors.surface;
    if (!a.online) ctx.setLineDash([2, 2]);
    ctx.beginPath(); ctx.rect(x - r, y - r, r * 2, r * 2); ctx.fill(); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = colors.text;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = a.y <= (box ? (box.minY + box.maxY) / 2 : 0) ? 'bottom' : 'top';
    ctx.fillText(`A${a.id}`, x, ctx.textBaseline === 'bottom' ? y - r - 4 : y + r + 4);
    targets.push({ kind: 'anchor', x, y, a, boost: 4 });
  }

  // Hvor enhederne er nu (ved tidspunktet)
  ctx.font = '12px system-ui, sans-serif';
  for (const [id, list] of series) {
    const p = list.at(-1);
    if (!p || (state.focus && state.focus !== id)) continue;
    const active = t - p.ts <= ACTIVE_S;
    const x = T.sx(p.x), y = T.sy(p.y);
    ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fillStyle = colors.surface; ctx.fill();        // 2 px ring i baggrundsfarven
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2);
    if (active) { ctx.fillStyle = deviceColor(id); ctx.fill(); }
    else { ctx.lineWidth = 2; ctx.strokeStyle = deviceColor(id); ctx.stroke(); }
    if (active || state.focus === id) {              // navn kun på aktive (ellers drukner kortet i tekst)
      ctx.fillStyle = colors.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(deviceName(id), x + 10, y);
    }
    targets.push({ kind: 'point', x, y, p, boost: 6 });
  }

  const empty = state.loaded && ![...series.values()].some(l => l.length);
  $('mapEmpty').hidden = !empty;
  if (empty) {
    const last = state.positions.at(-1)?.ts;
    $('mapEmpty').textContent = last
      ? `Ingen positioner i perioden. Sidste data: ${clock(last, !sameDay(last, Date.now() / 1000))}. Vælg "Alt" for at se dem.`
      : 'Ingen positioner endnu';
  }
}

function drawHeat(ctx, T, series) {
  const b = T.dataBox;
  const cell = niceStep(Math.max(b.maxX - b.minX, b.maxY - b.minY, 1) / 24, [0.1, 0.2, 0.25, 0.5, 1, 2, 5]);
  const nx = Math.max(1, Math.ceil((b.maxX - b.minX) / cell - 1e-6));   // - 1e-6: 2,0 / 0,1 må ikke blive 21 celler
  const ny = Math.max(1, Math.ceil((b.maxY - b.minY) / cell - 1e-6));
  const x0 = b.minX - (nx * cell - (b.maxX - b.minX)) / 2;   // centrér gitteret over arealet
  const y0 = b.minY - (ny * cell - (b.maxY - b.minY)) / 2;
  const counts = new Uint32Array(nx * ny);
  let max = 0;
  for (const [id, list] of series) {
    if (state.focus && state.focus !== id) continue;
    for (const p of list) {
      const i = Math.min(nx - 1, Math.max(0, Math.floor((p.x - x0) / cell)));
      const j = Math.min(ny - 1, Math.max(0, Math.floor((p.y - y0) / cell)));
      const c = ++counts[j * nx + i];
      if (c > max) max = c;
    }
  }
  view.heat = { x0, y0, cell, nx, ny, counts, max };
  $('legendMax').textContent = max ? duration(max * SAMPLE_S) : '–';
  if (!max) return;

  const px = cell * T.s, gap = px > 8 ? 1 : 0;
  ctx.globalAlpha = state.view === 'both' ? 0.6 : 1;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = counts[j * nx + i];
    if (!c) continue;
    ctx.fillStyle = heatColor(c / max);
    ctx.fillRect(T.sx(x0 + i * cell) + gap / 2, T.sy(y0 + j * cell) + gap / 2, px - gap, px - gap);
  }
  ctx.globalAlpha = 1;
}

// ---------- Tegning: tidslinje ----------
let tl = null;
function drawTimeline(range, t) {
  const { ctx, W, H } = setupCanvas($('timeline'));
  const labelH = 18, top = 6, plotH = H - labelH - top;
  const n = Math.max(20, Math.min(160, Math.floor(W / 7)));
  const bucket = (range.to - range.from) / n;
  const counts = new Array(n).fill(0);
  for (const p of slice(range.from, range.to)) {
    if (!shown(p.id) || (state.focus && state.focus !== p.id)) continue;
    counts[Math.min(n - 1, Math.floor((p.ts - range.from) / bucket))]++;
  }
  const max = Math.max(1, ...counts);
  const bw = W / n;
  const tx = ts => (ts - range.from) / (range.to - range.from) * W;
  tl = { range, n, bucket, counts, bw };

  // Søjler (2 px mellemrum), efter tidspunktet tonet ned
  for (let i = 0; i < n; i++) {
    if (!counts[i]) continue;
    const h = Math.max(2, counts[i] / max * plotH);
    const x = i * bw + 1, w = Math.max(1, bw - 2);
    ctx.globalAlpha = range.from + (i + 0.5) * bucket > t ? 0.3 : 1;
    ctx.fillStyle = colors.accent;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x, top + plotH - h, w, h, [Math.min(2, w / 2), Math.min(2, w / 2), 0, 0]) : ctx.rect(x, top + plotH - h, w, h);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = colors.axis;
  ctx.fillRect(0, top + plotH, W, 1);

  // Tidsakse
  const withDate = !sameDay(range.from, range.to);
  ctx.fillStyle = colors.text2;
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'bottom';
  const ticks = Math.max(2, Math.min(6, Math.floor(W / 120)));
  for (let k = 0; k <= ticks; k++) {
    const ts = range.from + (range.to - range.from) * k / ticks;
    ctx.textAlign = k === 0 ? 'left' : k === ticks ? 'right' : 'center';
    ctx.fillText(shortClock(ts, withDate), tx(ts), H);
  }

  // Tidspunktet
  const x = Math.min(W - 1, Math.max(1, tx(t)));
  ctx.fillStyle = colors.text;
  ctx.fillRect(x - 1, top - 4, 2, plotH + 4);
  ctx.beginPath(); ctx.arc(x, top - 1, 4, 0, Math.PI * 2); ctx.fill();
}

// ---------- Sidepanel ----------
function renderSide(range, t, series) {
  // Nøgletal
  let active = 0;
  for (const [, list] of series) if (list.length && t - list.at(-1).ts <= ACTIVE_S) active++;
  $('statActive').textContent = active;
  $('statActive').previousElementSibling.textContent = state.playhead == null && range.live ? 'Aktive nu' : `Aktive kl. ${shortClock(t)}`;
  let count = 0;
  for (const list of series.values()) count += list.length;
  $('statCount').textContent = count.toLocaleString('da-DK');
  const box = anchorBox();
  $('statArea').textContent = box ? `${num(box.maxX - box.minX, 1)} × ${num(box.maxY - box.minY, 1)} m` : '–';
  const L = shownLayout;
  const anchors = L?.anchors || [];
  $('statAnchors').textContent = L?.source === 'gateway'
    ? `${anchors.filter(a => a.online).length} / ${anchors.length}` : '–';

  // Opstilling
  if (L) {
    $('layoutSource').textContent = {
      gateway:  `Meldt af gatewayen${L.updated ? ` kl. ${shortClock(L.updated, !sameDay(L.updated, Date.now() / 1000))}` : ''}: ${L.count} ankre${L.spacing ? `, ${num(L.spacing)} m mellem naboer` : ''}.`,
      estimate: `Gatewayen har ikke meldt opstillingen. Arealet er skønnet ud fra positionerne, fordi gatewayen holder dem inden for ankrene: ${L.count} ankre (fra config.h) med ca. ${num(L.spacing)} m mellem naboer.`,
      config:   `Gatewayen har ikke meldt opstillingen endnu. Viser startværdien fra config.h: ${L.count} ankre, ${num(L.spacing)} m.`,
    }[L.source];
    const ul = $('anchorList');
    ul.replaceChildren(...L.anchors.map(a => {
      const li = document.createElement('li');
      const pos = document.createElement('span');
      pos.textContent = `A${a.id}  (${num(a.x)}, ${num(a.y)})${a.own ? ' · egen position' : ''}`;
      const st = document.createElement('span');
      st.className = 'state' + (a.online === true ? ' on' : a.online === false ? ' off' : '');
      st.textContent = a.online === true ? 'online' : a.online === false ? 'mangler' : L.source === 'estimate' ? 'skønnet' : 'forventet';
      li.append(pos, st);
      return li;
    }));
  }

  if (!state.editing) renderDevices(range, t);
  if (state.showTable) renderTable(range, t);
}

function renderDevices(range, t) {
  const ul = $('deviceList');
  const inRange = new Map();
  for (const p of slice(range.from, t)) inRange.set(p.id, (inRange.get(p.id) || 0) + 1);
  const now = Date.now() / 1000;
  // Flest positioner først. Enheder under grænsen (støj) vises ikke, men tælles
  const ids = state.order.filter(id => state.devices.get(id).total >= state.minPoints)
    .sort((a, b) => state.devices.get(b).total - state.devices.get(a).total);
  const noise = state.order.length - ids.length;
  $('noiseNote').textContent = noise
    ? `${noise} ${noise === 1 ? 'enhed' : 'enheder'} med under ${state.minPoints} positioner er skjult.` : '';
  if (!ids.length) {
    const li = document.createElement('li');
    li.className = 'empty-row';
    li.textContent = !state.loaded ? 'Henter…'
      : noise ? 'Ingen enheder over grænsen. Sæt "Min. positioner" ned for at se dem.'
      : 'Ingen enheder endnu. Tjek at mobilen er på wi-fi og har skærmen tændt.';
    ul.replaceChildren(li);
    return;
  }
  ul.replaceChildren(...ids.map(id => {
    const d = state.devices.get(id);
    const li = document.createElement('li');
    li.dataset.id = id;
    li.classList.toggle('off', state.hidden.has(id));
    li.classList.toggle('focus', state.focus === id);

    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !state.hidden.has(id);
    box.setAttribute('aria-label', `Vis ${deviceName(id)}`);
    box.addEventListener('change', () => {
      if (box.checked) state.hidden.delete(id); else state.hidden.add(id);
      save('hidden', [...state.hidden]);
      render();
    });

    const key = document.createElement('span');
    key.className = 'key';
    key.style.background = deviceColor(id);

    const name = document.createElement('span');
    name.className = 'dev-name' + (state.names[id] ? '' : ' mono');
    name.textContent = deviceName(id);
    name.title = `${id} · ${d.total.toLocaleString('da-DK')} positioner i alt${d.slot < 0 ? ' (grå: kun de 8 største enheder får farve)' : ''}`;
    name.addEventListener('dblclick', () => startRename(name, id));

    const meta = document.createElement('span');
    meta.className = 'dev-meta';
    meta.textContent = `${(inRange.get(id) || 0).toLocaleString('da-DK')} · ${ago(now - d.last)}`;
    meta.title = 'Positioner i perioden · sidst set';

    li.append(box, key, name, meta);
    return li;
  }));
}

function startRename(span, id) {
  state.editing = true;
  const input = document.createElement('input');
  input.value = state.names[id] || '';
  input.placeholder = id.slice(0, 6);
  input.maxLength = 24;
  span.replaceChildren(input);
  input.focus();
  const done = keep => {
    state.editing = false;
    if (keep) {
      const v = input.value.trim();
      if (v) state.names[id] = v; else delete state.names[id];
      save('names', state.names);
    }
    render();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
  input.addEventListener('blur', () => { if (state.editing) done(true); });
}

function renderTable(range, t) {
  const rows = slice(range.from, t).filter(p => shown(p.id));
  const withDate = !sameDay(range.from, range.to);
  $('tableSub').textContent = rows.length > MAX_TABLE_ROWS
    ? `Viser de nyeste ${MAX_TABLE_ROWS} af ${rows.length.toLocaleString('da-DK')}` : `${rows.length} positioner`;
  $('tableBody').replaceChildren(...rows.slice(-MAX_TABLE_ROWS).reverse().map(p => {
    const tr = document.createElement('tr');
    for (const [text, cls] of [[clock(p.ts, withDate)], [deviceName(p.id)], [num(p.x), 'num'], [num(p.y), 'num'], [String(p.anchors), 'num']]) {
      const td = document.createElement('td');
      td.textContent = text;
      if (cls) td.className = cls;
      tr.append(td);
    }
    return tr;
  }));
}

// ---------- Samlet tegning ----------
let lastSide = 0;
function render(sideToo = true) {
  if (!colors) readColors();
  shownLayout = effectiveLayout();
  const range = currentRange();
  const t = playheadTime(range);
  const series = visibleSeries(range, t);
  drawMap(range, t, series);
  drawTimeline(range, t);
  $('playheadLabel').textContent = (state.playhead == null && range.live ? 'Nu · ' : '') + clock(t, !sameDay(t, Date.now() / 1000));
  $('heatLegend').hidden = state.view === 'trails';
  $('mapSub').textContent = {
    trails: 'Ruter i perioden. Nyeste del er stærkest, ældre falmer. Tom prik = ikke set de sidste 30 s.',
    heat:   'Hvor enhederne har opholdt sig mest i perioden. Hver position svarer til ca. 2 s.',
    both:   'Heatmap med ruterne ovenpå.',
  }[state.view];
  if (sideToo || Date.now() - lastSide > 1000) { renderSide(range, t, series); lastSide = Date.now(); }
}
let pending = false;
function scheduleRender() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; render(); });
}

// ---------- Hover ----------
const tip = $('tooltip');
function showTip(e, build) {
  tip.replaceChildren();
  build(tip);
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function row(text, color) {
  const r = el('div', 'tt-row');
  if (color) { const k = el('span', 'tt-key'); k.style.background = color; r.append(k); }
  r.append(el('span', null, text));
  return r;
}

$('map').addEventListener('pointermove', e => {
  if (!view) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  let best = null, bestD = 14;                      // mål er større end selve prikken
  for (const tg of view.targets) {
    const d = Math.hypot(tg.x - mx, tg.y - my) - (tg.boost || 0);
    if (d < bestD) { bestD = d; best = tg; }
  }
  if (best?.kind === 'point') {
    const p = best.p;
    return showTip(e, t => {
      t.append(el('div', 'tt-value', `(${num(p.x)}, ${num(p.y)}) m`));
      t.append(row(deviceName(p.id), deviceColor(p.id)));
      t.append(row(clock(p.ts, !sameDay(p.ts, Date.now() / 1000))));
      t.append(row(`${p.anchors} ankre bag beregningen`));
      if (p.rawX != null) t.append(row(`Rå måling (${num(p.rawX)}, ${num(p.rawY)})`));
    });
  }
  if (best?.kind === 'anchor') {
    const a = best.a;
    return showTip(e, t => {
      t.append(el('div', 'tt-value', `A${a.id}`));
      t.append(row(`(${num(a.x)}, ${num(a.y)}) m${a.own ? ', egen position' : ''}`));
      t.append(row(a.online === true ? 'Online' : a.online === false ? 'Mangler (ikke hørt af gatewayen)' : 'Forventet position (config.h)'));
    });
  }
  const h = view.heat;
  if (h && state.view !== 'trails') {
    const wx = view.T.wx(mx), wy = view.T.wy(my);
    const i = Math.floor((wx - h.x0) / h.cell), j = Math.floor((wy - h.y0) / h.cell);
    if (i >= 0 && j >= 0 && i < h.nx && j < h.ny && h.counts[j * h.nx + i]) {
      const c = h.counts[j * h.nx + i];
      return showTip(e, t => {
        t.append(el('div', 'tt-value', `≈ ${duration(c * SAMPLE_S)}`));
        t.append(row(`${c.toLocaleString('da-DK')} positioner`));
        t.append(row(`Celle x ${num(h.x0 + i * h.cell)}–${num(h.x0 + (i + 1) * h.cell)}, y ${num(h.y0 + j * h.cell)}–${num(h.y0 + (j + 1) * h.cell)} m`));
      });
    }
  }
  tip.hidden = true;
});
$('map').addEventListener('pointerleave', () => { tip.hidden = true; });

// Tidslinje: hover viser intervallet, klik/træk vælger tidspunkt
const timeline = $('timeline');
let dragging = false;
function timeAt(e) {
  const rect = timeline.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  return { f, ts: tl.range.from + f * (tl.range.to - tl.range.from) };
}
function seek(e) {
  const { f, ts } = timeAt(e);
  stopPlaying();
  state.playhead = f > 0.995 && tl.range.live ? null : ts;
  render();
}
timeline.addEventListener('pointerdown', e => { if (!tl) return; dragging = true; timeline.setPointerCapture(e.pointerId); seek(e); });
timeline.addEventListener('pointerup', () => { dragging = false; });
timeline.addEventListener('pointermove', e => {
  if (!tl) return;
  if (dragging) { seek(e); tip.hidden = true; return; }
  const { f } = timeAt(e);
  const i = Math.min(tl.n - 1, Math.floor(f * tl.n));
  const from = tl.range.from + i * tl.bucket, to = from + tl.bucket;
  const ids = new Set();
  for (const p of slice(from, to)) if (shown(p.id)) ids.add(p.id);
  const withDate = !sameDay(tl.range.from, tl.range.to);
  showTip(e, t => {
    t.append(el('div', 'tt-value', `${tl.counts[i].toLocaleString('da-DK')} positioner`));
    t.append(row(`${clock(from, withDate)} – ${clock(to)}`));
    t.append(row(`${ids.size} ${ids.size === 1 ? 'enhed' : 'enheder'}`));
  });
});
timeline.addEventListener('pointerleave', () => { tip.hidden = true; });

// ---------- Afspilning ----------
let lastFrame = 0;
function frame(now) {
  if (!state.playing) return;
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const range = currentRange();
  state.playhead = Math.max(range.from, state.playhead + dt * state.speed);
  if (state.playhead >= range.to) {
    state.playhead = range.live ? null : range.to;
    stopPlaying();
  }
  render(false);
  if (state.playing) requestAnimationFrame(frame);
}
function startPlaying() {
  const range = currentRange();
  if (state.playhead == null || state.playhead >= range.to - 1) state.playhead = range.from;
  state.playing = true;
  $('playBtn').textContent = '❚❚ Pause';
  lastFrame = performance.now();
  requestAnimationFrame(frame);
}
function stopPlaying() {
  state.playing = false;
  $('playBtn').textContent = '▶ Afspil';
}
$('playBtn').addEventListener('click', () => (state.playing ? stopPlaying() : startPlaying()));
$('speedSelect').addEventListener('change', e => { state.speed = Number(e.target.value); });
$('liveBtn').addEventListener('click', () => { stopPlaying(); state.playhead = null; render(); });

// ---------- Filtre ----------
function toLocalInput(ts) {
  const d = new Date(ts * 1000);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}
function syncButtons() {
  for (const b of $('rangeButtons').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.range === state.range);
  for (const b of $('viewButtons').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.view === state.view);
  $('customRange').hidden = state.range !== 'custom';
  $('smoothSelect').value = String(state.smooth);
  $('minPointsSelect').value = String(state.minPoints);
  $('tableBtn').setAttribute('aria-pressed', state.showTable);
  $('tableBtn').textContent = state.showTable ? 'Skjul tabel' : 'Vis tabel';
  $('tableCard').hidden = !state.showTable;
  $('themeBtn').textContent = `Tema: ${{ auto: 'auto', light: 'lyst', dark: 'mørkt' }[state.theme]}`;
}
$('rangeButtons').addEventListener('click', e => {
  const r = e.target.closest('button')?.dataset.range;
  if (!r) return;
  if (r === 'custom' && !state.custom) {
    const cur = currentRange();
    state.custom = { from: Math.floor(cur.from), to: Math.floor(cur.to) };
  }
  state.range = r;
  if (r === 'custom') { $('fromInput').value = toLocalInput(state.custom.from); $('toInput').value = toLocalInput(state.custom.to); }
  stopPlaying();
  state.playhead = null;
  save('range', r);
  syncButtons();
  render();
});
for (const id of ['fromInput', 'toInput']) {
  $(id).addEventListener('change', () => {
    const from = new Date($('fromInput').value).getTime() / 1000;
    const to   = new Date($('toInput').value).getTime() / 1000;
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    state.custom = { from: Math.min(from, to), to: Math.max(from, to) };
    state.playhead = null;
    save('custom', state.custom);
    render();
  });
}
$('viewButtons').addEventListener('click', e => {
  const v = e.target.closest('button')?.dataset.view;
  if (!v) return;
  state.view = v;
  save('view', v);
  syncButtons();
  render();
});
$('smoothSelect').addEventListener('change', e => { state.smooth = Number(e.target.value); save('smooth', state.smooth); render(); });
$('minPointsSelect').addEventListener('change', e => {
  state.minPoints = Number(e.target.value);
  save('minPoints', state.minPoints);
  extentCache = { n: -1, e: null };                  // støj-grænsen påvirker skønnet over arealet
  render();
});
$('tableBtn').addEventListener('click', () => { state.showTable = !state.showTable; syncButtons(); render(); });
// Fremhæv en enhed: lyttes på listen, fordi rækkerne bygges om hvert sekund
$('deviceList').addEventListener('pointerover', e => {
  const id = e.target.closest('li[data-id]')?.dataset.id || null;
  const next = id && shown(id) ? id : null;
  if (next !== state.focus) {
    state.focus = next;
    for (const li of $('deviceList').children) li.classList.toggle('focus', li.dataset.id === next);
    render(false);
  }
});
$('deviceList').addEventListener('pointerleave', () => { if (state.focus) { state.focus = null; render(false); } });
$('showAll').addEventListener('click', () => { state.hidden.clear(); save('hidden', []); render(); });
$('hideAll').addEventListener('click', () => { state.hidden = new Set(state.order); save('hidden', state.order); render(); });

function applyTheme() {
  if (state.theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = state.theme;
  readColors();
}
$('themeBtn').addEventListener('click', () => {
  state.theme = { auto: 'light', light: 'dark', dark: 'auto' }[state.theme];
  save('theme', state.theme);
  applyTheme();
  syncButtons();
  render();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readColors(); render(); });
new ResizeObserver(() => scheduleRender()).observe($('mapWrap'));
new ResizeObserver(() => scheduleRender()).observe(timeline);

// ---------- Status ----------
function showStatus(s) {
  state.status = s;
  const box = $('status');
  box.dataset.state = s.connected ? (s.fallback ? 'wait' : 'ok')      // gul = kører på HTTP-fallbacken
                    : /fejl|mangler|kunne ikke|ingen/i.test(s.message) ? 'error' : 'wait';
  box.querySelector('.status-text').textContent = s.message;
  box.title = s.message;
  if (s.mode) $('subtitle').textContent = s.mode === 'demo' ? 'Demo med opdigtede enheder' : s.topic ? `Positioner fra ${s.topic}` : 'Positioner fra gatewayen';
}

// ---------- Topic ----------
async function refreshTopics() {
  try {
    const data = await (await fetch('/api/topics')).json();
    $('topicPicker').hidden = data.demo;
    if (data.demo) return;
    const select = $('topicSelect');
    const list = data.topics.includes(data.current) || !data.current ? data.topics : [data.current, ...data.topics];
    select.replaceChildren(...(data.current ? [] : [new Option('Vælg…', '')]), ...list.map(t => new Option(t, t)));
    select.value = data.current || '';
  } catch {}
}
$('topicSelect').addEventListener('focus', refreshTopics);  // nye grupper dukker op uden genindlæsning
$('topicSelect').addEventListener('change', async e => {
  const topic = e.target.value;
  if (!topic) return;
  try {
    const res = await fetch('/api/topic', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic }),
    });
    if (!res.ok) throw new Error((await res.json()).error || res.status);
  } catch (err) {
    showStatus({ connected: false, message: `Kunne ikke skifte topic: ${err.message}` });
  }
});

// ---------- Hvor live er det? ----------
// Forsinkelse = nu minus tidspunktet, gatewayen regnede positionen ud (ts, NTP-tid).
// ts er i hele sekunder (rundet ned), så der trækkes et halvt sekund fra. Medianen af de seneste viser det typiske.
const delays = [];
function trackLatency(p) {
  const now = Date.now() / 1000;
  const d = now - p.ts - 0.5;
  if (d < -5 || d > 120) return;                     // gammel historik eller forkert ur: tæller ikke
  delays.push({ at: now, d });
  if (delays.length > 40) delays.shift();
  showLatency();
}
function showLatency() {
  const now = Date.now() / 1000;
  while (delays.length && now - delays[0].at > 60) delays.shift();
  const el = $('latency');
  el.hidden = !delays.length;
  if (!delays.length) return;
  const sorted = delays.map(x => x.d).sort((a, b) => a - b);
  const median = Math.max(0, sorted[Math.floor(sorted.length / 2)]);
  el.textContent = `ca. ${num(median, 1)} s bagud`;
  el.title = `Fra gatewayen regnede positionen ud, til den kom frem her (median af de seneste ${sorted.length}). `
           + 'Hertil kommer ankrenes måleperiode på ca. 2 s, som ikke kan måles herfra.';
}

// ---------- Historik ----------
let loadToken = 0, buffered = [];
async function loadPositions() {
  const token = ++loadToken;
  state.loaded = false;
  buffered = [];
  try {
    const data = await (await fetch('/api/positions')).json();
    if (token !== loadToken) return;                 // et nyere kald er i gang
    state.positions = data.positions;
    state.devices = new Map();
    state.order = [];
    for (const p of state.positions) registerDevice(p);
    assignSlots();
    extentCache = { n: -1, e: null };
    const seen = new Set(state.positions.map(p => `${p.id}|${p.ts}`));
    for (const p of buffered) if (!seen.has(`${p.id}|${p.ts}`)) addPosition(p);
  } catch (err) {
    showStatus({ connected: false, message: `Kunne ikke hente historik: ${err.message}` });
  }
  if (token !== loadToken) return;
  state.loaded = true;
  render();
}

// ---------- Start ----------
function start() {
  applyTheme();
  syncButtons();
  render();

  const stream = new EventSource('/api/stream');
  stream.addEventListener('status', e => showStatus(JSON.parse(e.data)));
  stream.addEventListener('layout', e => { state.layout = JSON.parse(e.data); scheduleRender(); });
  stream.addEventListener('position', e => {
    const p = JSON.parse(e.data);
    trackLatency(p);
    if (!state.loaded) buffered.push(p);
    else { addPosition(p); if (!state.playing) scheduleRender(); }
  });
  stream.addEventListener('reset', () => {           // nyt topic: start forfra
    stopPlaying();
    state.playhead = null;
    state.focus = null;
    state.positions = [];
    state.devices = new Map();
    state.order = [];
    refreshTopics();
    loadPositions();
  });
  stream.addEventListener('reload', () => loadPositions());   // mange nye positioner på én gang (fx historik)
  stream.addEventListener('open', () => { refreshTopics(); loadPositions(); });   // også efter genstart af serveren
  stream.addEventListener('error', () => showStatus({ connected: false, message: 'Mistet forbindelsen til den lokale server – kører npm start stadig?' }));

  setInterval(() => {                                // live: perioden glider, "sidst set" opdateres
    showLatency();
    if (state.playing) return;
    if (currentRange().live || state.playhead != null) render();
  }, 1000);
}
start();
