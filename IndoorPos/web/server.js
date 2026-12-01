// ===== IndoorPos web: lokal server =====
// Viser positionerne fra en gateway i browseren.
//   MQTT: den primære kilde. Abonnerer direkte på <topic>/position og <topic>/anchors over TLS (port 8883,
//         brokerens certifikat tjekkes mod ca_cert.h). Kræver et login (secrets.h eller settings.json).
//   HTTP: brokerens log, fx http://wilsons.local:8080/elever/marcus/position.jsonl. Intet login. Bruges til
//         historikken (den har MQTT ikke) og som fallback, når MQTT ikke leverer: så hentes nye linjer hvert sekund.
// Indstillingerne findes selv i ../include (config.h, secrets.h, ca_cert.h), så intet skal skrives to gange.
//   npm start                     → topic elever/<MQTT_USER>, eller vælg i browseren
//   npm start -- --topic marcus   → start på elever/marcus
//   npm run demo                  → opdigtede enheder, der går rundt (ingen hardware eller netværk)
//   docker compose up --build     → det samme uden Node og npm på computeren (se compose.yaml)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here      = path.dirname(fileURLToPath(import.meta.url));
const includeIn = path.join(here, '..', 'include');
const publicDir = path.join(here, 'public');
const dataDir   = path.join(here, 'data');
const demo      = process.argv.includes('--demo');
const port      = Number(process.env.PORT || 8080);
const bindTo    = process.env.HOST || '127.0.0.1';   // kun denne computer. I Docker: 0.0.0.0, og compose.yaml åbner kun porten for 127.0.0.1
const POLL_MS       = 1000;                           // fallback: så ofte hentes nye linjer over HTTP (kun de nye bytes)
const POLL_QUIET_MS = 5000;                           // MQTT er forbundet, men tavs: så ofte tjekkes loggen
const MQTT_QUIET_MS = 10000;                          // ingen position over MQTT så længe = MQTT leverer ikke lige nu
const CATCH_UP_MS   = 3000;                           // MQTT er i gang igen: hent hullet fra loggen én gang, så længe efter

