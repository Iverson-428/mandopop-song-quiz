'use strict';
// 華語金曲猜歌 PK 賽 — 前端（大螢幕 + 手機搖控器共用）
const $app = document.getElementById('app');
const KEYS = ['A', 'B', 'C', 'D'];
const MODE_DESC = {
  title: ['🎵 聽前奏猜歌名', '播主打歌，選出歌名'],
  artist: ['🎤 聽聲音猜歌手', '播冷門歌，只靠聲音認人'],
  lyrics: ['📝 看歌詞猜歌', '從 lyrics.json 出題'],
  mix: ['🎲 綜合大亂鬥', '三種題型隨機出'],
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let S = null;          // 伺服器送來的最新狀態
let sess = null;       // { code, pid, role }
let es = null;         // EventSource
let offset = 0;        // 伺服器時間 - 本機時間
let joinBase = '';     // 給手機掃的網址
const now = () => Date.now() + offset;

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3000);
}

async function post(path, data) {
  const r = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: sess && sess.code, pid: sess && sess.pid, ...data }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { toast(j.error || '發生錯誤'); throw new Error(j.error); }
  return j;
}

// ---------------------------------------------------------------- 音樂（只在大螢幕播放）
const audio = new Audio();
audio.preload = 'auto';
let audioUnlocked = false, audioKey = '', playTimer = null;
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  if (!audio.src) { audio.src = SILENT; audio.play().catch(() => {}); }
  document.querySelector('.soundtip')?.remove();
}
document.addEventListener('pointerdown', unlockAudio);
document.addEventListener('keydown', unlockAudio);

function syncAudio() {
  if (!sess || sess.role !== 'screen' || !S) return;
  const q = S.q;
  let src = null, at = 0;
  if (S.phase === 'playing' && q && q.audio) { src = q.audio; at = q.startAt; }
  else if (S.phase === 'reveal' && q) { src = q.revealAudio || q.audio; at = q.audio ? q.startAt : 0; }
  const key = src ? S.round + '|' + src : '';
  if (!src) { if (audioKey) { audio.pause(); audioKey = ''; } return; }
  if (key === audioKey) return;
  audioKey = key;
  clearTimeout(playTimer);
  audio.pause(); audio.src = src; audio.volume = 1; audio.load();
  const go = () => audio.play().catch(() => showSoundTip());
  const wait = at - now();
  if (wait > 0) playTimer = setTimeout(go, wait);
  else { audio.addEventListener('loadedmetadata', () => { if (at) audio.currentTime = Math.min(25, -wait / 1000); }, { once: true }); go(); }
}
function showSoundTip() {
  if (document.querySelector('.soundtip')) return;
  audioUnlocked = false;
  const d = document.createElement('div');
  d.className = 'soundtip'; d.innerHTML = '🔊 點一下畫面開啟聲音';
  d.onclick = () => { unlockAudio(); audio.play().catch(() => {}); };
  document.body.appendChild(d);
}

// ---------------------------------------------------------------- 連線
function saveSess() { sess ? localStorage.setItem('gs_sess', JSON.stringify(sess)) : localStorage.removeItem('gs_sess'); }

function connect() {
  if (es) es.close();
  let fails = 0;
  es = new EventSource(`/api/events?code=${encodeURIComponent(sess.code)}&pid=${encodeURIComponent(sess.pid)}`);
  es.onmessage = e => {
    fails = 0;
    const st = JSON.parse(e.data);
    offset = st.serverNow - Date.now();
    S = st; render();
  };
  es.onerror = async () => {
    if (++fails < 3) return;
    try {
      await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sess.code, pid: sess.pid }) })
        .then(r => { if (r.status === 404) throw 0; });
    } catch { toast('房間已經關閉了'); leave(); }
  };
}

function leave() {
  if (es) es.close(); es = null; sess = null; S = null; saveSess();
  audio.pause(); history.replaceState(null, '', '/'); renderHome();
}

