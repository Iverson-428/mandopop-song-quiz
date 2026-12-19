'use strict';
// 華語金曲猜歌 PK 賽 — 伺服器（無框架，Server-Sent Events 即時同步）
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
let QR = null;
try { QR = require('qrcode'); } catch { /* 沒裝 qrcode 也能玩，只是沒有 QR Code */ }

const PORT = +process.env.PORT || 3000;
const ROOT = __dirname;
const CACHE_FILE = path.join(ROOT, 'songs-cache.json');
const LYRICS_FILE = path.join(ROOT, 'lyrics.json');
const ARTISTS = require('./songs.js');

// ---------------------------------------------------------------- 曲庫
let cache = { artists: {} };
try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch {}
const customArtists = []; // 主持人臨時加入的歌手
const saveCache = () => fs.writeFile(CACHE_FILE, JSON.stringify(cache), () => {});

const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s).toLowerCase()
  .replace(/[（(\[【].*?[)）\]】]/g, '')
  .replace(/[\s'’"“”.,!?！？、，。:：\-–—_~～·]/g, '');
const BAD = /live|remix|伴奏|instrumental|karaoke|demo|演唱會|現場|acoustic|version|inst\.|純音樂|[（(][^)）]*版/i;
const GROUP = /&|＆|,|、|feat|×| with /i;

let lastCall = 0;
async function itunes(term, limit = 200) {
  const wait = Math.max(0, lastCall + 3500 - Date.now());
  lastCall = Date.now() + wait;
  await sleep(wait);
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&country=tw&limit=${limit}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url);
      if (r.ok) return (await r.json()).results || [];
      console.log(`  iTunes ${r.status}，稍後重試…`);
    } catch (e) { console.log('  iTunes 連線失敗：', e.message); }
    await sleep(15000);
    lastCall = Date.now();
  }
  return [];
}

const aliasOk = (entry, name) => entry.aliases.some(a => name.toLowerCase().includes(a.toLowerCase()));
const toTrack = (r, rank) => ({
  t: r.trackName, u: r.previewUrl,
  a: (r.artworkUrl100 || '').replace('100x100bb', '300x300bb'),
  y: r.releaseDate ? +r.releaseDate.slice(0, 4) : 0, r: rank,
});

async function buildArtist(entry) {
  console.log(`抓取 ${entry.artist} …`);
  const res = await itunes(entry.term || entry.artist);
  const byTitle = new Map();
  res.forEach((r, i) => {
    if (r.kind !== 'song' || !r.previewUrl || !aliasOk(entry, r.artistName || '') || BAD.test(r.trackName)) return;
    const k = norm(r.trackName); if (!k) return;
    const t = toTrack(r, i); t.solo = !GROUP.test(r.artistName);
    const old = byTitle.get(k);
    if (!old) byTitle.set(k, t);
    else { // 保留最早發行的版本、最前面的排名
      const rank = Math.min(old.r, t.r);
      if (t.y && (!old.y || t.y < old.y)) byTitle.set(k, { ...t, r: rank }); else old.r = rank;
    }
  });
  const tracks = [...byTitle.values()].sort((a, b) => a.r - b.r);

  // 主打歌（猜歌名用）
  const hits = [], missing = [];
  const wanted = entry.songs || [];
  for (const title of wanted) {
    const k = norm(title);
    let t = tracks.find(x => norm(x.t) === k) || tracks.find(x => norm(x.t).startsWith(k));
    if (!t) {
      const more = await itunes(`${title} ${entry.artist}`, 15);
      const r = more.find(r => r.kind === 'song' && r.previewUrl && aliasOk(entry, r.artistName || '')
        && !BAD.test(r.trackName) && norm(r.trackName).startsWith(k));
      if (r) t = toTrack(r, 999);
    }
    if (t) hits.push({ ...t, t: title }); else missing.push(title);
  }
  if (!wanted.length) hits.push(...tracks.slice(0, 10)); // 臨時加入的歌手：取最熱門的 10 首

  // 冷門歌（猜歌手用）：不是主打、不在熱門前 10 名、獨唱
  const hitKeys = new Set(hits.map(h => norm(h.t)));
  const notHit = t => t.solo && !/feat|with|&|＆|合唱|對唱/i.test(t.t) && !hitKeys.has(norm(t.t))
    && ![...hitKeys].some(k => norm(t.t).startsWith(k));
  // 跳過熱門排名前 25 名（歌少的歌手放寬到前 10 名），讓猜歌手只能靠聲音
  let deep = tracks.filter(t => notHit(t) && t.r >= 25);
  if (deep.length < 15) deep = tracks.filter(t => notHit(t) && t.r >= 10);
  const era = deep.filter(t => t.y >= 1994 && t.y <= 2012);
  if (era.length >= 8) deep = era;
  if (deep.length < 5) deep = tracks.filter(notHit);

  cache.artists[entry.artist] = { at: Date.now(), hits, deep, missing };
  saveCache();
  console.log(`  ✓ ${entry.artist}：主打 ${hits.length}${missing.length ? `（找不到：${missing.join('、')}）` : ''}，冷門 ${deep.length}`);
  broadcastAll();
}