// ---------- Indstillinger fra firmwarens filer ----------
function readFile(name) {
  try { return fs.readFileSync(path.join(includeIn, name), 'utf8'); } catch { return ''; }
}
function cString(src, name) {                         // const char* const NAME = "værdi";
  return src.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`))?.[1];
}
function cNumber(src, name) {                         // const int NAME = 4; / const float NAME = 2.0f;
  const m = src.match(new RegExp(`\\b${name}\\s*=\\s*(-?[\\d.]+)f?\\s*;`));
  return m ? Number(m[1]) : undefined;
}
function argValue(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const configH  = readFile('config.h');
const secretsH = readFile('secrets.h');
const caH      = readFile('ca_cert.h');
let   local    = {};                                  // valgfri web/settings.json
try { local = JSON.parse(fs.readFileSync(path.join(here, 'settings.json'), 'utf8')); } catch {}

const settings = {
  host:     process.env.MQTT_HOST     || local.host     || cString(configH, 'MQTT_HOST')     || 'wilsons.local',
  port:     Number(process.env.MQTT_PORT || local.port  || cNumber(configH, 'MQTT_PORT')     || 8883),
  user:     process.env.MQTT_USER     || local.user     || cString(secretsH, 'MQTT_USER'),
  password: process.env.MQTT_PASSWORD || local.password || cString(secretsH, 'MQTT_PASSWORD'),
  ca:       caH.match(/R"PEM\(([\s\S]*?)\)PEM"/)?.[1]?.trim(),
};
const useHttp = !process.argv.includes('--no-http');
settings.http = (process.env.HISTORY_URL || local.history || `http://${settings.host}:8080`).replace(/\/+$/, '');

// "marcus" → elever/marcus, "elever/marcus" eller "/elever/marcus/" → elever/marcus.
// Kun bogstaver, tal, _ . - (topic'et bliver også en URL og et mappenavn).
function topicBase(value) {
  const clean = String(value || '').trim().replace(/^\/+|\/+$/g, '');
  if (!clean) return null;
  const parts = clean.split('/');
  if (parts.some(p => !/^[\p{L}\p{N}_.-]+$/u.test(p) || p === '.' || p === '..'))
    throw new Error(`Ugyldigt topic: ${value} (brug fx marcus eller elever/marcus)`);
  return parts.length > 1 ? clean : `elever/${clean}`;
}
let startTopic;
try {
  startTopic = topicBase(argValue('--topic') || process.env.MQTT_TOPIC || local.topic)
            || (settings.user ? `elever/${settings.user}` : null);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// Opstillingen, indtil gatewayen selv har sendt den (<topic>/anchors)
const defaultCount   = cNumber(configH, 'DEFAULT_ANCHORS')   ?? cNumber(configH, 'ANCHORS')   ?? 4;
const defaultSpacing = cNumber(configH, 'DEFAULT_SPACING_M') ?? cNumber(configH, 'SPACING_M') ?? 2;

// Samme formel som ringPosition() i lib/positioning: ring med uret, A1 øverst til venstre, y nedad
function ringLayout(count, spacing) {
  const radius = spacing / (2 * Math.sin(Math.PI / count));
  const corner = i => {
    const a = -Math.PI / 2 - Math.PI / count + i * 2 * Math.PI / count;
    return { x: radius * Math.cos(a), y: radius * Math.sin(a) };
  };
  const all  = Array.from({ length: count }, (_, i) => corner(i));
  const minX = Math.min(...all.map(p => p.x));
  const minY = Math.min(...all.map(p => p.y));
  return all.map((p, i) => ({
    id: i + 1,
    x: Math.round((p.x - minX) * 1000) / 1000,
    y: Math.round((p.y - minY) * 1000) / 1000,
    online: null,                                    // ukendt: ikke meldt af gatewayen
    own: false,
  }));
}
const defaultLayout = () => ({
  source: 'config', count: defaultCount, spacing: defaultSpacing,
  anchors: ringLayout(defaultCount, defaultSpacing), updated: null,
});

// ---------- Beskeder ----------
// Brokerens log pakker beskeden ind: {"timestamp": ..., "topic": ..., "payload": "{\"id\":...}"}
function unwrap(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return null; }
  if (msg && typeof msg.payload === 'string') { try { return JSON.parse(msg.payload); } catch { return null; } }
  return msg;
}
function cleanPosition(p) {
  if (!p || typeof p.id !== 'string' || !/^[0-9a-f]{1,32}$/i.test(p.id)) return null;
  const ts = Number(p.ts), x = Number(p.x), y = Number(p.y);
  if (!Number.isFinite(ts) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { id: p.id.toLowerCase(), ts, x, y, anchors: Number(p.anchors) || 0 };
}
function cleanLayout(msg) {
  if (!msg || !Array.isArray(msg.anchors)) return null;
  const anchors = msg.anchors
    .map(a => ({ id: Number(a.id), x: Number(a.x), y: Number(a.y), online: a.online !== false, own: !!a.own }))
    .filter(a => Number.isInteger(a.id) && Number.isFinite(a.x) && Number.isFinite(a.y));
  if (!anchors.length) return null;
  return {
    source: 'gateway',
    count: Number(msg.count) || anchors.length,
    spacing: Number(msg.spacing) || null,
    anchors,
    updated: Math.floor(Date.now() / 1000),
  };
}

// ---------- Live til browseren (Server-Sent Events) ----------
const clients = new Set();
let status = { mode: demo ? 'demo' : 'live', connected: false, message: 'Starter…', topic: null, sources: [] };

function send(event, data) {
  const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(text);
}
function setStatus(change) {
  const before = status.message;
  const next = { ...status, ...change };
  if (JSON.stringify(next) === JSON.stringify(status)) return;   // kaldes hvert sekund: send kun ændringer
  status = next;
  send('status', status);
  if (status.message !== before) console.log(`[${status.connected ? 'ok' : '..'}] ${status.message}`);
}

// ---------- Det valgte topic ----------
// Alt, der hører til ét topic. Skiftes der topic, laves et nyt, og gamle svar ignoreres (feed !== f).
let feed = null;

function newFeed(topic) {
  const dir = path.join(dataDir, topic.replace(/[^\p{L}\p{N}_.-]+/gu, '_'));
  return {
    topic, dir,
    positionsFile: path.join(dir, 'positions.jsonl'),
    layoutFile:    path.join(dir, 'layout.json'),
    positions: [],                                   // {id, ts, x, y, anchors}, sorteret efter ts
    keys: new Set(),                                 // "id|ts": samme position kan komme fra både MQTT og HTTP
    layout: defaultLayout(),
    http: { offset: 0, rest: '', ready: false, missing: false, lastOk: null, anchorsAt: 0, newAt: 0 },
    mqttDenied: null,                                // null = intet svar på abonnementet endnu
    mqttAt: 0,                                       // sidste position over MQTT
    catchUpAt: 0,                                    // tidspunkt for ét ekstra HTTP-kald, der lukker et hul
  };
}

function insertSorted(list, p) {                      // næsten altid nyeste: læg bagerst
  let i = list.length;
  while (i > 0 && list[i - 1].ts > p.ts) i--;
  list.splice(i, 0, p);
}

// Tilføj positioner. Returnerer de nye (dubletter springes over). Gemmes lokalt, så de også kan ses offline.
function addPositions(f, raws, { live = true, store = !demo } = {}) {
  const added = [];
  for (const raw of raws) {
    const p = cleanPosition(raw);
    if (!p) continue;
    const key = `${p.id}|${p.ts}`;
    if (f.keys.has(key)) continue;
    f.keys.add(key);
    insertSorted(f.positions, p);
    added.push(p);
  }
  if (!added.length) return added;
  if (store) fs.appendFile(f.positionsFile, added.map(p => JSON.stringify(p)).join('\n') + '\n', () => {});
  if (f === feed) {
    if (live && added.length <= 50) for (const p of added) send('position', p);
    else send('reload', { topic: f.topic });         // mange på én gang: browseren henter det hele igen
  }
  return added;
}
function setLayout(f, next) {
  f.layout = next;
  if (!demo) fs.writeFile(f.layoutFile, JSON.stringify(next, null, 2), () => {});
  if (f === feed) send('layout', next);
}

function openTopic(topic) {
  const f = newFeed(topic);
  if (!demo) {
    fs.mkdirSync(f.dir, { recursive: true });
    // Første version gemte direkte i data/. De data kom fra login-brugerens eget topic: flyt dem derhen.
    if (settings.user && topic === `elever/${settings.user}`) {
      for (const name of ['positions.jsonl', 'layout.json']) {
        const old = path.join(dataDir, name), target = path.join(f.dir, name);
        if (fs.existsSync(old) && !fs.existsSync(target)) fs.renameSync(old, target);
      }
    }
    try {
      const lines = fs.readFileSync(f.positionsFile, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } });
      addPositions(f, lines, { live: false, store: false });
    } catch {}
    try { const saved = JSON.parse(fs.readFileSync(f.layoutFile, 'utf8')); if (saved?.anchors) f.layout = saved; } catch {}
  }
  console.log(`Topic: ${topic}  ·  ${f.positions.length} gemte positioner  ·  data: ${path.relative(here, f.dir)}`);
  feed = f;                                           // først nu: de gemte positioner skal ikke sendes enkeltvis
  send('reset', { topic });
  send('layout', f.layout);
  setStatus({ topic });
  mqttFollow(f);
  if (useHttp && !demo) httpPoll(f, 'history');       // MQTT har ingen historik: den hentes altid fra loggen
}

