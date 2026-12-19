'use strict';
// 華語金曲猜歌 PK 賽 — 前端（大螢幕 + 手機搖控器共用）
const $app = document.getElementById('app');
const KEYS = ['A', 'B', 'C', 'D'];
const MODE_DESC = {
  title: ['🎵 聽前奏猜歌名', '播熱門歌，選出歌名'],
  artist: ['🎤 聽聲音猜歌手', '播冷門歌，只靠聲音認人'],
  lyrics: ['📝 看歌詞猜歌', '看一段歌詞，猜是哪首歌'],
  next: ['🎙 看歌詞接下一句', '給前兩句，選出下一句'],
  buzz: ['🔔 搶答接歌', '手機搶答，搶到的人唱出下一句'],
};
const ASK = { title: '這首歌叫什麼？', artist: '這是誰在唱？', lyrics: '這句歌詞出自哪首歌？', next: '下一句是什麼？', buzz: '搶答！誰能接下一句？' };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
// 中文輸入法按 Enter 選字時不要當成送出
const isEnter = e => e.key === 'Enter' && !e.isComposing && e.keyCode !== 229;

let S = null;          // 伺服器送來的最新狀態
let sess = null;       // { code, pid, role }
let es = null;         // EventSource
let offset = 0;        // 伺服器時間 - 本機時間
let joinBase = '';     // 給手機掃的網址
let viewKey = '';      // 目前畫面的版本，相同就只做局部更新
const now = () => Date.now() + offset;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3500);
}

async function post(path, data, quiet) {
  let r;
  try {
    r = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: sess && sess.code, pid: sess && sess.pid, ...data }) });
  } catch {
    if (!quiet) toast('連不上伺服器，請檢查網路');
    throw new Error('network');
  }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) {
    const msg = (j && j.error) || (r.status >= 502 ? '伺服器正在啟動，請過幾秒再試' : '發生錯誤，請再試一次');
    if (!quiet) toast(msg);
    throw new Error(msg);
  }
  return j;
}

// 頁面內的確認視窗（有些瀏覽器會擋掉 confirm()）
// 主持人中途結束這局，回大廳重新選玩法（分數歸零）
async function stopGame() {
  if (await ask('結束這一局、回到大廳？目前的分數會清空', '結束這局')) post('lobby').catch(() => {});
}

function ask(msg, okText = '確定') {
  return new Promise(res => {
    const d = document.createElement('div');
    d.className = 'modal';
    d.innerHTML = `<div class="card mbox"><div class="mmsg">${esc(msg)}</div><div class="mbtns"><button class="btn ghost" data-v="0">取消</button><button class="btn" data-v="1">${esc(okText)}</button></div></div>`;
    d.onclick = e => {
      const b = e.target.closest('[data-v]');
      if (!b && e.target !== d) return;
      d.remove(); res(!!b && b.dataset.v === '1');
    };
    document.body.appendChild(d);
  });
}

// 按鈕送出期間顯示「處理中」，避免重複按
async function busy(btn, text, fn) {
  if (btn.disabled) return;
  const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = text;
  try { return await fn(); } finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = old; } }
}

// ---------------------------------------------------------------- 音樂（只在大螢幕播放）
const BUILD = '__BUILD__';
const audio = new Audio();
audio.preload = 'auto';
let audioUnlocked = false, audioKey = '', playTimer = null, stopTimer = null;
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  if (!audio.src || audio.src === SILENT) { audio.src = SILENT; audio.play().catch(() => {}); }
  document.querySelector('.soundtip')?.remove();
}
document.addEventListener('pointerdown', unlockAudio);
document.addEventListener('keydown', unlockAudio);

let buzzPaused = false, revealKey = '';
// 搶答接歌：還沒人搶之前，題目那段一直重播（播到答案那句之前就跳回來，不會先把答案播出來）
audio.addEventListener('timeupdate', () => {
  const q = S && S.q;
  if (q && S.phase === 'playing' && q.loopEnd && audio.currentTime >= q.loopEnd) audio.currentTime = q.seek || 0;
});
// 搶答接歌：還沒人搶，片段就播完了 → 從頭再播，音樂不中斷
audio.addEventListener('ended', () => {
  if (S && S.phase === 'playing' && S.q && S.q.buzz && !S.q.buzz.current) { audio.currentTime = 0; audio.play().catch(() => {}); }
});
function syncAudio() {
  if (!sess || sess.role !== 'screen' || !S) return;
  const q = S.q;
  let src = null, at = 0;
  if (S.phase === 'playing' && q && q.audio) { src = q.audio; at = q.startAt; }
  else if (S.phase === 'reveal' && q) { src = q.revealAudio || q.audio; at = q.audio ? q.startAt : 0; }
  const key = src ? S.round + '|' + src : '';
  if (!src) { if (audioKey) { audio.pause(); audioKey = ''; } clearTimeout(playTimer); clearTimeout(stopTimer); return; }
  if (key === audioKey) {
    // 接下一句：揭曉時從停住的地方接著唱
    if (S.phase === 'reveal' && q.revealSeek != null) { // 揭曉：從答案那句開始播
      if (revealKey !== key) { revealKey = key; clearTimeout(stopTimer); audio.currentTime = q.revealSeek; audio.play().catch(() => {}); }
    } else if (S.phase === 'reveal' && (q.mode === 'next' || q.mode === 'buzz') && audio.paused) { clearTimeout(stopTimer); audio.play().catch(() => {}); }
    // 搶答接歌：有人搶到就停音樂，讓他唱
    if (S.phase === 'playing' && q.buzz && q.buzz.current && !audio.paused) { clearTimeout(playTimer); audio.pause(); buzzPaused = true; }
    // 沒答出來：音樂從停的地方繼續播，讓其他人搶
    if (S.phase === 'playing' && q.buzz && !q.buzz.current && buzzPaused) { buzzPaused = false; audio.play().catch(() => {}); }
    return;
  }
  audioKey = key; buzzPaused = false;
  if (S.phase === 'reveal' && q.revealSeek != null) {
    revealKey = key; clearTimeout(playTimer); clearTimeout(stopTimer);
    audio.pause(); audio.src = src; audio.volume = 1; audio.load();
    audio.addEventListener('loadedmetadata', () => { audio.currentTime = q.revealSeek; }, { once: true });
    audio.play().catch(() => showSoundTip());
    return;
  }
  clearTimeout(playTimer); clearTimeout(stopTimer);
  if (S.phase === 'playing' && q.stopAt) stopTimer = setTimeout(() => audio.pause(), at + q.stopAt * 1000 - now());
  audio.pause(); audio.src = src; audio.volume = 1; audio.load();
  const go = () => audio.play().catch(() => showSoundTip());
  const wait = at - now(), seek = q.seek || 0; // 重複出的歌從別的段落播
  if (wait > 0) {
    if (seek) audio.addEventListener('loadedmetadata', () => { audio.currentTime = seek; }, { once: true });
    playTimer = setTimeout(go, wait);
  } else { if (at) audio.addEventListener('loadedmetadata', () => { audio.currentTime = Math.min(27, seek - wait / 1000); }, { once: true }); go(); }
}
function showSoundTip() {
  if (document.querySelector('.soundtip')) return;
  audioUnlocked = false;
  const d = document.createElement('div');
  d.className = 'soundtip'; d.innerHTML = '🔊<br>點一下畫面開啟聲音';
  d.onclick = () => { unlockAudio(); if (audio.src && audio.src !== SILENT) audio.play().catch(() => {}); };
  document.body.appendChild(d);
}