const queue = []; let working = false;
function enqueue(entry) {
  if (queue.includes(entry)) return;
  queue.push(entry);
  if (!working) (async () => {
    working = true;
    while (queue.length) { try { await buildArtist(queue[0]); } catch (e) { console.log(e); } queue.shift(); }
    working = false;
  })();
}
const allArtists = () => [...ARTISTS, ...customArtists];
const findArtist = name => allArtists().find(a => a.artist === name);
const ready = name => cache.artists[name];

function artistList() {
  return allArtists().map(a => {
    const c = ready(a.artist);
    return { name: a.artist, on: !!a.on, custom: !!a.custom, ready: !!c,
      loading: !c && queue.includes(a), hits: c ? c.hits.length : 0, deep: c ? c.deep.length : 0 };
  });
}

function loadLyrics() {
  try {
    return JSON.parse(fs.readFileSync(LYRICS_FILE, 'utf8'))
      .filter(x => x && String(x.lyric || '').trim() && String(x.title || '').trim() && String(x.artist || '').trim());
  } catch { return []; }
}

// ---------------------------------------------------------------- 房間
const rooms = new Map();
const MODES = { title: '聽前奏猜歌名', artist: '聽聲音猜歌手', lyrics: '看歌詞猜歌', mix: '綜合大亂鬥' };
const newCode = () => { let c; do { c = String(Math.floor(1000 + Math.random() * 9000)); } while (rooms.has(c)); return c; };
const newId = () => crypto.randomBytes(8).toString('hex');
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = a => a[Math.floor(Math.random() * a.length)];

function createRoom() {
  const room = {
    code: newCode(), hostId: null, players: new Map(), clients: new Set(),
    phase: 'lobby', round: 0, q: null, timer: null, nextAt: 0, used: new Set(), emptySince: Date.now(),
    settings: { mode: 'title', rounds: 10, duration: 20, artists: ARTISTS.filter(a => a.on).map(a => a.artist) },
  };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room, name, screen = false) {
  const p = { id: newId(), name: String(name || '').trim().slice(0, 12) || '玩家', score: 0, streak: 0,
    choice: null, answeredAt: 0, gain: 0, correct: false, connected: false, joinedAt: Date.now(), screen };
  room.players.set(p.id, p);
  if (!room.hostId) room.hostId = p.id;
  return p;
}

// 依玩法產生題目
function availability(room) {
  const sel = room.settings.artists.filter(n => ready(n));
  const hitPool = sel.flatMap(n => ready(n).hits.map(h => ({ ...h, artist: n })));
  const deepArtists = sel.filter(n => ready(n).deep.length);
  const lyrics = loadLyrics();
  return {
    title: hitPool.length >= 4, artist: deepArtists.length >= 2, lyrics: lyrics.length >= 1,
    hitPool, deepArtists, lyrics, sel,
  };
}

