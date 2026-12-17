// 一撃大喜利 — オンライン対戦サーバー（依存なし。Node 18 以上）
// 通信: クライアント→サーバーは POST /api/*、サーバー→クライアントは SSE (/events)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const GA_ID = process.env.GA_ID || ''; // GA4 の測定 ID（無ければ分析は送らない）
const TOPICS = require('./topics.js');

const VOTE_MS = 8000;      // 採点の時間
const REVEAL_MS = 3800;    // メーターを見せる時間
const IPPON_MS = 5200;     // 一撃のときの演出時間
const ROUND_END_MS = 9000; // ラウンド結果の表示時間
const MAX_PENDING = 2;     // 1人が順番待ちにできる回答の数
const MAX_LEN = 60;

const rooms = new Map();
const rid = (n = 8) => crypto.randomBytes(n).toString('hex');
const roomCode = () => {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s;
  do { s = Array.from({ length: 4 }, () => c[crypto.randomInt(c.length)]).join(''); } while (rooms.has(s));
  return s;
};

function newRoom() {
  const code = roomCode();
  const room = {
    code, players: [], hostId: null, phase: 'lobby',
    settings: { rounds: 3, seconds: 90 },
    customTopics: [], usedTopics: new Set(),
    round: 0, topic: '', endsAt: 0, phaseEndsAt: 0,
    queue: [], current: null, log: [], lastActive: Date.now(), clients: new Set(), ver: 0,
  };
  rooms.set(code, room);
  return room;
}

const pub = (p) => ({ id: p.id, name: p.name, ippon: p.ippon, lights: p.lights, online: p.clients > 0 });

function snapshot(room) {
  const c = room.current;
  return {
    code: room.code, phase: room.phase, hostId: room.hostId, settings: room.settings,
    round: room.round, topic: room.topic, endsAt: room.endsAt, phaseEndsAt: room.phaseEndsAt,
    customCount: room.customTopics.length,
    players: room.players.map(pub),
    queue: room.queue.map((a) => ({ playerId: a.playerId })),
    current: c && {
      id: c.id, playerId: c.playerId, text: c.text, stage: c.stage, voters: c.voters,
      voted: Object.keys(c.votes), done: c.done,
      lights: c.stage === 'reveal' ? c.lights : null,
      votes: c.stage === 'reveal' ? c.votes : null,
      ippon: c.stage === 'reveal' ? c.ippon : null,
    },
    log: room.log.slice(-40),
    now: Date.now(),
  };
}

function broadcast(room) {
  room.ver++;
  const data = `data: ${JSON.stringify(snapshot(room))}\n\n`;
  for (const res of room.clients) res.write(data);
}

function pickTopic(room) {
  if (room.customTopics.length) return room.customTopics.shift();
  const left = TOPICS.filter((t) => !room.usedTopics.has(t));
  const pool = left.length ? left : TOPICS;
  const t = pool[crypto.randomInt(pool.length)];
  room.usedTopics.add(t);
  return t;
}

function startRound(room) {
  room.round++;
  room.phase = 'answer';
  room.topic = pickTopic(room);
  room.endsAt = Date.now() + room.settings.seconds * 1000;
  room.queue = [];
  room.current = null;
}

function startVote(room, ans) {
  const voters = room.players.filter((p) => p.id !== ans.playerId && p.clients > 0).map((p) => p.id);
  room.current = { ...ans, stage: 'vote', voters, votes: {}, done: [], lights: 0, ippon: false };
  room.phaseEndsAt = Date.now() + VOTE_MS;
}

function reveal(room) {
  const c = room.current;
  const vals = c.voters.map((id) => c.votes[id] || 0);
  const max = c.voters.length * 2;
  c.lights = max ? Math.round((vals.reduce((a, b) => a + b, 0) / max) * 10) : 0;
  c.ippon = c.lights >= 10;
  c.stage = 'reveal';
  const p = room.players.find((x) => x.id === c.playerId);
  if (p) { p.lights += c.lights; if (c.ippon) p.ippon++; }
  room.log.push({ round: room.round, topic: room.topic, playerId: c.playerId, name: p ? p.name : '?', text: c.text, lights: c.lights, ippon: c.ippon });
  room.phaseEndsAt = Date.now() + (c.ippon ? IPPON_MS : REVEAL_MS);
}

function tick(room) {
  const now = Date.now();
  let changed = false;
  if (room.phase === 'answer') {
    const c = room.current;
    if (c && c.stage === 'vote') {
      const allIn = c.voters.every((id) => c.done.includes(id));
      if (now >= room.phaseEndsAt || allIn) { reveal(room); changed = true; }
    } else if (c && c.stage === 'reveal') {
      if (now >= room.phaseEndsAt) { room.current = null; changed = true; }
    }
    if (!room.current && room.queue.length) { startVote(room, room.queue.shift()); changed = true; }
    if (!room.current && !room.queue.length && now >= room.endsAt) {
      room.phase = room.round >= room.settings.rounds ? 'final' : 'roundEnd';
      room.phaseEndsAt = now + ROUND_END_MS;
      changed = true;
    }
  } else if (room.phase === 'roundEnd' && now >= room.phaseEndsAt) {
    startRound(room); changed = true;
  }
  if (changed) broadcast(room);
}

setInterval(() => {
  for (const [code, room] of rooms) {
    tick(room);
    if (room.clients.size === 0 && Date.now() - room.lastActive > 60 * 60 * 1000) rooms.delete(code);
  }
}, 200);
// 接続を保つための空行（プロキシに切られないように）
setInterval(() => { for (const room of rooms.values()) for (const res of room.clients) res.write(': ping\n\n'); }, 20000);