// ---------------------------------------------------------------- 連線
// 連線資訊存在 sessionStorage：每個分頁各自獨立，同一台電腦也能一邊當大螢幕一邊當玩家
function saveSess() { sess ? sessionStorage.setItem('gs_sess', JSON.stringify(sess)) : sessionStorage.removeItem('gs_sess'); }

function connect() {
  if (es) es.close();
  let fails = 0;
  es = new EventSource(`/api/events?code=${encodeURIComponent(sess.code)}&pid=${encodeURIComponent(sess.pid)}`);
  es.onmessage = e => {
    fails = 0;
    const st = JSON.parse(e.data);
    if (st.closed || st.kicked) { if (es) es.close(); toast(st.closed ? '主持人已經結束這個房間' : '你已被移出房間'); return leave(); }
    if (st.build && BUILD !== '__' + 'BUILD__' && st.build !== BUILD) { es.close(); return location.reload(); } // 網站更新了：載入新版（房間和名字會保留）
    offset = st.serverNow - Date.now();
    S = st; render();
  };
  es.onerror = async () => {
    // 連線被關掉（例如房間不見了）就馬上確認；一般斷線讓瀏覽器自己重連幾次
    if (++fails < 3 && es.readyState !== EventSource.CLOSED) return;
    try {
      const r = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sess.code, pid: sess.pid }) });
      if (r.status === 404) throw 0;
      if (es && es.readyState === EventSource.CLOSED) connect(); // 房間還在：重新連線
    } catch (e) { if (e === 0) { toast('房間已經關閉了（伺服器可能重新啟動過）'); leave(); } }
  };
}

function leave() {
  if (es) es.close(); es = null; sess = null; S = null; viewKey = ''; saveSess();
  audio.pause(); audioKey = ''; clearTimeout(playTimer);
  history.replaceState(null, '', '/'); renderHome();
}

// 主持人自己加過的歌手記在這台大螢幕的瀏覽器裡，下次開房間自動帶入
const myArtists = {
  get: () => { try { return JSON.parse(localStorage.getItem('myArtists') || '[]'); } catch { return []; } },
  set: list => localStorage.setItem('myArtists', JSON.stringify([...new Set(list)].slice(0, 30))),
  add(n) { this.set([...this.get(), n]); },
  remove(n) { this.set(this.get().filter(x => x !== n)); },
};

async function createScreen(btn) {
  unlockAudio();
  await busy(btn, '建立中…（伺服器剛睡醒可能要等一下）', async () => {
    sess = null;
    const r = await post('create', { custom: myArtists.get() });
    sess = { code: r.code, pid: r.pid, role: 'screen' }; saveSess();
    history.replaceState(null, '', '/');
    connect();
  }).catch(() => {});
}

async function joinRoom(btn) {
  const code = $('code').value.replace(/\D/g, '');
  const name = $('name').value.trim();
  if (!/^\d{4}$/.test(code)) { toast('房間代碼是 4 位數字'); return $('code').focus(); }
  if (!name) { toast('請輸入暱稱'); return $('name').focus(); }
  localStorage.setItem('gs_name', name);
  const old = sess && sess.code === code ? sess.pid : undefined;
  await busy(btn, '加入中…', async () => {
    sess = { code, pid: old };
    const r = await post('join', { code, name, pid: old });
    sess = { code: r.code, pid: r.pid, role: 'player' }; saveSess();
    history.replaceState(null, '', '/?room=' + code);
    connect();
  }).catch(() => { sess = null; });
}