async function createScreen() {
  unlockAudio();
  sess = null;
  const r = await post('create', {});
  sess = { code: r.code, pid: r.pid, role: 'screen' }; saveSess();
  history.replaceState(null, '', '/');
  connect();
}

async function joinRoom(code, name) {
  if (!/^\d{4}$/.test(code)) return toast('房間代碼是 4 位數字');
  if (!name.trim()) return toast('請輸入暱稱');
  localStorage.setItem('gs_name', name.trim());
  const old = sess && sess.code === code ? sess.pid : undefined;
  sess = { code, pid: old };
  try {
    const r = await post('join', { code, name, pid: old });
    sess = { code: r.code, pid: r.pid, role: 'player' }; saveSess();
    history.replaceState(null, '', '/?room=' + code);
    connect();
  } catch { sess = null; }
}

// ---------------------------------------------------------------- 首頁
function renderHome() {
  const room = new URLSearchParams(location.search).get('room') || '';
  const name = localStorage.getItem('gs_name') || '';
  $app.innerHTML = `
  <div class="center">
    <h1 class="logo">華語金曲猜歌 PK 賽</h1>
    <p class="sub">張惠妹、蔡依林、周杰倫、孫燕姿… 2000 年代的回憶殺</p>
    <div class="home-cards">
      ${room ? '' : `<div class="card">
        <div class="emoji">📺</div><h2>開一個大螢幕</h2>
        <div class="muted small">在電腦、電視或投影機上開，題目和音樂都從這裡出來，大家用手機掃 QR Code 答題。</div>
        <button class="btn gold big" id="mk">建立比賽房間</button>
      </div>`}
      <div class="card">
        <div class="emoji">📱</div><h2>用手機加入</h2>
        <input class="field code" id="code" inputmode="numeric" maxlength="4" placeholder="代碼" value="${esc(room)}">
        <input class="field" id="name" maxlength="12" placeholder="你的暱稱" value="${esc(name)}">
        <button class="btn big" id="jn">加入比賽</button>
      </div>
    </div>
  </div>`;
  const mk = document.getElementById('mk');
  if (mk) mk.onclick = createScreen;
  const go = () => joinRoom(document.getElementById('code').value.trim(), document.getElementById('name').value);
  document.getElementById('jn').onclick = go;
  document.getElementById('name').onkeydown = e => e.key === 'Enter' && go();
  (room ? document.getElementById('name') : null)?.focus();
}

// ---------------------------------------------------------------- 主畫面路由
let lastView = '';
function render() {
  if (!S) return;
  syncAudio();
  if (sess.role === 'screen') renderScreen(); else renderPhone();
}

function rankList(players, withGain) {
  return players.map((p, i) => `
    <div class="brow" style="animation-delay:${i * 60}ms">
      <div class="rk">${['🥇', '🥈', '🥉'][i] || i + 1}</div>
      <div>${esc(p.name)}${p.streak >= 3 ? ` <span class="small">🔥${p.streak}</span>` : ''}${p.connected ? '' : ' <span class="small muted">(離線)</span>'}</div>
      <div class="gain ${p.gain ? '' : 'zero'}">${withGain ? (p.gain ? '+' + p.gain : '+0') : ''}</div>
      <div class="sc">${p.score}</div>
    </div>`).join('');
}

