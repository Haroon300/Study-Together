// WebSocket client with automatic reconnect + heartbeat.
const FATAL = new Set([4000, 4001, 4002, 4003, 4004, 4005]);

export class Net {
  constructor() {
    this.ws = null; this.ready = false; this.tries = 0; this.stopped = false;
    this.onmessage = () => {}; this.onstatus = () => {}; this.helloFn = () => ({});
    this.lastPong = Date.now();
  }
  connect(helloFn) { this.helloFn = helloFn; this.stopped = false; this._open(); }
  _open() {
    clearTimeout(this.retryTimer);
    this.onstatus(this.tries ? 'reconnecting' : 'connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => { ws.send(JSON.stringify({ t: 'hello', ...this.helloFn() })); this.lastPong = Date.now(); this._beat(); };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'welcome') { this.ready = true; this.tries = 0; this.onstatus('online'); }
      if (m.t === 'pong') { this.lastPong = Date.now(); return; }
      this.onmessage(m);
    };
    ws.onclose = (ev) => {
      if (ws !== this.ws) return;
      this.ready = false; clearInterval(this.beat);
      if (this.stopped || FATAL.has(ev.code)) { this.onstatus('closed', ev.code); return; }
      this.tries++;
      this.onstatus('reconnecting');
      this.retryTimer = setTimeout(() => this._open(), Math.min(8000, 500 * 2 ** Math.min(this.tries, 4)));
    };
    ws.onerror = () => {};
  }
  _beat() {
    clearInterval(this.beat);
    this.beat = setInterval(() => {
      if (!this.ws || this.ws.readyState !== 1) return;
      if (Date.now() - this.lastPong > 40000) { try { this.ws.close(); } catch {} return; }
      this.ws.send(JSON.stringify({ t: 'ping' }));
    }, 15000);
  }
  send(msg) {
    if (!this.ws || this.ws.readyState !== 1 || !this.ready) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }
  close() { this.stopped = true; clearInterval(this.beat); clearTimeout(this.retryTimer); try { this.ws && this.ws.close(); } catch {} }
}
window.addEventListener('online', () => {});
