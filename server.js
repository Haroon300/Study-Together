'use strict';
/**
 * StudyTogether server
 * - Static file hosting for /public
 * - Tiny REST API (create room, room info, uploads, embed check)
 * - WebSocket real-time sync. ALL room data lives in process memory only.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const https = require('https');
const { WebSocketServer } = require('ws');

// ───────────────────────── configuration ─────────────────────────
const PORT = +process.env.PORT || 3000;
const EMPTY_TTL = (+process.env.EMPTY_ROOM_MINUTES || 30) * 60e3; // empty room removed after
const IDLE_TTL = (+process.env.IDLE_ROOM_MINUTES || 180) * 60e3; // inactive-but-occupied room closed after
const WARN_BEFORE = 5 * 60e3;
const OFFLINE_TTL = (+process.env.OFFLINE_PARTICIPANT_MINUTES || 3) * 60e3;
const MAX_UPLOAD = (+process.env.MAX_UPLOAD_MB || 6) * 1048576;
const MAX_ROOM_BYTES = (+process.env.MAX_ROOM_MB || 80) * 1048576;
const MAX_ROOMS = +process.env.MAX_ROOMS || 500;
const MAX_PARTICIPANTS = +process.env.MAX_PARTICIPANTS || 40;
const MAX_OBJECTS_PER_PAGE = 4000;
const MAX_PAGES = 30;
const MAX_CHAT = 300;
const MAX_PTS = 16000;
const PUBLIC = path.join(__dirname, 'public');

const COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#0aa5b8', '#d6336c', '#7a8c00', '#9a6324', '#5c6bc0', '#e8590c', '#2b8a3e'];
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const EMOJIS = ['like', 'heart', 'clap', 'idea', 'question', 'celebrate', 'laugh', 'check'];
const FONTS = ['Inter', 'Georgia', 'Courier New', 'Comic Sans MS', 'Arial', 'Times New Roman', 'Verdana', 'Trebuchet MS'];
const SHAPES = ['rect', 'square', 'ellipse', 'circle', 'triangle', 'diamond', 'star', 'hexagon', 'pentagon', 'cloud'];

/** @type {Map<string, any>} */
const rooms = new Map();

// ───────────────────────── helpers ─────────────────────────
const now = () => Date.now();
const token = (n = 24) => crypto.randomBytes(n).toString('base64url');
function newRoomId() {
  for (;;) {
    let s = '';
    for (let i = 0; i < 8; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
    const id = s.slice(0, 4) + '-' + s.slice(4);
    if (!rooms.has(id)) return id;
  }
}
function normRoomId(v) {
  v = String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (v.length !== 8) return '';
  return v.slice(0, 4) + '-' + v.slice(4);
}
const cleanStr = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g, '').slice(0, max);
const cleanLine = (v, max) => cleanStr(v, max).replace(/[\r\n\t]+/g, ' ').trim();
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const safeEq = (a, b) => {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};
function clientIp(req) {
  // Trust X-Forwarded-For only when explicitly behind a proxy.
  if (process.env.TRUST_PROXY === '1') {
    const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (f) return f;
  }
  return req.socket.remoteAddress || '';
}

// simple fixed-window limiter for HTTP
const httpHits = new Map();
function limited(key, max, windowMs) {
  const t = now();
  let h = httpHits.get(key);
  if (!h || t - h.t > windowMs) h = { t, n: 0 };
  h.n++;
  httpHits.set(key, h);
  return h.n > max;
}
setInterval(() => { const t = now(); for (const [k, h] of httpHits) if (t - h.t > 120e3) httpHits.delete(k); }, 60e3).unref();

// ───────────────────────── room model ─────────────────────────
function makePage(name) {
  return { id: token(6), name: cleanLine(name, 40) || 'Page 1', bg: 'grid', color: '#ffffff', objects: [], map: new Map() };
}
function createRoom({ name, subject }) {
  const id = newRoomId();
  const page = makePage('Page 1');
  const room = {
    id,
    name: cleanLine(name, 60) || 'Study Room',
    subject: cleanLine(subject, 60),
    createdAt: now(),
    ownerToken: token(24),
    ownerId: null,
    locked: false,
    boardLocked: false,
    pages: [page],
    activePage: page.id,
    participants: new Map(), // id -> participant
    byToken: new Map(), // token -> participant
    banned: new Set(), // tokens + deviceIds
    chat: [],
    polls: [],
    files: new Map(),
    fileBytes: 0,
    timer: { mode: 'focus', duration: 1500, running: false, endsAt: 0, remaining: 1500 },
    lastActivity: now(),
    warned: false,
    colorIdx: 0,
  };
  rooms.set(id, room);
  return room;
}
const getPage = (room, id) => room.pages.find((p) => p.id === id);
const publicRoom = (r) => ({ id: r.id, name: r.name, subject: r.subject, locked: r.locked, boardLocked: r.boardLocked, createdAt: r.createdAt });
const pubParticipant = (p) => ({ id: p.id, name: p.name, role: p.role, color: p.color, online: p.online, owner: p.isOwner });
function pageSnapshot(p) { return { id: p.id, name: p.name, bg: p.bg, color: p.color, objects: p.objects }; }