// ================================================================ 大螢幕
function renderScreen() {
  const v = 'screen-' + S.phase;
  if (S.phase === 'lobby') return renderLobby(v !== lastView && (lastView = v));
  lastView = v;
  const q = S.q, total = S.settings.rounds;
  const top = `<div class="topbar">
      <div class="pill">第 ${S.round} / ${total} 題 · ${esc(MODE_DESC[q.mode][0])}</div>
      <div class="pill">房號 <span class="code-s">${esc(S.code)}</span> · ${S.players.filter(p => p.connected).length} 人</div>
    </div>`;

  if (S.phase === 'playing') {
    const done = S.players.filter(p => p.answered).length;
    const center = q.prompt
      ? `<div class="lyric">${esc(q.prompt)}</div>`
      : `<div class="eq" id="eq">${Array.from({ length: 9 }, (_, i) => `<i style="animation-delay:${(i * 0.13) % 1}s"></i>`).join('')}</div>`;
    $app.innerHTML = `<div class="stage">
      ${top}
      <div class="middle">
        <div id="cd" class="countdown" style="display:none"></div>
        <div id="live" style="display:none;width:100%;display:flex;flex-direction:column;align-items:center;gap:18px">
          <div class="qlabel">${{ title: '這首歌叫什麼？', artist: '這是誰在唱？', lyrics: '這句歌詞出自哪首歌？' }[q.mode]}</div>
          ${center}
          <div class="timenum" id="tn"></div>
          <div class="timer"><div id="tb"></div></div>
          <div class="answered">${S.players.filter(p => p.connected).map(p => `<span class="chip-p ${p.answered ? 'done' : ''}">${p.answered ? '✓ ' : ''}${esc(p.name)}</span>`).join('')}</div>
        </div>
      </div>
      <div>
        <div class="opts">${q.options.map((o, i) => optHtml(o, i)).join('')}</div>
        <div class="bottombar" style="margin-top:14px">
          <div class="muted">已作答 ${done} / ${S.players.filter(p => p.connected).length}</div>
          <button class="btn ghost" id="skip">直接公布答案 ⏭</button>
        </div>
      </div>
    </div>`;
    document.getElementById('skip').onclick = () => post('next');
    tick();
    return;
  }

  if (S.phase === 'reveal') {
    const r = q.reveal;
    const whoPicked = i => S.players.filter(p => p.choice === i).map(p => p.name);
    const correct = S.players.filter(p => p.correct).length;
    $app.innerHTML = `<div class="stage">
      ${top}
      <div class="middle">
        <div class="reveal">
          ${r.art ? `<img src="${esc(r.art)}" alt="">` : '<div class="noart">🎶</div>'}
          <div>
            <div class="muted">正確答案 ${r.year ? '· ' + r.year : ''}</div>
            <div class="t">${esc(r.title)}</div>
            <div class="a">${esc(r.artist)}</div>
            <div class="muted" style="margin-top:8px">${correct} 人答對</div>
          </div>
        </div>
        <div class="board">${rankList(S.players.slice(0, 6), true)}</div>
      </div>
      <div>
        <div class="opts">${q.options.map((o, i) => optHtml(o, i, i === q.answer ? 'right' : 'dim', whoPicked(i))).join('')}</div>
        <div class="bottombar" style="margin-top:14px">
          <div class="muted" id="nx"></div>
          <button class="btn" id="next">${S.round >= total ? '看最終排名 🏆' : '下一題 ▶'}</button>
        </div>
      </div>
    </div>`;
    document.getElementById('next').onclick = () => post('next');
    tick();
    return;
  }

  // end
  const [a, b, c] = S.players;
  const pod = (p, cls, n) => p ? `<div class="pod ${cls}"><div class="nm">${esc(p.name)}</div><div class="sc">${p.score} 分</div><div class="bar">${n}</div></div>` : '';
  $app.innerHTML = `<div class="wrap" style="text-align:center">
    <h1 class="logo">🏆 冠軍：${esc(a ? a.name : '—')}</h1>
    <div class="podium">${pod(b, 'p2', 2)}${pod(a, 'p1', 1)}${pod(c, 'p3', 3)}</div>
    <div class="board" style="margin:0 auto">${rankList(S.players, false)}</div>
    <div style="margin-top:28px;display:flex;gap:14px;justify-content:center">
      <button class="btn gold big" id="again">再玩一局</button>
      <button class="btn ghost" id="quit">結束房間</button>
    </div>
  </div>`;
  document.getElementById('again').onclick = () => post('lobby');
  document.getElementById('quit').onclick = () => confirm('確定結束？手機們會斷線') && leave();
}