function makeQuestion(room) {
  const av = availability(room);
  let mode = room.settings.mode;
  if (mode === 'mix') mode = pick(['title', 'artist', 'lyrics'].filter(m => av[m]));
  const allHits = allArtists().filter(a => ready(a.artist)).flatMap(a => ready(a.artist).hits.map(h => ({ ...h, artist: a.artist })));

  if (mode === 'title') {
    let pool = av.hitPool.filter(h => !room.used.has(h.u));
    if (!pool.length) { room.used.clear(); pool = av.hitPool; }
    const ans = pick(pool); room.used.add(ans.u);
    // 干擾選項：一半機率挑同一位歌手的歌，讓題目更難
    const same = shuffle(av.hitPool.filter(h => h.artist === ans.artist && norm(h.t) !== norm(ans.t)));
    const other = shuffle((av.hitPool.length >= 8 ? av.hitPool : allHits).filter(h => h.artist !== ans.artist));
    const opts = [];
    while (opts.length < 3 && (same.length || other.length)) {
      const src = (Math.random() < 0.4 && same.length) || !other.length ? same : other;
      const o = src.shift();
      if (!opts.some(x => norm(x.t) === norm(o.t))) opts.push(o);
    }
    return finalize(mode, null, ans.u, ans, opts.map(o => ({ label: o.t, sub: o.artist })), { label: ans.t, sub: ans.artist });
  }

  if (mode === 'artist') {
    const n = pick(av.deepArtists);
    let pool = ready(n).deep.filter(t => !room.used.has(t.u));
    if (!pool.length) pool = ready(n).deep;
    const ans = pick(pool); room.used.add(ans.u);
    let others = shuffle(av.sel.filter(x => x !== n));
    if (others.length < 3) others = others.concat(shuffle(allArtists().map(a => a.artist).filter(x => x !== n && !others.includes(x))));
    return finalize(mode, null, ans.u, { ...ans, artist: n }, others.slice(0, 3).map(x => ({ label: x })), { label: n });
  }

  // lyrics
  let pool = av.lyrics.filter(l => !room.used.has('L' + l.lyric));
  if (!pool.length) pool = av.lyrics;
  const ans = pick(pool); room.used.add('L' + ans.lyric);
  const lyricOthers = shuffle(av.lyrics.filter(l => norm(l.title) !== norm(ans.title))).map(l => ({ t: l.title, artist: l.artist }));
  const hitOthers = shuffle(allHits.filter(h => norm(h.t) !== norm(ans.title)));
  const opts = [];
  for (const o of [...lyricOthers, ...hitOthers]) {
    if (opts.length >= 3) break;
    if (!opts.some(x => norm(x.t) === norm(o.t))) opts.push(o);
  }
  // 揭曉時順便播這首歌（如果曲庫裡有）
  const match = allHits.find(h => norm(h.t) === norm(ans.title) && h.artist === ans.artist)
    || (ready(ans.artist) && ready(ans.artist).deep.find(t => norm(t.t) === norm(ans.title)));
  const reveal = { t: ans.title, artist: ans.artist, a: match ? match.a : '', y: match ? match.y : 0 };
  const q = finalize(mode, String(ans.lyric).trim(), null, reveal, opts.map(o => ({ label: o.t, sub: o.artist })), { label: ans.title, sub: ans.artist });
  q.revealAudio = match ? match.u : null;
  return q;
}

function finalize(mode, prompt, audio, reveal, wrong, right) {
  const options = shuffle([right, ...wrong]);
  return { mode, prompt, audio, options, answer: options.indexOf(right),
    reveal: { title: reveal.t, artist: reveal.artist, art: reveal.a, year: reveal.y }, revealAudio: audio };
}