// ---------- HTTP: brokerens log ----------
const fileUrl = (topic, name) => `${settings.http}/${topic.split('/').map(encodeURIComponent).join('/')}/${name}`;

// kind: 'history' = første kald for et topic, 'gap' = lukker hullet efter en MQTT-pause, 'live' = fallback
async function httpPoll(f, kind = 'live') {
  const h = f.http, first = kind === 'history';
  if (h.busy) return;
  h.busy = true;
  try {
    const res = await fetch(fileUrl(f.topic, 'position.jsonl'), {
      headers: h.offset ? { Range: `bytes=${h.offset}-` } : {},
      signal: AbortSignal.timeout(15000),
    });
    if (feed !== f) return;
    if (res.status === 404) { h.missing = true; h.ready = true; h.error = null; return describe(); }
    if (res.status === 416) {                                              // intet nyt
      const size = Number(res.headers.get('content-range')?.match(/\/(\d+)/)?.[1]);
      if (size < h.offset) { h.offset = 0; h.rest = ''; }                  // filen er blevet kortere (ny fil): læs forfra
      h.lastOk = Date.now(); h.error = null;
      return describe();
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    h.error = null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (feed !== f) return;
    if (res.status === 200 && h.offset) h.rest = '';                       // hele filen igen (fx ny fil): dubletter springes over
    h.offset = (res.status === 206 ? h.offset : 0) + buf.length;
    const text  = h.rest + buf.toString('utf8');
    const lines = text.split('\n');
    h.rest = lines.pop();                                                  // halv linje: vent på resten
    const added = addPositions(f, lines.map(unwrap), { live: !first });
    if (kind === 'live' && added.length) h.newAt = Date.now();             // loggen gav noget, MQTT ikke havde givet
    h.missing = false;
    h.lastOk = Date.now();
    h.ready = true;
    if (first || Date.now() - h.anchorsAt > 30000) await httpAnchors(f);
    describe();
  } catch (err) {
    if (feed === f) { h.error = err.cause?.code || err.message; describe(); }
  } finally {
    h.busy = false;
  }
}

async function httpAnchors(f) {                       // <topic>/anchors.jsonl: seneste linje er opstillingen
  f.http.anchorsAt = Date.now();
  if (f.layout.source === 'gateway' && mqttLive()) return;   // MQTT har allerede givet den (retained)
  try {
    const res = await fetch(fileUrl(f.topic, 'anchors.jsonl'), { signal: AbortSignal.timeout(15000) });
    if (!res.ok || feed !== f) return;
    const lines = (await res.text()).split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      const layout = cleanLayout(unwrap(lines[i]));
      if (layout) {
        if (JSON.stringify(layout.anchors) !== JSON.stringify(f.layout.anchors) || f.layout.source !== 'gateway') setLayout(f, layout);
        return;
      }
    }
  } catch {}
}

