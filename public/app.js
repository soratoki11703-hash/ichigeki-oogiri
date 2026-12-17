'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- 分析（送るのはここ1か所。GA_ID が無ければ何もしない） ----
if (window.GA_ID) {
  const s = document.createElement('script');
  s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + window.GA_ID;
  document.head.appendChild(s);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { dataLayer.push(arguments); };
  gtag('js', new Date());
  gtag('config', window.GA_ID, { allow_google_signals: false, allow_ad_personalization_signals: false });
}
function track(name, params = {}) { if (window.gtag && window.GA_ID) gtag('event', name, params); }

// ---- 状態 ----
let me = JSON.parse(sessionStorage.getItem('ichigeki.me') || 'null'); // {room, token, id}
let S = null;          // サーバーの最新の状態
let offset = 0;        // サーバー時計との差
let es = null;
let pressed = {};      // answerId -> 押した回数
let shown = { round: 0, answerId: null, revealId: null, phase: null };
let soundOn = localStorage.getItem('ichigeki.sound') !== 'off';

$('in-name').value = localStorage.getItem('ichigeki.name') || '';
const qsRoom = new URLSearchParams(location.search).get('room');
if (qsRoom) $('in-code').value = qsRoom.toUpperCase();

// ---- 通信 ----
async function call(fn, body = {}) {
  const res = await fetch('/api/' + fn, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ room: me && me.room, token: me && me.token, ...body }),
  }).catch(() => null);
  if (!res) { toast('つながりません。通信を確かめてもう一度'); throw new Error('net'); }
  const j = await res.json();
  if (!j.ok) { toast(j.error); throw new Error(j.error); }
  return j;
}

function connect() {
  if (es) es.close();
  es = new EventSource(`/events?room=${encodeURIComponent(me.room)}&token=${encodeURIComponent(me.token)}`);
  es.onmessage = (e) => { const s = JSON.parse(e.data); offset = s.now - Date.now(); S = s; render(); };
  es.onerror = () => {
    // 部屋が消えていたらタイトルへ
    fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room: me.room, token: me.token }) })
      .then((r) => r.json()).then((j) => { if (!j.ok) { es.close(); leave(); toast('部屋が見つかりません'); } }).catch(() => {});
  };
}
function leave() { me = null; sessionStorage.removeItem('ichigeki.me'); S = null; history.replaceState(null, '', '/'); show('v-title'); }

// ---- 音（WebAudio で作る）と読み上げ ----
let ac = null;
function audio() { if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume(); return ac; }
function tone(freq, dur = 0.12, type = 'square', vol = 0.08, when = 0) {
  if (!soundOn) return;
  const a = audio(), t = a.currentTime + when;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
}
const sfx = {
  lamp: (i) => tone(440 * Math.pow(2, i / 12), 0.1, 'square', 0.06),
  push: () => { tone(660, 0.08, 'triangle', 0.12); tone(990, 0.1, 'triangle', 0.08, 0.05); },
  appear: () => { tone(523, 0.08, 'sine', 0.1); tone(784, 0.14, 'sine', 0.1, 0.08); },
  ippon: () => { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.5, 'sawtooth', 0.05, i * 0.07)); tone(1047, 1.2, 'triangle', 0.08, 0.4); tone(1568, 1.2, 'triangle', 0.05, 0.4); },
  gong: () => { tone(220, 1.2, 'sine', 0.15); tone(330, 1.0, 'sine', 0.06); },
  tick: () => tone(1200, 0.04, 'square', 0.04),
};
function speak(text) {
  if (!soundOn || !window.speechSynthesis) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP'; u.rate = 1.05;
  speechSynthesis.speak(u);
}
function setSound(on) { soundOn = on; localStorage.setItem('ichigeki.sound', on ? 'on' : 'off'); $('btn-sound').classList.toggle('off', !on); if (!on && window.speechSynthesis) speechSynthesis.cancel(); }
setSound(soundOn);
$('btn-sound').onclick = () => { setSound(!soundOn); if (soundOn) sfx.push(); };