// ---------------------------------------------------------------- 首頁
function renderHome() {
  viewKey = 'home';
  const room = (new URLSearchParams(location.search).get('room') || '').replace(/\D/g, '').slice(0, 4);
  const name = localStorage.getItem('gs_name') || '';
  $app.innerHTML = `
  <div class="center">
    <h1 class="logo">華語金曲猜歌 PK 賽</h1>
    <p class="sub">張惠妹、蔡依林、周杰倫、孫燕姿… 2000 年代的回憶殺</p>
    <div class="home-cards">
      <div class="card">
        <div class="emoji">📱</div><h2>${room ? `加入房間 ${esc(room)}` : '用手機加入'}</h2>
        <label class="lbl" for="code">房間代碼</label>
        <input class="field code" id="code" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="4 位數" value="${esc(room)}">
        <label class="lbl" for="name">你的暱稱</label>
        <input class="field" id="name" maxlength="12" autocomplete="nickname" enterkeyhint="go" placeholder="例如：阿妹粉" value="${esc(name)}">
        <button class="btn big" id="jn">加入比賽</button>
      </div>
      ${room ? '' : `<div class="card">
        <div class="emoji">📺</div><h2>開一個大螢幕</h2>
        <div class="muted small">在電腦、電視或投影機上開，題目和音樂都從這裡出來，大家用手機掃 QR Code 答題。</div>
        <button class="btn gold big" id="mk">建立比賽房間</button>
      </div>`}
    </div>
    ${room ? '<button class="linkbtn" id="nohost" style="margin-top:18px">我是主持人，要開新房間</button>' : ''}
  </div>`;
  $('mk') && ($('mk').onclick = e => createScreen(e.currentTarget));
  $('nohost') && ($('nohost').onclick = () => { history.replaceState(null, '', '/'); renderHome(); });
  $('jn').onclick = e => joinRoom(e.currentTarget);
  $('code').oninput = e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); };
  $('code').onkeydown = e => { if (isEnter(e)) { e.preventDefault(); $('name').focus(); } };
  $('name').onkeydown = e => { if (isEnter(e)) { e.preventDefault(); joinRoom($('jn')); } };
}

// ---------------------------------------------------------------- 路由
function render() {
  if (!S) return;
  syncAudio();
  if (sess.role === 'screen') renderScreen(); else renderPhone();
}

function rankList(players, withGain) {
  return players.map((p, i) => `
    <div class="brow" style="animation-delay:${i * 60}ms">
      <div class="rk">${['🥇', '🥈', '🥉'][i] || i + 1}</div>
      <div class="pn">${esc(p.name)}${p.streak >= 3 ? ` <span class="small">🔥${p.streak}</span>` : ''}${p.connected ? '' : ' <span class="small muted">(離線)</span>'}</div>
      <div class="gain ${p.gain ? '' : 'zero'}">${withGain ? (p.gain ? '+' + p.gain : '+0') : ''}</div>
      <div class="sc">${p.score}</div>
    </div>`).join('');
}
const online = () => S.players.filter(p => p.connected);

function optHtml(o, i, cls = '', who) {
  return `<div class="opt o${i} ${cls}"><div class="k">${KEYS[i]}</div>
    <div class="ot">${esc(o.label)}${o.sub ? `<span class="s">${esc(o.sub)}</span>` : ''}</div>
    ${who && who.length ? `<div class="who">${who.map(esc).join('、')}</div>` : ''}</div>`;
}

// ================================================================ 大螢幕
function renderScreen() {
  if (S.phase === 'lobby') return renderLobby();
  const q = S.q, total = S.settings.rounds;
  const key = S.phase + '|' + S.round + (S.phase === 'reveal' && q && q.buzz ? '|' + q.buzz.winnerName : '');
  const top = `<div class="topbar">
      <div class="pill">第 ${S.round} / ${total} 題 · ${esc(MODE_DESC[q.mode][0])}</div>
      <div class="pill">房號 <span class="code-s">${esc(S.code)}</span> · <span id="olc">${online().length}</span> 人</div>
    </div>`;

  if (S.phase === 'playing') {
    if (key !== viewKey) {
      viewKey = key;
      const eq = `<div class="eq">${Array.from({ length: 9 }, (_, i) => `<i style="animation-delay:${(i * 0.13) % 1}s"></i>`).join('')}</div>`;
      const center = q.mode === 'buzz'
        ? `<div class="lyric next">${esc(q.prompt)}</div>`
        : q.mode === 'next'
        ? `${q.audio ? `<div id="eqw">${eq}</div>` : ''}<div class="lyric next">${esc(q.prompt)}</div>`
        : q.prompt
        ? `<div class="lyric">${esc(q.prompt)}</div>`
        : `<div class="eq">${Array.from({ length: 9 }, (_, i) => `<i style="animation-delay:${(i * 0.13) % 1}s"></i>`).join('')}</div>`;
      $app.innerHTML = `<div class="stage">
        ${top}
        <div class="middle">
          <div id="cd" class="countdown"></div>
          <div id="live" class="live" hidden>
            <div class="qlabel">${ASK[q.mode]}</div>
            ${center}
            <div class="timenum" id="tn"></div>
            <div class="timer"><div id="tb"></div></div>
          </div>
        </div>
        <div>
          ${q.buzz ? '<div id="bz" class="bz"></div>' : `<div class="opts">${q.options.map((o, i) => optHtml(o, i)).join('')}</div>`}
          <div class="bottombar">
            <div class="answered" id="ans"></div>
            <span class="hbtns"><button class="btn ghost sm" id="stop">結束這局</button><button class="btn ghost" id="skip">直接公布答案 ⏭</button></span>
          </div>
        </div>
      </div>`;
      $('skip').onclick = e => busy(e.currentTarget, '公布中…', () => post('next')).catch(() => {});
      $('stop').onclick = stopGame;
    }
    // 局部更新：誰已作答
    const ol = online();
    $('olc').textContent = ol.length;
    if (q.buzz) { renderBuzz(q.buzz); tick(); return; }
    $('ans').innerHTML = `<span class="muted">已作答 ${ol.filter(p => p.answered).length}/${ol.length}</span>` +
      ol.map(p => `<span class="chip-p ${p.answered ? 'done' : ''}">${p.answered ? '✓ ' : ''}${esc(p.name)}</span>`).join('');
    tick();
    return;
  }

  if (S.phase === 'reveal') {
    if (key === viewKey) return;
    viewKey = key;
    const r = q.reveal;
    const whoPicked = i => S.players.filter(p => p.choice === i).map(p => p.name);
    const correct = S.players.filter(p => p.correct).length;
    $app.innerHTML = `<div class="stage">
      ${top}
      <div class="middle">
        <div class="reveal">
          ${r.art ? `<img src="${esc(r.art)}" alt="">` : '<div class="noart">🎶</div>'}
          <div>
            <div class="muted">正確答案${r.year ? ' · ' + r.year : ''}</div>
            ${r.line ? `<div class="line">下一句：「${esc(r.line)}」</div>` : ''}
            <div class="t">${esc(r.title)}</div>
            <div class="a">${esc(r.artist)}</div>
            <div class="muted" style="margin-top:8px">${q.buzz ? (q.buzz.winnerName ? `🎤 ${esc(q.buzz.winnerName)} 唱對了！+1000${q.buzz.auto ? '（手機自動判定）' : ''}`
              : '沒有人接到 😱' + (q.buzz.last ? `<div class="bzlast" style="justify-content:flex-start;margin-top:8px"><span>${esc(q.buzz.last.name)} 剛剛唱${q.buzz.last.heard ? `「${esc(q.buzz.last.heard)}」` : ''}</span><button class="btn ghost sm" id="overrule">↩ 改判唱對</button></div>` : '')) : correct ? `${correct} 人答對` : '沒有人答對 😱'}</div>
          </div>
        </div>
        <div class="board">${rankList(S.players.slice(0, 5), true)}</div>
      </div>
      <div>
        <div class="opts">${q.options.map((o, i) => optHtml(o, i, i === q.answer ? 'right' : 'dim', whoPicked(i))).join('')}</div>
        <div class="bottombar">
          <div class="muted" id="nx"></div>
          <span class="hbtns"><button class="btn ghost sm" id="stop">結束這局</button><button class="btn" id="next">${S.round >= total ? '看最終排名 🏆' : '下一題 ▶'}</button></span>
        </div>
      </div>
    </div>`;
    $('next').onclick = e => busy(e.currentTarget, '載入中…', () => post('next')).catch(() => {});
    $('stop').onclick = stopGame;
    if ($('overrule')) $('overrule').onclick = e => busy(e.currentTarget, '…', () => post('overrule')).catch(() => {});
    tick();
    return;
  }

  // end
  const k = 'end|' + S.players.map(p => p.id + p.score).join();
  if (k === viewKey) return;
  viewKey = k;
  const [a, b, c] = S.players;
  const pod = (p, cls, n) => p ? `<div class="pod ${cls}"><div class="nm">${esc(p.name)}</div><div class="sc">${p.score} 分</div><div class="bar">${n}</div></div>` : '';
  $app.innerHTML = `<div class="wrap end">
    <h1 class="logo">🏆 冠軍：${esc(a ? a.name : '—')}</h1>
    <div class="podium">${pod(b, 'p2', 2)}${pod(a, 'p1', 1)}${pod(c, 'p3', 3)}</div>
    <div class="board" style="margin:0 auto">${rankList(S.players, false)}</div>
    <div class="endbtns">
      <button class="btn gold big" id="again">再玩一局</button>
      <button class="btn ghost" id="quit">結束房間</button>
    </div>
  </div>`;
  $('again').onclick = e => busy(e.currentTarget, '準備中…', () => post('lobby')).catch(() => {});
  $('quit').onclick = async () => { if (await ask('結束這個房間？所有手機都會回到首頁', '結束房間')) { await post('close', {}, true).catch(() => {}); leave(); } };
}