// Kører hvert sekund: MQTT er den primære kilde, så loggen hentes kun, når MQTT ikke leverer.
//   MQTT leverer positioner            → ingen HTTP (kun ét kald, der lukker hullet efter en pause)
//   MQTT forbundet, men tavs           → tjek loggen hvert 5. sekund (er gatewayen slukket, eller når beskederne ikke frem?)
//   MQTT nede, afvist eller uden login → fallback: hent nye linjer hvert sekund
let lastPoll = 0;
function tick() {
  const f = feed, now = Date.now();
  if (f && useHttp) {
    if (f.catchUpAt && now >= f.catchUpAt) { f.catchUpAt = 0; httpPoll(f, 'gap'); }
    else if (!mqttDelivering(f) && now - lastPoll >= (mqttUsable(f) && !httpAhead(f) ? POLL_QUIET_MS : 0)) {
      lastPoll = now;
      httpPoll(f);
    }
  }
  describe();
}

// ---------- MQTT ----------
let mqttClient = null;
let mqttTopic  = null;                                // det topic, der abonneres på nu
let mqttError  = null;
const mqttLive       = () => !!mqttClient?.connected && mqttTopic === feed?.topic;
const mqttUsable     = f => mqttLive() && f.mqttDenied === false;             // forbundet, og brokeren har givet abonnementet
const mqttDelivering = f => mqttUsable(f) && Date.now() - f.mqttAt < MQTT_QUIET_MS;
const httpAhead      = f => Date.now() - f.http.newAt < MQTT_QUIET_MS;        // loggen har lige givet positioner, MQTT ikke gav

