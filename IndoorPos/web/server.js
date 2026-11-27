// ===== IndoorPos web: lokal server =====
// Henter positioner fra MQTT, gemmer dem i data/positions.jsonl og viser dem i browseren.
// Indstillingerne findes selv i ../include (config.h, secrets.h, ca_cert.h), så intet skal skrives to gange.
//   npm start                     → rigtige data fra MQTT, topic elever/<MQTT_USER>
//   npm start -- --topic marcus   → læs fra elever/marcus (login er stadig jeres eget)
//   npm run demo                  → opdigtede enheder, der går rundt (ingen hardware eller MQTT)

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

const configH  = readFile('config.h');
const secretsH = readFile('secrets.h');
const caH      = readFile('ca_cert.h');
let   local    = {};                                  // valgfri web/settings.json (fx login, hvis secrets.h ikke findes her)
try { local = JSON.parse(fs.readFileSync(path.join(here, 'settings.json'), 'utf8')); } catch {}

const settings = {
  host:     process.env.MQTT_HOST     || local.host     || cString(configH, 'MQTT_HOST')     || 'wilsons.local',
  port:     Number(process.env.MQTT_PORT || local.port  || cNumber(configH, 'MQTT_PORT')     || 8883),
  user:     process.env.MQTT_USER     || local.user     || cString(secretsH, 'MQTT_USER'),
  password: process.env.MQTT_PASSWORD || local.password || cString(secretsH, 'MQTT_PASSWORD'),
  ca:       caH.match(/R"PEM\(([\s\S]*?)\)PEM"/)?.[1]?.trim(),
};