// 倒數、計時條（只改數字，不重畫整頁）
let tickTimer = null;
// 搶答接歌：大螢幕下半部（誰搶到、主持人判定）
function renderBuzz(bz) {
  const box = $('bz');
  const k = [bz.current, bz.wrong.join(), bz.peek, bz.heard, bz.unsure, bz.recording, bz.last && bz.last.id].join('|');
  if (box.dataset.k === k) return;
  box.dataset.k = k;
  const wrong = bz.wrongNames.length ? `<div class="muted">這題沒接到：${bz.wrongNames.map(esc).join('、')}</div>` : '';
  if (bz.current) {
    box.innerHTML = `<div class="bzwho">🎤 ${esc(bz.currentName)} 搶到了！${bz.recording ? '對著手機唱出下一句' : '準備一下'}</div>
      ${!bz.recording ? '<div class="bzheard muted" id="bzprep"></div>' : bz.heard ? `<div class="bzheard">聽到：「${esc(bz.heard)}」</div>` : bz.unsure ? '' : '<div class="bzheard muted">🎙 正在聽…</div>'}
      ${bz.unsure ? `<div class="bzunsure">${bz.heard ? '聽不太出來' : '手機沒聽到'}，請主持人判定</div>` : ''}
      ${bz.peek ? `<div class="bzline">答案：「${esc(bz.line)}」</div>` : ''}
      <div class="bzbtns"><button class="btn ok" id="jok">✓ 唱對了</button><button class="btn bad" id="jno">✗ 唱錯了</button>
      ${bz.peek ? '' : '<button class="btn ghost sm" id="peek">不確定？先看答案</button>'}</div>${wrong}`;
    $('jok').onclick = e => busy(e.currentTarget, '…', () => post('judge', { ok: true })).catch(() => {});
    $('jno').onclick = e => busy(e.currentTarget, '…', () => post('judge', { ok: false })).catch(() => {});
    if ($('peek')) $('peek').onclick = () => post('peek').catch(() => {});
  } else {
    const last = bz.last && bz.wrong.includes(bz.last.id) ? bz.last : null;
    box.innerHTML = `<div class="bzwait">🔔 ${bz.wrong.length ? '音樂繼續！還沒唱過的人可以搶答' : '按手機上的「搶答」，搶到的人對著手機唱出下一句！'}</div>
      ${last ? `<div class="bzlast"><span>✗ ${esc(last.name)} ${last.timeout ? '沒在時間內開始唱' : '唱錯了'}${last.timeout ? '' : last.auto ? `（自動判定${last.heard ? `，聽到「${esc(last.heard)}」` : ''}）` : ''}</span><button class="btn ghost sm" id="overrule">其實唱對了</button></div>` : ''}${wrong}`;
    if ($('overrule')) $('overrule').onclick = e => busy(e.currentTarget, '…', () => post('overrule')).catch(() => {});
  }
  $('ans').innerHTML = '';
}