function mqttFollow(f) {                              // skift abonnement til det valgte topic
  if (!mqttClient?.connected) return;
  if (mqttTopic && mqttTopic !== f.topic) mqttClient.unsubscribe([`${mqttTopic}/position`, `${mqttTopic}/anchors`]);
  mqttTopic = f.topic;
  f.mqttDenied = null;
  mqttClient.subscribe([`${f.topic}/position`, `${f.topic}/anchors`], (err, granted) => {
    if (feed !== f) return;
    f.mqttDenied = !!err || !!granted?.some(g => g.qos === 128);  // 128 = brokeren afviste
    f.http.newAt = 0;                                // fra nu af kommer beskederne over MQTT
    describe();
  });
}

async function startMqtt() {
  if (!settings.user || !settings.password) return;
  const { default: mqtt } = await import('mqtt');
  // Altid TLS (mqtts), aldrig ukrypteret: kan certifikatet ikke godkendes, bruges HTTP-fallbacken i stedet
  mqttClient = mqtt.connect(`mqtts://${settings.host}:${settings.port}`, {
    username: settings.user,
    password: settings.password,
    ca: settings.ca,
    rejectUnauthorized: true,
    clientId: `${settings.user}-web-${Math.random().toString(16).slice(2, 8)}`,
    reconnectPeriod: 5000,
    reconnectOnConnackError: true,                    // også efter et afvist login: ellers bliver vi på fallbacken for altid
    connectTimeout: 10000,
  });
  mqttClient.on('connect', () => {
    console.log(`MQTT: forbundet til ${settings.host}:${settings.port} (${mqttClient.stream?.getProtocol?.() || 'TLS'})`);
    mqttError = null;
    mqttTopic = null;
    if (feed) mqttFollow(feed);
    describe();
  });
  mqttClient.on('close', () => {                      // forbindelsen røg: gå straks over på loggen
    if (feed && useHttp) { lastPoll = Date.now(); httpPoll(feed); }
    describe();
  });
  mqttClient.on('error', err => {
    if (err.message !== mqttError) console.log(`MQTT-fejl: ${err.message}`);
    mqttError = err.message;
    describe();
  });
  mqttClient.on('message', (topic, buf) => {
    const f = feed;
    if (!f || !topic.startsWith(f.topic + '/')) return;      // sen besked fra et gammelt topic
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    if (topic.endsWith('/position')) {
      const resumed = !mqttDelivering(f);             // første position efter en pause (eller efter fallback)
      f.mqttAt = Date.now();
      addPositions(f, [msg]);
      if (resumed) { f.catchUpAt = Date.now() + CATCH_UP_MS; describe(); }
    }
    else if (topic.endsWith('/anchors')) { const l = cleanLayout(msg); if (l) setLayout(f, l); }
  });
}

