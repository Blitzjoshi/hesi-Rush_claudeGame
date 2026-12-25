// Hesi Rush – Online-Server (Protokoll 3)
// Liefert das Spiel aus, reicht Positionen, Verkehr, Ereignisse und Rennanfragen aller Spieler live weiter (WebSocket),
// merkt sich Uhrzeit und Wetter für alle, führt eine einfache Bestenliste und bewahrt Spielstände auf (im Speicher + data.json).
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PROTO = 3;
const PORT = process.env.PORT || 3000;
const DIR = __dirname;
// Wer bei Render eine dauerhafte Festplatte gebucht hat, trägt hier deren Pfad ein (Umgebungsvariable DATA_DIR)
const DATA = path.join(process.env.DATA_DIR || DIR, 'data.json');

// Nur diese Dateien werden ausgeliefert
const FILES = { '/': 'index.html', '/index.html': 'index.html', '/keil.json': 'keil.json' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript' };
const EXTRA = process.env.EXTRA_STATIC || ''; // nur zum lokalen Testen
const COLL = /^(scores|bz|rtk[0-3]|tg[0-5]|tr[0-5])$/;
const MAX_SAVES = 2000, MAX_PLAYERS = 48;

// ---------- Daten ----------
let DB = { docs: {}, keys: {}, saves: {} };
try { DB = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch (e) { /* frisch */ }
DB.docs = DB.docs || {}; DB.keys = DB.keys || {}; DB.saves = DB.saves || {};
let dirty = false;
const flush = () => { if (!dirty) return; dirty = false; fs.writeFile(DATA, JSON.stringify(DB), () => {}); };
setInterval(flush, 5000);
// Beim Neustart durch den Anbieter das Letzte noch schnell wegschreiben
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { fs.writeFileSync(DATA, JSON.stringify(DB)); } catch (e) { /* egal */ } process.exit(0); });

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
// Zugriffe je Adresse begrenzen, damit niemand Codes durchprobiert
const hits = new Map();
setInterval(() => hits.clear(), 60000);
function tooMany(req, max) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const n = (hits.get(ip) || 0) + 1; hits.set(ip, n); return n > max;
}
const saveKey = code => {
  const c = String(code || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return /^HESI[0-9A-HJKMNP-TV-Z]{12}$/.test(c) ? crypto.createHash('sha256').update('hesi-rush:' + c).digest('hex') : null;
};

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
    if (p === '/healthz') return json(res, 200, { ok: true, v: PROTO, spieler: wss.clients.size });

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

    // Spielstand zum Code lesen/schreiben: /api/save mit Kopfzeile x-code
    // Gespeichert wird nur der Fingerabdruck des Codes, nie der Code selbst
    if (p === '/api/save') {
      if (tooMany(req, 60)) return json(res, 429, { e: 'zu oft' });
      const k = saveKey(req.headers['x-code']);
      if (!k) return json(res, 400, { e: 'code' });
      if (req.method === 'GET') { const d = DB.saves[k]; return d ? json(res, 200, d) : json(res, 404, { e: 'leer' }); }
      if (req.method === 'PUT' || req.method === 'POST') {
        const o = JSON.parse(await readBody(req, 420000));
        if (!o || typeof o !== 'object' || !o.d || typeof o.d !== 'object' || Array.isArray(o.d)) return json(res, 400, { e: 'inhalt' });
        const d = {};
        for (const [n, v] of Object.entries(o.d)) if (/^[a-z0-9]{1,12}$/.test(n) && typeof v === 'string') d[n] = v;
        DB.saves[k] = { at: Math.min(Date.now() + 6e4, Math.max(0, +o.at || 0)), d };
        const all = Object.keys(DB.saves);
        if (all.length > MAX_SAVES) all.sort((a, b) => DB.saves[a].at - DB.saves[b].at).slice(0, all.length - MAX_SAVES).forEach(x => delete DB.saves[x]);
        dirty = true;
        return json(res, 200, { ok: true });
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Nicht gefunden');
  } catch (e) {
    json(res, 400, { e: 'fehler' });
  }
});