function tick() {
  clearTimeout(tickTimer);
  if (!S || !S.q || (S.phase !== 'playing' && S.phase !== 'reveal')) return;
  const t = now();
  if (S.phase === 'playing') {
    const started = t >= S.q.startAt;
    const singing = S.q.buzz && S.q.buzz.current;
    const left = singing ? S.q.buzz.remain : Math.max(0, S.q.endsAt - t), dur = S.q.dur || (S.q.endsAt - S.q.startAt);
    if ($('cd') && $('live')) {
      $('cd').hidden = started; $('live').hidden = !started;
      if (!started) $('cd').textContent = Math.ceil((S.q.startAt - t) / 1000);
      else {
        $('tn').textContent = singing ? '⏸' : Math.ceil(left / 1000);
        $('tn').classList.toggle('hurry', left < 5000);
        $('tb').style.width = (left / dur * 100) + '%';
      }
    }
    const bzq = S.q.buzz;
    if (bzq && bzq.current && !bzq.recording) {
      const ready = t >= bzq.readyAt, sec = Math.max(0, Math.ceil(((ready ? bzq.pressBy : bzq.readyAt) - t) / 1000));
      if ($('bzprep')) $('bzprep').textContent = ready ? `等他按「開始錄音」… ${sec}` : `準備時間 ${sec}`;
      if ($('prepmsg')) $('prepmsg').textContent = ready ? `準備好就按，${sec} 秒內沒按算沒答出來` : `先準備一下… ${sec}`;
      const rb = $('recbtn'); if (rb && !rb.dataset.locked) rb.disabled = !ready;
    }
    if ($('pcd')) {
      $('pcd').textContent = started ? (singing ? '暫停計時' : `剩 ${Math.ceil(left / 1000)} 秒`) : `準備… ${Math.ceil((S.q.startAt - t) / 1000)}`;
      $('pcd').classList.toggle('hurry', started && left < 5000);
      document.querySelectorAll('.pbtn').forEach(b => { if (!b.dataset.locked) b.disabled = !started; });
      const bb = $('buzzbtn'); if (bb && !bb.dataset.locked) bb.disabled = !started;
    }
  }
  if (S.phase === 'reveal' && $('nx')) {
    $('nx').textContent = `${Math.max(0, Math.ceil((S.nextAt - t) / 1000))} 秒後自動${S.round >= S.settings.rounds ? '公布最終排名' : '下一題'}`;
  }
  tickTimer = setTimeout(tick, 100);
}

// ---------------------------------------------------------------- 大廳（骨架只建一次，之後局部更新，打字不會被打斷）
function renderLobby() {
  if (viewKey !== 'lobby') {
    viewKey = 'lobby';
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    joinBase = location.origin;
    $app.innerHTML = `<div class="wrap"><div class="lobby" id="lobby">
      <div class="card joinbox">
        <div class="muted">手機掃描加入</div>
        <div class="qr"><img id="qr" alt="QR Code"></div>
        <div class="code">${esc(S.code)}</div>
        <div class="url" id="url"></div>
        <div class="muted small" id="nettip">${local ? '手機要跟這台電腦連同一個 Wi-Fi' : '手機用行動網路或 Wi-Fi 都可以'}</div>
      </div>
      <div>
        <div class="card">
          <div class="section-title"><span id="pcount"></span></div>
          <div class="players" id="plist"></div>
        </div>
        <div class="card" style="margin-top:18px">
          <div class="section-title"><span>玩法 <span class="muted small">（可以勾好幾種混著玩）</span></span></div>
          <div class="modes" id="modes"></div>
          <div class="row" id="nums"></div>
          <div class="section-title"><span id="acount"></span>
            <span><button class="linkbtn" data-preset="all">全選</button><button class="linkbtn" data-preset="def">預設</button><button class="linkbtn" data-preset="none">清除</button></span></div>
          <div class="artists" id="arts"></div>
          <div class="addrow">
            <input class="field" id="addart" maxlength="20" enterkeyhint="done" placeholder="想加其他歌手？輸入名字，例如：張震嶽">
            <button class="btn ghost" id="addbtn">加入</button>
          </div>
          <div class="startbar">
            <button class="btn gold big" id="start">開始比賽 ▶</button>
            <span class="muted small" id="starttip"></span>
          </div>
        </div>
      </div>
    </div></div>`;
    const setUrl = base => {
      joinBase = base;
      const url = `${base}/?room=${S.code}`;
      $('url').textContent = url;
      $('qr').src = `/api/qr?text=${encodeURIComponent(url)}`;
      $('qr').onerror = () => { $('qr').replaceWith(Object.assign(document.createElement('div'), { className: 'muted', textContent: '（QR Code 產生失敗，請手動輸入網址）' })); };
    };
    setUrl(location.origin);
    if (local) fetch('/api/info').then(r => r.json()).then(info => { if (info.ips[0] && $('url')) setUrl(`http://${info.ips[0]}:${info.port}`); }).catch(() => {});

    const set = st => post('settings', { settings: st }).catch(() => {});
    $('lobby').onclick = e => {
      const rm = e.target.closest('[data-rmart]');
      if (rm) {
        const n = rm.dataset.rmart;
        ask(`把「${n}」從歌手名單移除？以後開房間也不會再出現`, '移除').then(ok => { if (ok) { myArtists.remove(n); post('removeArtist', { name: n }).catch(() => {}); } });
        return;
      }
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      const s = S.settings;
      if (b.dataset.mode) {
        const ms = new Set(s.modes); ms.has(b.dataset.mode) ? ms.delete(b.dataset.mode) : ms.add(b.dataset.mode);
        if (!ms.size) return toast('至少要選一種玩法');
        b.classList.toggle('on');
        set({ modes: [...ms] });
      }
      else if (b.dataset.rounds) set({ rounds: +b.dataset.rounds });
      else if (b.dataset.dur) set({ duration: +b.dataset.dur });
      else if (b.dataset.art) {
        const next = new Set(s.artists); next.has(b.dataset.art) ? next.delete(b.dataset.art) : next.add(b.dataset.art);
        b.classList.toggle('on'); // 先在畫面上反應，伺服器回來再校正
        set({ artists: [...next] });
      } else if (b.dataset.preset) {
        const p = b.dataset.preset;
        set({ artists: p === 'all' ? S.artists.map(a => a.name) : p === 'def' ? S.artists.filter(a => a.on).map(a => a.name) : [] });
      } else if (b.dataset.kick) {
        const { kick, name } = b.dataset;
        ask(`把「${name}」移出房間？`, '移出').then(ok => ok && post('kick', { target: kick }).catch(() => {}));
      }
    };
    const add = () => {
      const i = $('addart'); const n = i.value.trim(); if (!n) return;
      post('addArtist', { name: n }).then(res => {
        i.value = '';
        const real = res.name || n;
        const builtIn = S.artists.some(a => a.name === real && !a.custom);
        if (!builtIn) myArtists.add(real); // 內建歌手不用記
        toast(builtIn ? `「${n}」本來就在名單裡（${real}），已幫你勾起來` : `已加入「${n}」，正在抓歌…以後開房間會自動帶入`);
      }).catch(() => {});
    };
    $('addbtn').onclick = add;
    $('addart').onkeydown = e => { if (isEnter(e)) { e.preventDefault(); add(); } };
    $('start').onclick = e => { unlockAudio(); busy(e.currentTarget, '開始中…', () => post('start')).catch(() => {}); };
  }
  updateLobby();
}

