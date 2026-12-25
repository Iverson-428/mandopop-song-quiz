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
const ARTISTS = require('./songs.js');

// ---------------------------------------------------------------- 曲庫
let cache = { artists: {} };
try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch {}
// 網頁版本：更新上線後，開著舊網頁的手機會自動重新整理
const BUILD = require('crypto').createHash('md5').update(fs.readFileSync(path.join(__dirname, 'public', 'app.js'))).digest('hex').slice(0, 8);
const customArtists = []; // 主持人臨時加入的歌手
const saveCache = () => fs.writeFile(CACHE_FILE, JSON.stringify(cache), () => {});

// 每位歌手的熱門歌數量：至少 30 首；歌很多的歌手（周杰倫、蔡依林…）最多收到 60 首，但會留至少 15 首冷門歌給猜歌手
const CUSTOM_V = 2; // 自己加的歌手的抓歌規則改過就加 1，舊的會重抓
const HIT_MIN = 30, HIT_MAX = 60, DEEP_KEEP = 15;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s).toLowerCase()
  .replace(/[（(\[【].*?[)）\]】]/g, '')
  .replace(/[\s'’"“”.,!?！？、，。:：\-–—_~～·]/g, '');
// 顯示用歌名：拿掉 (feat. xxx)、(電影主題曲) 這類括號，避免洩漏答案
const clean = s => String(s).replace(/\s*[（(\[【][^)）\]】]*[)）\]】]\s*/g, ' ').trim() || String(s);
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
  return null; // 連不上（和「查得到但沒有歌」分開）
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
  if (!res) { entry.failed = true; console.log(`  ✗ ${entry.artist}：連不上 iTunes`); broadcastAll(); return; }
  entry.failed = false;
  // 自己加的歌手：輸入的名字和 iTunes 上的不一樣時（例如本名「黃麗玲」→「A-Lin」），改用搜尋結果裡最常出現的歌手名來比對
  if (entry.custom) {
    const own = res.filter(r => aliasOk(entry, r.artistName || '')).length;
    const count = new Map();
    for (const r of res) if (r.kind === 'song' && r.artistName && !/[&,＆、]| x /i.test(r.artistName)) count.set(r.artistName, (count.get(r.artistName) || 0) + 1);
    const [name, n] = [...count].sort((a, b) => b[1] - a[1])[0] || [];
    if (name && n >= 10 && n > own * 2 && !aliasOk(entry, name)) { entry.aliases.push(name); console.log(`  ${entry.artist} 在 iTunes 上叫「${name}」`); }
  }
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
      const more = (await itunes(`${title} ${entry.artist}`, 15)) || [];
      const r = more.find(r => r.kind === 'song' && r.previewUrl && aliasOk(entry, r.artistName || '')
        && !BAD.test(r.trackName) && norm(r.trackName).startsWith(k));
      if (r) t = toTrack(r, 999);
    }
    if (t) hits.push({ ...t, t: title }); else missing.push(title);
  }
  // 每位歌手補到 30 首：照 iTunes 熱門順序補上（猜歌名用）
  for (const t of tracks) {
    if (hits.length >= Math.min(HIT_MAX, Math.max(HIT_MIN, tracks.filter(x => x.solo).length - DEEP_KEEP))) break;
    const k = norm(t.t);
    if (hits.some(h => { const hk = norm(h.t); return hk === k || k.startsWith(hk) || hk.startsWith(k); })) continue;
    hits.push(t);
  }

  // 冷門歌（猜歌手用）：不在上面的熱門 30 首裡、獨唱
  const hitKeys = new Set(hits.map(h => norm(h.t)));
  const notHit = t => t.solo && !/feat|with|&|＆|合唱|對唱/i.test(t.t) && !hitKeys.has(norm(t.t))
    && ![...hitKeys].some(k => norm(t.t).startsWith(k));
  let deep = tracks.filter(notHit);
  const era = deep.filter(t => t.y >= 1994 && t.y <= 2012);
  if (era.length >= 8) deep = era;
  if (deep.length < 5) deep = tracks.filter(t => t.solo && t.r >= 10); // 歌太少的歌手：放寬

  cache.artists[entry.artist] = { at: Date.now(), hits, deep, missing, ...(entry.custom ? { v: CUSTOM_V } : {}) };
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
// 主持人加歌手：名字跟內建歌手一樣（含別名，例如輸入「黃麗玲」就是內建的 A-Lin）就直接勾那位
function addCustom(room, raw) {
  const name = String(raw || '').trim().slice(0, 20); if (!name) return null;
  const low = name.toLowerCase();
  let entry = findArtist(name) || allArtists().find(a => a.aliases.some(x => x.toLowerCase() === low));
  if (!entry) { entry = { artist: name, aliases: [name], songs: [], custom: true }; customArtists.push(entry); }
  if (entry.custom && !room.custom.includes(entry.artist)) room.custom.push(entry.artist);
  if (!room.settings.artists.includes(entry.artist)) room.settings.artists.push(entry.artist);
  const c = ready(entry.artist);
  if (!c || (!c.hits.length && !c.deep.length) || (entry.custom && c.v !== CUSTOM_V)) { delete cache.artists[entry.artist]; enqueue(entry); } // 沒抓到或查無歌，再加一次就重查
  return entry.artist;
}
const findArtist = name => allArtists().find(a => a.artist === name);
const ready = name => cache.artists[name];

const genderOf = n => (findArtist(n) || {}).g || null; // f / m；自己加的歌手是 null

// 每個房間只顯示內建歌手 + 這個房間主持人自己加的歌手
function artistList(room) {
  return [...ARTISTS, ...customArtists.filter(a => room.custom.includes(a.artist))].map(a => {
    const c = ready(a.artist);
    return { name: a.artist, on: !!a.on, custom: !!a.custom, ready: !!c,
      loading: !c && queue.includes(a), failed: !c && !!a.failed && !queue.includes(a),
      none: !!c && !c.hits.length && !c.deep.length, hits: c ? c.hits.length : 0, deep: c ? c.deep.length : 0 };
  });
}