// ---- API ----
function auth(body) {
  const room = rooms.get(String(body.room || '').toUpperCase());
  if (!room) throw new Error('部屋が見つかりません');
  const p = room.players.find((x) => x.token === body.token);
  if (!p) throw new Error('この部屋に入っていません');
  room.lastActive = Date.now();
  return { room, p };
}
const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 10);

const api = {
  create(body) {
    const name = cleanName(body.name);
    if (!name) throw new Error('名前を入れてください');
    const room = newRoom();
    const p = addPlayer(room, name);
    room.hostId = p.id;
    return { room: room.code, token: p.token, id: p.id };
  },
  join(body) {
    const room = rooms.get(String(body.room || '').toUpperCase());
    if (!room) throw new Error('部屋が見つかりません');
    const existing = room.players.find((x) => x.token === body.token);
    if (existing) return { room: room.code, token: existing.token, id: existing.id };
    const name = cleanName(body.name);
    if (!name) throw new Error('名前を入れてください');
    if (room.players.length >= 10) throw new Error('満員です（10人まで）');
    const p = addPlayer(room, name);
    broadcast(room);
    return { room: room.code, token: p.token, id: p.id };
  },
  settings(body) {
    const { room, p } = auth(body);
    if (p.id !== room.hostId || room.phase !== 'lobby') throw new Error('変更できません');
    const r = Number(body.rounds), s = Number(body.seconds);
    if ([1, 3, 5].includes(r)) room.settings.rounds = r;
    if ([60, 90, 120, 180].includes(s)) room.settings.seconds = s;
    broadcast(room);
    return {};
  },
  addTopic(body) {
    const { room } = auth(body);
    const t = String(body.topic || '').trim().slice(0, 80);
    if (!t) throw new Error('お題を入れてください');
    if (room.customTopics.length >= 20) throw new Error('お題は20個までです');
    room.customTopics.push(t);
    broadcast(room);
    return {};
  },
  start(body) {
    const { room, p } = auth(body);
    if (p.id !== room.hostId) throw new Error('開始できるのは部屋を作った人です');
    if (!['lobby', 'final'].includes(room.phase)) throw new Error('もう始まっています');
    if (room.players.filter((x) => x.clients > 0).length < 2) throw new Error('2人以上で始められます');
    room.players.forEach((x) => { x.ippon = 0; x.lights = 0; });
    room.round = 0; room.log = [];
    startRound(room);
    broadcast(room);
    return {};
  },
  answer(body) {
    const { room, p } = auth(body);
    if (room.phase !== 'answer' || Date.now() >= room.endsAt) throw new Error('回答の時間は終わりました');
    const text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
    if (!text) throw new Error('回答を入れてください');
    if (room.queue.filter((a) => a.playerId === p.id).length >= MAX_PENDING) throw new Error('順番待ちは2つまで');
    room.queue.push({ id: rid(4), playerId: p.id, text });
    tick(room);
    broadcast(room);
    return {};
  },
  vote(body) {
    const { room, p } = auth(body);
    const c = room.current;
    if (!c || c.stage !== 'vote' || c.id !== body.answerId) throw new Error('採点の時間は終わりました');
    if (!c.voters.includes(p.id)) throw new Error('この回答は採点できません');
    const v = Math.max(0, Math.min(2, Number(body.value) | 0));
    c.votes[p.id] = Math.max(c.votes[p.id] || 0, v);
    if (body.final || c.votes[p.id] === 2) if (!c.done.includes(p.id)) c.done.push(p.id);
    tick(room);
    broadcast(room);
    return {};
  },
  skip(body) {
    const { room, p } = auth(body);
    if (p.id !== room.hostId) throw new Error('進められるのは部屋を作った人です');
    if (room.phase === 'roundEnd') { startRound(room); broadcast(room); }
    return {};
  },
  lobby(body) {
    const { room, p } = auth(body);
    if (p.id !== room.hostId || room.phase !== 'final') throw new Error('戻れません');
    room.phase = 'lobby';
    broadcast(room);
    return {};
  },
};

function addPlayer(room, name) {
  let n = name, i = 2;
  while (room.players.some((x) => x.name === n)) n = `${name}${i++}`;
  const p = { id: rid(4), token: rid(16), name: n, ippon: 0, lights: 0, clients: 0 };
  room.players.push(p);
  return p;
}

// ---- HTTP ----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
    const fn = api[url.pathname.slice(5)];
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 10000) req.destroy(); });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      try {
        if (!fn) throw new Error('not found');
        res.end(JSON.stringify({ ok: true, ...fn(JSON.parse(raw || '{}')) }));
      } catch (e) {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
    });
    return;
  }
  if (url.pathname === '/events') {
    const room = rooms.get(String(url.searchParams.get('room') || '').toUpperCase());
    const p = room && room.players.find((x) => x.token === url.searchParams.get('token'));
    if (!p) { res.statusCode = 404; return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    room.clients.add(res); p.clients++; room.lastActive = Date.now();
    broadcast(room);
    req.on('close', () => { room.clients.delete(res); p.clients--; room.lastActive = Date.now(); broadcast(room); });
    return;
  }
  if (url.pathname === '/config.js') {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    return res.end(`window.GA_ID=${JSON.stringify(GA_ID)};`);
  }
  const file = path.join(__dirname, 'public', url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(path.join(__dirname, 'public'))) { res.statusCode = 403; return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(buf);
  });
});

server.listen(PORT, () => console.log(`一撃大喜利: http://localhost:${PORT}`));