// ---------- Status til browseren: hvad virker, og hvad mangler ----------
function describe() {
  if (demo) return;
  const f = feed;
  if (!f) {
    return setStatus({ connected: false, sources: [], message: 'Vælg et topic øverst (ingen MQTT_USER at gå ud fra)' });
  }
  const h = f.http;
  const broker = `${settings.host}:${settings.port}`;
  const usable = mqttUsable(f);
  const httpOk = useHttp && !!h.lastOk && !h.missing && Date.now() - h.lastOk < 3 * POLL_QUIET_MS;
  // Hvorfor MQTT ikke bruges (vises sammen med fallbacken)
  const why = !mqttClient    ? 'intet MQTT-login'
            : f.mqttDenied   ? `ingen læseadgang til ${f.topic} over MQTT for ${settings.user}`
            : mqttError      ? `MQTT-fejl: ${mqttError}`
            :                  `MQTT forbinder til ${broker}…`;

  let source = null, fallback = false, message;
  if (mqttDelivering(f))             { source = 'mqtt'; message = `Live via MQTT med TLS (${broker})`; }
  else if (usable && httpOk && httpAhead(f)) {
    source = 'http'; fallback = true;  message = `Fallback: live via ${settings.http} · MQTT er forbundet, men leverer ikke ${f.topic}`;
  }
  else if (usable)                   { source = 'mqtt'; message = `MQTT forbundet med TLS (${broker}) · venter på positioner`; }
  else if (httpOk)                   { source = 'http'; fallback = true; message = `Fallback: live via ${settings.http} · ${why}`; }
  else if (!useHttp)                 message = why[0].toUpperCase() + why.slice(1);
  else if (h.missing)                message = `Ingen data for ${f.topic} endnu (${fileUrl(f.topic, 'position.jsonl')} findes ikke) · ${why}`;
  else if (h.error)                  message = `Kan ikke hente fra ${settings.http}: ${h.error} · ${why}`;
  else                               message = 'Henter…';
  setStatus({ connected: !!source, sources: source ? [source] : [], fallback, message });
}

// ---------- Liste over topics (fra brokerens mappevisning) ----------
let topicCache = { at: 0, list: [] };
async function listTopics() {
  if (demo) return [];
  if (Date.now() - topicCache.at < 30000) return topicCache.list;
  const found = new Set();
  if (useHttp) {
    try {
      const res = await fetch(`${settings.http}/elever/`, { signal: AbortSignal.timeout(8000) });
      const html = await res.text();
      for (const m of html.matchAll(/href="([^"?/]+)\/"/g)) {
        const name = decodeURIComponent(m[1]);
        try { const t = topicBase(`elever/${name}`); if (t) found.add(t); } catch {}
      }
    } catch {}
  }
  if (settings.user) found.add(`elever/${settings.user}`);
  if (feed) found.add(feed.topic);
  topicCache = { at: Date.now(), list: [...found].sort((a, b) => a.localeCompare(b, 'da')) };
  return topicCache.list;
}

// ---------- Demo: opdigtede enheder ----------
function startDemo() {
  const f = newFeed('demo');
  feed = f;
  const a  = f.layout.anchors;
  const lo = { x: Math.min(...a.map(p => p.x)), y: Math.min(...a.map(p => p.y)) };
  const hi = { x: Math.max(...a.map(p => p.x)), y: Math.max(...a.map(p => p.y)) };
  const w = hi.x - lo.x || defaultSpacing, h = hi.y - lo.y || defaultSpacing;
  // Steder, folk ofte står (et bord, en dør, et hjørne), så heatmappet har noget at vise
  const spots = [[0.25, 0.3], [0.8, 0.25], [0.55, 0.75], [0.15, 0.85]].map(([u, v]) => ({ x: lo.x + u * w, y: lo.y + v * h }));
  const ids   = ['3f2a9c1b7d4e8a60', 'a81c04e9f2b37d15', '5d90e7c2a14b6f38', 'c27b5f0d93e1a4c6'];
  const walkers = ids.map((id, i) => ({ id, pos: { ...spots[i] }, target: spots[(i + 1) % spots.length], wait: 0 }));
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const noise = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.35;   // RSSI-agtig støj

  function step(walker, ts) {
    if (walker.wait > 0) walker.wait--;
    else {
      const dx = walker.target.x - walker.pos.x, dy = walker.target.y - walker.pos.y;
      const d  = Math.hypot(dx, dy), speed = 0.5;   // m pr. 2 s
      if (d < speed) {
        walker.pos = { ...walker.target };
        walker.wait = Math.floor(Math.random() * 25);
        const spot = spots[Math.floor(Math.random() * spots.length)];
        walker.target = Math.random() < 0.7 ? spot : { x: lo.x + Math.random() * w, y: lo.y + Math.random() * h };
      } else walker.pos = { x: walker.pos.x + dx / d * speed, y: walker.pos.y + dy / d * speed };
    }
    return {
      id: walker.id, ts,
      x: Math.round(clamp(walker.pos.x + noise(), lo.x, hi.x) * 100) / 100,
      y: Math.round(clamp(walker.pos.y + noise(), lo.y, hi.y) * 100) / 100,
      anchors: a.length,
    };
  }

  // 2 timers historik, så kort og heatmap har noget at vise med det samme
  const now = Math.floor(Date.now() / 1000), history = [];
  for (let ts = now - 7200; ts < now; ts += 2)
    walkers.forEach((wk, i) => { if ((ts / 600 + i) % 5 > 0.8) history.push(step(wk, ts)); });
  addPositions(f, history, { live: false });
  setStatus({ connected: true, topic: null, sources: ['demo'], message: `Demo: ${walkers.length} opdigtede enheder (intet netværk)` });
  setInterval(() => {
    const ts = Math.floor(Date.now() / 1000);
    addPositions(f, walkers.map(wk => step(wk, ts)));
  }, 2000);
}