// ---------------------------------------------------------------- 歌詞（出題時向 LRCLIB 公開歌詞庫查詢，簡體自動轉繁體）
let toTW = s => s, toCN = s => s;
try {
  const OpenCC = require('opencc-js');
  toTW = OpenCC.Converter({ from: 'cn', to: 'tw' });
  toCN = OpenCC.Converter({ from: 'tw', to: 'cn' });
} catch { /* 沒裝 opencc-js 就不轉換 */ }
const lyricCache = new Map(); // 'artist|title' → 句子陣列；查不到存 null
// 去掉作詞作曲這類工作人員名單（幾乎都有冒號）
const CREDIT = /[:：]|作詞|作曲|編曲|製作人|監製|混音|錄音|母帶|版權所有|OP\s*\/|SP\s*\//i;
const clen = s => [...s].length;
const okLen = l => clen(l) >= 4 && clen(l) <= 22;

// ---------------------------------------------------------------- 試聽片段裡唱到哪幾句
// preview-sync.json 是離線用語音辨識分析的結果：每首歌的 30 秒試聽片段裡有哪些歌詞、各在片段第幾秒
// 有分析到的歌，接下一句、搶答接歌會挑片段裡真的有唱的句子出題，題目播那一段、揭曉播答案那句
let SYNC = {};
try { SYNC = JSON.parse(fs.readFileSync(path.join(__dirname, 'preview-sync.json'), 'utf8')); } catch { /* 沒有就用原本的方式 */ }
const syncOf = h => { const x = SYNC[h.artist + '|' + h.t]; return x && x.lines ? x : null; };
const syncLine = l => l.replace(/\[[^\]]*\]/g, '').replace(/[（(][^)）]*[)）]/g, '').replace(/\s+/g, ' ').trim();
function syncQuestion(sync, full, avoid) {
  const L = sync.lines.map(([t, x]) => ({ t, x: toTW(syncLine(x)) })).filter(l => l.x && /[\u4e00-\u9fff]/.test(l.x) && !CREDIT.test(l.x));
  const all = full || L.map(l => l.x);
  const times = new Map(); all.forEach(l => times.set(norm(l), (times.get(norm(l)) || 0) + 1));
  let cands = [];
  for (let i = 1; i + 1 < L.length; i++) {
    const [a, b, c] = [L[i - 1], L[i], L[i + 1]];
    if (a.t < 0 || c.t > sync.dur - 2.5 || c.t - a.t > 22) continue; // 題目兩句和答案都要在片段裡
    if (!okLen(b.x) || !okLen(c.x) || norm(b.x) === norm(c.x) || norm(a.x) === norm(c.x)) continue;
    cands.push(i);
  }
  if (!cands.length) return null;
  if (avoid) { const fresh = cands.filter(i => !avoid.has(norm(L[i + 1].x))); if (fresh.length) cands = fresh; }
  const hook = cands.filter(i => times.get(norm(L[i].x)) >= 2 && times.get(norm(L[i + 1].x)) >= 2);
  const i = pick(hook.length ? hook : cands), right = L[i + 1].x;
  const pool = [...new Set(all)].filter(l => okLen(l) && ![right, L[i].x, L[i - 1].x].some(x => norm(x) === norm(l)));
  pool.sort((a, b) => Math.abs(clen(a) - clen(right)) - Math.abs(clen(b) - clen(right)));
  const wrong = [];
  for (const l of shuffle(pool.slice(0, 7))) if (wrong.length < 3 && !wrong.some(w => norm(w) === norm(l))) wrong.push(l);
  const from = Math.max(0, L[i - 1].t - 0.4);
  return { prompt: (okLen(L[i - 1].x) ? L[i - 1].x + '\n' : '') + L[i].x, right, wrong, wrongOk: wrong.length >= 3,
    seek: Math.round(from * 100) / 100, cut: Math.round((L[i + 1].t - 0.25) * 100) / 100, revealSeek: Math.max(0, Math.round((L[i + 1].t - 0.3) * 100) / 100) };
}

function cleanLines(text) {
  return toTW(String(text)).split(/\r?\n/)
    .map(l => l.replace(/\[[^\]]*\]/g, '').replace(/[（(][^)）]*[)）]/g, '').replace(/\s+/g, ' ').trim())
    .filter(l => l && !CREDIT.test(l) && /[\u4e00-\u9fff]/.test(l));
}

const lyricRetry = new Map(); // 連不上歌詞庫的歌，什麼時候可以再試
async function lrclib(params) {
  try {
    const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams(params), {
      headers: { 'User-Agent': 'mandopop-song-quiz (home party game)' }, signal: AbortSignal.timeout(6000) });
    return r.ok ? await r.json() : null;
  } catch { return null; } // 連不上（和「查得到但沒有」分開）
}

async function getLyrics(title, artist) {
  const key = artist + '|' + title;
  if (lyricCache.has(key)) return lyricCache.get(key);
  const t = clean(title), k = norm(t);
  const entry = findArtist(artist) || {};
  const name = entry.term || artist;
  // 歌名要對得上，避免抓到同名不同歌
  let failed = false;
  const match = res => { if (!res) { failed = true; return undefined; } return res.find(x => {
    const n = norm(toTW(x.trackName || ''));
    return x.plainLyrics && !x.instrumental && n && (n.startsWith(k) || k.startsWith(n));
  }); };
  let hit = match(await lrclib({ track_name: t, artist_name: name }));
  if (!hit) hit = match(await lrclib({ track_name: toCN(t), artist_name: toCN(name) }));
  if (!hit) hit = match(await lrclib({ q: `${t} ${name}` }));
  if (!hit && failed) { lyricRetry.set(key, Date.now() + 120000); return null; } // 歌詞庫連不上：2 分鐘後再試，不要當成沒有歌詞
  const lines = hit ? cleanLines(hit.plainLyrics) : null;
  const ok = lines && lines.length >= 8 ? lines : null;
  lyricCache.set(key, ok);
  return ok;
}