// ---- 画面 ----
function show(id) { document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === id)); }
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }
const player = (id) => (S.players.find((p) => p.id === id) || { name: '?' });
const isHost = () => S && me && S.hostId === me.id;

function render() {
  if (!S) return;
  const phase = S.phase;
  if (phase === 'lobby') { show('v-lobby'); renderLobby(); }
  else if (phase === 'answer') { show('v-game'); renderGame(); }
  else { show('v-result'); renderResult(); }
  if (phase !== shown.phase) {
    if (phase === 'roundEnd' || phase === 'final') sfx.gong();
    shown.phase = phase;
  }
}

function renderLobby() {
  $('lobby-code').textContent = S.code;
  $('lobby-players').innerHTML = S.players.map((p) =>
    `<li class="${p.id === S.hostId ? 'host' : ''} ${p.online ? '' : 'off'}">${esc(p.name)}</li>`).join('');
  $('host-settings').style.display = isHost() ? '' : 'none';
  $('set-rounds').value = S.settings.rounds;
  $('set-seconds').value = S.settings.seconds;
  $('guest-settings').textContent = isHost() ? '' : `${S.settings.rounds}問・各${S.settings.seconds}秒`;
  $('topic-count').textContent = S.customCount ? `足したお題 ${S.customCount}個（先に出ます）` : '';
  $('btn-start').style.display = isHost() ? '' : 'none';
  const online = S.players.filter((p) => p.online).length;
  $('btn-start').disabled = online < 2;
  $('btn-start').textContent = online < 2 ? '2人以上で開始' : '開始';
  $('wait-host').style.display = isHost() ? 'none' : '';
}

function renderGame() {
  if (shown.round !== S.round) {
    shown.round = S.round; pressed = {};
    sfx.gong();
    setTimeout(() => speak('第' + S.round + '問。' + S.topic), 300);
  }
  $('round-no').textContent = `第${S.round}問 / ${S.settings.rounds}`;
  $('topic').textContent = S.topic;

  const c = S.current;
  const stage = $('stage');
  stage.classList.toggle('showing', !!c);
  const mine = S.queue.filter((q) => q.playerId === me.id).length;
  $('idle').textContent = remaining() > 0 ? '回答を待っています' : '時間切れ';
  $('queue-info').textContent = S.queue.length ? `順番待ち ${S.queue.length}${mine ? `（自分 ${mine}）` : ''}` : '';

  if (c) {
    if (shown.answerId !== c.id) {
      shown.answerId = c.id;
      $('answerer').textContent = player(c.playerId).name;
      $('flip-text').textContent = c.text;
      const flip = document.querySelector('.flip');
      flip.classList.remove('pop'); void flip.offsetWidth; flip.classList.add('pop');
      setMeter(0);
      sfx.appear();
      speak(player(c.playerId).name + '。' + c.text);
    }
    if (c.stage === 'reveal' && shown.revealId !== c.id) { shown.revealId = c.id; animateReveal(c); }
    renderJudges(c, c.stage === 'reveal' ? c.votes : null);
    const amVoter = c.voters.includes(me.id);
    const p = pressed[c.id] || 0;
    const voting = c.stage === 'vote';
    $('vote-ui').classList.toggle('on', voting && amVoter);
    $('btn-push').disabled = p >= 2 || c.done.includes(me.id);
    $('btn-done').style.visibility = p < 2 && !(c.done || []).includes(me.id) ? 'visible' : 'hidden';
    $('vote-wait').textContent = voting
      ? (amVoter ? '' : c.playerId === me.id ? '採点中' : '採点中（この回答は採点に入っていません）')
      : '';
  } else {
    $('vote-ui').classList.remove('on');
    $('vote-wait').textContent = '';
    $('judges').innerHTML = '';
  }

  $('scores').innerHTML = [...S.players].sort((a, b) => b.ippon - a.ippon || b.lights - a.lights).map((p) =>
    `<li class="${p.id === me.id ? 'me' : ''} ${p.online ? '' : 'off'}"><span class="sn">${esc(p.name)}</span><span class="si">${p.ippon}</span></li>`).join('');

  const open = remaining() > 0;
  $('in-answer').disabled = !open;
  $('btn-answer').disabled = !open || mine >= 2;
  $('in-answer').placeholder = open ? (mine >= 2 ? '順番待ちが2つあります' : '回答を書く') : '時間切れ';
}

