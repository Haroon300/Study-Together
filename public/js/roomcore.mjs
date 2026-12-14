// RoomHost: the whole "server side" of a study room as a plain ES module.
// In peer-to-peer mode (Vercel / static hosting) this runs inside the room creator's browser tab and is the
// single authority for the room: it validates every message, enforces owner-only actions and keeps the state.
// Connections are abstract: { send(obj), close(code), open:boolean, isLocal?:boolean }.
// It only uses standard web APIs (crypto.getRandomValues, btoa, TextEncoder) so it also runs in Node for tests.

export const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#0aa5b8', '#d6336c', '#7a8c00', '#9a6324', '#5c6bc0', '#e8590c', '#2b8a3e'];
const EMOJIS = ['like', 'heart', 'clap', 'idea', 'question', 'celebrate', 'laugh', 'check'];
const FONTS = ['Inter', 'Georgia', 'Courier New', 'Comic Sans MS', 'Arial', 'Times New Roman', 'Verdana', 'Trebuchet MS'];
const SHAPES = ['rect', 'square', 'ellipse', 'circle', 'triangle', 'diamond', 'star', 'hexagon', 'pentagon', 'cloud'];
const TYPES = ['stroke', 'shape', 'line', 'text', 'sticky', 'image'];
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|none|transparent)$/;
const MAX_OBJECTS_PER_PAGE = 4000, MAX_PAGES = 30, MAX_CHAT = 300, MAX_PTS = 16000;

