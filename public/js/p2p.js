// Peer-to-peer transport (used when the site is hosted on static/serverless hosting such as Vercel).
//  - startHost(): runs a RoomHost inside THIS browser tab and listens for WebRTC data connections (PeerJS).
//  - PeerNet:     a client that connects to the host tab.  LocalNet: loopback used by the host's own UI.
import { RoomHost, token } from './roomcore.mjs';

const cfg = () => window.ST_CONFIG || {};
const HOST_PREFIX = 'st-';
export const hostPeerId = (roomId) => HOST_PREFIX + roomId;

function peerOpts() {
  const c = cfg();
  const o = { debug: 0, config: { iceServers: c.iceServers || [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:global.stun.twilio.com:3478' }] } };
  if (c.peerServer) Object.assign(o, c.peerServer); // { host, port, path, secure, key }
  return o;
}
const RESPONSES = new Set(['uploaded', 'uploadErr', 'file', 'fileErr']);

class NetBase {
  constructor() { this.ready = false; this.onmessage = () => {}; this.onstatus = () => {}; this.pending = new Map(); this.rid = 0; this.stopped = false; }
  _deliver(m) {
    if (!m || typeof m !== 'object') return;
    if (m.rid && RESPONSES.has(m.t)) { const p = this.pending.get(m.rid); if (p) { this.pending.delete(m.rid); clearTimeout(p.timer); p.resolve(m); } return; }
    if (m.t === 'pong') return;
    if (m.t === 'welcome') { this.ready = true; this.onstatus('online'); }
    this.onmessage(m);
  }
  /** request/response over the same channel (uploads, file downloads). Resolves with the reply message. */
  request(msg, timeout = 90000) {
    return new Promise((resolve, reject) => {
      const rid = ++this.rid;
      const timer = setTimeout(() => { this.pending.delete(rid); reject(new Error('The room host did not respond.')); }, timeout);
      this.pending.set(rid, { resolve, timer });
      if (!this.send({ ...msg, rid })) { clearTimeout(timer); this.pending.delete(rid); reject(new Error('Not connected.')); }
    });
  }
}

// ───────────── host's own client: talks to the RoomHost in the same page ─────────────
export class LocalNet extends NetBase {
  constructor(host) { super(); this.host = host; this.isHost = true; }
  connect(helloFn) {
    this.stopped = false; this.onstatus('connecting');
    const self = this;
    this.conn = {
      open: true, isLocal: true,
      send(m) { const c = structuredClone(m); queueMicrotask(() => { if (!self.stopped) self._deliver(c); }); },
      close(code) { queueMicrotask(() => { self.ready = false; self.stopped = true; self.onstatus('closed', code); }); }, // after already-queued messages (e.g. 'closed') were delivered
    };
    queueMicrotask(() => this.host.receive(this.conn, { t: 'hello', ...helloFn() }));
  }
  send(msg) { if (!this.ready || this.stopped) return false; this.host.receive(this.conn, structuredClone(msg)); return true; }
  close() { this.stopped = true; this.ready = false; this.conn.open = false; this.host.disconnect(this.conn); }
}

// ───────────── participant client: PeerJS data channel to the host ─────────────
export class PeerNet extends NetBase {
  constructor(roomId) { super(); this.hostId = hostPeerId(roomId); this.tries = 0; this.welcomed = false; this.peer = null; this.conn = null; this.lastPong = Date.now(); this.helloFn = () => ({}); }
  connect(helloFn) { this.helloFn = helloFn; this.stopped = false; this._open(); }
  _deliver(m) {
    if (m && m.t === 'welcome') { this.tries = 0; this.welcomed = true; }
    if (m && m.t === 'error' && m.code === 'replaced') { this.stopped = true; this.ready = false; clearInterval(this.beat); this.onstatus('closed', 4001); return; }
    super._deliver(m);
  }
  _open() {
    clearTimeout(this.retryTimer);
    if (this.stopped) return;
    this.onstatus(this.tries ? 'reconnecting' : 'connecting');
    const dial = () => {
      if (this.stopped || !this.peer || this.peer.destroyed) return;
      const dc = this.peer.connect(this.hostId, { reliable: true });
      this.conn = dc; let opened = false;
      dc.on('open', () => { opened = true; clearTimeout(this.connTimer); this.lastPong = Date.now(); dc.send({ t: 'hello', ...this.helloFn() }); this._beat(); });
      dc.on('data', (m) => { this.lastPong = Date.now(); this._deliver(m); });
      dc.on('close', () => this._lost(dc));
      dc.on('error', () => {});
      clearTimeout(this.connTimer);
      this.connTimer = setTimeout(() => { if (!opened) { try { dc.close(); } catch {} this._lost(dc, true); } }, 15000);
    };
    if (this.peer && !this.peer.destroyed && this.peer.open) return dial();
    if (this.peer) { try { this.peer.destroy(); } catch {} }
    const peer = (this.peer = new window.Peer('stg-' + token(9), peerOpts()));
    peer.on('open', dial);
    peer.on('error', (e) => {
      if (peer !== this.peer || this.stopped) return;
      if (e.type === 'peer-unavailable') return this._lost(this.conn, true, true);
      // broker / network problems: rebuild the peer and retry
      try { peer.destroy(); } catch {}
      this._lost(this.conn, true);
    });
    peer.on('disconnected', () => { if (peer === this.peer && !peer.destroyed && !this.stopped) { try { peer.reconnect(); } catch {} } });
  }
  _lost(dc, force, hostMissing) {
    if (!force && dc !== this.conn) return;
    if (this.lostPending) return;
    this.ready = false; clearInterval(this.beat); clearTimeout(this.connTimer);
    if (this.stopped) return;
    this.tries++;
    if (!this.welcomed && this.tries >= 4 && hostMissing) {
      this.stopped = true;
      this.onmessage({ t: 'error', code: 'no-room', msg: 'This room is not online. Rooms live in the creator\'s browser, so the creator must have the room open. Ask them to open it, or check the code.' });
      return;
    }
    this.onstatus('reconnecting');
    this.lostPending = true;
    this.retryTimer = setTimeout(() => { this.lostPending = false; this._open(); }, Math.min(8000, 700 * 2 ** Math.min(this.tries, 4)));
  }
  _beat() {
    clearInterval(this.beat);
    this.beat = setInterval(() => {
      const dc = this.conn; if (!dc || !dc.open) return;
      if (Date.now() - this.lastPong > 40000) { try { dc.close(); } catch {} this._lost(dc); return; }
      try { dc.send({ t: 'ping' }); } catch {}
    }, 15000);
  }
  send(msg) { const dc = this.conn; if (!this.ready || !dc || !dc.open) return false; try { dc.send(msg); } catch { return false; } return true; }
  close() {
    this.stopped = true; this.ready = false; clearInterval(this.beat); clearTimeout(this.retryTimer); clearTimeout(this.connTimer);
    try { this.conn && this.conn.close(); } catch {}
    try { this.peer && this.peer.destroy(); } catch {}
  }
}

// ───────────── IndexedDB persistence for the host (so a reload does not destroy the room) ─────────────
function idb() {
  return new Promise((res, rej) => { const r = indexedDB.open('studytogether-host', 1); r.onupgradeneeded = () => r.result.createObjectStore('rooms'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function idbOp(mode, fn) { try { const db = await idb(); return await new Promise((res, rej) => { const tx = db.transaction('rooms', mode); const rq = fn(tx.objectStore('rooms')); tx.oncomplete = () => res(rq && rq.result); tx.onerror = () => rej(tx.error); }); } catch { return undefined; } }
const idbGet = (id) => idbOp('readonly', (s) => s.get(id));
const idbPut = (id, v) => idbOp('readwrite', (s) => s.put(v, id));
const idbDel = (id) => idbOp('readwrite', (s) => s.delete(id));

/** Only one tab per browser may host a given room. Resolves true if this tab got the lock. */
export function claimHostLock(roomId) {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks.request('st-host-' + roomId, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(false); return undefined; }
      resolve(true);
      return new Promise(() => {}); // hold for the life of the tab
    });
  });
}

/** Start (or restore) the room in this tab and begin accepting WebRTC connections. */
export async function startHost(roomId, ownerToken, init = {}, onState = () => {}) {
  const saved = await idbGet(roomId);
  let host, timer;
  const persist = () => { if (timer) return; timer = setTimeout(() => { timer = null; if (!host.destroyed) idbPut(roomId, host.serialize()); }, 1500); }; // at most one save per 1.5 s, even during continuous drawing
  const flush = () => { if (!host.destroyed) idbPut(roomId, host.serialize()); };
  const opts = { limits: cfg().limits, onChange: persist, onDestroy: () => { clearTimeout(timer); timer = 1; idbDel(roomId); setTimeout(() => listener.stop(), 1200); } };
  host = saved && saved.ownerToken === ownerToken ? RoomHost.restore(saved, opts) : new RoomHost({ ...opts, id: roomId, name: init.name, subject: init.subject, ownerToken });
  host.start();
  const listener = listen(host, onState);
  window.addEventListener('pagehide', flush);
  return { host, net: new LocalNet(host), restored: !!(saved && saved.ownerToken === ownerToken) };
}

function listen(host, onState) {
  let peer = null, dead = false, tries = 0, retry = null;
  const conns = new Set();
  const make = () => {
    if (dead) return;
    peer = new window.Peer(hostPeerId(host.id), peerOpts());
    const mine = peer;
    peer.on('open', () => { tries = 0; onState('listening'); });
    peer.on('connection', (dc) => wrap(dc));
    peer.on('disconnected', () => { if (!dead && mine === peer && !mine.destroyed) { onState('offline'); try { mine.reconnect(); } catch {} } });
    peer.on('error', (e) => {
      if (dead || mine !== peer) return;
      if (e.type === 'unavailable-id') { onState('waiting'); try { mine.destroy(); } catch {} tries++; retry = setTimeout(make, Math.min(5000, 1200 + tries * 600)); }
      else if (['network', 'server-error', 'socket-error', 'socket-closed', 'webrtc'].includes(e.type) && !mine.open) { onState('offline'); try { mine.destroy(); } catch {} retry = setTimeout(make, 4000); }
    });
  };
  function wrap(dc) {
    const conn = { open: !!dc.open, isLocal: false, lastSeen: Date.now(), send: (m) => dc.send(m), close: () => { try { dc.close(); } catch {} } };
    conns.add(conn);
    dc.on('open', () => { conn.open = true; conn.lastSeen = Date.now(); });
    dc.on('data', (d) => { conn.lastSeen = Date.now(); host.receive(conn, d); });
    dc.on('close', () => { conn.open = false; conns.delete(conn); host.disconnect(conn); });
    dc.on('error', () => {});
  }
  // drop connections that stopped talking (a closed laptop lid does not always raise 'close')
  const sweep = setInterval(() => {
    const t = Date.now();
    for (const c of [...conns]) if (t - c.lastSeen > 45000) { c.open = false; c.close(); conns.delete(c); host.disconnect(c); }
  }, 10000);
  make();
  return { stop() { dead = true; clearTimeout(retry); clearInterval(sweep); for (const c of conns) c.close(); try { peer && peer.destroy(); } catch {} } };
}