function send(ws, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room, msg, exceptId) {
  const data = JSON.stringify(msg);
  for (const p of room.participants.values()) {
    if (p.id !== exceptId && p.ws && p.ws.readyState === 1) p.ws.send(data);
  }
}
const onlineCount = (room) => { let n = 0; for (const p of room.participants.values()) if (p.online) n++; return n; };
const touch = (room) => { room.lastActivity = now(); room.warned = false; };

function destroyRoom(room, reason) {
  broadcast(room, { t: 'closed', reason });
  for (const p of room.participants.values()) { try { p.ws && p.ws.close(4000, 'closed'); } catch {} }
  rooms.delete(room.id);
}

// ───────────────────────── validation ─────────────────────────
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|none|transparent)$/;
function cleanFields(src, type, room) {
  const o = {};
  if (!src || typeof src !== 'object') return o;
  const n = (k, a, b) => { if (isNum(src[k])) o[k] = clamp(src[k], a, b); };
  const C = 1e6;
  n('x', -C, C); n('y', -C, C); n('w', 0, 30000); n('h', 0, 30000);
  n('rot', -100, 100); n('bw', 0, 30000); n('bh', 0, 30000);
  n('size', 0.5, 120); n('fs', 6, 500); n('op', 0, 1);
  for (const k of ['color', 'fill']) if (typeof src[k] === 'string' && COLOR_RE.test(src[k])) o[k] = src[k];
  if (typeof src.text === 'string') o.text = cleanStr(src.text, 5000);
  if (typeof src.font === 'string' && FONTS.includes(src.font)) o.font = src.font;
  for (const k of ['bold', 'italic', 'underline', 'live', 'flipX', 'flipY']) if (typeof src[k] === 'boolean') o[k] = src[k];
  if (['left', 'center', 'right'].includes(src.align)) o.align = src.align;
  if (typeof src.shape === 'string' && SHAPES.includes(src.shape)) o.shape = src.shape;
  if (['none', 'end', 'both'].includes(src.head)) o.head = src.head;
  if (['pen', 'pencil', 'highlighter'].includes(src.tool)) o.tool = src.tool;
  if (Array.isArray(src.p) && src.p.length === 4 && src.p.every(isNum)) o.p = src.p.map((v) => clamp(v, -C, C));
  if (Array.isArray(src.pts) && src.pts.length <= MAX_PTS && src.pts.every(isNum)) o.pts = src.pts.map((v) => Math.round(clamp(v, -C, C) * 100) / 100);
  if (typeof src.src === 'string') {
    const m = /^\/files\/([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/.exec(src.src);
    if (m && m[1] === room.id && room.files.has(m[2]) && room.files.get(m[2]).image) o.src = src.src;
  }
  return o;
}
const TYPES = ['stroke', 'shape', 'line', 'text', 'sticky', 'image'];
function cleanObj(src, room) {
  if (!src || typeof src !== 'object') return null;
  if (!TYPES.includes(src.type)) return null;
  if (typeof src.id !== 'string' || !/^[A-Za-z0-9_-]{4,24}$/.test(src.id)) return null;
  const o = cleanFields(src, src.type, room);
  o.id = src.id;
  o.type = src.type;
  if (src.type === 'image' && !o.src) return null;
  if (src.type === 'line' && !o.p) return null;
  if (src.type === 'shape' && !o.shape) o.shape = 'rect';
  return o;
}

// ───────────────────────── board operations ─────────────────────────
function applyOp(room, op, who) {
  if (!op || typeof op !== 'object') return null;
  switch (op.k) {
    case 'add': {
      const page = getPage(room, op.page);
      if (!page) return null;
      const obj = cleanObj(op.obj, room);
      if (!obj || page.map.has(obj.id) || page.objects.length >= MAX_OBJECTS_PER_PAGE) return null;
      obj.by = who.id;
      let idx = Number.isInteger(op.idx) ? clamp(op.idx, 0, page.objects.length) : page.objects.length;
      page.objects.splice(idx, 0, obj);
      page.map.set(obj.id, obj);
      return { k: 'add', page: page.id, obj, idx };
    }
    case 'upd': {
      const page = getPage(room, op.page);
      const obj = page && page.map.get(op.id);
      if (!obj) return null;
      const patch = cleanFields(op.patch, obj.type, room);
      delete patch.id; delete patch.type; delete patch.by;
      if (obj.type !== 'stroke') { delete patch.pts; delete patch.live; }
      if (obj.type !== 'image') delete patch.src; else delete patch.src; // image source is immutable
      if (!Object.keys(patch).length) return null;
      Object.assign(obj, patch);
      return { k: 'upd', page: page.id, id: obj.id, patch };
    }
    case 'app': {
      const page = getPage(room, op.page);
      const obj = page && page.map.get(op.id);
      if (!obj || obj.type !== 'stroke' || !Array.isArray(op.pts) || !op.pts.every(isNum) || op.pts.length > 2000) return null;
      obj.pts = obj.pts || [];
      if (obj.pts.length + op.pts.length > MAX_PTS) return null;
      const pts = op.pts.map((v) => Math.round(clamp(v, -1e6, 1e6) * 100) / 100);
      obj.pts.push(...pts);
      return { k: 'app', page: page.id, id: obj.id, pts };
    }
    case 'del': {
      const page = getPage(room, op.page);
      if (!page || !Array.isArray(op.ids)) return null;
      const ids = op.ids.slice(0, 3000).filter((id) => page.map.has(id));
      if (!ids.length) return null;
      const set = new Set(ids);
      page.objects = page.objects.filter((o) => !set.has(o.id));
      ids.forEach((id) => page.map.delete(id));
      return { k: 'del', page: page.id, ids };
    }
    case 'z': {
      const page = getPage(room, op.page);
      const obj = page && page.map.get(op.id);
      if (!obj || !['front', 'back', 'fwd', 'bwd'].includes(op.dir)) return null;
      const arr = page.objects;
      const i = arr.indexOf(obj);
      arr.splice(i, 1);
      let j = op.dir === 'front' ? arr.length : op.dir === 'back' ? 0 : op.dir === 'fwd' ? Math.min(arr.length, i + 1) : Math.max(0, i - 1);
      arr.splice(j, 0, obj);
      return { k: 'z', page: page.id, id: obj.id, dir: op.dir };
    }
    case 'bg': {
      const page = getPage(room, op.page);
      if (!page) return null;
      if (['grid', 'ruled', 'blank'].includes(op.bg)) page.bg = op.bg; else return null;
      if (typeof op.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(op.color)) page.color = op.color;
      return { k: 'bg', page: page.id, bg: page.bg, color: page.color };
    }
    case 'padd': {
      if (room.pages.length >= MAX_PAGES) return null;
      const pg = makePage(op.name || 'Page ' + (room.pages.length + 1));
      if (typeof op.id === 'string' && /^[A-Za-z0-9_-]{4,16}$/.test(op.id) && !getPage(room, op.id)) pg.id = op.id;
      const at = Number.isInteger(op.at) ? clamp(op.at, 0, room.pages.length) : room.pages.length;
      room.pages.splice(at, 0, pg);
      return { k: 'padd', page: pageSnapshot(pg), at };
    }
    case 'pdel': {
      if (room.pages.length <= 1) return null;
      const i = room.pages.findIndex((p) => p.id === op.page);
      if (i < 0) return null;
      room.pages.splice(i, 1);
      if (room.activePage === op.page) room.activePage = room.pages[Math.max(0, i - 1)].id;
      return { k: 'pdel', page: op.page, active: room.activePage };
    }
    case 'pren': {
      const page = getPage(room, op.page);
      if (!page) return null;
      page.name = cleanLine(op.name, 40) || page.name;
      return { k: 'pren', page: page.id, name: page.name };
    }
    case 'pset': {
      if (!getPage(room, op.page)) return null;
      room.activePage = op.page;
      return { k: 'pset', page: op.page };
    }
    default:
      return null;
  }
}

// ───────────────────────── websocket logic ─────────────────────────
function fullState(room, me) {
  return {
    room: publicRoom(room),
    me: pubParticipant(me),
    ownerId: room.ownerId,
    participants: [...room.participants.values()].map(pubParticipant),
    pages: room.pages.map(pageSnapshot),
    activePage: room.activePage,
    chat: room.chat,
    polls: room.polls.map(pubPoll),
    timer: room.timer,
    serverNow: now(),
  };
}
const pubPoll = (p) => ({ id: p.id, q: p.q, options: p.options, votes: Object.fromEntries(p.votes), by: p.by, closed: p.closed });

function handleHello(ws, msg, req) {
  const room = rooms.get(normRoomId(msg.room));
  if (!room) return send(ws, { t: 'error', code: 'no-room', msg: 'This room does not exist or has expired.' }), ws.close(4004);
  const tok = typeof msg.token === 'string' ? msg.token.slice(0, 64) : '';
  const deviceId = cleanLine(msg.deviceId, 40);
  let me = null;
  if (tok && safeEq(tok, room.ownerToken)) {
    me = room.participants.get(room.ownerId);
    if (!me) {
      me = newParticipant(room, msg, true);
      room.ownerId = me.id;
    }
    me.token = room.ownerToken;
  } else if (tok && room.byToken.has(tok)) {
    me = room.byToken.get(tok);
  }
  if (!me) {
    if (room.banned.has(deviceId) || (tok && room.banned.has(tok))) return send(ws, { t: 'error', code: 'banned', msg: 'You were removed from this room by its owner.' }), ws.close(4003);
    if (room.locked) return send(ws, { t: 'error', code: 'locked', msg: 'This room is locked by its owner. New participants cannot join right now.' }), ws.close(4002);
    if (room.participants.size >= MAX_PARTICIPANTS) return send(ws, { t: 'error', code: 'full', msg: 'This room is full.' }), ws.close(4005);
    me = newParticipant(room, msg, false);
  } else if (!me.isOwner && (room.banned.has(me.token) || room.banned.has(deviceId))) {
    return send(ws, { t: 'error', code: 'banned', msg: 'You were removed from this room by its owner.' }), ws.close(4003);
  }
  me.deviceId = deviceId;
  if (me.ws && me.ws !== ws) { try { send(me.ws, { t: 'error', code: 'replaced', msg: 'Opened in another tab.' }); me.ws.close(4001); } catch {} }
  me.ws = ws; ws.pid = me.id; ws.room = room;
  const wasOnline = me.online;
  me.online = true; me.lastSeen = now();
  if (typeof msg.name === 'string' && msg.name.trim()) me.name = cleanLine(msg.name, 30) || me.name;
  if (['teacher', 'student', ''].includes(msg.role)) me.role = msg.role;
  touch(room);
  send(ws, { t: 'welcome', token: me.token, ...fullState(room, me) });
  broadcast(room, { t: 'presence', p: pubParticipant(me), joined: !wasOnline }, me.id);
}
function newParticipant(room, msg, isOwner) {
  const p = {
    id: token(6), token: isOwner ? room.ownerToken : token(24), name: cleanLine(msg.name, 30) || 'Guest',
    role: ['teacher', 'student'].includes(msg.role) ? msg.role : '', color: COLORS[room.colorIdx++ % COLORS.length],
    ws: null, online: false, lastSeen: now(), isOwner, deviceId: '',
  };
  room.participants.set(p.id, p);
  room.byToken.set(p.token, p);
  return p;
}

function onMessage(ws, raw, req) {
  // rate limit (token bucket)
  const t = now();
  ws.bucket = Math.min(300, (ws.bucket ?? 300) + ((t - (ws.bt || t)) / 1000) * 150);
  ws.bt = t;
  if (ws.bucket < 1) { if (++ws.strikes > 100) ws.close(4008, 'rate'); return; }
  ws.bucket -= 1;
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (!msg || typeof msg.t !== 'string') return;
  if (msg.t === 'hello') { if (!ws.room) handleHello(ws, msg, req); return; }
  const room = ws.room;
  if (!room || !rooms.has(room.id)) return;
  const me = room.participants.get(ws.pid);
  if (!me || me.ws !== ws) return;
  me.lastSeen = t;
  const owner = me.isOwner;

  switch (msg.t) {
    case 'ping': return send(ws, { t: 'pong', now: now() });
    case 'cur': {
      if (!isNum(msg.x) || !isNum(msg.y)) return;
      return broadcast(room, { t: 'cur', id: me.id, x: msg.x, y: msg.y, page: String(msg.page || '').slice(0, 16) }, me.id);
    }
    case 'op': {
      if (!Array.isArray(msg.ops) || msg.ops.length > 300) return;
      if (room.boardLocked) { send(ws, { t: 'reject', reason: 'locked' }); return syncTo(ws, room); }
      const applied = [];
      for (const op of msg.ops) {
        const a = applyOp(room, op, me);
        if (a) applied.push(a);
      }
      if (applied.length) {
        touch(room);
        const syncPages = applied.some((a) => a.k === 'pdel');
        broadcast(room, { t: 'op', ops: applied, from: me.id }, me.id);
        if (syncPages) send(ws, { t: 'active', page: room.activePage });
      }
      if (applied.length < msg.ops.length) send(ws, { t: 'reject', reason: 'invalid', n: msg.ops.length - applied.length });
      return;
    }
    case 'sync': return syncTo(ws, room);
    case 'chat': return onChat(room, me, msg);
    case 'chatReact': {
      const m = room.chat.find((x) => x.id === msg.id);
      if (!m || !EMOJIS.includes(msg.emoji)) return;
      m.reactions = m.reactions || {};
      const arr = (m.reactions[msg.emoji] = m.reactions[msg.emoji] || []);
      const i = arr.indexOf(me.id);
      if (i >= 0) arr.splice(i, 1); else arr.push(me.id);
      if (!arr.length) delete m.reactions[msg.emoji];
      return broadcast(room, { t: 'chatUpd', id: m.id, reactions: m.reactions });
    }
    case 'chatPin': {
      const m = room.chat.find((x) => x.id === msg.id);
      if (!m) return;
      m.pinned = !m.pinned;
      return broadcast(room, { t: 'chatUpd', id: m.id, pinned: m.pinned });
    }
    case 'chatMark': {
      const m = room.chat.find((x) => x.id === msg.id);
      if (!m) return;
      if (msg.field === 'important') m.important = !m.important;
      else if (msg.field === 'status' && m.kind === 'question' && ['answered', 'unanswered'].includes(msg.value)) m.status = msg.value;
      else return;
      return broadcast(room, { t: 'chatUpd', id: m.id, important: m.important, status: m.status });
    }
    case 'react': {
      if (!EMOJIS.includes(msg.emoji)) return;
      return broadcast(room, { t: 'react', id: me.id, emoji: msg.emoji }, me.id);
    }
    case 'timer': {
      const tm = room.timer;
      const MODES = { focus: 1500, short: 300, long: 900 };
      if (msg.action === 'set') {
        const mode = ['focus', 'short', 'long', 'custom'].includes(msg.mode) ? msg.mode : 'custom';
        const dur = mode === 'custom' ? clamp(Math.round(+msg.duration || 0), 10, 6 * 3600) : MODES[mode];
        room.timer = { mode, duration: dur, running: false, endsAt: 0, remaining: dur };
      } else if (msg.action === 'start' && !tm.running) {
        tm.running = true; tm.endsAt = now() + tm.remaining * 1000;
      } else if (msg.action === 'pause' && tm.running) {
        tm.remaining = Math.max(0, Math.round((tm.endsAt - now()) / 1000)); tm.running = false; tm.endsAt = 0;
      } else if (msg.action === 'reset') {
        tm.running = false; tm.endsAt = 0; tm.remaining = tm.duration;
      } else return;
      touch(room);
      return broadcast(room, { t: 'timer', timer: room.timer, serverNow: now(), by: me.name });
    }
    case 'pollNew': {
      const q = cleanLine(msg.q, 140);
      const options = (Array.isArray(msg.options) ? msg.options : []).map((o) => cleanLine(o, 60)).filter(Boolean).slice(0, 8);
      if (!q || options.length < 2 || room.polls.length >= 30) return;
      const poll = { id: token(6), q, options, votes: new Map(), by: me.id, closed: false };
      room.polls.push(poll);
      touch(room);
      return broadcast(room, { t: 'poll', poll: pubPoll(poll), by: me.name });
    }
    case 'pollVote': {
      const poll = room.polls.find((p) => p.id === msg.id);
      if (!poll || poll.closed || !Number.isInteger(msg.idx) || msg.idx < 0 || msg.idx >= poll.options.length) return;
      poll.votes.set(me.id, msg.idx);
      return broadcast(room, { t: 'poll', poll: pubPoll(poll) });
    }
    case 'pollClose': {
      const poll = room.polls.find((p) => p.id === msg.id);
      if (!poll || (poll.by !== me.id && !owner)) return;
      poll.closed = true;
      return broadcast(room, { t: 'poll', poll: pubPoll(poll) });
    }
    case 'rename': {
      const name = cleanLine(msg.name, 30);
      if (!name) return;
      me.name = name;
      return broadcast(room, { t: 'presence', p: pubParticipant(me) });
    }
    case 'share': {
      const url = safeUrl(msg.url);
      if (!url) return;
      return onChat(room, me, { text: url, kind: 'link', shared: true });
    }
    // ───── owner-only management (validated on the server, never trusted from the client) ─────
    case 'lockBoard': case 'lockRoom': case 'clearBoard': case 'kick': case 'closeRoom': {
      if (!owner) return send(ws, { t: 'notice', msg: 'Only the room creator can do that.' });
      if (msg.t === 'lockBoard') {
        room.boardLocked = !!msg.value;
        broadcast(room, { t: 'locks', boardLocked: room.boardLocked, locked: room.locked, by: me.name });
      } else if (msg.t === 'lockRoom') {
        room.locked = !!msg.value;
        broadcast(room, { t: 'locks', boardLocked: room.boardLocked, locked: room.locked, by: me.name });
      } else if (msg.t === 'clearBoard') {
        if (room.boardLocked) return send(ws, { t: 'notice', msg: 'Unlock the board before clearing it.' });
        room.pages.forEach((p) => { p.objects = []; p.map.clear(); });
        touch(room);
        broadcast(room, { t: 'cleared', by: me.name });
      } else if (msg.t === 'kick') {
        const target = room.participants.get(msg.id);
        if (!target || target.isOwner) return;
        room.banned.add(target.token);
        if (target.deviceId) room.banned.add(target.deviceId);
        send(target.ws, { t: 'kicked' });
        try { target.ws && target.ws.close(4003, 'removed'); } catch {}
        room.participants.delete(target.id);
        room.byToken.delete(target.token);
        broadcast(room, { t: 'gone', id: target.id, name: target.name, kicked: true });
      } else if (msg.t === 'closeRoom') {
        destroyRoom(room, 'owner');
      }
      return;
    }
  }
}
function syncTo(ws, room) {
  send(ws, { t: 'sync', pages: room.pages.map(pageSnapshot), activePage: room.activePage });
}
function safeUrl(u) {
  try {
    const x = new URL(String(u).trim());
    if (!['http:', 'https:'].includes(x.protocol)) return '';
    return x.href.slice(0, 2000);
  } catch { return ''; }
}
function onChat(room, me, msg) {
  let text = cleanStr(msg.text, 2000).trim();
  let file = null;
  if (msg.file && typeof msg.file.url === 'string') {
    const m = /^\/files\/([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/.exec(msg.file.url);
    const f = m && m[1] === room.id && room.files.get(m[2]);
    if (f) file = { url: msg.file.url, name: f.name, type: f.type, size: f.size, image: f.image };
  }
  if (!text && !file) return;
  const kind = file ? 'file' : msg.kind === 'question' ? 'question' : msg.kind === 'link' ? 'link' : 'msg';
  let reply = null;
  if (typeof msg.replyTo === 'string') {
    const r = room.chat.find((x) => x.id === msg.replyTo);
    if (r) reply = { id: r.id, name: r.name, text: (r.text || (r.file && r.file.name) || '').slice(0, 80) };
  }
  const m = { id: token(6), from: me.id, name: me.name, color: me.color, text, kind, ts: now(), reply, file, status: kind === 'question' ? 'unanswered' : undefined, shared: msg.shared ? true : undefined };
  room.chat.push(m);
  if (room.chat.length > MAX_CHAT) room.chat.splice(0, room.chat.length - MAX_CHAT);
  touch(room);
  broadcast(room, { t: 'chat', m });
}

function onClose(ws) {
  const room = ws.room;
  if (!room) return;
  const me = room.participants.get(ws.pid);
  if (!me || me.ws !== ws) return;
  me.online = false; me.ws = null; me.lastSeen = now();
  if (rooms.has(room.id)) broadcast(room, { t: 'presence', p: pubParticipant(me), left: true });
}

// ───────────────────────── lifecycle sweeper ─────────────────────────
function sweep() {
  const t = now();
  for (const room of [...rooms.values()]) {
    for (const p of [...room.participants.values()]) {
      if (!p.online && !p.isOwner && t - p.lastSeen > OFFLINE_TTL) {
        room.participants.delete(p.id);
        room.byToken.delete(p.token);
        broadcast(room, { t: 'gone', id: p.id, name: p.name });
      }
    }
    const online = onlineCount(room);
    const idle = t - room.lastActivity;
    if (online === 0 && idle > EMPTY_TTL) { rooms.delete(room.id); continue; }
    if (online > 0 && idle > IDLE_TTL) { destroyRoom(room, 'idle'); continue; }
    if (online > 0 && idle > IDLE_TTL - WARN_BEFORE && !room.warned) {
      room.warned = true;
      broadcast(room, { t: 'notice', msg: 'This room has been inactive and will close in about 5 minutes. Draw or chat to keep it open.', warn: true });
    }
  }
}
setInterval(sweep, 15e3).unref();

// ───────────────────────── uploads ─────────────────────────
function sniff(buf, name) {
  const b = buf;
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: 'image/png', image: true };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', image: true };
  if (b.slice(0, 4).toString() === 'GIF8') return { type: 'image/gif', image: true };
  if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return { type: 'image/webp', image: true };
  if (b.slice(0, 4).toString() === '%PDF') return { type: 'application/pdf', image: false };
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4 && /\.docx$/i.test(name)) return { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', image: false };
  if (/\.(txt|md|csv)$/i.test(name) && !b.includes(0)) return { type: 'text/plain; charset=utf-8', image: false };
  return null;
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

// ───────────────────────── embed check (SSRF-safe) ─────────────────────────
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb');
  }
  return true;
}
function guardedLookup(hostname, opts, cb) {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = addrs.filter((a) => !isPrivateIp(a.address));
    if (!ok.length) return cb(new Error('blocked address'));
    if (opts && opts.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}
function headRequest(urlStr, method, hops = 0) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(urlStr); } catch { return resolve({ error: 'bad url' }); }
    if (!['http:', 'https:'].includes(u.protocol)) return resolve({ error: 'bad protocol' });
    if (net.isIP(u.hostname) && isPrivateIp(u.hostname)) return resolve({ error: 'blocked' });
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, lookup: guardedLookup, timeout: 5000, headers: { 'User-Agent': 'StudyTogether-EmbedCheck/1.0', Accept: 'text/html' } }, (r) => {
      r.resume();
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && hops < 3) {
        let next; try { next = new URL(r.headers.location, u).href; } catch { return resolve({ error: 'bad redirect' }); }
        return resolve(headRequest(next, method, hops + 1));
      }
      resolve({ status: r.statusCode, headers: r.headers, finalUrl: u.href });
    });
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.on('error', () => resolve({ error: 'unreachable' }));
    req.end();
  });
}
async function embedCheck(url) {
  let r = await headRequest(url, 'HEAD');
  if (r.error || r.status >= 400) r = await headRequest(url, 'GET');
  if (r.error) return { embeddable: false, reason: r.error === 'unreachable' || r.error === 'timeout' ? 'unreachable' : 'blocked' };
  const xfo = String(r.headers['x-frame-options'] || '').toLowerCase();
  const csp = String(r.headers['content-security-policy'] || '').toLowerCase();
  const fa = /frame-ancestors([^;]*)/.exec(csp);
  if (xfo.includes('deny') || xfo.includes('sameorigin')) return { embeddable: false, reason: 'x-frame-options', finalUrl: r.finalUrl };
  if (fa && !/\*/.test(fa[1])) return { embeddable: false, reason: 'frame-ancestors', finalUrl: r.finalUrl };
  return { embeddable: true, finalUrl: r.finalUrl };
}