function renderJudges(c, votes) {
  $('judges').innerHTML = c.voters.map((id) => {
    const v = votes ? votes[id] || 0 : 0;
    const voted = c.voted.includes(id);
    return `<div class="judge ${voted ? 'voted' : ''}" data-id="${id}"><div class="jn">${esc(player(id).name)}</div>
      <div class="jl"><b class="${votes && v >= 1 ? 'on' : ''}"></b><b class="${votes && v >= 2 ? 'on' : ''}"></b></div></div>`;
  }).join('');
}

function setMeter(n) {
  const m = $('meter');
  if (!m.children.length) m.innerHTML = '<i></i>'.repeat(10);
  [...m.children].forEach((el, i) => el.classList.toggle('on', i < n));
  m.classList.toggle('full', n >= 10);
}

function animateReveal(c) {
  let i = 0;
  const step = () => {
    if (S.current && S.current.id !== c.id) return;
    if (i >= c.lights) {
      setMeter(c.lights);
      if (c.ippon) ippon(player(c.playerId).name, c.playerId);
      return;
    }
    i++; setMeter(i); sfx.lamp(i);
    setTimeout(step, 110);
  };
  setTimeout(step, 250);
}

function ippon(name, pid) {
  const el = $('ippon');
  $('ippon-name').textContent = name;
  el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
  sfx.ippon();
  setTimeout(() => speak('一撃！'), 250);
  if (navigator.vibrate && pid === me.id) navigator.vibrate([40, 40, 80]);
  if (pid === me.id) track('ichigeki_scored', { round: S.round });
  setTimeout(() => el.classList.remove('on'), 3200);
}

function remaining() { return S ? Math.max(0, S.endsAt - (Date.now() + offset)) : 0; }

function rank(players) { return [...players].sort((a, b) => b.ippon - a.ippon || b.lights - a.lights); }

function renderResult() {
  const final = S.phase === 'final';
  $('result-title').textContent = final ? '最終結果' : `第${S.round}問 結果`;
  const r = rank(S.players);
  $('champion').textContent = final && r[0] ? `優勝 ${r[0].name}` : '';
  $('ranking').innerHTML = r.map((p, i) =>
    `<li><span class="rk">${i + 1}</span><span class="rn">${esc(p.name)}</span><span class="rl">${p.lights}灯</span><span class="ri">${p.ippon}</span></li>`).join('');
  const pool = final ? S.log : S.log.filter((l) => l.round === S.round);
  const best = [...pool].sort((a, b) => b.lights - a.lights).slice(0, 3).filter((l) => l.lights > 0);
  $('best').innerHTML = best.length ? '<div class="label">名回答</div>' + best.map((l) =>
    `<div class="bi"><small>${esc(l.name)}・${l.ippon ? '一撃' : l.lights + '灯'}${final ? '・' + esc(l.topic) : ''}</small>${esc(l.text)}</div>`).join('') : '';
  $('btn-next').style.display = !final && isHost() ? '' : 'none';
  $('btn-again').style.display = final && isHost() ? '' : 'none';
  $('btn-lobby').style.display = final && isHost() ? '' : 'none';
  $('result-wait').textContent = isHost() ? '' : final ? '主催の操作を待っています' : '';
  if (final && shown.finalTracked !== S.log.length) { shown.finalTracked = S.log.length; track('game_finish', { players: S.players.length }); }
}

