// Hesi Rush – Online-Server
// Liefert das Spiel aus, reicht die Positionen aller Spieler live weiter (WebSocket)
// und hält eine einfache Bestenliste im Speicher (+ data.json).
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DIR = __dirname;
const DATA = path.join(DIR, 'data.json');

// Nur diese Dateien werden ausgeliefert
const FILES = { '/': 'index.html', '/index.html': 'index.html', '/map.json': 'map.json', '/keil.json': 'keil.json' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript' };
const EXTRA = process.env.EXTRA_STATIC || ''; // nur zum lokalen Testen
const COLL = /^(scores|bz|rtk[0-3]|tg[0-5]|tr[0-5])$/;

// ---------- Bestenliste ----------
let DB = { docs: {}, keys: {} };
try { DB = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch (e) { /* frisch */ }
DB.docs = DB.docs || {}; DB.keys = DB.keys || {};
let dirty = false;
setInterval(() => { if (!dirty) return; dirty = false; fs.writeFile(DATA, JSON.stringify(DB), () => {}); }, 5000);

const cache = {};
function file(f) {
  if (!cache[f]) { const raw = fs.readFileSync(path.join(DIR, f)); cache[f] = { raw, gz: zlib.gzipSync(raw) }; }
  return cache[f];
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', d => { n += d.length; if (n > max) { reject(new Error('zu groß')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    // Spiel-Dateien
    let f = (req.method === 'GET' || req.method === 'HEAD') ? FILES[p] : null;
    let dir = DIR;
    if (!f && EXTRA && req.method === 'GET' && /^\/(three\.min\.js|ex\/[A-Za-z]+\.js)$/.test(p)) { f = p.slice(1); dir = EXTRA; }
    if (f) {
      const c = dir === DIR ? file(f) : { raw: fs.readFileSync(path.join(dir, f)) };
      const gz = c.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, {
        'content-type': TYPES[path.extname(f)] || 'application/octet-stream',
        'cache-control': f === 'index.html' ? 'no-cache' : 'public, max-age=3600',
        ...(gz ? { 'content-encoding': 'gzip' } : {})
      });
      return res.end(req.method === 'HEAD' ? undefined : (gz ? c.gz : c.raw));
    }
    if (p === '/healthz') return json(res, 200, { ok: true, spieler: wss.clients.size });

    // Bestenliste lesen: /api/top?c=sammlung&f=feld&d=asc|desc&n=anzahl
    if (p === '/api/top' && req.method === 'GET') {
      const c = url.searchParams.get('c') || '';
      if (!COLL.test(c)) return json(res, 400, { e: 'sammlung' });
      const field = url.searchParams.get('f');
      const dir2 = url.searchParams.get('d') === 'desc' ? -1 : 1;
      const n = Math.min(300, Math.max(1, +url.searchParams.get('n') || 10));
      let list = Object.entries(DB.docs[c] || {}).map(([id, data]) => ({ id, data }));
      if (field) { list = list.filter(x => typeof x.data[field] === 'number'); list.sort((a, b) => (a.data[field] - b.data[field]) * dir2); }
      return json(res, 200, list.slice(0, n));
    }

    // Eigenen Eintrag lesen/schreiben: /api/doc?p=sammlung/spielerId
    if (p === '/api/doc') {
      const parts = (url.searchParams.get('p') || '').split('/');
      if (parts.length !== 2 || !COLL.test(parts[0]) || !/^[a-zA-Z0-9_-]{6,40}$/.test(parts[1])) return json(res, 400, { e: 'pfad' });
      const [c, id] = parts;
      if (req.method === 'GET') { const d = (DB.docs[c] || {})[id]; return d ? json(res, 200, d) : json(res, 404, { e: 'leer' }); }
      if (req.method === 'PUT') {
        const uid = req.headers['x-uid'], tok = String(req.headers['x-token'] || '');
        if (uid !== id || tok.length < 16) return json(res, 403, { e: 'spieler' });
        const h = crypto.createHash('sha256').update(tok).digest('hex');
        if (DB.keys[uid] && DB.keys[uid] !== h) return json(res, 403, { e: 'schlüssel' });
        const o = JSON.parse(await readBody(req, 400000));
        if (!o || typeof o !== 'object' || Array.isArray(o)) return json(res, 400, { e: 'inhalt' });
        if (typeof o.name === 'string') o.name = o.name.slice(0, 16);
        DB.keys[uid] = h; (DB.docs[c] = DB.docs[c] || {})[id] = o; dirty = true;
        return json(res, 200, { ok: true });
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Nicht gefunden');
  } catch (e) {
    json(res, 400, { e: 'fehler' });
  }
});

// ---------- Live: Positionen weiterreichen ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
const last = new Map();
const num = v => (Number.isFinite(+v) ? +v : 0);
wss.on('connection', ws => {
  const id = crypto.randomBytes(5).toString('hex');
  ws.alive = true; ws.bucket = 40;
  ws.send(JSON.stringify({ t: 'welcome', id, peers: [...last.values()] }));
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', buf => {
    if (ws.bucket <= 0) return; ws.bucket--;
    let m; try { m = JSON.parse(buf.toString()); } catch (e) { return; }
    if (!m || m.t !== 's') return;
    const s = { t: 's', id, n: String(m.n || '').slice(0, 16), v: String(m.v || '').slice(0, 16), c: num(m.c) | 0, a: num(m.a) | 0, w: String(m.w || '').slice(0, 20), r: m.r ? 1 : 0, p: m.p ? 1 : 0 };
    for (const k of ['x', 'y', 'z', 'h', 'px', 'pz', 'sp', 'l', 'wl']) s[k] = num(m[k]);
    last.set(id, s);
    const out = JSON.stringify(s);
    for (const c of wss.clients) if (c !== ws && c.readyState === 1) c.send(out);
  });
  ws.on('close', () => {
    last.delete(id);
    const out = JSON.stringify({ t: 'bye', id });
    for (const c of wss.clients) if (c.readyState === 1) c.send(out);
  });
});
// tote Verbindungen aufräumen, Nachrichten begrenzen (20/s, kurz bis 40)
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 20000);
setInterval(() => { for (const ws of wss.clients) ws.bucket = Math.min(40, ws.bucket + 20); }, 1000);

server.listen(PORT, () => console.log('Hesi Rush läuft auf Port ' + PORT));
