// Serverrum-dashboard: henter /api/* og tegner uden eksterne biblioteker.
'use strict';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const num = (v, d = 1) => v == null ? '–' : v.toLocaleString('da-DK', { minimumFractionDigits: d, maximumFractionDigits: d });
const clock = (t) => new Date(t).toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' });
const short = (t) => new Date(t).toLocaleString('da-DK', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const stamp = (t) => new Date(t).toLocaleString('da-DK', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const ago = (s) => s == null ? '' : s < 90 ? `${Math.round(s)} s siden` : s < 5400 ? `${Math.round(s / 60)} min siden` : `${(s / 3600).toLocaleString('da-DK', { maximumFractionDigits: 1 })} t siden`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const ICON = {
  ok: '<svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="var(--good)"/><path d="M4.5 8.2l2.3 2.3 4.7-4.9" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  bad: '<svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1l7 13H1z" fill="var(--critical)"/><path d="M8 6v4" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/><circle cx="8" cy="12" r="1" fill="#fff"/></svg>',
  warn: '<svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1l7 13H1z" fill="var(--warning)"/><path d="M8 6v4" stroke="#191919" stroke-width="1.8" stroke-linecap="round"/><circle cx="8" cy="12" r="1" fill="#191919"/></svg>',
  idle: '<svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="var(--other)" stroke-width="1.6"/></svg>',
};

let status = null;
let hours = 24;
let points = [];

async function api(path, opts) {
  const r = await fetch(path, opts);
  const body = await r.json();
  if (!r.ok) throw Object.assign(new Error(body.error || r.statusText), { status: r.status });
  return body;
}

// ---------- Status-felter ----------
function renderStatus(s) {
  status = s;
  $('device').textContent = s.device_id;
  $('demo').hidden = !s.demo;

  const hb = s.heartbeat;
  const hbEl = $('heartbeat');
  const net = s.network || 'TTN';
  const MQTT_TEXT = { off: `${net} ikke forbundet: opsætning mangler`, connecting: `Forbinder til ${net}…`, error: `${net} afviste login: tjek nøglen` };
  if (MQTT_TEXT[s.mqtt]) hbEl.innerHTML = `${s.mqtt === 'connecting' ? ICON.idle : ICON.warn} ${MQTT_TEXT[s.mqtt]}`;
  else if (hb.ok == null) hbEl.innerHTML = `${ICON.idle} Ingen målinger endnu`;
  else if (hb.ok) hbEl.innerHTML = `${ICON.ok} Online · sidste uplink ${ago(hb.age_s)}`;
  else hbEl.innerHTML = `${ICON.bad} Ingen uplink i ${Math.round(hb.age_s / 60)} min (grænse ${Math.round(hb.timeout_s / 60)} min)`;

  $('temp').textContent = s.latest ? `${num(s.latest.temperature, 1)} °C` : '–';
  if (s.sensor && !s.sensor.ok) {
    $('temp-age').innerHTML = `${ICON.warn} Sensorfejl: ${esc(s.sensor.error ?? 'ingen gyldig måling')}`
      + (s.latest ? `<br>Sidste gyldige måling ${clock(s.latest.received_at)}` : '');
  } else {
    $('temp-age').textContent = s.latest ? `målt ${clock(s.latest.received_at)} · ${ago(hb.age_s)}` : 'ingen målinger';
  }

  const a = s.alarm;
  const pendingAlarm = s.downlinks.pending.find((d) => d.f_port === 1);
  $('alarm').className = `status${a.state ? ' on' : ''}`;
  $('alarm').innerHTML = a.state ? `${ICON.bad} TIL` : `${ICON.ok} FRA`;
  $('alarm-sub').textContent = pendingAlarm
    ? `venter på næste uplink, før LED'en skifter`
    : `TIL ved ${num(a.on_at, 0)} °C, FRA under ${num(a.off_below, 0)} °C`;

  const iv = s.interval;
  const pendingIv = s.downlinks.pending.find((d) => d.f_port === 2);
  $('interval').textContent = `${iv.configured_s} s`;
  $('seconds').min = iv.min_s;
  $('interval-sub').textContent = [
    iv.measured_s ? `målt ${iv.measured_s} s` : null,
    `${num(iv.airtime_per_day_s, 0)} af ${iv.budget_s} s airtime/døgn${iv.airtime_per_day_s > iv.budget_s ? ` (over ${iv.budget_name})` : ''}`,
    pendingIv ? `${pendingIv.value} s venter` : null,
  ].filter(Boolean).join(' · ');

  const dl = s.downlinks;
  $('downlinks').textContent = dl.limit == null ? `${dl.used_24h}` : `${dl.used_24h} / ${dl.limit}`;
  $('downlinks-sub').textContent = [
    dl.pending.length ? `${dl.pending.length} venter i kø hos ${s.network || 'TTN'}` : 'ingen i kø',
    dl.limit == null ? 'ingen grænse' : null,
    `intervalskift ${dl.interval_used_24h}${dl.interval_limit == null ? '' : ` / ${dl.interval_limit}`}`,
  ].join(' · ');

  updateCalc();
}

// ---------- Interval ----------
function updateCalc() {
  if (!status) return;
  const s = Number($('seconds').value);
  const iv = status.interval;
  if (!Number.isInteger(s) || s < iv.min_s || s > iv.max_s) {
    $('calc').textContent = `Vælg ${iv.min_s}–${iv.max_s} s.`;
    return;
  }
  const perDay = 86400 / (s + iv.cycle_extra_s);
  const air = perDay * iv.airtime_s;
  const over = air > iv.budget_s;
  $('calc').innerHTML = `${num(perDay, 0)} beskeder/døgn × ${num(iv.airtime_s * 1000, 0)} ms = <strong>${num(air, 0)} s airtime</strong> af ${iv.budget_s} s (${iv.budget_name}). `
    + (over ? `${ICON.warn} For meget. Mindst ${Math.ceil(86400 * iv.airtime_s / iv.budget_s - iv.cycle_extra_s)} s overholder grænsen.` : `${ICON.ok} Inden for grænsen.`);
}

$('seconds').addEventListener('input', updateCalc);
$('interval-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('iv-msg');
  const btn = e.submitter;
  btn.disabled = true;
  try {
    const r = await api('/api/interval', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seconds: Number($('seconds').value) }),
    });
    msg.className = 'msg';
    msg.textContent = r.message;
    refresh();
  } catch (err) {
    msg.className = 'msg err';
    msg.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

// ---------- Graf ----------
function niceStep(range, target) {
  const raw = range / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
}
const TIME_STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440].map((m) => m * 60000);