// ---------- HTTP-server (kun til denne computer) ----------
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  // Kun forespørgsler til localhost: beskytter mod DNS-rebinding (en fremmed side, der udgiver sig for at være localhost)
  if (!allowedHosts.has(req.headers.host)) { res.writeHead(421); res.end('Wrong host'); return; }
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`event: status\ndata: ${JSON.stringify(status)}\n\n`);
    if (feed) res.write(`event: layout\ndata: ${JSON.stringify(feed.layout)}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
    return;
  }
  if (url.pathname === '/api/positions') {             // ?from=<unix>&to=<unix>
    const from = Number(url.searchParams.get('from') || 0);
    const to   = Number(url.searchParams.get('to') || Infinity);
    const all  = feed?.positions || [];
    return json(res, 200, { topic: feed?.topic ?? null, positions: all.filter(p => p.ts >= from && p.ts <= to) });
  }
  if (url.pathname === '/api/topics' && req.method === 'GET') {
    return json(res, 200, { current: feed?.topic ?? null, topics: await listTopics(), demo });
  }
  if (url.pathname === '/api/topic' && req.method === 'POST') {
    // Kun JSON fra vores egen side (en fremmed side kan ikke sende application/json uden CORS, som vi ikke tillader)
    const origin = req.headers.origin;
    if (!req.headers['content-type']?.startsWith('application/json') || (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ''))))
      return json(res, 403, { error: 'Forbudt' });
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 1000) return json(res, 413, { error: 'For stor' }); }
    try {
      if (demo) throw new Error('Topic kan ikke skiftes i demo');
      const topic = topicBase(JSON.parse(body).topic);
      if (!topic) throw new Error('Tomt topic');
      if (topic !== feed?.topic) openTopic(topic);
      return json(res, 200, { topic });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  const file = path.normalize(path.join(publicDir, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(publicDir)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  });
});

server.listen(port, bindTo, () => {                    // kun denne computer: data er persondata
  console.log(`IndoorPos web kører på http://localhost:${port}`);
  if (demo) return startDemo();
  const mqttInfo = settings.user && settings.password ? `MQTT med TLS ${settings.host}:${settings.port} som ${settings.user}`
                 : settings.user ? 'MQTT: ingen adgangskode (MQTT_PASSWORD er tom), kun HTTP'
                 : 'MQTT: intet login, kun HTTP';
  console.log(`Kilder: ${mqttInfo}  ·  ${useHttp ? `historik og fallback: HTTP ${settings.http}` : 'HTTP slået fra'}`);
  if (settings.user && settings.password && !settings.ca)
    console.log('MQTT: intet certifikat i include/ca_cert.h, så brokerens certifikat kan nok ikke godkendes');
  startMqtt().catch(err => { mqttError = err.message; describe(); });
  if (startTopic) openTopic(startTopic);
  else describe();
  setInterval(tick, POLL_MS);                          // vælger kilde og opdaterer status
});