// ---------- Live: Positionen und Ereignisse weiterreichen ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8192 });
const last = new Map();
const num = v => (Number.isFinite(+v) ? +v : 0);
const NUMS = ['x', 'y', 'z', 'h', 'px', 'pz', 'sp', 'l', 'wl', 'tu', 'vx', 'vz', 'yr', 'ts'];
// r…: Rennen (Frage, Ja, Nein, Start, Ziel, ausgestiegen)
const EV = /^(hit|emp|haken|los|welle|schild|rauch|oel|klau|klauok|block|rfrag|rja|rnein|rlos|rziel|raus)$/;
const EVN = ['x', 'y', 'z', 'h', 'nx', 'nz', 'j', 'lv', 'rid', 'art', 'ort', 'rn', 't0', 'zeit', 'gr'];
const ID = /^[a-f0-9]{10}$/;
// Gemeinsame Welt: Uhrzeit und Wetter. Gespeichert wird nur die letzte Einstellung, weiterrechnen kann jeder selbst.
const WETTER = ['auto', 'klar', 'regen', 'sturm', 'gewitter', 'nebel'];
let welt = null;
const SICHT = 3500; // Meter: weiter weg interessiert der Verkehr eines Fahrers niemanden
const sendAll = (from, out) => { for (const c of wss.clients) if (c !== from && c.readyState === 1) c.send(out); };
wss.on('connection', ws => {
  if (wss.clients.size > MAX_PLAYERS) { ws.close(1013, 'voll'); return; }
  const id = crypto.randomBytes(5).toString('hex');
  ws.hid = id; ws.alive = true; ws.bucket = 90; ws.ev = 14;
  ws.send(JSON.stringify({ t: 'welcome', v: PROTO, id, now: Date.now(), w: welt, peers: [...last.values()] }));
  // Fehler einer Verbindung (z. B. zu große Nachricht) beenden nur diese Verbindung, nicht den Server
  ws.on('error', () => { try { ws.terminate(); } catch (e) { /* schon zu */ } });
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', buf => {
    if (ws.bucket <= 0) return; ws.bucket--;
    let m; try { m = JSON.parse(buf.toString()); } catch (e) { return; }
    if (!m) return;
    // Uhrenabgleich: damit alle dieselbe Zeit meinen
    if (m.t === 'p') { ws.send(JSON.stringify({ t: 'q', c: num(m.c), s: Date.now() })); return; }
    // Zustand: Position, Fahrzeug, Name
    if (m.t === 's') {
      const s = { t: 's', id, n: String(m.n || '').slice(0, 16), v: String(m.v || '').slice(0, 16), c: num(m.c) | 0, a: num(m.a) | 0, w: String(m.w || '').slice(0, 20), r: m.r ? 1 : 0, p: m.p ? 1 : 0, k: m.k ? 1 : 0, g: m.g ? 1 : 0, q: m.q ? 1 : 0, pv: num(m.pv) | 0, tv: m.tv ? 1 : 0, ga: m.ga ? 1 : 0, fb: num(m.fb) };
      for (const k of NUMS) s[k] = num(m[k]);
      // Streifenwagen, die gerade hinter diesem Fahrer her sind
      if (Array.isArray(m.cp)) s.cp = m.cp.slice(0, 4).map(a => (Array.isArray(a) ? a.slice(0, 5).map(num) : [0, 0, 0, 0, 0]));
      last.set(id, s);
      sendAll(ws, JSON.stringify(s));
      return;
    }
    // Verkehr: Autos, die dieser Fahrer gerade rechnet (c), und solche, die verschwunden sind (w). Nur an Fahrer in der Nähe
    if (m.t === 'v') {
      const c = Array.isArray(m.c) ? m.c.slice(0, 48).filter(a => Array.isArray(a) && a.length >= 11).map(a => a.slice(0, 15).map(num)) : [];
      const w = Array.isArray(m.w) ? m.w.slice(0, 60).map(num) : [];
      const me = last.get(id);
      if (!me || (!c.length && !w.length)) return;
      const out = JSON.stringify({ t: 'v', id, ts: num(m.ts), c, w });
      for (const o of wss.clients) {
        const q = o !== ws && o.readyState === 1 ? last.get(o.hid) : null;
        if (q && q.p && Math.abs(q.x - me.x) < SICHT && Math.abs(q.z - me.z) < SICHT) o.send(out);
      }
      return;
    }
    // Uhrzeit oder Wetter umgestellt: gilt für alle, auch für den Absender
    if (m.t === 'w') {
      if (ws.ev <= 0) return; ws.ev--;
      const now = Date.now(), neu = !welt || !!m.nw;
      welt = { t: 'w', id, h: ((num(m.h) % 24) + 24) % 24, ts: now, lauf: m.lauf ? 1 : 0, wx: WETTER.includes(m.wx) ? m.wx : 'auto', pv: neu ? (WETTER.includes(m.pv) ? m.pv : 'klar') : welt.pv, wts: neu ? now : welt.wts };
      sendAll(null, JSON.stringify(welt));
      return;
    }
    // Ereignis: Rempler, Fähigkeit oder Rennen
    if (m.t === 'e' && EV.test(m.k)) {
      if (ws.ev <= 0) return; ws.ev--;
      const e = { t: 'e', id, k: m.k };
      if (ID.test(m.to)) e.to = m.to;
      if (Array.isArray(m.wer)) e.wer = m.wer.filter(x => ID.test(x)).slice(0, 12);
      for (const k of EVN) if (m[k] !== undefined) e[k] = num(m[k]);
      sendAll(ws, JSON.stringify(e));
    }
  });
  ws.on('close', () => {
    last.delete(id);
    sendAll(null, JSON.stringify({ t: 'bye', id }));
  });
});
// tote Verbindungen aufräumen, Nachrichten begrenzen (45/s, kurz bis 90; Ereignisse 7/s, kurz bis 14)
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 20000);
setInterval(() => { for (const ws of wss.clients) { ws.bucket = Math.min(90, ws.bucket + 45); ws.ev = Math.min(14, ws.ev + 7); } }, 1000);

wss.on('error', e => console.error('WebSocket:', e.message));
server.on('clientError', (e, sock) => { if (sock.writable) sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });
process.on('uncaughtException', e => console.error('Unerwartet:', e && e.stack));

server.listen(PORT, () => console.log('Hesi Rush läuft auf Port ' + PORT));