function optHtml(o, i, cls = '', who) {
  return `<div class="opt o${i} ${cls}"><div class="k">${KEYS[i]}</div>
    <div>${esc(o.label)}${o.sub ? `<span class="s">${esc(o.sub)}</span>` : ''}</div>
    ${who && who.length ? `<div class="who">${who.map(esc).join('、')}</div>` : ''}</div>`;
}

// 倒數、計時條（每 100ms 更新數字，不重畫整頁）
let tickTimer = null;
function tick() {
  clearTimeout(tickTimer);
  if (!S || !S.q) return;
  const t = now();
  if (S.phase === 'playing') {
    const cd = document.getElementById('cd'), live = document.getElementById('live');
    if (cd && live) {
      if (t < S.q.startAt) {
        cd.style.display = ''; live.style.display = 'none';
        cd.textContent = Math.ceil((S.q.startAt - t) / 1000);
      } else {
        cd.style.display = 'none'; live.style.display = 'flex';
        const left = Math.max(0, S.q.endsAt - t), dur = S.q.endsAt - S.q.startAt;
        document.getElementById('tn').textContent = Math.ceil(left / 1000);
        document.getElementById('tb').style.width = (left / dur * 100) + '%';
      }
    }
    const pc = document.getElementById('pcd');
    if (pc) {
      const ready = t >= S.q.startAt;
      pc.textContent = ready ? `剩 ${Math.ceil(Math.max(0, S.q.endsAt - t) / 1000)} 秒` : `準備… ${Math.ceil((S.q.startAt - t) / 1000)}`;
      document.querySelectorAll('.pbtn').forEach(b => { if (!b.dataset.locked) b.disabled = !ready; });
    }
  }
  if (S.phase === 'reveal') {
    const nx = document.getElementById('nx');
    if (nx) nx.textContent = `${Math.max(0, Math.ceil((S.nextAt - t) / 1000))} 秒後自動${S.round >= S.settings.rounds ? '公布最終排名' : '進入下一題'}`;
  }
  tickTimer = setTimeout(tick, 100);
}