// ---------------------------------------------------------------- 搶答接歌：聽歌詞自動判定
// 手機用瀏覽器的語音辨識把唱的內容轉成文字，這裡跟答案比對。用拼音比，同音字（你/妳、在/再）也算對；
// 捲舌、後鼻音不分（zh/z、ing/in），英文單字整個當一個。
let toPinyin = null;
try { toPinyin = require('pinyin-pro').pinyin; } catch { /* 沒裝 pinyin-pro 就逐字比 */ }
function singTokens(text) {
  const out = [];
  for (const m of String(text).toLowerCase().matchAll(/[\u4e00-\u9fff]+|[a-z0-9]+/g)) {
    if (!/[\u4e00-\u9fff]/.test(m[0])) { out.push(m[0]); continue; }
    const cn = toCN(m[0]).replace(/妳/g, '你'); // 先轉簡體；「妳」pinyin-pro 會讀成 nai，改成「你」
    const syl = toPinyin ? toPinyin(cn, { toneType: 'none', type: 'array' }) : [...cn];
    for (const s of syl) out.push(s.replace(/^([zcs])h/, '$1').replace(/ng$/, 'n'));
  }
  return out;
}
const lcs = (a, b) => {
  const dp = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) { const t = dp[j]; dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]); prev = t; }
  }
  return dp[b.length];
};
// 唱對了幾成：答案的音節有幾成依序出現在聽到的內容裡。只在跟答案差不多長的一段裡找，
// 不然唱了一大串別的歌詞也可能湊到同樣的字。
// 答案的後半段也要唱到一半以上才算數：像〈傳奇〉「想你時 你在天邊 → 想你時 你在腦海」，只唱題目那句就會對到七成
function singScore(heard, answer) {
  const a = singTokens(answer), h = singTokens(heard);
  if (!a.length || !h.length) return 0;
  const tail = a.slice(Math.floor(a.length * 0.6));
  const win = Math.ceil(a.length * 1.6) + 2;
  let best = 0, tailBest = 0;
  for (let s = 0; s === 0 || s + win <= h.length; s++) {
    const w = h.slice(s, s + win);
    best = Math.max(best, lcs(a, w)); tailBest = Math.max(tailBest, lcs(tail, w));
  }
  const score = best / a.length;
  return tailBest / tail.length >= 0.5 ? score : Math.min(score, SING_OK - 0.01); // 後半段沒唱到：最多算「不確定」
}
const SING_OK = 0.7;     // 對到七成以上 → 自動判唱對
const SING_BAD = 0.45;   // 唱完了、聽到的字夠多，卻對不到四成五 → 自動判唱錯
const SING_COVER = 0.6;  // 「聽到的字夠多」：至少答案的六成長度；太少代表沒聽清楚，交給主持人

// 看歌詞猜歌：挑一段不含歌名的歌詞（兩句比較好猜）
function pickLyric(lines, title) {
  const k = norm(clean(title));
  const good = l => okLen(l) && !norm(l).includes(k);
  // 線索要夠：兩句連在一起，或單句至少 10 個字
  const prompt = i => lines[i + 1] && good(lines[i + 1]) ? lines[i] + '\n' + lines[i + 1] : lines[i];
  const cands = lines.map((l, i) => i).filter(i => good(lines[i]) && clen(prompt(i).replace('\n', '')) >= 10);
  if (!cands.length) return null;
  return { prompt: prompt(pick(cands)) };
}

// 接下一句：挑一句「後面接的句子是固定的」，干擾選項用同一首歌裡長度相近的句子
function pickNext(lines, chorus = false, avoid = null) {
  const nextOf = new Map();
  lines.forEach((l, i) => { if (i + 1 < lines.length) (nextOf.get(l) || nextOf.set(l, new Set()).get(l)).add(lines[i + 1]); });
  let cands = [];
  for (let i = 1; i + 1 < lines.length; i++) {
    const cur = lines[i], nx = lines[i + 1];
    // 答案不能跟題目裡的句子一樣（例如「我不想我不想不想長大」連唱兩次），太好猜
    if (okLen(cur) && okLen(nx) && norm(cur) !== norm(nx) && norm(lines[i - 1]) !== norm(nx) && nextOf.get(cur).size === 1) cands.push(i);
  }
  if (!cands.length) return null;
  if (avoid) { const fresh = cands.filter(i => !avoid.has(norm(lines[i + 1]))); if (fresh.length) cands = fresh; }
  if (chorus) {
    // 副歌最多人會唱：題目句和答案句都在歌詞裡出現 2 次以上；歌詞沒寫重複段落的話，就挑開頭那段（前 8 句）
    const times = new Map();
    lines.forEach(l => times.set(norm(l), (times.get(norm(l)) || 0) + 1));
    const hook = cands.filter(i => times.get(norm(lines[i])) >= 2 && times.get(norm(lines[i + 1])) >= 2);
    const intro = cands.filter(i => i <= 8);
    cands = hook.length ? hook : intro.length ? intro : cands;
  }
  const i = pick(cands), right = lines[i + 1];
  const pool = [...new Set(lines)].filter(l => okLen(l) && ![right, lines[i], lines[i - 1]].some(x => norm(x) === norm(l)));
  pool.sort((a, b) => Math.abs(clen(a) - clen(right)) - Math.abs(clen(b) - clen(right)));
  const wrong = [];
  for (const l of shuffle(pool.slice(0, 7))) if (wrong.length < 3 && !wrong.some(w => norm(w) === norm(l))) wrong.push(l);
  if (wrong.length < 3) return null;
  return { prompt: (okLen(lines[i - 1]) ? lines[i - 1] + '\n' : '') + lines[i], right, wrong };
}

// 接下一句、搶答接歌要大家都會唱：照「經典程度」分層，上一層的歌都出過了才往下一層
//   1. 超經典（songs.js 的 top）→ 2. 精選主打（songs.js 的 songs）→ 3. 各歌手 iTunes 最熱門前 10 首 → 前 20 首 → 前 30 首 → 其他
// 同一個房間連玩好幾局會一路往下出；整個曲庫都出完了才從超經典重新開始
const TIERS = [h => h.classic, h => h.curated, h => h.rank < 10, h => h.rank < 20, h => h.rank < 30, () => true];
const TIER_NAMES = ['超經典', '精選主打', '熱門前 10', '熱門前 20', '熱門前 30', '其他'];
const lyricKey = h => h.artist + '|' + h.t;
const noClue = new Set(); // 看歌詞猜歌挑不出線索的歌
const noLine = new Set();
const noSync = new Set(); // 分析過但挑不出題目的歌
const lyricOk = h => lyricCache.get(lyricKey(h)) !== null && !noLine.has(lyricKey(h)) && !((lyricRetry.get(lyricKey(h)) || 0) > Date.now());
const hasSync = h => !!syncOf(h) && !noSync.has(lyricKey(h));