const now = () => Date.now();
function b64url(a) { let s = ''; for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
export function token(n = 24) { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }
export function newRoomId() {
  const a = new Uint8Array(8); crypto.getRandomValues(a);
  let s = ''; for (const b of a) s += ALPHABET[b % ALPHABET.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}
export function normRoomId(v) {
  v = String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (v.length !== 8) return '';
  return v.slice(0, 4) + '-' + v.slice(4);
}
const cleanStr = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g, '').slice(0, max);
const cleanLine = (v, max) => cleanStr(v, max).replace(/[\r\n\t]+/g, ' ').trim();
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const safeEq = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
function safeUrl(u) {
  try { const x = new URL(String(u).trim()); if (!['http:', 'https:'].includes(x.protocol)) return ''; return x.href.slice(0, 2000); } catch { return ''; }
}
const toBytes = (d) => (d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null);

function makePage(name) { return { id: token(6), name: cleanLine(name, 40) || 'Page 1', bg: 'grid', color: '#ffffff', objects: [], map: new Map() }; }
const pageSnapshot = (p) => ({ id: p.id, name: p.name, bg: p.bg, color: p.color, objects: p.objects });
const pubParticipant = (p) => ({ id: p.id, name: p.name, role: p.role, color: p.color, online: p.online, owner: p.isOwner });
const pubPoll = (p) => ({ id: p.id, q: p.q, options: p.options, votes: Object.fromEntries(p.votes), by: p.by, closed: p.closed });

function sniff(b, name) {
  if (b.length < 12) return null;
  const a4 = String.fromCharCode(b[0], b[1], b[2], b[3]);
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: 'image/png', image: true };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', image: true };
  if (a4 === 'GIF8') return { type: 'image/gif', image: true };
  if (a4 === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') return { type: 'image/webp', image: true };
  if (a4 === '%PDF') return { type: 'application/pdf', image: false };
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4 && /\.docx$/i.test(name)) return { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', image: false };
  if (/\.(txt|md|csv)$/i.test(name) && !b.includes(0)) return { type: 'text/plain; charset=utf-8', image: false };
  return null;
}

export class RoomHost {
  /**
   * @param {{id:string,name?:string,subject?:string,ownerToken:string,onChange?:Function,onDestroy?:Function,
   *          limits?:{maxUploadMB?:number,maxRoomMB?:number,maxParticipants?:number,offlineMinutes?:number}}} o
   */
  constructor(o) {
    const page = makePage('Page 1');
    this.id = o.id;
    this.name = cleanLine(o.name, 60) || 'Study Room';
    this.subject = cleanLine(o.subject, 60);
    this.createdAt = now();
    this.ownerToken = o.ownerToken;
    this.ownerId = null;
    this.locked = false; this.boardLocked = false;
    this.pages = [page]; this.activePage = page.id;
    this.participants = new Map(); this.byToken = new Map(); this.banned = new Set();
    this.chat = []; this.polls = [];
    this.files = new Map(); this.fileBytes = 0;
    this.timer = { mode: 'focus', duration: 1500, running: false, endsAt: 0, remaining: 1500 };
    this.colorIdx = 0;
    this.onChange = o.onChange || (() => {});
    this.onDestroy = o.onDestroy || (() => {});
    const L = o.limits || {};
    this.maxUpload = (L.maxUploadMB || 6) * 1048576;
    this.maxRoomBytes = (L.maxRoomMB || 60) * 1048576;
    this.maxParticipants = L.maxParticipants || 15;
    this.offlineTtl = (L.offlineMinutes || 3) * 60e3;
    this.destroyed = false;
    this.sweepTimer = null;
  }

  start() { if (!this.sweepTimer) this.sweepTimer = setInterval(() => this.sweep(), 15e3); return this; }

  // ───────── persistence ─────────
  serialize() {
    return {
      v: 1, id: this.id, name: this.name, subject: this.subject, createdAt: this.createdAt, ownerToken: this.ownerToken, ownerId: this.ownerId,
      locked: this.locked, boardLocked: this.boardLocked, pages: this.pages.map(pageSnapshot), activePage: this.activePage,
      participants: [...this.participants.values()].map((p) => ({ id: p.id, token: p.token, name: p.name, role: p.role, color: p.color, isOwner: p.isOwner, deviceId: p.deviceId })),
      banned: [...this.banned], chat: this.chat, polls: this.polls.map(pubPoll), timer: this.timer, colorIdx: this.colorIdx,
      files: [...this.files].map(([id, f]) => [id, f]),
    };
  }
  static restore(d, opts) {
    const r = new RoomHost({ ...opts, id: d.id, name: d.name, subject: d.subject, ownerToken: d.ownerToken });
    r.createdAt = d.createdAt || now(); r.ownerId = d.ownerId || null; r.locked = !!d.locked; r.boardLocked = !!d.boardLocked;
    r.pages = (d.pages || []).map((p) => ({ id: p.id, name: p.name, bg: p.bg, color: p.color, objects: p.objects || [], map: new Map((p.objects || []).map((o) => [o.id, o])) }));
    if (!r.pages.length) r.pages = [makePage('Page 1')];
    r.activePage = r.pages.find((p) => p.id === d.activePage) ? d.activePage : r.pages[0].id;
    for (const p of d.participants || []) {
      const x = { ...p, conn: null, online: false, lastSeen: now() };
      r.participants.set(x.id, x); r.byToken.set(x.token, x);
    }
    r.banned = new Set(d.banned || []); r.chat = d.chat || [];
    r.polls = (d.polls || []).map((p) => ({ ...p, votes: new Map(Object.entries(p.votes || {})) }));
    r.timer = d.timer || r.timer; r.colorIdx = d.colorIdx || 0;
    for (const [id, f] of d.files || []) { r.files.set(id, f); r.fileBytes += f.size || 0; }
    return r;
  }

  // ───────── plumbing ─────────
  send(conn, msg) { if (conn && conn.open) { try { conn.send(msg); } catch {} } }
  broadcast(msg, exceptId) { for (const p of this.participants.values()) if (p.id !== exceptId && p.conn && p.conn.open) { try { p.conn.send(msg); } catch {} } }
  onlineCount() { let n = 0; for (const p of this.participants.values()) if (p.online) n++; return n; }
  touch() { this.lastActivity = now(); }
  fullState(me) {
    return { room: { id: this.id, name: this.name, subject: this.subject, locked: this.locked, boardLocked: this.boardLocked, createdAt: this.createdAt }, me: pubParticipant(me), ownerId: this.ownerId,
      participants: [...this.participants.values()].map(pubParticipant), pages: this.pages.map(pageSnapshot), activePage: this.activePage, chat: this.chat, polls: this.polls.map(pubPoll), timer: this.timer, serverNow: now() };
  }
  syncTo(conn) { this.send(conn, { t: 'sync', pages: this.pages.map(pageSnapshot), activePage: this.activePage }); }
  destroy(reason) {
    if (this.destroyed) return; this.destroyed = true;
    this.broadcast({ t: 'closed', reason });
    // give the 'closed' message time to reach everyone before the connections are cut
    const conns = [...this.participants.values()].map((p) => p.conn).filter(Boolean);
    setTimeout(() => { for (const c of conns) { try { c.close(4000); } catch {} } }, 600);
    clearInterval(this.sweepTimer);
    try { this.onDestroy(reason); } catch {}
  }
  sweep() {
    const t = now();
    for (const p of [...this.participants.values()]) {
      if (!p.online && !p.isOwner && t - p.lastSeen > this.offlineTtl) {
        this.participants.delete(p.id); this.byToken.delete(p.token);
        this.broadcast({ t: 'gone', id: p.id, name: p.name });
      }
    }
  }

  // ───────── validation ─────────
  cleanFields(src) {
    const o = {};
    if (!src || typeof src !== 'object') return o;
    const n = (k, a, b) => { if (isNum(src[k])) o[k] = clamp(src[k], a, b); };
    const C = 1e6;
    n('x', -C, C); n('y', -C, C); n('w', 0, 30000); n('h', 0, 30000); n('rot', -100, 100); n('bw', 0, 30000); n('bh', 0, 30000);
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
      if (m && m[1] === this.id && this.files.has(m[2]) && this.files.get(m[2]).image) o.src = src.src;
    }
    return o;
  }
  cleanObj(src) {
    if (!src || typeof src !== 'object' || !TYPES.includes(src.type)) return null;
    if (typeof src.id !== 'string' || !/^[A-Za-z0-9_-]{4,24}$/.test(src.id)) return null;
    const o = this.cleanFields(src);
    o.id = src.id; o.type = src.type;
    if (src.type === 'image' && !o.src) return null;
    if (src.type === 'line' && !o.p) return null;
    if (src.type === 'shape' && !o.shape) o.shape = 'rect';
    return o;
  }
  getPage(id) { return this.pages.find((p) => p.id === id); }

  applyOp(op, who) {
    if (!op || typeof op !== 'object') return null;
    switch (op.k) {
      case 'add': {
        const page = this.getPage(op.page); if (!page) return null;
        const obj = this.cleanObj(op.obj);
        if (!obj || page.map.has(obj.id) || page.objects.length >= MAX_OBJECTS_PER_PAGE) return null;
        obj.by = who.id;
        const idx = Number.isInteger(op.idx) ? clamp(op.idx, 0, page.objects.length) : page.objects.length;
        page.objects.splice(idx, 0, obj); page.map.set(obj.id, obj);
        return { k: 'add', page: page.id, obj, idx };
      }
      case 'upd': {
        const page = this.getPage(op.page); const obj = page && page.map.get(op.id); if (!obj) return null;
        const patch = this.cleanFields(op.patch);
        delete patch.id; delete patch.type; delete patch.by; delete patch.src;
        if (obj.type !== 'stroke') { delete patch.pts; delete patch.live; }
        if (!Object.keys(patch).length) return null;
        Object.assign(obj, patch);
        return { k: 'upd', page: page.id, id: obj.id, patch };
      }
      case 'app': {
        const page = this.getPage(op.page); const obj = page && page.map.get(op.id);
        if (!obj || obj.type !== 'stroke' || !Array.isArray(op.pts) || !op.pts.every(isNum) || op.pts.length > 2000) return null;
        obj.pts = obj.pts || [];
        if (obj.pts.length + op.pts.length > MAX_PTS) return null;
        const pts = op.pts.map((v) => Math.round(clamp(v, -1e6, 1e6) * 100) / 100);
        for (const v of pts) obj.pts.push(v);
        return { k: 'app', page: page.id, id: obj.id, pts };
      }
      case 'del': {
        const page = this.getPage(op.page); if (!page || !Array.isArray(op.ids)) return null;
        const ids = op.ids.slice(0, 3000).filter((id) => page.map.has(id)); if (!ids.length) return null;
        const set = new Set(ids);
        page.objects = page.objects.filter((o) => !set.has(o.id)); ids.forEach((id) => page.map.delete(id));
        return { k: 'del', page: page.id, ids };
      }
      case 'z': {
        const page = this.getPage(op.page); const obj = page && page.map.get(op.id);
        if (!obj || !['front', 'back', 'fwd', 'bwd'].includes(op.dir)) return null;
        const arr = page.objects; const i = arr.indexOf(obj); arr.splice(i, 1);
        const j = op.dir === 'front' ? arr.length : op.dir === 'back' ? 0 : op.dir === 'fwd' ? Math.min(arr.length, i + 1) : Math.max(0, i - 1);
        arr.splice(j, 0, obj);
        return { k: 'z', page: page.id, id: obj.id, dir: op.dir };
      }
      case 'bg': {
        const page = this.getPage(op.page); if (!page) return null;
        if (['grid', 'ruled', 'blank'].includes(op.bg)) page.bg = op.bg; else return null;
        if (typeof op.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(op.color)) page.color = op.color;
        return { k: 'bg', page: page.id, bg: page.bg, color: page.color };
      }
      case 'padd': {
        if (this.pages.length >= MAX_PAGES) return null;
        const pg = makePage(op.name || 'Page ' + (this.pages.length + 1));
        if (typeof op.id === 'string' && /^[A-Za-z0-9_-]{4,16}$/.test(op.id) && !this.getPage(op.id)) pg.id = op.id;
        const at = Number.isInteger(op.at) ? clamp(op.at, 0, this.pages.length) : this.pages.length;
        this.pages.splice(at, 0, pg);
        return { k: 'padd', page: pageSnapshot(pg), at };
      }
      case 'pdel': {
        if (this.pages.length <= 1) return null;
        const i = this.pages.findIndex((p) => p.id === op.page); if (i < 0) return null;
        this.pages.splice(i, 1);
        if (this.activePage === op.page) this.activePage = this.pages[Math.max(0, i - 1)].id;
        return { k: 'pdel', page: op.page, active: this.activePage };
      }
      case 'pren': {
        const page = this.getPage(op.page); if (!page) return null;
        page.name = cleanLine(op.name, 40) || page.name;
        return { k: 'pren', page: page.id, name: page.name };
      }
      case 'pset': {
        if (!this.getPage(op.page)) return null;
        this.activePage = op.page; return { k: 'pset', page: op.page };
      }
      default: return null;
    }
  }

  // ───────── connections ─────────
  /** Call with every message received from a connection. */
  receive(conn, msg) {
    try { this._onMessage(conn, msg); } catch (e) { console.error('room message error', e); }
    if (msg && msg.t !== 'ping' && msg.t !== 'cur' && msg.t !== 'hello') this.onChange();
  }
  disconnect(conn) {
    const me = this.participants.get(conn.pid);
    if (!me || me.conn !== conn) return;
    me.online = false; me.conn = null; me.lastSeen = now();
    if (!this.destroyed) this.broadcast({ t: 'presence', p: pubParticipant(me), left: true });
    this.onChange();
  }
  _hello(conn, msg) {
    const tok = typeof msg.token === 'string' ? msg.token.slice(0, 64) : '';
    const deviceId = cleanLine(msg.deviceId, 40);
    const fail = (code, text, close) => { this.send(conn, { t: 'error', code, msg: text }); try { conn.close(close); } catch {} };
    let me = null;
    if (tok && safeEq(tok, this.ownerToken)) {
      me = this.participants.get(this.ownerId);
      if (!me) { me = this._newParticipant(msg, true); this.ownerId = me.id; }
      me.token = this.ownerToken;
    } else if (tok && this.byToken.has(tok)) me = this.byToken.get(tok);
    if (!me) {
      if (this.banned.has(deviceId) || (tok && this.banned.has(tok))) return fail('banned', 'You were removed from this room by its owner.', 4003);
      if (this.locked) return fail('locked', 'This room is locked by its owner. New participants cannot join right now.', 4002);
      if (this.participants.size >= this.maxParticipants) return fail('full', 'This room is full.', 4005);
      me = this._newParticipant(msg, false);
    } else if (!me.isOwner && (this.banned.has(me.token) || this.banned.has(deviceId))) return fail('banned', 'You were removed from this room by its owner.', 4003);
    me.deviceId = deviceId;
    if (me.conn && me.conn !== conn) { try { this.send(me.conn, { t: 'error', code: 'replaced', msg: 'Opened in another tab.' }); me.conn.close(4001); } catch {} }
    me.conn = conn; conn.pid = me.id; conn.hosted = true;
    const wasOnline = me.online;
    me.online = true; me.lastSeen = now();
    if (typeof msg.name === 'string' && msg.name.trim()) me.name = cleanLine(msg.name, 30) || me.name;
    if (['teacher', 'student', ''].includes(msg.role)) me.role = msg.role;
    this.touch();
    this.send(conn, { t: 'welcome', token: me.token, ...this.fullState(me) });
    this.broadcast({ t: 'presence', p: pubParticipant(me), joined: !wasOnline }, me.id);
  }
  _newParticipant(msg, isOwner) {
    const p = { id: token(6), token: isOwner ? this.ownerToken : token(24), name: cleanLine(msg.name, 30) || 'Guest', role: ['teacher', 'student'].includes(msg.role) ? msg.role : '',
      color: COLORS[this.colorIdx++ % COLORS.length], conn: null, online: false, lastSeen: now(), isOwner, deviceId: '' };
    this.participants.set(p.id, p); this.byToken.set(p.token, p);
    return p;
  }

  _onMessage(conn, msg) {
    if (this.destroyed) return;
    const t = now();
    conn.bucket = Math.min(300, (conn.bucket ?? 300) + ((t - (conn.bt || t)) / 1000) * 150); conn.bt = t;
    if (conn.bucket < 1) { if ((conn.strikes = (conn.strikes || 0) + 1) > 100) { try { conn.close(4008); } catch {} } return; }
    conn.bucket -= 1;
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    if (msg.t === 'hello') { if (!conn.hosted) this._hello(conn, msg); return; }
    const me = this.participants.get(conn.pid);
    if (!me || me.conn !== conn) return;
    me.lastSeen = t; conn.lastSeen = t;
    const owner = me.isOwner;
    switch (msg.t) {
      case 'ping': return this.send(conn, { t: 'pong', now: now() });
      case 'cur': {
        if (!isNum(msg.x) || !isNum(msg.y)) return;
        return this.broadcast({ t: 'cur', id: me.id, x: msg.x, y: msg.y, page: String(msg.page || '').slice(0, 16) }, me.id);
      }
      case 'op': {
        if (!Array.isArray(msg.ops) || msg.ops.length > 300) return;
        if (this.boardLocked) { this.send(conn, { t: 'reject', reason: 'locked' }); return this.syncTo(conn); }
        const applied = [];
        for (const op of msg.ops) { const a = this.applyOp(op, me); if (a) applied.push(a); }
        if (applied.length) {
          this.touch();
          this.broadcast({ t: 'op', ops: applied, from: me.id }, me.id);
          if (applied.some((a) => a.k === 'pdel')) this.send(conn, { t: 'active', page: this.activePage });
        }
        if (applied.length < msg.ops.length) this.send(conn, { t: 'reject', reason: 'invalid', n: msg.ops.length - applied.length });
        return;
      }
      case 'sync': return this.syncTo(conn);
      case 'chat': return this._chat(me, msg);
      case 'chatReact': {
        const m = this.chat.find((x) => x.id === msg.id);
        if (!m || !EMOJIS.includes(msg.emoji)) return;
        m.reactions = m.reactions || {};
        const arr = (m.reactions[msg.emoji] = m.reactions[msg.emoji] || []);
        const i = arr.indexOf(me.id);
        if (i >= 0) arr.splice(i, 1); else arr.push(me.id);
        if (!arr.length) delete m.reactions[msg.emoji];
        return this.broadcast({ t: 'chatUpd', id: m.id, reactions: m.reactions });
      }
      case 'chatPin': { const m = this.chat.find((x) => x.id === msg.id); if (!m) return; m.pinned = !m.pinned; return this.broadcast({ t: 'chatUpd', id: m.id, pinned: m.pinned }); }
      case 'chatMark': {
        const m = this.chat.find((x) => x.id === msg.id); if (!m) return;
        if (msg.field === 'important') m.important = !m.important;
        else if (msg.field === 'status' && m.kind === 'question' && ['answered', 'unanswered'].includes(msg.value)) m.status = msg.value;
        else return;
        return this.broadcast({ t: 'chatUpd', id: m.id, important: m.important, status: m.status });
      }
      case 'react': { if (!EMOJIS.includes(msg.emoji)) return; return this.broadcast({ t: 'react', id: me.id, emoji: msg.emoji }, me.id); }
      case 'timer': {
        const tm = this.timer; const MODES = { focus: 1500, short: 300, long: 900 };
        if (msg.action === 'set') {
          const mode = ['focus', 'short', 'long', 'custom'].includes(msg.mode) ? msg.mode : 'custom';
          const dur = mode === 'custom' ? clamp(Math.round(+msg.duration || 0), 10, 6 * 3600) : MODES[mode];
          this.timer = { mode, duration: dur, running: false, endsAt: 0, remaining: dur };
        } else if (msg.action === 'start' && !tm.running) { tm.running = true; tm.endsAt = now() + tm.remaining * 1000; }
        else if (msg.action === 'pause' && tm.running) { tm.remaining = Math.max(0, Math.round((tm.endsAt - now()) / 1000)); tm.running = false; tm.endsAt = 0; }
        else if (msg.action === 'reset') { tm.running = false; tm.endsAt = 0; tm.remaining = tm.duration; }
        else return;
        this.touch();
        return this.broadcast({ t: 'timer', timer: this.timer, serverNow: now(), by: me.name });
      }
      case 'pollNew': {
        const q = cleanLine(msg.q, 140);
        const options = (Array.isArray(msg.options) ? msg.options : []).map((o) => cleanLine(o, 60)).filter(Boolean).slice(0, 8);
        if (!q || options.length < 2 || this.polls.length >= 30) return;
        const poll = { id: token(6), q, options, votes: new Map(), by: me.id, closed: false };
        this.polls.push(poll); this.touch();
        return this.broadcast({ t: 'poll', poll: pubPoll(poll), by: me.name });
      }
      case 'pollVote': {
        const poll = this.polls.find((p) => p.id === msg.id);
        if (!poll || poll.closed || !Number.isInteger(msg.idx) || msg.idx < 0 || msg.idx >= poll.options.length) return;
        poll.votes.set(me.id, msg.idx);
        return this.broadcast({ t: 'poll', poll: pubPoll(poll) });
      }
      case 'pollClose': {
        const poll = this.polls.find((p) => p.id === msg.id);
        if (!poll || (poll.by !== me.id && !owner)) return;
        poll.closed = true;
        return this.broadcast({ t: 'poll', poll: pubPoll(poll) });
      }
      case 'rename': { const name = cleanLine(msg.name, 30); if (!name) return; me.name = name; return this.broadcast({ t: 'presence', p: pubParticipant(me) }); }
      case 'share': { const url = safeUrl(msg.url); if (!url) return; return this._chat(me, { text: url, kind: 'link', shared: true }); }
      case 'upload': return this._upload(conn, me, msg);
      case 'getfile': return this._getfile(conn, msg);
      case 'lockBoard': case 'lockRoom': case 'clearBoard': case 'kick': case 'closeRoom': {
        if (!owner) return this.send(conn, { t: 'notice', msg: 'Only the room creator can do that.' });
        if (msg.t === 'lockBoard') { this.boardLocked = !!msg.value; this.broadcast({ t: 'locks', boardLocked: this.boardLocked, locked: this.locked, by: me.name }); }
        else if (msg.t === 'lockRoom') { this.locked = !!msg.value; this.broadcast({ t: 'locks', boardLocked: this.boardLocked, locked: this.locked, by: me.name }); }
        else if (msg.t === 'clearBoard') {
          if (this.boardLocked) return this.send(conn, { t: 'notice', msg: 'Unlock the board before clearing it.' });
          this.pages.forEach((p) => { p.objects = []; p.map.clear(); });
          this.touch(); this.broadcast({ t: 'cleared', by: me.name });
        } else if (msg.t === 'kick') {
          const target = this.participants.get(msg.id);
          if (!target || target.isOwner) return;
          this.banned.add(target.token); if (target.deviceId) this.banned.add(target.deviceId);
          this.send(target.conn, { t: 'kicked' });
          try { target.conn && target.conn.close(4003); } catch {}
          this.participants.delete(target.id); this.byToken.delete(target.token);
          this.broadcast({ t: 'gone', id: target.id, name: target.name, kicked: true });
        } else if (msg.t === 'closeRoom') this.destroy('owner');
        return;
      }
    }
  }
  _chat(me, msg) {
    const text = cleanStr(msg.text, 2000).trim();
    let file = null;
    if (msg.file && typeof msg.file.url === 'string') {
      const m = /^\/files\/([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/.exec(msg.file.url);
      const f = m && m[1] === this.id && this.files.get(m[2]);
      if (f) file = { url: msg.file.url, name: f.name, type: f.type, size: f.size, image: f.image };
    }
    if (!text && !file) return;
    const kind = file ? 'file' : msg.kind === 'question' ? 'question' : msg.kind === 'link' ? 'link' : 'msg';
    let reply = null;
    if (typeof msg.replyTo === 'string') {
      const r = this.chat.find((x) => x.id === msg.replyTo);
      if (r) reply = { id: r.id, name: r.name, text: (r.text || (r.file && r.file.name) || '').slice(0, 80) };
    }
    const m = { id: token(6), from: me.id, name: me.name, color: me.color, text, kind, ts: now(), reply, file, status: kind === 'question' ? 'unanswered' : null, shared: msg.shared ? true : null };
    this.chat.push(m);
    if (this.chat.length > MAX_CHAT) this.chat.splice(0, this.chat.length - MAX_CHAT);
    this.touch();
    this.broadcast({ t: 'chat', m });
  }
  _upload(conn, me, msg) {
    const rid = msg.rid;
    const fail = (error) => this.send(conn, { t: 'uploadErr', rid, error });
    if (this.boardLocked && msg.purpose !== 'chat') return fail('The board is locked.');
    const bytes = toBytes(msg.data);
    if (!bytes || !bytes.length) return fail('Empty file.');
    if (bytes.length > this.maxUpload) return fail(`File too large (max ${Math.round(this.maxUpload / 1048576)} MB).`);
    const name = cleanLine(String(msg.name || 'file'), 80).replace(/[\\/:*?"<>|]/g, '_') || 'file';
    const kind = sniff(bytes, name);
    if (!kind) return fail('Unsupported file type. Allowed: PNG, JPG, GIF, WebP, PDF, DOCX, TXT.');
    if (this.fileBytes + bytes.length > this.maxRoomBytes) return fail('This room has reached its temporary storage limit.');
    const id = token(12);
    const copy = new Uint8Array(bytes); // own the memory
    this.files.set(id, { bytes: copy, name, type: kind.type, image: kind.image, size: copy.length });
    this.fileBytes += copy.length; this.touch();
    this.send(conn, { t: 'uploaded', rid, url: `/files/${this.id}/${id}`, name, type: kind.type, size: copy.length, image: kind.image });
  }
  _getfile(conn, msg) {
    const m = /^\/files\/([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/.exec(String(msg.url || ''));
    const f = m && m[1] === this.id && this.files.get(m[2]);
    if (!f) return this.send(conn, { t: 'fileErr', rid: msg.rid });
    this.send(conn, { t: 'file', rid: msg.rid, type: f.type, name: f.name, image: f.image, data: f.bytes });
  }
}