// ---------------------------------------------------------------- 大廳
async function renderLobby(first) {
  if (first && !joinBase) {
    const info = await fetch('/api/info').then(r => r.json()).catch(() => ({ ips: [] }));
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    joinBase = local && info.ips[0] ? `http://${info.ips[0]}:${info.port}` : location.origin;
  }
  const url = `${joinBase}/?room=${S.code}`;
  const s = S.settings;
  const typing = document.getElementById('addart');
  const keep = typing ? { v: typing.value, f: document.activeElement === typing } : null;
  const sel = new Set(s.artists);
  const players = S.players.filter(p => p.connected);

  $app.innerHTML = `<div class="wrap"><div class="lobby">
    <div class="card joinbox">
      <div class="muted">手機掃描加入</div>
      <div class="qr" style="margin-top:10px"><img src="/api/qr?text=${encodeURIComponent(url)}" alt="QR Code" onerror="this.replaceWith(document.createTextNode('（沒有 QR Code，請手動輸入網址）'))"></div>
      <div class="code">${esc(S.code)}</div>
      <div class="url">${esc(url)}</div>
      <div class="muted small" style="margin-top:8px">手機要跟這台電腦連同一個 Wi-Fi</div>
    </div>
    <div>
      <div class="card">
        <div class="section-title"><span>已加入的玩家（${players.length}）</span></div>
        <div class="players">${players.length ? players.map(p => `<span class="chip-p">${esc(p.name)}<button class="x" data-kick="${esc(p.id)}" title="移除">✕</button></span>`).join('') : '<span class="muted">等待玩家掃碼加入…</span>'}</div>
      </div>
      <div class="card" style="margin-top:18px">
        <div class="section-title"><span>玩法</span></div>
        <div class="modes">${Object.keys(MODE_DESC).map(m => `
          <button class="mode ${s.mode === m ? 'on' : ''}" data-mode="${m}">
            <b>${MODE_DESC[m][0]}</b>
            <span>${m === 'lyrics' ? (S.lyricsCount ? `題庫有 ${S.lyricsCount} 題` : '⚠ 題庫是空的，先填 lyrics.json') : MODE_DESC[m][1]}</span>
          </button>`).join('')}</div>
        <div class="row" style="margin-top:6px">
          <div><div class="section-title">題數</div><div class="seg">${[5, 10, 15, 20, 30].map(n => `<button data-rounds="${n}" class="${s.rounds === n ? 'on' : ''}">${n}</button>`).join('')}</div></div>
          <div><div class="section-title">每題秒數</div><div class="seg">${[10, 15, 20, 30].map(n => `<button data-dur="${n}" class="${s.duration === n ? 'on' : ''}">${n}s</button>`).join('')}</div></div>
        </div>
        <div class="section-title"><span>出題歌手（已選 ${sel.size} 位）</span>
          <span><button class="linkbtn" id="all">全選</button><button class="linkbtn" id="def">預設</button><button class="linkbtn" id="none">清除</button></span></div>
        <div class="artists">${S.artists.map(a => `
          <button class="art ${sel.has(a.name) ? 'on' : ''}" data-art="${esc(a.name)}">
            <span class="box">${sel.has(a.name) ? '✓' : ''}</span>
            <span><div class="nm">${esc(a.name)}</div>
            <div class="st">${a.ready ? (a.custom ? `熱門 ${a.hits} · 冷門 ${a.deep}` : `主打 ${a.hits} · 冷門 ${a.deep}`) : (a.loading ? '⏳ 抓取中…' : '⏳ 排隊中')}</div></span>
          </button>`).join('')}</div>
        <div class="addrow">
          <input class="field" id="addart" maxlength="20" placeholder="想加其他歌手？輸入名字，例如：張震嶽">
          <button class="btn ghost" id="addbtn">加入</button>
        </div>
        <div class="startbar">
          <button class="btn gold big" id="start" ${players.length ? '' : 'disabled'}>開始比賽 ▶</button>
          <span class="muted small">${players.length ? '音樂只會從這台裝置播放，記得開喇叭 🔊' : '至少要有 1 位玩家加入'}</span>
        </div>
      </div>
    </div>
  </div></div>`;

  if (keep) { const i = document.getElementById('addart'); i.value = keep.v; if (keep.f) i.focus(); }
  const set = st => post('settings', { settings: st });
  $app.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => set({ mode: b.dataset.mode }));
  $app.querySelectorAll('[data-rounds]').forEach(b => b.onclick = () => set({ rounds: +b.dataset.rounds }));
  $app.querySelectorAll('[data-dur]').forEach(b => b.onclick = () => set({ duration: +b.dataset.dur }));
  $app.querySelectorAll('[data-art]').forEach(b => b.onclick = () => {
    const n = b.dataset.art; const next = new Set(sel); next.has(n) ? next.delete(n) : next.add(n);
    set({ artists: [...next] });
  });
  $app.querySelectorAll('[data-kick]').forEach(b => b.onclick = () => post('kick', { target: b.dataset.kick }));
  document.getElementById('all').onclick = () => set({ artists: S.artists.map(a => a.name) });
  document.getElementById('def').onclick = () => set({ artists: S.artists.filter(a => a.on).map(a => a.name) });
  document.getElementById('none').onclick = () => set({ artists: [] });
  const add = () => { const i = document.getElementById('addart'); const n = i.value.trim(); if (!n) return; i.value = ''; post('addArtist', { name: n }).then(() => toast(`已加入「${n}」，正在抓歌…`)); };
  document.getElementById('addbtn').onclick = add;
  document.getElementById('addart').onkeydown = e => e.key === 'Enter' && add();
  document.getElementById('start').onclick = () => { unlockAudio(); post('start'); };
}