function el(name, attrs, parent) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

function renderChart() {
  const box = $('chart');
  box.innerHTML = '';
  if (!points.length) {
    box.innerHTML = '<div class="empty">Ingen målinger i perioden</div>';
    return;
  }
  const data = points.map(([t, v]) => ({ t: Date.parse(t), v }));
  const W = Math.max(box.clientWidth, 320), H = 300;
  const m = { l: 40, r: 70, t: 14, b: 26 };
  const now = Date.now();
  const x0 = now - hours * 3600e3, x1 = now;
  const a = status?.alarm ?? { on_at: 27, off_below: 26 };
  let lo = Math.min(...data.map((d) => d.v), a.off_below - 1);
  let hi = Math.max(...data.map((d) => d.v), a.on_at + 1);
  const yStep = niceStep(hi - lo, 5);
  lo = Math.floor(lo / yStep) * yStep;
  hi = Math.ceil(hi / yStep) * yStep;
  const X = (t) => m.l + (t - x0) / (x1 - x0) * (W - m.l - m.r);
  const Y = (v) => H - m.b - (v - lo) / (hi - lo) * (H - m.t - m.b);

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Temperatur de seneste ${hours} timer` }, box);

  // gitter og y-akse
  for (let v = lo; v <= hi + 1e-9; v += yStep) {
    el('line', { class: v === lo ? 'baseline' : 'grid', x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }, svg);
    el('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, svg).textContent = num(v, yStep < 1 ? 1 : 0);
  }

  // x-akse
  const tStep = TIME_STEPS.find((s) => (x1 - x0) / s <= 7) ?? 86400e3;
  const tz = new Date().getTimezoneOffset() * 60000;
  for (let t = Math.ceil((x0 - tz) / tStep) * tStep + tz; t <= x1; t += tStep) {
    const d = new Date(t);
    const label = tStep >= 86400e3 || (d.getHours() === 0 && d.getMinutes() === 0)
      ? d.toLocaleDateString('da-DK', { weekday: 'short', day: 'numeric' })
      : clock(t);
    el('text', { x: X(t), y: H - 8, 'text-anchor': 'middle' }, svg).textContent = label;
  }

  // alarmgrænser
  for (const [v, cls, text] of [[a.on_at, 'threshold', `TIL ${num(a.on_at, 0)} °C`], [a.off_below, 'threshold off', `FRA ${num(a.off_below, 0)} °C`]]) {
    el('line', { class: cls, x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }, svg);
    el('text', { class: 'threshold-label', x: W - m.r + 6, y: Y(v) + 4 }, svg).textContent = text;
  }

  // linjen brydes, hvor noden har været tavs (mere end 3 × den typiske afstand mellem punkter)
  const diffs = data.slice(1).map((d, i) => d.t - data[i].t).sort((x, y) => x - y);
  const gapMs = 3 * (diffs[diffs.length >> 1] || 60000) + 30000;
  const segs = [[]];
  data.forEach((d, i) => {
    if (i && d.t - data[i - 1].t > gapMs) segs.push([]);
    segs[segs.length - 1].push(d);
  });
  for (const s of segs) {
    const path = s.map((d, i) => `${i ? 'L' : 'M'}${X(d.t).toFixed(1)},${Y(d.v).toFixed(1)}`).join('');
    if (s.length > 1) el('path', { class: 'area', d: `${path}L${X(s.at(-1).t).toFixed(1)},${Y(lo)}L${X(s[0].t).toFixed(1)},${Y(lo)}Z` }, svg);
    el('path', { class: 'line', d: s.length > 1 ? path : `${path}h0.1` }, svg);
  }

  // seneste værdi, direkte mærket
  const last = data.at(-1);
  el('circle', { class: 'end-dot', cx: X(last.t), cy: Y(last.v), r: 4 }, svg);
  const lastY = Math.min(Math.max(Y(last.v) + 4, m.t + 8), H - m.b);
  const nearThreshold = [a.on_at, a.off_below].some((v) => Math.abs(Y(v) - Y(last.v)) < 14);
  if (!nearThreshold) el('text', { class: 'end-label', x: W - m.r + 6, y: lastY }, svg).textContent = `${num(last.v, 1)} °C`;

  // trådkors + tooltip: følger musen og fanger nærmeste måling
  const cross = el('line', { class: 'cross', y1: m.t, y2: H - m.b, visibility: 'hidden' }, svg);
  const dot = el('circle', { class: 'hover-dot', r: 5, visibility: 'hidden' }, svg);
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.hidden = true;
  box.appendChild(tip);
  const hit = el('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: 'transparent', tabindex: 0 }, svg);
  let idx = data.length - 1;
  const show = (i) => {
    idx = Math.max(0, Math.min(data.length - 1, i));
    const d = data[idx];
    const px = X(d.t), py = Y(d.v);
    for (const [k, v] of [['x1', px], ['x2', px]]) cross.setAttribute(k, v);
    dot.setAttribute('cx', px); dot.setAttribute('cy', py);
    cross.setAttribute('visibility', 'visible'); dot.setAttribute('visibility', 'visible');
    tip.innerHTML = `<div class="muted">${stamp(d.t)}</div><strong>${num(d.v, 2)} °C</strong>`;
    tip.hidden = false;
    const scale = box.clientWidth / W;
    const left = px * scale + 12;
    tip.style.left = `${left + tip.offsetWidth > box.clientWidth ? px * scale - tip.offsetWidth - 12 : left}px`;
    tip.style.top = `${Math.max(0, py - 50)}px`;
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
  hit.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    const t = x0 + ((e.clientX - r.left) * W / r.width - m.l) / (W - m.l - m.r) * (x1 - x0);
    let best = 0;
    for (let i = 1; i < data.length; i++) if (Math.abs(data[i].t - t) < Math.abs(data[best].t - t)) best = i;
    show(best);
  });
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('focus', () => show(idx));
  hit.addEventListener('blur', hide);
  hit.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') show(idx - 1);
    else if (e.key === 'ArrowRight') show(idx + 1);
    else return;
    e.preventDefault();
  });
}

function renderPointsTable() {
  const rows = points.slice(-500).reverse().map(([t, v]) =>
    `<tr><td>${stamp(t)}</td><td class="r">${num(v, 2)} °C</td></tr>`).join('');
  $('points').innerHTML = `<table><thead><tr><th>Tid</th><th class="r">Temperatur</th></tr></thead><tbody>${rows}</tbody></table>`
    + (points.length > 500 ? `<p class="muted">Viser de seneste 500 af ${points.length}.</p>` : '');
}

$('range').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  hours = Number(b.dataset.hours);
  for (const x of $('range').children) x.setAttribute('aria-pressed', String(x === b));
  loadSeries();
});
$('table-toggle').addEventListener('click', (e) => {
  const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
  e.currentTarget.setAttribute('aria-pressed', String(on));
  e.currentTarget.textContent = on ? 'Vis graf' : 'Vis tabel';
  $('points').hidden = !on;
  if (on) renderPointsTable();
  $('chart').hidden = on;
});
new ResizeObserver(() => renderChart()).observe($('chart'));

// ---------- Gateways ----------
function renderGateways(g) {
  $('gw-sub').textContent = `${g.uplinks} uplinks de seneste ${hours >= 24 ? `${hours / 24} døgn` : `${hours} t`}`;
  if (!g.gateways.length) {
    $('gateways').innerHTML = '<p class="muted">Ingen uplinks i perioden.</p>';
    return;
  }
  const rows = g.gateways.map((r) => `<tr>
      <td>${esc(r.gateway_id ?? 'ukendt')}</td>
      <td class="r"><span class="bar" style="width:${Math.round(r.share * 60)}px"></span>${num(r.share * 100, 0)} %</td>
      <td class="r">${r.uplinks}</td>
      <td class="r">${num(r.rssi_last, 0)} dBm</td>
      <td class="r">${num(r.rssi_avg, 1)} dBm</td>
      <td class="r">${num(r.rssi_min, 0)} / ${num(r.rssi_max, 0)}</td>
      <td class="r">${num(r.snr_last, 1)} dB</td>
      <td class="r">${num(r.snr_avg, 1)} dB</td>
      <td class="r">${clock(r.last_seen)}</td>
    </tr>`).join('');
  $('gateways').innerHTML = `<table>
    <thead><tr><th>Gateway</th><th class="r">Hørte</th><th class="r">Uplinks</th>
      <th class="r">RSSI seneste</th><th class="r">RSSI gns.</th><th class="r">RSSI min / max</th>
      <th class="r">SNR seneste</th><th class="r">SNR gns.</th><th class="r">Sidst hørt</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

// ---------- Log ----------
const PORT_TEXT = (d) => d.f_port === 1 ? `Alarm ${d.value ? 'TIL' : 'FRA'}` : d.f_port === 2 ? `Interval ${d.value} s` : `Port ${d.f_port}`;
const STATUS_TEXT = { queued: 'venter', sent: 'sendt til noden', replaced: 'erstattet', failed: 'fejlede' };
const EVENT_TEXT = { sensor_error: 'Sensorfejl', sensor_ok: 'Sensoren måler igen', heartbeat_lost: 'Heartbeat mistet', heartbeat_ok: 'Heartbeat igen', downlink_queued: 'I kø', downlink_sent: 'Sendt til noden', downlink_failed: 'Fejlede' };

function renderLog(l) {
  const items = [
    ...l.downlinks.map((d) => ({ t: d.created_at, html: `<strong>${PORT_TEXT(d)}</strong> <span class="badge">${esc(STATUS_TEXT[d.status] ?? d.status)}</span><br><span class="muted">${esc(d.reason ?? '')}${d.status !== 'queued' ? ` · ${STATUS_TEXT[d.status]} ${clock(d.updated_at)}` : ''}</span>` })),
    ...l.events.filter((e) => /^(heartbeat|sensor)_/.test(e.kind)).map((e) => ({ t: e.at, html: `${e.kind === 'heartbeat_lost' ? ICON.bad : e.kind === 'sensor_error' ? ICON.warn : ICON.ok} ${EVENT_TEXT[e.kind]}<br><span class="muted">${esc(e.detail ?? '')}</span>` })),
  ].sort((a, b) => b.t.localeCompare(a.t)).slice(0, 20);
  $('log').innerHTML = items.length
    ? items.map((i) => `<li><span class="muted num">${short(i.t)}</span><span>${i.html}</span></li>`).join('')
    : '<li><span></span><span class="muted">Ingen downlinks endnu.</span></li>';
}

// ---------- Hent data ----------
async function loadSeries() {
  const [t, g] = await Promise.all([api(`/api/temperature?hours=${hours}`), api(`/api/gateways?hours=${hours}`)]);
  points = t.points;
  renderChart();
  renderGateways(g);
  if (!$('points').hidden) renderPointsTable();
  else $('points').innerHTML = '';
}

async function refresh() {
  try {
    const [s, l] = await Promise.all([api('/api/status'), api('/api/log')]);
    renderStatus(s);
    renderLog(l);
  } catch (err) {
    $('heartbeat').innerHTML = `${ICON.bad} Dashboardet kan ikke hente data`;
  }
}

refresh().then(loadSeries);
setInterval(refresh, 10000);
setInterval(loadSeries, 30000);