// ───────────────────────── HTTP ─────────────────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.mjs': 'text/javascript; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-src http: https:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";
function secHeaders(extra = {}) {
  return { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP, 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', ...extra };
}
function serveStatic(req, res, file) {
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, secHeaders({ 'Content-Type': 'text/plain' })); return res.end('Not found'); }
    res.writeHead(200, secHeaders({ 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }));
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const ip = clientIp(req);

    if (req.method === 'POST' && p === '/api/rooms') {
      if (limited('create:' + ip, 15, 60e3)) return json(res, 429, { error: 'Too many rooms created. Please wait a minute.' });
      if (rooms.size >= MAX_ROOMS) return json(res, 503, { error: 'The server is at capacity. Please try again later.' });
      const body = JSON.parse((await readBody(req, 4096)).toString() || '{}');
      const room = createRoom(body);
      return json(res, 200, { id: room.id, token: room.ownerToken });
    }
    let m;
    if (req.method === 'GET' && (m = /^\/api\/rooms\/([a-z0-9-]+)$/.exec(p))) {
      if (limited('info:' + ip, 120, 60e3)) return json(res, 429, { error: 'Slow down.' });
      const room = rooms.get(normRoomId(m[1]));
      if (!room) return json(res, 404, { exists: false });
      return json(res, 200, { exists: true, id: room.id, name: room.name, subject: room.subject, locked: room.locked, online: onlineCount(room) });
    }
    if (req.method === 'POST' && (m = /^\/api\/rooms\/([a-z0-9-]+)\/upload$/.exec(p))) {
      if (limited('up:' + ip, 40, 60e3)) return json(res, 429, { error: 'Too many uploads. Please wait.' });
      const room = rooms.get(normRoomId(m[1]));
      const tok = String(req.headers['x-token'] || '');
      const who = room && (safeEq(tok, room.ownerToken) ? room.participants.get(room.ownerId) : room.byToken.get(tok));
      if (!room || !who || room.banned.has(tok)) return json(res, 403, { error: 'Not allowed.' });
      if (room.boardLocked && !String(req.headers['x-purpose']).includes('chat')) return json(res, 423, { error: 'The board is locked.' });
      const declared = +req.headers['content-length'] || 0;
      if (declared > MAX_UPLOAD) return json(res, 413, { error: `File too large (max ${Math.round(MAX_UPLOAD / 1048576)} MB).` });
      const buf = await readBody(req, MAX_UPLOAD);
      const name = cleanLine(decodeURIComponent(String(req.headers['x-filename'] || 'file')), 80).replace(/[\\/:*?"<>|]/g, '_') || 'file';
      const kind = sniff(buf, name);
      if (!kind) return json(res, 415, { error: 'Unsupported file type. Allowed: PNG, JPG, GIF, WebP, PDF, DOCX, TXT.' });
      if (room.fileBytes + buf.length > MAX_ROOM_BYTES) return json(res, 507, { error: 'This room has reached its temporary storage limit.' });
      const id = token(12);
      room.files.set(id, { buf, name, type: kind.type, image: kind.image, size: buf.length });
      room.fileBytes += buf.length;
      touch(room);
      return json(res, 200, { url: `/files/${room.id}/${id}`, name, type: kind.type, size: buf.length, image: kind.image });
    }
    if (req.method === 'GET' && (m = /^\/files\/([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/.exec(p))) {
      const room = rooms.get(m[1]);
      const f = room && room.files.get(m[2]);
      if (!f) { res.writeHead(404); return res.end(); }
      res.writeHead(200, {
        'Content-Type': f.type, 'Content-Length': f.size, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600',
        'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Disposition': f.image ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      });
      return res.end(f.buf);
    }
    if (req.method === 'GET' && p === '/api/embed-check') {
      if (limited('embed:' + ip, 30, 60e3)) return json(res, 429, { error: 'Slow down.' });
      const target = safeUrl(url.searchParams.get('url'));
      if (!target) return json(res, 400, { error: 'Invalid URL' });
      return json(res, 200, await embedCheck(target));
    }
    if (req.method === 'GET' && p === '/api/health') return json(res, 200, { ok: true, rooms: rooms.size });

    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (/^\/r\/[a-zA-Z0-9-]+$/.test(p)) return serveStatic(req, res, 'room.html');
    if (p === '/') return serveStatic(req, res, 'index.html');
    return serveStatic(req, res, p.replace(/^\/+/, ''));
  } catch (e) {
    if (res.headersSent) return res.end();
    json(res, e.status || 400, { error: e.status === 413 ? 'Too large' : 'Bad request' });
  }
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 512 * 1024 });
wss.on('connection', (ws, req) => {
  // Cross-site WebSocket hijacking guard: Origin must match Host
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return ws.close(4003, 'origin'); } catch { return ws.close(4003, 'origin'); } }
  ws.strikes = 0;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  // must say hello within 10s
  const helloTimer = setTimeout(() => { if (!ws.room) ws.close(4006, 'hello timeout'); }, 10e3);
  ws.on('message', (data) => { try { onMessage(ws, data.toString(), req); } catch (e) { console.error('msg error', e); } });
  ws.on('close', () => { clearTimeout(helloTimer); onClose(ws); });
  ws.on('error', () => {});
});
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch {} }
}, 20e3).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log(`StudyTogether running on http://localhost:${PORT}`));
}
module.exports = { server, rooms };