function updateLobby() {
  const s = S.settings, sel = new Set(s.artists), players = online(), av = S.available || {};
  $('pcount').textContent = `已加入的玩家（${players.length}）`;
  $('plist').innerHTML = players.length
    ? players.map(p => `<span class="chip-p">${esc(p.name)}<button class="x" data-kick="${esc(p.id)}" data-name="${esc(p.name)}" title="移出">✕</button></span>`).join('')
    : '<span class="muted">等待玩家掃碼加入…</span>';
  $('modes').innerHTML = Object.keys(MODE_DESC).map(m => {
    const desc = MODE_DESC[m][1];
    return `<button class="mode ${s.modes.includes(m) ? 'on' : ''}" data-mode="${m}" ${av[m] ? '' : 'disabled'}><span class="box"></span><b>${MODE_DESC[m][0]}</b><span>${desc}</span></button>`;
  }).join('');
  $('nums').innerHTML = `
    <div><div class="section-title">題數</div><div class="seg">${[5, 10, 15, 20, 30].map(n => `<button data-rounds="${n}" class="${s.rounds === n ? 'on' : ''}">${n}</button>`).join('')}</div></div>
    <div><div class="section-title">每題秒數</div><div class="seg">${[10, 15, 20, 30].map(n => `<button data-dur="${n}" class="${s.duration === n ? 'on' : ''}">${n}s</button>`).join('')}</div></div>`;
  $('acount').textContent = `出題歌手（已選 ${sel.size} 位 · 共 ${S.songCount || 0} 首歌）`;
  $('arts').innerHTML = S.artists.map(a => `
    <button class="art ${sel.has(a.name) ? 'on' : ''}" data-art="${esc(a.name)}">
      <span class="box"></span>
      <span><div class="nm">${esc(a.name)}${a.custom ? ` <span class="rmart" data-rmart="${esc(a.name)}" title="從名單移除">✕</span>` : ''}</div>
      <div class="st">${a.none ? '查無歌手' : a.ready ? `熱門 ${a.hits} · 冷門 ${a.deep}` : a.failed ? '查詢失敗，再加一次可重試' : (a.loading ? '⏳ 抓取中…' : '⏳ 排隊中')}</div></span>
    </button>`).join('');
  // 查無歌手的就不用記了，下次不會再帶進來
  S.artists.filter(a => a.custom && a.none).forEach(a => myArtists.remove(a.name));
  const modeOk = s.modes.some(m => av[m]);
  $('start').disabled = !players.length || !modeOk;
  $('starttip').textContent = !players.length ? '至少要有 1 位玩家加入'
    : !modeOk ? (s.modes.length === 1 && s.modes[0] === 'artist' ? '聽聲音猜歌手要勾至少 4 位同性別的歌手' : '請多勾幾位歌手')
    : '音樂只會從這台裝置播放，記得開喇叭 🔊';
}