// 歌手平均出題：每個玩法各自平均，先挑這一局這個玩法出過最少次的歌手，再從他的歌裡挑，歌多的歌手不會比較常出現
// 同次數時，先挑整局（所有玩法加總）出過最少次的，並避開上一題的歌手
function fairArtists(room, mode, names) {
  const least = (list, f) => { const m = Math.min(...list.map(f)); return list.filter(x => f(x) === m); };
  let list = least([...new Set(names)], n => room.modeTurns.get(mode + '|' + n) || 0);
  list = least(list, n => room.turns.get(n) || 0);
  const other = list.filter(n => n !== room.lastArtist);
  return new Set(other.length ? other : list);
}
function countTurn(room, mode, artist) {
  room.turns.set(artist, (room.turns.get(artist) || 0) + 1);
  room.modeTurns.set(mode + '|' + artist, (room.modeTurns.get(mode + '|' + artist) || 0) + 1);
  room.lastArtist = artist;
}
// 新的一局重新算，但上一局比較常出的歌手排後面（題數比歌手少時，下一局先輪到還沒出過的）
function resetTurns(room) {
  const min = Math.min(...room.settings.artists.map(n => room.turns.get(n) || 0));
  room.turns = new Map([...room.turns].filter(([, n]) => n > min).map(([a]) => [a, 1]));
  room.modeTurns = new Map();
}
function tierPool(room, av, mode, skip = new Set()) {
  for (let pass = 0; pass < 2; pass++) {
    const left = av.hitPool.filter(h => (hasSync(h) || lyricOk(h)) && !room.used.has(h.u));
    const open = left.filter(h => !skip.has(h.artist));
    if (open.length) {
      const fair = fairArtists(room, mode, open.map(h => h.artist));
      const pool = [...fair].flatMap(n => {
        const own = open.filter(h => h.artist === n), synced = own.filter(hasSync);
        const from = synced.length ? synced : own; // 試聽片段分析過的歌優先（才播得出題目那段）
        return from.filter(TIERS.find(f => from.some(f)));
      });
      return pool;
    }
    if (left.length) return []; // 剩下的歌手這題都試過了
    av.hitPool.forEach(h => room.used.delete(h.u)); // 全部出過了：從頭再來
  }
  return [];
}
// 聽前奏猜歌名、看歌詞猜歌：大致也是超經典先出、慢慢往下，但不要跟接歌走一模一樣的路線——
// 每題有 SOFT_MIX 的機率混入下一層（甚至下下層）的歌，所以會穿插幾首次經典的
const SOFT_MIX = 0.35;
function softTierPool(room, av, mode, ok = () => true, skip = new Set()) {
  for (let pass = 0; pass < 2; pass++) {
    const left = av.hitPool.filter(h => ok(h) && !room.used.has(h.u));
    const open = left.filter(h => !skip.has(h.artist));
    if (open.length) {
      return [...fairArtists(room, mode, open.map(h => h.artist))].flatMap(n => {
        const own = open.filter(h => h.artist === n);
        const layers = TIERS.map(f => own.filter(f)).filter(l => l.length);
        let depth = 0;
        while (depth + 1 < layers.length && depth < 2 && Math.random() < SOFT_MIX) depth++;
        return layers[depth];
      });
    }
    if (left.length) return [];
    av.hitPool.forEach(h => room.used.delete(h.u)); // 全部出過了：從頭再來
  }
  return [];
}
// 隨機挑 8 首來試；這 8 首裡已經查到歌詞的先試，出題比較快（不能整個曲庫都偏向查過的歌，不然新房間會一直出同幾首）
// 每位歌手先各挑一首，歌多的歌手不會佔掉大部分名額
const tryOrder = pool => {
  const one = new Map(); for (const h of shuffle([...pool])) if (!one.has(h.artist)) one.set(h.artist, h);
  return shuffle([...one.values()]).slice(0, 8).sort((a, b) => (lyricCache.get(lyricKey(b)) ? 1 : 0) - (lyricCache.get(lyricKey(a)) ? 1 : 0));
};

async function lyricSource(room, av, mode) {
  if (mode === 'lyrics') { // 看歌詞猜歌：大致照經典程度往下出（會穿插次經典的）
    const tried = new Map(), skip = new Set(); // 同一位歌手試 6 首都不行才換人（連不上歌詞庫的話 2 首就換，免得等太久）
    for (let attempt = 0; attempt < 14; attempt++) {
      const pool = softTierPool(room, av, mode, h => lyricOk(h) && !noClue.has(lyricKey(h)) && h.u !== room.lastLyric, skip);
      if (!pool.length) return null;
      for (const s of tryOrder(pool)) {
        const lines = await getLyrics(s.t, s.artist);
        const got = lines && pickLyric(lines, s.t);
        if (lines && !got) noClue.add(lyricKey(s));
        if (got) { room.used.add(s.u); room.lastLyric = s.u; return { s, ...got }; }
        tried.set(s.artist, (tried.get(s.artist) || 0) + (lyricRetry.has(lyricKey(s)) ? 3 : 1)); if (tried.get(s.artist) >= 6) skip.add(s.artist);
      }
    }
    return null;
  }
  // 接下一句、搶答接歌：從目前這一層挑；挑不到（沒歌詞、挑不出句子）會被排除，下一輪自然往下一層找
  const tried = new Map(), skip = new Set();
  for (let attempt = 0; attempt < 8; attempt++) {
    const pool = tierPool(room, av, mode, skip);
    if (!pool.length) return null;
    for (const s of tryOrder(pool)) {
      tried.set(s.artist, (tried.get(s.artist) || 0) + 1); if (tried.get(s.artist) >= 3) skip.add(s.artist);
      const sync = syncOf(s);
      const usable = sync && !noSync.has(lyricKey(s));
      // 分析過的歌本身就有歌詞，歌詞庫太慢就不等
      const lines = usable ? await Promise.race([getLyrics(s.t, s.artist), sleep(2500).then(() => null)]) : await getLyrics(s.t, s.artist);
      if (usable) {
        const got = syncQuestion(sync, lines, room.usedLines);
        if (got && (mode === 'buzz' || got.wrongOk)) {
          room.used.add(s.u); room.lastLyric = s.u; room.usedLines.add(norm(got.right));
          return { s, ...got };
        }
        noSync.add(lyricKey(s)); continue; // 片段裡挑不出題目：先跳過，分析過的歌都出完了才用一般方式出
      }
      if (!lines) continue;
      const got = pickNext(lines, true, room.usedLines); // 都優先挑副歌
      if (!got) { noLine.add(lyricKey(s)); continue; }
      room.used.add(s.u); room.lastLyric = s.u;
      room.usedLines.add(norm(got.right));
      return { s, ...got };
    }
  }
  return null;
}