// 時計
setInterval(() => {
  if (!S) return;
  if (S.phase === 'answer') {
    const ms = remaining();
    const sec = Math.ceil(ms / 1000);
    const t = $('timer');
    t.textContent = sec;
    t.classList.toggle('hurry', sec <= 10 && sec > 0);
    if (sec <= 5 && sec > 0 && sec !== shown.lastTick) { shown.lastTick = sec; sfx.tick(); }
    if (ms <= 0 && !$('in-answer').disabled) renderGame();
  } else if (S.phase === 'roundEnd') {
    const sec = Math.max(0, Math.ceil((S.phaseEndsAt - (Date.now() + offset)) / 1000));
    $('result-wait').textContent = `${sec}秒後に次の問題`;
  }
}, 200);

// ---- 操作 ----
function enter(j) {
  me = { room: j.room, token: j.token, id: j.id };
  sessionStorage.setItem('ichigeki.me', JSON.stringify(me));
  history.replaceState(null, '', '/?room=' + j.room);
  connect();
}
function saveName() { localStorage.setItem('ichigeki.name', $('in-name').value.trim()); }

$('btn-create').onclick = async () => {
  audio(); saveName();
  const j = await call('create', { name: $('in-name').value });
  track('room_create'); enter(j);
};
$('btn-join').onclick = async () => {
  audio(); saveName();
  const code = $('in-code').value.trim().toUpperCase();
  if (code.length !== 4) return toast('4文字のコードを入れてください');
  const j = await call('join', { room: code, token: null, name: $('in-name').value });
  track('join_group', { group_id: 'room' }); enter(j);
};
$('in-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-join').click(); });
$('btn-share').onclick = async () => {
  const url = location.origin + '/?room=' + S.code;
  try {
    if (navigator.share) await navigator.share({ title: '一撃大喜利', text: '大喜利で勝負', url });
    else { await navigator.clipboard.writeText(url); toast('コピーしました'); }
    track('share', { method: navigator.share ? 'share_sheet' : 'clipboard' });
  } catch (_) {}
};
$('set-rounds').onchange = $('set-seconds').onchange = () =>
  call('settings', { rounds: $('set-rounds').value, seconds: $('set-seconds').value }).catch(() => {});
$('btn-topic').onclick = async () => {
  const t = $('in-topic').value.trim();
  if (!t) return;
  await call('addTopic', { topic: t }); $('in-topic').value = ''; toast('お題を足しました');
};
$('btn-start').onclick = async () => { audio(); await call('start'); track('game_start', { players: S.players.length }); };
$('btn-again').onclick = async () => { await call('start'); track('game_start', { players: S.players.length, again: 1 }); };
$('btn-next').onclick = () => call('skip').catch(() => {});
$('btn-lobby').onclick = () => call('lobby').catch(() => {});

$('answer-form').onsubmit = async (e) => {
  e.preventDefault(); audio();
  const text = $('in-answer').value.trim();
  if (!text) return;
  $('btn-answer').disabled = true;
  try { await call('answer', { text }); $('in-answer').value = ''; track('answer_submit', { round: S.round }); }
  catch (_) {}
  renderGame();
};

$('btn-push').onclick = () => {
  const c = S.current; if (!c) return;
  const n = (pressed[c.id] || 0) + 1;
  if (n > 2) return;
  pressed[c.id] = n;
  sfx.push();
  if (navigator.vibrate) navigator.vibrate(20);
  const b = $('btn-push'); b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 90);
  call('vote', { answerId: c.id, value: n }).catch(() => {});
  renderGame();
};
$('btn-done').onclick = () => {
  const c = S.current; if (!c) return;
  call('vote', { answerId: c.id, value: pressed[c.id] || 0, final: true }).catch(() => {});
  $('btn-done').style.visibility = 'hidden';
};

// 前の部屋に戻る
if (me) {
  fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room: me.room, token: me.token }) })
    .then((r) => r.json()).then((j) => {
      if (j.ok && (!qsRoom || qsRoom.toUpperCase() === j.room)) enter(j);
      else { me = null; sessionStorage.removeItem('ichigeki.me'); show('v-title'); }
    }).catch(() => show('v-title'));
} else show('v-title');