// ================================================================ 手機
function renderPhone() {
  const me = S.players.find(p => p.id === S.you);
  if (!me) { toast('你已被移出房間'); return leave(); }
  const rank = S.players.indexOf(me) + 1;
  const hdr = `<div class="hdr"><span>👤 ${esc(me.name)}</span><span class="sc">${me.score} 分</span></div>`;
  const q = S.q;

  if (S.phase === 'lobby') {
    $app.innerHTML = `<div class="phone">${hdr}<div class="body">
      <div class="bigicon">🎧</div>
      <h2 style="margin:0">已加入房間 ${esc(S.code)}</h2>
      <div class="muted">看大螢幕，等主持人開始比賽<br>目前 ${S.players.filter(p => p.connected).length} 人</div>
      <div class="muted small">玩法：${esc(MODE_DESC[S.settings.mode][0])} · ${S.settings.rounds} 題</div>
      <button class="btn ghost" id="lv" style="margin-top:20px">離開</button>
    </div></div>`;
    document.getElementById('lv').onclick = () => leave();
    return;
  }

  if (S.phase === 'playing') {
    const picked = q.myChoice;
    $app.innerHTML = `<div class="phone">${hdr}
      <div style="text-align:center;font-weight:800" id="pcd"></div>
      <div class="muted small" style="text-align:center">第 ${S.round}/${S.settings.rounds} 題 · ${{ title: '這首歌叫什麼？', artist: '這是誰在唱？', lyrics: '歌詞出自哪首歌？' }[q.mode]}</div>
      ${picked !== null && picked !== undefined
        ? `<div class="body"><div class="bigicon">📨</div><h2 style="margin:0">已送出 ${KEYS[picked]}</h2><div class="muted">${esc(q.options[picked].label)}</div><div class="muted small">等其他人作答…</div></div>`
        : `<div class="pbtns">${q.options.map((o, i) => `<button class="pbtn o${i}" data-c="${i}" disabled><span class="k">${KEYS[i]}</span><span>${esc(o.label)}${o.sub ? `<span class="s">${esc(o.sub)}</span>` : ''}</span></button>`).join('')}</div>`}
    </div>`;
    $app.querySelectorAll('.pbtn').forEach(b => b.onclick = () => {
      if (navigator.vibrate) navigator.vibrate(30);
      $app.querySelectorAll('.pbtn').forEach(x => { x.disabled = true; x.dataset.locked = 1; x.classList.toggle('picked', x === b); x.classList.toggle('dim', x !== b); });
      post('answer', { choice: +b.dataset.c }).catch(() => render());
    });
    tick();
    return;
  }

  if (S.phase === 'reveal') {
    const answered = me.choice !== null && me.choice !== undefined;
    $app.innerHTML = `<div class="phone">${hdr}<div class="body">
      <div class="bigicon">${me.correct ? '🎉' : (answered ? '😵' : '⌛')}</div>
      <div class="gain ${me.correct ? 'result-ok' : 'result-bad'}">${me.correct ? '+' + me.gain : (answered ? '答錯了' : '沒作答')}</div>
      ${me.correct && me.streak >= 3 ? `<div>🔥 ${me.streak} 連對！</div>` : ''}
      <div class="muted">答案：${esc(q.reveal.title)}<br>${esc(q.reveal.artist)}</div>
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
  try { sess = JSON.parse(localStorage.getItem('gs_sess')); } catch {}
  const room = new URLSearchParams(location.search).get('room');
  if (sess && sess.code && sess.pid && (!room || room === sess.code)) {
    $app.innerHTML = '<div class="center muted">重新連線中…</div>';
    fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sess.code, pid: sess.pid }) })
      .then(r => { if (!r.ok) throw 0; if (sess.role === 'screen') showSoundTip(); connect(); })
      .catch(() => { sess = null; saveSess(); renderHome(); });
  } else { sess = null; renderHome(); }
})();