// 背景先查幾首的歌詞，下一題就不用等
function prewarm(room) {
  const lm = room.settings.modes.filter(x => x === 'lyrics' || x === 'next' || x === 'buzz');
  if (!lm.length) return;
  const m = pick(lm);
  const av = availability(room);
  const base = m === 'lyrics' ? softTierPool(room, av, m, lyricOk) : tierPool(room, av, m);
  const todo = shuffle(base.filter(h => !lyricCache.has(lyricKey(h)))).slice(0, 3);
  (async () => { for (const s of todo) await getLyrics(s.t, s.artist); })().catch(() => {});
}

// ---------------------------------------------------------------- 房間
const rooms = new Map();
const MODES = { title: '聽前奏猜歌名', artist: '聽聲音猜歌手', lyrics: '看歌詞猜歌', next: '看歌詞接下一句', buzz: '搶答接歌' };
const MODE_KEYS = Object.keys(MODES);
const newCode = () => { let c; do { c = String(Math.floor(1000 + Math.random() * 9000)); } while (rooms.has(c)); return c; };
const newId = () => crypto.randomBytes(8).toString('hex');
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = a => a[Math.floor(Math.random() * a.length)];

function createRoom() {
  const room = {
    code: newCode(), hostId: null, custom: [], players: new Map(), clients: new Set(), gen: 0,
    phase: 'lobby', round: 0, q: null, timer: null, nextAt: 0, used: new Set(), plays: new Map(), usedLines: new Set(), lastLyric: null, turns: new Map(), modeTurns: new Map(), lastArtist: null, bag: [], emptySince: Date.now(),
    settings: { modes: ['title'], rounds: 10, duration: 20, artists: ARTISTS.filter(a => a.on).map(a => a.artist) },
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
  const hitPool = sel.flatMap(n => {
    const entry = findArtist(n) || {};
    const top = new Set((entry.top || []).map(t => norm(clean(t))));
    const main = new Set((entry.custom ? [] : entry.songs || []).map(t => norm(clean(t))));
    const hits = ready(n).hits.map((h, rank) => ({ ...h, artist: n, rank, classic: top.has(norm(clean(h.t))), curated: main.has(norm(clean(h.t))) }));
    if (!hits.some(h => h.classic)) hits.forEach(h => { h.classic = h.rank < 3; });
    return hits;
  });
  // 猜歌手：答案和選項必須同性別，所以只出「勾選的同性別歌手至少 4 位」那一組的歌手（自己加的歌手不知道性別，不出這個玩法）
  const byG = g => sel.filter(n => genderOf(n) === g);
  const deepArtists = sel.filter(n => ready(n).deep.length && genderOf(n) && byG(genderOf(n)).length >= 4);
  const enough = hitPool.length >= 4;
  return { title: enough, artist: deepArtists.length >= 1, lyrics: enough, next: enough, buzz: enough, hitPool, deepArtists, sel };
}

// 猜歌名的干擾選項：要嘛四個都同一位歌手，要嘛四個都是不同歌手（不會出現三個一樣、一個不同）
function titleOptions(av, ans, allHits) {
  const same = shuffle(av.hitPool.filter(h => h.artist === ans.artist && norm(h.t) !== norm(ans.t)));
  const pick3 = list => {
    const out = [];
    for (const o of list) if (out.length < 3 && !out.some(x => norm(x.t) === norm(o.t))) out.push(o);
    return out.length === 3 ? out : null;
  };
  // 選項只用勾選的歌手：勾不到 4 位就湊不出四位不同歌手，一律出同一位歌手的歌
  const g0 = genderOf(ans.artist);
  const manyArtists = !!g0 && new Set(av.hitPool.filter(h => genderOf(h.artist) === g0).map(h => h.artist)).size >= 4;
  let opts = !manyArtists || Math.random() < 0.4 ? pick3(same) : null;
  if (!opts) {
    // 每位歌手只取一首，確保四個選項是四位不同歌手
    // 四位不同歌手時也要同性別（女歌手的歌，其他三個選項也都是女歌手）
    const g = genderOf(ans.artist);
    const src = g ? shuffle(av.hitPool.filter(h => h.artist !== ans.artist && genderOf(h.artist) === g && norm(h.t) !== norm(ans.t))) : [];
    const seen = new Set(), diff = [];
    for (const o of src) if (!seen.has(o.artist) && diff.length < 3) { seen.add(o.artist); diff.push(o); }
    opts = diff.length === 3 ? diff : (pick3(same) || diff); // 同性別湊不到四位不同歌手時，改出同一位歌手的歌
  }
  return opts.map(o => ({ label: clean(o.t), sub: o.artist }));
}

async function makeQuestion(room) {
  const av = availability(room);
  const chosen = room.settings.modes.filter(m => av[m]);
  const modes = chosen.length ? chosen : MODE_KEYS.filter(m => av[m]); // 勾的玩法都出不了題時，改出其他玩法，不會卡死
  if (!modes.length) return null;
  // 勾了好幾種玩法時輪流出，每種出現的次數差不多
  room.bag = room.bag.filter(m => modes.includes(m));
  if (!room.bag.length) room.bag = shuffle([...modes]);
  let mode = room.bag.shift();
  const allHits = allArtists().filter(a => ready(a.artist)).flatMap(a => ready(a.artist).hits.map(h => ({ ...h, artist: a.artist })));

  if (mode === 'buzz') {
    // 搶答接歌：播這首熱門歌、顯示前兩句，手機搶答，搶到的人唱出下一句，主持人判定
    const src = await lyricSource(room, av, 'buzz');
    if (src) {
      const { s } = src;
      return { mode, prompt: src.prompt, audio: s.u, options: [], answer: -1, revealAudio: s.u,
        ...(src.cut ? { seek: src.seek, loopEnd: src.cut, revealSeek: src.revealSeek } : {}),
        reveal: { title: clean(s.t), artist: s.artist, art: s.a, year: s.y, line: src.right },
        buzz: { current: null, wrong: [], winner: null, peek: false, remain: 0, heard: '', score: 0, unsure: false, last: null, auto: false, recording: false, readyAt: 0, pressBy: 0 } };
    }
    console.log('歌詞庫查不到可用的歌，這題改出聽歌猜歌名');
    mode = 'title';
  }

  if (mode === 'lyrics' || mode === 'next') {
    const src = await lyricSource(room, av, mode);
    if (src) {
      const { s } = src;
      const reveal = { t: s.t, artist: s.artist, a: s.a, y: s.y };
      const q = mode === 'lyrics'
        ? finalize(mode, src.prompt, null, reveal, titleOptions(av, s, allHits), { label: clean(s.t), sub: s.artist })
        : finalize(mode, src.prompt, null, reveal, src.wrong.map(x => ({ label: x })), { label: src.right });
      q.revealAudio = s.u; // 揭曉時播這首歌
      if (mode === 'next') q.reveal.line = src.right;
      if (mode === 'next' && src.cut) { // 題目播題目那兩句，播到答案前停住；揭曉從答案那句播
        q.audio = s.u; q.seek = src.seek; q.stopAt = Math.max(1, src.cut - src.seek); q.revealSeek = src.revealSeek;
      }
      return q;
    }
    console.log('歌詞庫查不到可用的歌，這題改出聽歌猜歌名');
    mode = 'title';
  }

  if (mode === 'title') {
    const ans = pick(tryOrder(softTierPool(room, av, mode))); room.used.add(ans.u); // 大致照經典程度往下出（會穿插次經典的）
    return finalize(mode, null, ans.u, ans, titleOptions(av, ans, allHits), { label: clean(ans.t), sub: ans.artist });
  }

  // artist
  // 先挑還有沒出過的冷門歌的歌手；全部出完才重來
  let left = av.deepArtists.filter(x => ready(x).deep.some(t => !room.used.has(t.u)));
  if (!left.length) { av.deepArtists.forEach(x => ready(x).deep.forEach(t => room.used.delete(t.u))); left = av.deepArtists; }
  const n = pick([...fairArtists(room, mode, left)]);
  const pool = ready(n).deep.filter(t => !room.used.has(t.u));
  const ans = pick(pool); room.used.add(ans.u);
  // 干擾選項：只用同性別的歌手（女生歌就全是女歌手），先挑有勾選的，不夠再從全部同性別歌手補
  const g = (findArtist(n) || {}).g;
  // 只用勾選、而且同性別的歌手（deepArtists 已經保證這一組至少 4 位），絕不混不同性別
  const others = shuffle(av.sel.filter(x => x !== n && genderOf(x) === g)).slice(0, 3);
  if (others.length < 3) return null;
  return finalize(mode, null, ans.u, { ...ans, artist: n }, others.slice(0, 3).map(x => ({ label: x })), { label: n });
}

function finalize(mode, prompt, audio, reveal, wrong, right) {
  const options = shuffle([right, ...wrong]);
  return { mode, prompt, audio, options, answer: options.indexOf(right),
    reveal: { title: clean(reveal.t), artist: reveal.artist, art: reveal.a, year: reveal.y }, revealAudio: audio };
}

async function startRound(room) {
  if (room.starting) return;
  room.starting = true;
  clearTimeout(room.timer);
  const gen = room.gen;
  let q = null;
  try { q = await makeQuestion(room); } catch (e) { console.error('出題失敗', e); }
  room.starting = false;
  if (gen !== room.gen || !rooms.has(room.code)) return; // 等歌詞期間主持人回大廳或關房了
  if (!q) return endGame(room);
  room.round++;
  room.q = q; countTurn(room, q.mode, q.reveal.artist);
  if (q.audio && (q.mode === 'title' || q.mode === 'artist')) {
    const n = room.plays.get(q.audio) || 0; room.plays.set(q.audio, n + 1);
    q.seek = [0, 10, 5, 14][n % 4]; // 第 2 次出就從別的地方開始播
  }
  const lead = room.q.audio ? 3500 : 2500; // 留時間讓各裝置先載入音樂
  room.q.startAt = Date.now() + lead;
  room.q.endsAt = room.q.startAt + ((room.q.stopAt || 0) + room.settings.duration) * 1000;
  if (room.q.mode === 'buzz') room.q.endsAt = room.q.startAt + Math.max(room.settings.duration, BUZZ_MIN) * 1000; // 搶答接歌：沒人搶之前整段歌都播得完
  room.q.dur = room.q.endsAt - room.q.startAt; // 接下一句：音樂停了才開始算時間
  for (const p of room.players.values()) { p.choice = null; p.answeredAt = 0; p.gain = 0; p.correct = false; }
  room.phase = 'playing';
  room.timer = setTimeout(() => endRound(room), room.q.endsAt - Date.now() + 300);
  broadcast(room);
  prewarm(room);
}

function endRound(room) {
  if (room.phase !== 'playing') return;
  clearTimeout(room.timer); clearTimeout(room.prepTimer);
  const dur = room.q.endsAt - room.q.startAt;
  const bz = room.q.buzz;
  if (bz) bz.current = null;
  for (const p of room.players.values()) {
    p.correct = bz ? p.id === bz.winner : p.choice === room.q.answer;
    if (p.correct) {
      p.streak++;
      const elapsed = Math.max(0, p.answeredAt - room.q.startAt);
      // 搶答接歌：唱對固定 1000 分；選擇題越快答對分數越高
      p.gain = (bz ? 1000 : Math.round(1000 - 500 * Math.min(1, elapsed / dur))) + (p.streak >= 3 ? 100 : 0);
      p.score += p.gain;
    } else { p.streak = 0; p.gain = 0; }
  }
  room.phase = 'reveal';
  const last = room.round >= room.total;
  // 大家都答對：只停 2.5 秒就下一題；有人答錯或沒答才停久一點
  const active = [...room.players.values()].filter(p => !p.screen && (p.connected || p.choice !== null));
  const allRight = !bz && active.length > 0 && active.every(p => p.correct);
  room.nextAt = Date.now() + (allRight ? 2500 : last ? 6000 : 8000);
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
  const v = { serverNow: Date.now(), build: BUILD, code: room.code, you: pid, hostId: room.hostId, phase: room.phase,
    settings: room.phase === 'lobby' ? room.settings : { ...room.settings, rounds: room.total }, round: room.round, modes: MODES, players, nextAt: room.nextAt };
  if (room.phase === 'lobby') {
    v.artists = artistList(room);
    const av = availability(room);
    v.available = { title: av.title, artist: av.artist, lyrics: av.lyrics, next: av.next, buzz: av.buzz };
    v.songCount = av.sel.reduce((n, a) => n + ready(a).hits.length + ready(a).deep.length, 0);
  }
  if (q && room.phase !== 'lobby') {
    v.q = { mode: q.mode, prompt: q.prompt, audio: q.audio, seek: q.seek || 0, loopEnd: q.loopEnd || 0, stopAt: q.stopAt || 0, options: q.options, startAt: q.startAt, endsAt: q.endsAt,
      myChoice: me ? me.choice : null, dur: q.dur };
    if (q.buzz) {
      const nm = id => (room.players.get(id) || {}).name || '';
      v.q.buzz = { current: q.buzz.current, currentName: nm(q.buzz.current), wrong: q.buzz.wrong, wrongNames: q.buzz.wrong.map(nm),
        peek: q.buzz.peek, line: q.buzz.peek ? q.reveal.line : null, remain: q.buzz.remain, winnerName: showAns ? nm(q.buzz.winner) : '',
        heard: q.buzz.heard, score: Math.round(q.buzz.score * 100), unsure: q.buzz.unsure, auto: showAns && q.buzz.auto,
        recording: q.buzz.recording, readyAt: q.buzz.readyAt, pressBy: q.buzz.pressBy,
        last: q.buzz.last ? { id: q.buzz.last.id, name: nm(q.buzz.last.id), heard: q.buzz.last.heard, auto: q.buzz.last.auto, timeout: q.buzz.last.timeout } : null };
    }
    if (showAns) { v.q.answer = q.answer; v.q.reveal = q.reveal; v.q.revealAudio = q.revealAudio; v.q.revealSeek = q.revealSeek ?? null; }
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
    // 主持人以前自己加過的歌手（記在大螢幕的瀏覽器裡），開新房間時自動帶進來
    if (Array.isArray(b.custom)) for (const n of b.custom.slice(0, 30)) addCustom(room, n);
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
    if (Array.isArray(s.modes)) { const m = MODE_KEYS.filter(k => s.modes.includes(k)); if (m.length) cur.modes = m; }
    if ([5, 10, 15, 20, 30].includes(+s.rounds)) cur.rounds = +s.rounds;
    if ([10, 15, 20, 30].includes(+s.duration)) cur.duration = +s.duration;
    if (Array.isArray(s.artists)) cur.artists = s.artists.filter(n => findArtist(n));
    broadcast(room); return {};
  },
  async addArtist(b, room) {
    hostOnly(room, b);
    if (!String(b.name || '').trim()) throw [400, '請輸入歌手名稱'];
    const name = addCustom(room, b.name);
    broadcast(room); return { name };
  },
  async removeArtist(b, room) {
    hostOnly(room, b);
    room.custom = room.custom.filter(n => n !== b.name);
    room.settings.artists = room.settings.artists.filter(n => n !== b.name);
    broadcast(room); return {};
  },
  async start(b, room) {
    hostOnly(room, b);
    if (room.phase === 'playing' || room.phase === 'reveal') throw [400, '比賽已經開始了'];
    const av = availability(room); const ms = room.settings.modes;
    if (!ms.some(m => av[m])) throw [400, ms.length === 1 && ms[0] === 'artist' ? '聽聲音猜歌手要勾至少 4 位同性別的歌手（例如 4 位女歌手），選項只會出現勾選、同性別的歌手' : '勾選的歌手歌太少（至少要 4 首），請多勾幾位'];
    for (const p of room.players.values()) { p.score = 0; p.streak = 0; }
    room.total = room.settings.rounds;
    room.round = 0; room.bag = []; resetTurns(room); // 不清 used：同一個房間連玩好幾局也盡量不重複出題
    await startRound(room); return {};
  },
  async answer(b, room) {
    const p = room.players.get(b.pid);
    if (!p || p.screen || room.phase !== 'playing') throw [400, '現在不能作答'];
    if (Date.now() < room.q.startAt) throw [400, '還沒開始'];
    if (room.q.buzz) throw [400, '這題是搶答，請按搶答鈕'];
    if (p.choice !== null) return {};
    const c = +b.choice; if (!(c >= 0 && c < room.q.options.length)) throw [400, '選項錯誤'];
    p.choice = c; p.answeredAt = Date.now();
    const active = [...room.players.values()].filter(x => x.connected && !x.screen);
    if (active.length && active.every(x => x.choice !== null)) endRound(room); else broadcast(room);
    return {};
  },
  // 搶答：第一個按的人搶到，計時暫停，等主持人判定
  async buzz(b, room) {
    const p = room.players.get(b.pid), q = room.q;
    if (!p || p.screen || room.phase !== 'playing' || !q || !q.buzz) throw [400, '現在不能搶答'];
    if (Date.now() < q.startAt) throw [400, '還沒開始'];
    if (q.buzz.wrong.includes(p.id)) throw [400, '這題你已經唱錯了'];
    if (q.buzz.current) return { taken: q.buzz.current !== p.id };
    q.buzz.current = p.id; q.buzz.remain = Math.max(3000, q.endsAt - Date.now());
    q.buzz.heard = ''; q.buzz.score = 0; q.buzz.unsure = false;
    // 先給一段準備時間，之後搶到的人自己按「開始錄音」再唱；時間內沒按就算沒答出來
    q.buzz.recording = false; q.buzz.readyAt = Date.now() + PREP_GAP; q.buzz.pressBy = q.buzz.readyAt + PRESS_MS;
    p.choice = 0; p.answeredAt = Date.now();
    clearTimeout(room.timer); clearTimeout(room.prepTimer);
    room.prepTimer = setTimeout(() => {
      if (room.phase === 'playing' && room.q === q && q.buzz.current === p.id && !q.buzz.recording) buzzWrong(room, true, true);
    }, PREP_GAP + PRESS_MS + 500);
    broadcast(room); return {};
  },
  // 主持人不確定時可以先看答案（看了之後判唱錯，這題就直接結束，因為大家都看到了）
  async peek(b, room) {
    hostOnly(room, b);
    const q = room.q; if (room.phase !== 'playing' || !q || !q.buzz) return {};
    q.buzz.peek = true; broadcast(room); return {};
  },
  async judge(b, room) {
    hostOnly(room, b);
    const q = room.q; if (room.phase !== 'playing' || !q || !q.buzz || !q.buzz.current) return {};
    if (b.ok) { q.buzz.winner = q.buzz.current; q.buzz.auto = false; endRound(room); return {}; }
    buzzWrong(room, false); return {};
  },
  // 搶到的人按下「開始錄音」
  async record(b, room) {
    const q = room.q, bz = q && q.buzz;
    if (room.phase !== 'playing' || !bz || bz.current !== b.pid) throw [400, '現在不能錄音'];
    if (bz.recording) return {};
    bz.recording = true;
    clearTimeout(room.prepTimer);
    room.prepTimer = setTimeout(() => { // 手機一直沒回報結果（斷線之類）：交給主持人
      if (room.phase === 'playing' && room.q === q && bz.current === b.pid && !bz.unsure) { bz.unsure = true; broadcast(room); }
    }, SING_MAX);
    broadcast(room); return {};
  },
  // 搶到的人的手機傳來語音辨識的文字（唱的過程中會一直傳，done 代表唱完了）
  async sing(b, room) {
    const q = room.q, bz = q && q.buzz;
    if (room.phase !== 'playing' || !bz || bz.current !== b.pid || !bz.recording) return {};
    const text = String(b.text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    bz.heard = text; bz.score = singScore(text, q.reveal.line);
    if (bz.score >= SING_OK) { bz.winner = b.pid; bz.auto = true; endRound(room); return { result: 'ok' }; }
    if (b.done) {
      const enough = singTokens(text).length >= singTokens(q.reveal.line).length * SING_COVER;
      if (enough && bz.score < SING_BAD) { buzzWrong(room, true); return { result: 'wrong' }; }
      bz.unsure = true; // 沒聽清楚、或對了一半：交給主持人判定
    }
    broadcast(room); return { result: b.done ? 'unsure' : '' };
  },
  // 主持人改判：剛剛被判唱錯的人其實唱對了（自動判定聽錯時用）
  async overrule(b, room) {
    hostOnly(room, b);
    const q = room.q, bz = q && q.buzz;
    if (!bz || !bz.last || bz.winner) return {};
    const id = bz.last.id, p = room.players.get(id);
    if (!p) return {};
    if (room.phase === 'playing') {
      bz.wrong = bz.wrong.filter(x => x !== id); bz.current = null; bz.winner = id; bz.auto = false;
      endRound(room); return {};
    }
    if (room.phase === 'reveal') {
      bz.winner = id; bz.auto = false;
      p.correct = true; p.streak++; p.gain = 1000 + (p.streak >= 3 ? 100 : 0); p.score += p.gain;
      broadcast(room);
    }
    return {};
  },
  async next(b, room) {
    hostOnly(room, b);
    if (room.phase === 'playing') endRound(room);
    else if (room.phase === 'reveal') { if (room.round >= room.total) endGame(room); else await startRound(room); }
    return {};
  },
  async lobby(b, room) {
    hostOnly(room, b); clearTimeout(room.timer); room.gen++;
    room.phase = 'lobby'; room.q = null; room.round = 0;
    for (const p of room.players.values()) { p.score = 0; p.streak = 0; }
    broadcast(room); return {};
  },
  async leave(b, room) {
    if (!room.players.has(b.pid) || b.pid === room.hostId) return {};
    removePlayer(room, b.pid); return {};
  },
  async close(b, room) {
    hostOnly(room, b); clearTimeout(room.timer); room.gen++;
    rooms.delete(room.code);
    for (const c of room.clients) { try { c.res.write('data: {"closed":true}\n\n'); c.res.end(); } catch {} }
    room.clients.clear(); return {};
  },
  async kick(b, room) {
    hostOnly(room, b);
    if (b.target === room.hostId) throw [400, '不能踢自己'];
    removePlayer(room, b.target, true); return {};
  },
};
function removePlayer(room, pid, kicked) {
  room.players.delete(pid);
  for (const c of [...room.clients]) if (c.pid === pid) { try { if (kicked) c.res.write('data: {"kicked":true}\n\n'); c.res.end(); } catch {} room.clients.delete(c); }
  if (room.phase === 'playing') {
    if (allAnswered(room)) return endRound(room);
  }
  broadcast(room);
}
// 選擇題：還連著的玩家都作答了就提早公布。搶答接歌不適用（只靠主持人判定或時間到），不然有人手機斷線就會把正在唱的人那題結束掉
function allAnswered(room) {
  if (!room.q || room.q.buzz) return false;
  const active = [...room.players.values()].filter(x => x.connected && !x.screen);
  return active.length > 0 && active.every(x => x.choice !== null);
}
// 唱錯：這個人這題不能再搶，其他人繼續搶，計時從剛才暫停的地方接著算
const PREP_GAP = 3000;  // 搶到後先空 3 秒準備
const PRESS_MS = 10000; // 之後 10 秒內要按「開始錄音」
const SING_MAX = 25000; // 錄音後 25 秒手機還沒結果就交給主持人
const RESUME_MIN = 8000;
const BUZZ_MIN = 30; // 搶答接歌每題至少 30 秒（試聽片段的長度） // 唱錯後繼續播歌，至少留 8 秒給別人搶
function buzzWrong(room, auto, timeout = false) {
  const q = room.q, bz = q.buzz, id = bz.current;
  clearTimeout(room.prepTimer);
  bz.wrong.push(id); bz.current = null; bz.recording = false;
  bz.last = { id, heard: bz.heard, auto, timeout }; bz.heard = ''; bz.score = 0; bz.unsure = false;
  const active = [...room.players.values()].filter(x => x.connected && !x.screen);
  if (bz.peek || active.every(x => bz.wrong.includes(x.id))) return endRound(room);
  bz.remain = Math.max(bz.remain, RESUME_MIN);
  q.endsAt = Date.now() + bz.remain;
  room.timer = setTimeout(() => endRound(room), bz.remain + 300);
  broadcast(room);
}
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
        if (allAnswered(room)) endRound(room);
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
      res.end(file.endsWith('app.js') ? String(data).replace('__BUILD__', BUILD) : data);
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
  // node server.js --fetch：只抓曲庫，抓完就結束
  if (process.argv.includes('--fetch')) {
    const t = setInterval(() => { if (!working && !queue.length) { clearInterval(t); setTimeout(() => process.exit(0), 500); } }, 1000);
  }
});