// ================================================================ 手機
// ---------------------------------------------------------------- 搶答接歌：手機聽歌詞
// 用瀏覽器內建的語音辨識（Chrome、Safari 有；LINE 內建瀏覽器多半沒有）把唱的內容轉成文字，傳給伺服器比對
const SpeechRec = () => window.SpeechRecognition || window.webkitSpeechRecognition;
let listen = null;
const LISTEN_MAX = 15000; // 最多聽 15 秒
const listenText = () => listen ? (listen.finals + listen.part).replace(/\s+/g, ' ').trim() : '';
function startListen() {
  const Rec = SpeechRec();
  stopListen();
  if (!Rec) return false;
  const L = listen = { finals: '', part: '', pending: true, ending: false, stopped: false, sent: 0, rec: null, began: Date.now(), heardAt: 0 };
  const show = () => { const el = $('heard'); if (el) el.textContent = listenText() || (L.stopped ? '' : '正在聽…'); };
  const send = done => { if (!L.pending && listen === L) post('sing', { text: listenText(), done }, true).catch(() => {}); };
  const done = () => { // 聽完了：把最後的結果送出去（伺服器判對、判錯或交給主持人）
    if (L.stopped) return;
    L.stopped = true; clearTimeout(L.timer); clearInterval(L.quiet);
    try { L.rec && L.rec.abort(); } catch {}
    send(true);
    if (listen === L) { viewKey = ''; render(); }
  };
  L.finish = () => { // 按「唱完了」或時間到：先讓辨識把最後一段吐出來
    if (L.stopped || L.ending) return;
    L.ending = true;
    try { L.rec.stop(); } catch { done(); }
    setTimeout(done, 1500);
  };
  L.go = () => { // 確定搶到了才開始傳
    L.pending = false;
    if (L.stopped) send(true); else if (listenText()) send(false);
  };
  const run = () => {
    if (L.stopped) return;
    const rec = L.rec = new Rec();
    rec.lang = 'zh-TW'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    rec.onresult = e => {
      L.part = [...e.results].map(x => x[0].transcript).join('');
      L.heardAt = Date.now();
      show();
      if (Date.now() - L.sent > 500) { L.sent = Date.now(); send(false); }
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') {
        toast('麥克風沒有開，改由主持人判定'); L.ending = true;
      }
    };
    // 一段話停頓就會結束，時間還沒到就接著聽（唱歌常常會停頓）
    rec.onend = () => {
      if (L.part) { L.finals += L.part + ' '; L.part = ''; }
      if (L.stopped) return;
      if (L.ending) return done();
      try { run(); } catch { done(); }
    };
    try { rec.start(); } catch { done(); }
  };
  L.timer = setTimeout(() => L.finish(), LISTEN_MAX);
  // 唱完停下來 3.5 秒就自動結束；一直都沒聽到聲音的話 10 秒後交給主持人
  L.quiet = setInterval(() => {
    const now = Date.now();
    if (L.heardAt ? now - L.heardAt > 3500 : now - L.began > 10000) L.finish();
  }, 500);
  run();
  return true;
}
function stopListen() {
  if (!listen) return;
  const L = listen; listen = null;
  L.stopped = true; clearTimeout(L.timer); clearInterval(L.quiet);
  try { L.rec && L.rec.abort(); } catch {}
}

// 搶到的人的手機畫面
function singView(bz) {
  if (!bz.recording) return `<div class="bigicon">🎤</div><h2 style="margin:0">你搶到了！</h2><div class="muted" id="prepmsg"></div><button class="btn recbtn" id="recbtn" disabled>🎙 開始錄音</button><div class="muted small">按下去之後再大聲唱出下一句</div>`;
  const box = on => `<div class="heardbox"><span class="micdot${on ? ' on' : ''}"></span><span id="heard">${esc(listenText() || (on ? '正在聽…' : ''))}</span></div>`;
  if (bz.unsure) return `<div class="bigicon">🎤</div><h2 style="margin:0">等主持人判定</h2><div class="muted">${listenText() ? '聽不太出來' : '手機沒聽到'}，主持人會幫你判斷</div>${listenText() ? box(false) : ''}`;
  if (listen && listen.stopped) return `<div class="bigicon">🎤</div><h2 style="margin:0">判定中…</h2>${box(false)}`;
  if (listen) return `<div class="bigicon">🎤</div><h2 style="margin:0">你搶到了！</h2><div>對著手機大聲唱出下一句</div>${box(true)}<button class="btn" id="singdone">唱完了</button>`;
  return '<div class="bigicon">🎤</div><h2 style="margin:0">你搶到了！</h2><div>大聲唱出下一句</div><div class="muted small">主持人會判定對不對</div>';
}