function startRound(room) {
  clearTimeout(room.timer);
  room.round++;
  room.q = makeQuestion(room);
  const lead = room.q.audio ? 3500 : 2500; // 留時間讓各裝置先載入音樂
  room.q.startAt = Date.now() + lead;
  room.q.endsAt = room.q.startAt + room.settings.duration * 1000;
  for (const p of room.players.values()) { p.choice = null; p.answeredAt = 0; p.gain = 0; p.correct = false; }
  room.phase = 'playing';
  room.timer = setTimeout(() => endRound(room), room.q.endsAt - Date.now() + 300);
  broadcast(room);
}

function endRound(room) {
  if (room.phase !== 'playing') return;
  clearTimeout(room.timer);
  const dur = room.q.endsAt - room.q.startAt;
  for (const p of room.players.values()) {
    p.correct = p.choice === room.q.answer;
    if (p.correct) {
      p.streak++;
      const elapsed = Math.max(0, p.answeredAt - room.q.startAt);
      p.gain = Math.round(1000 - 500 * Math.min(1, elapsed / dur)) + (p.streak >= 3 ? 100 : 0);
      p.score += p.gain;
    } else { p.streak = 0; p.gain = 0; }
  }
  room.phase = 'reveal';
  const last = room.round >= room.total;
  room.nextAt = Date.now() + (last ? 6000 : 8000);
  room.timer = setTimeout(() => last ? endGame(room) : startRound(room), room.nextAt - Date.now());
  broadcast(room);
}

function endGame(room) {
  clearTimeout(room.timer);
  room.phase = 'end';
  broadcast(room);
}

function view(room, pid) {
  const q = room.q;
  const showAns = room.phase === 'reveal' || room.phase === 'end';
  const players = [...room.players.values()]
    .filter(p => !p.screen && (p.connected || room.phase !== 'lobby'))
    .sort((a, b) => b.score - a.score || a.joinedAt - b.joinedAt)
    .map(p => ({ id: p.id, name: p.name, score: p.score, connected: p.connected, streak: p.streak,
      answered: p.choice !== null, gain: showAns ? p.gain : 0, correct: showAns ? p.correct : false,
      choice: showAns ? p.choice : null }));
  const me = room.players.get(pid);
  const v = { serverNow: Date.now(), code: room.code, you: pid, hostId: room.hostId, phase: room.phase,
    settings: room.phase === 'lobby' ? room.settings : { ...room.settings, rounds: room.total }, round: room.round, modes: MODES, players, nextAt: room.nextAt };
  if (room.phase === 'lobby') {
    v.artists = artistList();
    const av = availability(room);
    v.available = { title: av.title, artist: av.artist, lyrics: av.lyrics, mix: av.title || av.artist || av.lyrics };
    v.lyricsCount = av.lyrics.length;
  }
  if (q && room.phase !== 'lobby') {
    v.q = { mode: q.mode, prompt: q.prompt, audio: q.audio, options: q.options, startAt: q.startAt, endsAt: q.endsAt,
      myChoice: me ? me.choice : null };
    if (showAns) { v.q.answer = q.answer; v.q.reveal = q.reveal; v.q.revealAudio = q.revealAudio; }
  }
  return v;
}

function send(client, room) {
  try { client.res.write(`data: ${JSON.stringify(view(room, client.pid))}\n\n`); } catch {}
}
function broadcast(room) { for (const c of room.clients) send(c, room); }
function broadcastAll() { for (const r of rooms.values()) if (r.phase === 'lobby') broadcast(r); }

// ---------------------------------------------------------------- HTTP
function lanIPs() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const virtual = /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|loopback|tailscale|zerotier/i.test(name);
      out.push({ ip: i.address, score: (virtual ? 0 : 2) + (/^192\.168\./.test(i.address) ? 1 : 0) });
    }
  }
  return out.sort((a, b) => b.score - a.score).map(x => x.ip);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }
function body(req) {
  return new Promise(resolve => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 10000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}

const api = {
  async create(b) {
    const room = createRoom(); const p = addPlayer(room, '大螢幕', true);
    return { code: room.code, pid: p.id };
  },
  async join(b) {
    const room = rooms.get(String(b.code || '').trim());
    if (!room) throw [404, '找不到這個房間代碼'];
    if (b.pid && room.players.has(b.pid)) {
      if (b.name) room.players.get(b.pid).name = String(b.name).trim().slice(0, 12) || room.players.get(b.pid).name;
      return { code: room.code, pid: b.pid };
    }
    if (room.players.size >= 31) throw [400, '房間人數已滿'];
    const p = addPlayer(room, b.name);
    if (room.phase !== 'lobby') p.score = 0; // 中途加入從 0 分開始
    return { code: room.code, pid: p.id };
  },
  async settings(b, room) {
    hostOnly(room, b); if (room.phase !== 'lobby') throw [400, '比賽進行中'];
    const s = b.settings || {}, cur = room.settings;
    if (MODES[s.mode]) cur.mode = s.mode;
    if ([5, 10, 15, 20, 30].includes(+s.rounds)) cur.rounds = +s.rounds;
    if ([10, 15, 20, 30].includes(+s.duration)) cur.duration = +s.duration;
    if (Array.isArray(s.artists)) cur.artists = s.artists.filter(n => findArtist(n));
    broadcast(room); return {};
  },
  async addArtist(b, room) {
    hostOnly(room, b);
    const name = String(b.name || '').trim().slice(0, 20);
    if (!name) throw [400, '請輸入歌手名稱'];
    let entry = findArtist(name);
    if (!entry) { entry = { artist: name, aliases: [name], songs: [], custom: true }; customArtists.push(entry); }
    if (!room.settings.artists.includes(name)) room.settings.artists.push(name);
    if (!ready(name)) enqueue(entry);
    broadcast(room); return {};
  },
  async start(b, room) {
    hostOnly(room, b);
    if (room.phase === 'playing' || room.phase === 'reveal') throw [400, '比賽已經開始了'];
    const av = availability(room); const m = room.settings.mode;
    if (m === 'title' && !av.title) throw [400, '勾選的歌手主打歌太少（至少要 4 首），請多勾幾位或等曲庫抓完'];
    if (m === 'artist' && !av.artist) throw [400, '猜歌手至少要勾 2 位已抓好曲庫的歌手'];
    if (m === 'lyrics' && !av.lyrics) throw [400, '歌詞題庫是空的，請先在 lyrics.json 填入歌詞'];
    if (m === 'mix' && !(av.title || av.artist || av.lyrics)) throw [400, '目前沒有可出的題目'];
    for (const p of room.players.values()) { p.score = 0; p.streak = 0; }
    room.total = m === 'lyrics' ? Math.min(room.settings.rounds, av.lyrics.length) : room.settings.rounds;
    room.round = 0; room.used.clear();
    startRound(room); return {};
  },
  async answer(b, room) {
    const p = room.players.get(b.pid);
    if (!p || p.screen || room.phase !== 'playing') throw [400, '現在不能作答'];
    if (Date.now() < room.q.startAt) throw [400, '還沒開始'];
    if (p.choice !== null) return {};
    const c = +b.choice; if (!(c >= 0 && c < room.q.options.length)) throw [400, '選項錯誤'];
    p.choice = c; p.answeredAt = Date.now();
    const active = [...room.players.values()].filter(x => x.connected && !x.screen);
    if (active.length && active.every(x => x.choice !== null)) endRound(room); else broadcast(room);
    return {};
  },
  async next(b, room) {
    hostOnly(room, b);
    if (room.phase === 'playing') endRound(room);
    else if (room.phase === 'reveal') { if (room.round >= room.total) endGame(room); else startRound(room); }
    return {};
  },
  async lobby(b, room) {
    hostOnly(room, b); clearTimeout(room.timer);
    room.phase = 'lobby'; room.q = null; room.round = 0;
    for (const p of room.players.values()) { p.score = 0; p.streak = 0; }
    broadcast(room); return {};
  },
  async kick(b, room) {
    hostOnly(room, b);
    if (b.target === room.hostId) throw [400, '不能踢自己'];
    room.players.delete(b.target);
    for (const c of [...room.clients]) if (c.pid === b.target) { try { c.res.end(); } catch {} room.clients.delete(c); }
    broadcast(room); return {};
  },
};
function hostOnly(room, b) { if (room.hostId !== b.pid) throw [403, '只有主持人可以操作']; }

function events(req, res, url) {
  const room = rooms.get(url.searchParams.get('code'));
  const pid = url.searchParams.get('pid');
  if (!room || !room.players.has(pid)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 2000\n\n');
  const client = { res, pid };
  room.clients.add(client);
  const p = room.players.get(pid); p.connected = true;
  broadcast(room);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20000);
  req.on('close', () => {
    clearInterval(ping); room.clients.delete(client);
    const pl = room.players.get(pid);
    if (pl && ![...room.clients].some(c => c.pid === pid)) {
      pl.connected = false;
      if (room.clients.size === 0) room.emptySince = Date.now();
      if (room.phase === 'playing') {
        const active = [...room.players.values()].filter(x => x.connected && !x.screen);
        if (active.length && active.every(x => x.choice !== null)) endRound(room);
      }
      broadcast(room);
    }
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/events') return events(req, res, url);
    if (url.pathname === '/api/info') return json(res, 200, { ips: lanIPs(), port: PORT });
    if (url.pathname === '/api/qr') {
      const text = url.searchParams.get('text') || '';
      if (!QR || !/^https?:\/\//.test(text) || text.length > 300) { res.writeHead(404); return res.end(); }
      const svg = await QR.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1a1033', light: '#ffffff' } });
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=3600' });
      return res.end(svg);
    }
    const m = url.pathname.match(/^\/api\/(\w+)$/);
    if (m && req.method === 'POST' && api[m[1]]) {
      const b = await body(req);
      let room = null;
      if (!['create', 'join'].includes(m[1])) {
        room = rooms.get(String(b.code)); if (!room) throw [404, '房間不存在了'];
      }
      return json(res, 200, await api[m[1]](b, room));
    }
    // 靜態檔案
    let file = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    file = path.normalize(path.join(ROOT, 'public', file));
    if (!file.startsWith(path.join(ROOT, 'public'))) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  } catch (e) {
    if (Array.isArray(e)) return json(res, e[0], { error: e[1] });
    console.error(e); json(res, 500, { error: '伺服器錯誤' });
  }
});

// 沒人的房間 30 分鐘後清掉
setInterval(() => {
  for (const [code, r] of rooms) if (r.clients.size === 0 && Date.now() - r.emptySince > 30 * 60 * 1000) { clearTimeout(r.timer); rooms.delete(code); }
}, 60000);

if (process.argv.includes('--refresh')) cache = { artists: {} };
server.listen(PORT, '0.0.0.0', () => {
  console.log('\n🎤 華語金曲猜歌 PK 賽 已啟動');
  console.log(`   本機：http://localhost:${PORT}`);
  for (const ip of lanIPs()) console.log(`   同網路的手機：http://${ip}:${PORT}`);
  const todo = ARTISTS.filter(a => !ready(a.artist));
  if (todo.length) console.log(`\n第一次啟動要去 iTunes 抓 ${todo.length} 位歌手的試聽片段（約 ${Math.ceil(todo.length * 5 / 60)} 分鐘），抓好的歌手可以先玩。\n`);
  // 已勾選的先抓
  todo.sort((a, b) => b.on - a.on).forEach(enqueue);
});