// Hvilket topic der læses fra. Kan være et andet end login-brugerens, fx en anden gruppes gateway.
// "marcus" → elever/marcus, "elever/marcus" eller "/elever/marcus/" → elever/marcus
function argValue(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}
function topicBase(value) {
  const clean = String(value || '').trim().replace(/^\/+|\/+$/g, '');
  if (!clean) return null;
  if (/[+#]/.test(clean)) throw new Error(`Topic må ikke indeholde + eller #: ${value}`);
  return clean.includes('/') ? clean : `elever/${clean}`;
}
try {
  settings.topic = topicBase(argValue('--topic') || process.env.MQTT_TOPIC || local.topic)
                || (settings.user ? `elever/${settings.user}` : null);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// Opstillingen, indtil gatewayen selv har sendt den (elever/<bruger>/anchors)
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

// ---------- Data ----------
// Én mappe pr. topic, så data fra forskellige grupper ikke blandes: data/elever_marcus/positions.jsonl
const topicDir = path.join(dataDir, (settings.topic || 'ukendt').replace(/[^\w.-]+/g, '_'));
fs.mkdirSync(topicDir, { recursive: true });
const positionsFile = path.join(topicDir, 'positions.jsonl');
const layoutFile    = path.join(topicDir, 'layout.json');

// Første version gemte direkte i data/. De data kom fra login-brugerens eget topic: flyt dem derhen.
if (!demo && settings.user && settings.topic === `elever/${settings.user}`) {
  for (const name of ['positions.jsonl', 'layout.json']) {
    const old = path.join(dataDir, name), target = path.join(topicDir, name);
    if (fs.existsSync(old) && !fs.existsSync(target)) fs.renameSync(old, target);
  }
}

const positions = [];                                 // {id, ts, x, y, anchors}, sorteret efter ts
let layout = {
  source: 'config',                                   // config = startværdier fra config.h, gateway = meldt over MQTT
  count: defaultCount,
  spacing: defaultSpacing,
  anchors: ringLayout(defaultCount, defaultSpacing),
  updated: null,
};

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

function insertSorted(p) {                            // næsten altid nyeste: læg bagerst
  let i = positions.length;
  while (i > 0 && positions[i - 1].ts > p.ts) i--;
  positions.splice(i, 0, p);
}

if (!demo) {
  try {
    for (const line of fs.readFileSync(positionsFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const p = cleanPosition(JSON.parse(line)); if (p) positions.push(p); } catch {}
    }
    positions.sort((a, b) => a.ts - b.ts);
  } catch {}
  try { const saved = JSON.parse(fs.readFileSync(layoutFile, 'utf8')); if (saved?.anchors) layout = saved; } catch {}
}

// ---------- Live til browseren (Server-Sent Events) ----------
const clients = new Set();
let status = { mode: demo ? 'demo' : 'mqtt', connected: false, message: 'Starter…', topic: null };

function send(event, data) {
  const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(text);
}
function setStatus(change) {
  status = { ...status, ...change };
  send('status', status);
  console.log(`[${status.connected ? 'ok' : '..'}] ${status.message}`);
}

function addPosition(raw, store) {
  const p = cleanPosition(raw);
  if (!p) return;
  insertSorted(p);
  if (store) fs.appendFile(positionsFile, JSON.stringify(p) + '\n', () => {});
  send('position', p);
}
function setLayout(next, store) {
  layout = next;
  if (store) fs.writeFile(layoutFile, JSON.stringify(layout, null, 2), () => {});
  send('layout', layout);
}

// ---------- MQTT ----------
async function startMqtt() {
  if (!settings.user || !settings.password) {
    setStatus({ message: 'Mangler MQTT-login: lav include/secrets.h eller web/settings.json (se web/README.md)' });
    return;
  }
  const { default: mqtt } = await import('mqtt');
  const base   = settings.topic;
  const client = mqtt.connect(`mqtts://${settings.host}:${settings.port}`, {
    username: settings.user,
    password: settings.password,
    ca: settings.ca,
    clientId: `${settings.user}-web-${Math.random().toString(16).slice(2, 8)}`,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
  });
  setStatus({ topic: base, message: `Forbinder til ${settings.host}:${settings.port} som ${settings.user}…` });

  client.on('connect', () => {
    client.subscribe([`${base}/position`, `${base}/anchors`], (err, granted) => {
      // Mosquitto svarer 128 (afvist), hvis login-brugeren ikke må læse topic'et
      if (err || granted?.some(g => g.qos === 128))
        setStatus({ connected: false, message: `Ingen læseadgang til ${base} for ${settings.user}` });
      else
        setStatus({ connected: true, message: `Forbundet til ${settings.host}, lytter på ${base}/#` });
    });
  });
  client.on('reconnect', () => setStatus({ connected: false, message: `Forbinder igen til ${settings.host}…` }));
  client.on('close',     () => { if (status.connected) setStatus({ connected: false, message: 'Forbindelsen til MQTT er lukket' }); });
  client.on('error',     err => setStatus({ connected: false, message: `MQTT-fejl: ${err.message}` }));
  // Intet hørt efter et minut: sig hvorfor det kan være (Mosquitto afviser ikke altid et subscribe uden adgang)
  let heard = false;
  setTimeout(() => {
    if (!heard && status.connected)
      setStatus({ message: `Forbundet, men intet modtaget på ${base} endnu. Kører gatewayen, og må ${settings.user} læse det topic?` });
  }, 60000);

  client.on('message', (topic, buf) => {
    if (!heard) { heard = true; if (status.connected) setStatus({ message: `Forbundet til ${settings.host}, lytter på ${base}/#` }); }
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    if (topic.endsWith('/position')) addPosition(msg, true);
    else if (topic.endsWith('/anchors')) { const l = cleanLayout(msg); if (l) setLayout(l, true); }
  });
}

// ---------- Demo: opdigtede enheder ----------
function startDemo() {
  const a  = layout.anchors;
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
  const now = Math.floor(Date.now() / 1000);
  for (let ts = now - 7200; ts < now; ts += 2)
    walkers.forEach((wk, i) => { if ((ts / 600 + i) % 5 > 0.8) positions.push(cleanPosition(step(wk, ts))); });
  setStatus({ connected: true, message: `Demo: ${walkers.length} opdigtede enheder (ingen MQTT)`, topic: null });
  setInterval(() => {
    const ts = Math.floor(Date.now() / 1000);
    walkers.forEach(wk => addPosition(step(wk, ts), false));
  }, 2000);
}

// ---------- HTTP ----------
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`event: status\ndata: ${JSON.stringify(status)}\n\n`);
    res.write(`event: layout\ndata: ${JSON.stringify(layout)}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
    return;
  }
  if (url.pathname === '/api/positions') {             // ?from=<unix>&to=<unix>
    const from = Number(url.searchParams.get('from') || 0);
    const to   = Number(url.searchParams.get('to') || Infinity);
    const list = positions.filter(p => p.ts >= from && p.ts <= to);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ positions: list, first: positions[0]?.ts ?? null, last: positions.at(-1)?.ts ?? null }));
    return;
  }

  const file = path.normalize(path.join(publicDir, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(publicDir)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  });
});

server.listen(port, '127.0.0.1', () => {               // kun denne computer: data er persondata
  console.log(`IndoorPos web kører på http://localhost:${port}`);
  if (!demo) console.log(`Topic: ${settings.topic ?? '(ukendt)'}/#  ·  login: ${settings.user ?? '(mangler)'}  ·  data: ${path.relative(here, topicDir)}`);
  console.log(`Opstilling: ${layout.source === 'gateway' ? 'fra gatewayen (gemt)' : `${defaultCount} ankre, ${defaultSpacing} m (config.h)`}, ${positions.length} gemte positioner`);
  if (demo) startDemo();
  else startMqtt().catch(err => setStatus({ connected: false, message: `Kunne ikke starte MQTT: ${err.message}` }));
});