function renderPhone() {
  const me = S.players.find(p => p.id === S.you);
  if (!me) { toast('你已被移出房間'); return leave(); }
  const rank = S.players.indexOf(me) + 1;
  const q = S.q;
  if (listen && !listen.pending && !(S.phase === 'playing' && q && q.buzz && q.buzz.current === S.you)) stopListen();
  const key = [S.phase, S.round, q ? q.myChoice : '', q && q.buzz ? q.buzz.current + '|' + q.buzz.wrong.join() + '|' + q.buzz.unsure + '|' + q.buzz.recording : '', me.score, me.name, S.phase === 'lobby' ? online().length + S.settings.modes.join() + S.settings.rounds : ''].join('|');
  if (key === viewKey) return;
  viewKey = key;
  const hdr = `<div class="hdr"><span>👤 ${esc(me.name)}</span><span class="sc">${me.score} 分${S.phase !== 'lobby' ? ` · 第 ${rank} 名` : ''}</span></div>`;

  if (S.phase === 'lobby') {
    $app.innerHTML = `<div class="phone">${hdr}<div class="body">
      <div class="bigicon">🎧</div>
      <h2 style="margin:0">已加入房間 ${esc(S.code)}</h2>
      <div class="muted">看大螢幕，等主持人開始比賽<br>目前 ${online().length} 人</div>
      <div class="muted small">玩法：${S.settings.modes.map(m => esc(MODE_DESC[m][0])).join('、')} · ${S.settings.rounds} 題</div>
      ${!S.settings.modes.includes('buzz') ? ''
        : !SpeechRec() ? '<div class="muted small">這個瀏覽器不能自動聽歌詞，搶答接歌搶到時改由主持人判定<br>（用 LINE 掃 QR Code 的話，請改用 Chrome 或 Safari 開）</div>'
        : localStorage.getItem('micOK') ? '<div class="muted small">🎤 麥克風已開啟，搶答接歌會自動聽你唱的歌詞</div>'
        : '<button class="btn gold" id="mic">🎤 先開麥克風（搶答接歌自動判定用）</button>'}
      <button class="btn ghost" id="lv" style="margin-top:20px">離開房間</button>
    </div></div>`;
    if ($('mic')) $('mic').onclick = async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach(t => t.stop());
        localStorage.setItem('micOK', '1'); toast('麥克風已開啟'); viewKey = ''; render();
      } catch { toast('麥克風被拒絕了，可以到瀏覽器的網站設定打開'); }
    };
    $('lv').onclick = async () => { if (await ask('確定離開這個房間？', '離開')) { await post('leave', {}, true).catch(() => {}); leave(); } };
    return;
  }

  if (S.phase === 'playing' && q.buzz) {
    const bz = q.buzz, mine = bz.current === S.you, out = bz.wrong.includes(S.you);
    $app.innerHTML = `<div class="phone">${hdr}
      <div class="pq"><div id="pcd" class="pcd"></div><div class="muted small">第 ${S.round}/${S.settings.rounds} 題 · 搶答接歌</div><div class="plyric">${esc(q.prompt)}……</div></div>
      <div class="body">${mine ? singView(bz)
        : out ? `<div class="bigicon">😵</div><h2 style="margin:0">${bz.last && bz.last.id === S.you && bz.last.timeout ? '沒在時間內開始唱' : '這題你唱錯了'}</h2><div class="muted">音樂繼續，等其他人搶答</div>`
        : bz.current ? `<div class="bigicon">⏳</div><h2 style="margin:0">${esc(bz.currentName)} 搶到了</h2><div class="muted">沒接到的話音樂會繼續，其他人可以再搶</div>`
        : '<button class="buzzbtn" id="buzzbtn" disabled>🔔<br>搶答！</button>'}</div>
    </div>`;
    const bb = $('buzzbtn');
    if (bb) bb.onclick = () => {
      if (navigator.vibrate) navigator.vibrate(60);
      bb.disabled = true; bb.dataset.locked = 1;
      post('buzz').then(res => {
        if (res && res.taken) toast('慢了一步，別人先搶到了');
      }).catch(() => { viewKey = ''; render(); });
    };
    const rb = $('recbtn');
    if (rb) rb.onclick = () => {
      rb.disabled = true; rb.dataset.locked = 1;
      const hearing = startListen(); // 在點擊當下開麥克風，瀏覽器才肯
      post('record').then(() => {
        if (hearing && listen) listen.go();
        else post('sing', { text: '', done: true }, true).catch(() => {}); // 這支手機不能聽：交給主持人
      }).catch(() => { stopListen(); viewKey = ''; render(); });
    };
    if ($('singdone')) $('singdone').onclick = () => listen && listen.finish();
    tick();
    return;
  }

  if (S.phase === 'playing') {
    const picked = q.myChoice;
    const has = picked !== null && picked !== undefined;
    $app.innerHTML = `<div class="phone">${hdr}
      <div class="pq"><div id="pcd" class="pcd"></div><div class="muted small">第 ${S.round}/${S.settings.rounds} 題 · ${ASK[q.mode]}</div>${q.prompt && !has ? `<div class="plyric">${esc(q.prompt)}</div>` : ''}</div>
      ${has
        ? `<div class="body"><div class="bigicon">📨</div><h2 style="margin:0">已送出 ${KEYS[picked]}</h2><div class="muted">${esc(q.options[picked].label)}</div><div class="muted small">等其他人作答，答案看大螢幕</div></div>`
        : `<div class="pbtns">${q.options.map((o, i) => `<button class="pbtn o${i}" data-c="${i}" disabled><span class="k">${KEYS[i]}</span><span>${esc(o.label)}${o.sub ? `<span class="s">${esc(o.sub)}</span>` : ''}</span></button>`).join('')}</div>`}
    </div>`;
    $app.querySelectorAll('.pbtn').forEach(b => b.onclick = () => {
      if (navigator.vibrate) navigator.vibrate(30);
      $app.querySelectorAll('.pbtn').forEach(x => { x.disabled = true; x.dataset.locked = 1; x.classList.toggle('picked', x === b); x.classList.toggle('dim', x !== b); });
      post('answer', { choice: +b.dataset.c }).catch(() => { viewKey = ''; render(); });
    });
    tick();
    return;
  }

  if (S.phase === 'reveal') {
    const answered = me.choice !== null && me.choice !== undefined;
    $app.innerHTML = `<div class="phone">${hdr}<div class="body">
      <div class="bigicon">${me.correct ? '🎉' : (answered ? '😵' : '⌛')}</div>
      <div class="gain ${me.correct ? 'result-ok' : 'result-bad'}">${me.correct ? '+' + me.gain : q.buzz ? (answered ? '唱錯了' : '沒搶到') : (answered ? '答錯了' : '沒作答')}</div>
      ${me.correct && me.streak >= 3 ? `<div>🔥 ${me.streak} 連對！</div>` : ''}
      <div class="muted">${q.reveal.line ? `下一句：「${esc(q.reveal.line)}」<br>` : ''}答案：${esc(q.reveal.title)}<br>${esc(q.reveal.artist)}</div>
      <div class="rank">目前第 ${rank} 名 / ${S.players.length} 人</div>
    </div></div>`;
    return;
  }

  // end
  $app.innerHTML = `<div class="phone">${hdr}<div class="body">
    <div class="bigicon">${['🏆', '🥈', '🥉'][rank - 1] || '🎤'}</div>
    <h1 style="margin:0">第 ${rank} 名</h1>
    <div class="gain" style="color:var(--gold)">${me.score} 分</div>
    <div class="muted">冠軍：${esc(S.players[0].name)}（${S.players[0].score} 分）</div>
    <div class="muted small">等主持人開下一局…</div>
  </div></div>`;
}

// ---------------------------------------------------------------- 開始
(function boot() {
  try { sess = JSON.parse(sessionStorage.getItem('gs_sess')); } catch {}
  const room = new URLSearchParams(location.search).get('room');
  if (sess && sess.code && sess.pid && (!room || room === sess.code)) {
    $app.innerHTML = '<div class="center muted">重新連線中…</div>';
    fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sess.code, pid: sess.pid }) })
      .then(r => { if (!r.ok) throw 0; if (sess.role === 'screen') showSoundTip(); connect(); })
      .catch(() => { sess = null; saveSess(); renderHome(); });
  } else { sess = null; renderHome(); }
})();
