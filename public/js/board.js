// Collaborative whiteboard engine: custom canvas renderer + object model + interaction.
import { uid, clamp, clone, throttle } from './util.js';

const FONT_TAIL = ', system-ui, "Segoe UI", sans-serif';
export const SHAPE_LIST = ['rect', 'square', 'ellipse', 'circle', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star'];
const lum = (hex) => {
  const h = hex.replace('#', '');
  const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const rotPt = (x, y, a) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });

export function ensureMap(p) {
  if (!p.map) { p.map = new Map(); p.objects.forEach((o) => p.map.set(o.id, o)); }
  return p;
}

export class Board {
  constructor(canvas, app) {
    this.cv = canvas; this.ctx = canvas.getContext('2d'); this.app = app;
    this.view = { x: 0, y: 0, z: 1 };
    this.tool = 'pen';
    this.sel = new Set();
    this.props = { color: '#1f2937', size: 4, fill: 'none', fs: 24, font: 'Inter', bold: false, italic: false, underline: false, align: 'left', shape: 'rect', head: 'end', sticky: '#fff176', lockAspect: true };
    this.hist = []; this.redo = [];
    this.imgs = new Map();
    this.pointers = new Map();
    this.drag = null; this.dirty = true; this.spaceDown = false; this.clip = null; this.editing = null;
    this.hover = null;
    this.cursorEls = new Map();
    this.remoteCursors = new Map();
    this.sendCursor = throttle((x, y) => app.net.send({ t: 'cur', x, y, page: app.state.activePage }), 50);
    this.sendUpd = throttle((ops) => app.net.send({ t: 'op', ops }), 45);
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    this.bind();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    const loop = () => { if (this.dirty) { this.dirty = false; this.render(); } requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  // ───────── geometry ─────────
  get page() { return ensureMap(this.app.page()); }
  invalidate() { this.dirty = true; }
  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    this.cv.width = Math.max(1, Math.round(r.width * this.dpr));
    this.cv.height = Math.max(1, Math.round(r.height * this.dpr));
    this.cv.style.width = r.width + 'px'; this.cv.style.height = r.height + 'px';
    this.w = r.width; this.h = r.height;
    this.dirty = true;
  }
  toWorld(cx, cy) {
    const r = this.cv.getBoundingClientRect();
    return { x: (cx - r.left - this.view.x) / this.view.z, y: (cy - r.top - this.view.y) / this.view.z };
  }
  toScreen(x, y) { return { x: x * this.view.z + this.view.x, y: y * this.view.z + this.view.y }; }
  center(o) { return { x: o.x + o.w / 2, y: o.y + o.h / 2 }; }
  corners(o) {
    if (o.type === 'line') return [{ x: o.p[0], y: o.p[1] }, { x: o.p[2], y: o.p[3] }];
    const c = this.center(o);
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
      const r = rotPt(sx * o.w / 2, sy * o.h / 2, o.rot || 0);
      return { x: c.x + r.x, y: c.y + r.y };
    });
  }
  bounds(o) {
    if (o.type === 'stroke' && o.live) {
      let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
      for (let i = 0; i < o.pts.length; i += 2) { a = Math.min(a, o.pts[i]); c = Math.max(c, o.pts[i]); b = Math.min(b, o.pts[i + 1]); d = Math.max(d, o.pts[i + 1]); }
      return { x: a, y: b, w: c - a, h: d - b };
    }
    const cs = this.corners(o);
    const xs = cs.map((p) => p.x), ys = cs.map((p) => p.y);
    const pad = o.type === 'line' ? (o.size || 3) / 2 : 0;
    const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
    return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
  }
  union(objs) {
    let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
    for (const o of objs) { const r = this.bounds(o); a = Math.min(a, r.x); b = Math.min(b, r.y); c = Math.max(c, r.x + r.w); d = Math.max(d, r.y + r.h); }
    return objs.length ? { x: a, y: b, w: c - a, h: d - b } : null;
  }
  // point in object's local unrotated frame (top-left origin)
  toLocal(o, p) {
    const c = this.center(o);
    const r = rotPt(p.x - c.x, p.y - c.y, -(o.rot || 0));
    return { x: r.x + o.w / 2, y: r.y + o.h / 2 };
  }
  segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay; const l = dx * dx + dy * dy;
    let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0; t = clamp(t, 0, 1);
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }
  hit(o, p, tol = 0) {
    const t = tol || 6 / this.view.z;
    if (o.type === 'line') return this.segDist(p.x, p.y, o.p[0], o.p[1], o.p[2], o.p[3]) <= (o.size || 3) / 2 + t;
    if (o.type === 'stroke') {
      if (o.live) return false;
      const l = this.toLocal(o, p);
      if (l.x < -t - o.size || l.y < -t - o.size || l.x > o.w + t + o.size || l.y > o.h + t + o.size) return false;
      const sx = o.bw ? o.w / o.bw : 1, sy = o.bh ? o.h / o.bh : 1;
      const lim = (o.size || 3) / 2 + t;
      const pts = o.pts;
      if (pts.length < 4) return Math.hypot(l.x - pts[0] * sx, l.y - pts[1] * sy) <= lim;
      for (let i = 0; i < pts.length - 2; i += 2) if (this.segDist(l.x, l.y, pts[i] * sx, pts[i + 1] * sy, pts[i + 2] * sx, pts[i + 3] * sy) <= lim) return true;
      return false;
    }
    const l = this.toLocal(o, p);
    return l.x >= -t && l.y >= -t && l.x <= o.w + t && l.y <= o.h + t;
  }
  topAt(p, filter) {
    const objs = this.page.objects;
    for (let i = objs.length - 1; i >= 0; i--) { const o = objs[i]; if ((!filter || filter(o)) && this.hit(o, p)) return o; }
    return null;
  }
  selObjs() { return [...this.sel].map((id) => this.page.map.get(id)).filter(Boolean); }

  // ───────── ops / history ─────────
  pageById(id) { const p = this.app.state.pages.find((x) => x.id === id); return p && ensureMap(p); }
  applyOps(ops) {
    for (const op of ops) {
      switch (op.k) {
        case 'add': {
          const p = this.pageById(op.page);
          if (!p || p.map.has(op.obj.id)) break;
          const i = op.idx == null ? p.objects.length : Math.min(op.idx, p.objects.length);
          p.objects.splice(i, 0, op.obj); p.map.set(op.obj.id, op.obj);
          break;
        }
        case 'upd': { const p = this.pageById(op.page); const o = p && p.map.get(op.id); if (o) Object.assign(o, op.patch); break; }
        case 'app': { const p = this.pageById(op.page); const o = p && p.map.get(op.id); if (o) (o.pts = o.pts || []).push(...op.pts); break; }
        case 'del': {
          const p = this.pageById(op.page); if (!p) break;
          const s = new Set(op.ids);
          p.objects = p.objects.filter((o) => !s.has(o.id)); op.ids.forEach((id) => { p.map.delete(id); this.sel.delete(id); });
          break;
        }
        case 'z': {
          const p = this.pageById(op.page); const o = p && p.map.get(op.id); if (!o) break;
          const a = p.objects; const i = a.indexOf(o); a.splice(i, 1);
          a.splice(op.dir === 'front' ? a.length : op.dir === 'back' ? 0 : op.dir === 'fwd' ? Math.min(a.length, i + 1) : Math.max(0, i - 1), 0, o);
          break;
        }
        case 'bg': { const p = this.pageById(op.page); if (p) { p.bg = op.bg; p.color = op.color; } break; }
        case 'padd': {
          if (this.pageById(op.page.id)) break;
          const pg = ensureMap(op.page); this.app.state.pages.splice(Math.min(op.at ?? 1e9, this.app.state.pages.length), 0, pg);
          break;
        }
        case 'pdel': {
          const pages = this.app.state.pages; const i = pages.findIndex((p) => p.id === op.page);
          if (i >= 0 && pages.length > 1) pages.splice(i, 1);
          if (op.active) this.app.setActivePage(op.active, true);
          break;
        }
        case 'pren': { const p = this.pageById(op.page); if (p) p.name = op.name; break; }
        case 'pset': this.app.setActivePage(op.page, true); break;
      }
    }
    this.dirty = true;
    this.app.onBoardChange && this.app.onBoardChange(ops);
  }
  /** Apply locally, send, optionally record for undo. */
  exec(fwd, inv) {
    if (!this.app.canEdit()) return false;
    this.applyOps(fwd);
    this.app.net.send({ t: 'op', ops: fwd });
    if (inv) this.push(fwd, inv);
    return true;
  }
  push(fwd, inv) {
    this.hist.push({ fwd: clone(fwd), inv: clone(inv) });
    if (this.hist.length > 200) this.hist.shift();
    this.redo = [];
    this.app.onHistory && this.app.onHistory();
  }
  undo() {
    if (!this.app.canEdit()) return;
    const e = this.hist.pop(); if (!e) return;
    const ops = clone(e.inv); this.applyOps(ops); this.app.net.send({ t: 'op', ops });
    this.redo.push(e); this.app.onHistory && this.app.onHistory();
  }
  redoOp() {
    if (!this.app.canEdit()) return;
    const e = this.redo.pop(); if (!e) return;
    const ops = clone(e.fwd); this.applyOps(ops); this.app.net.send({ t: 'op', ops });
    this.hist.push(e); this.app.onHistory && this.app.onHistory();
  }
  pid() { return this.app.state.activePage; }
  updOp(o, patch) { return { k: 'upd', page: this.pid(), id: o.id, patch }; }
  inv(o, keys) { const old = {}; keys.forEach((k) => { old[k] = clone(o[k]); }); return old; }

  // ───────── rendering ─────────
  render() {
    const ctx = this.ctx, d = this.dpr, v = this.view;
    if (!this.app.page()) { ctx.setTransform(d, 0, 0, d, 0, 0); ctx.clearRect(0, 0, this.w, this.h); return; }
    const pg = this.page;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    this.drawBg(ctx, pg);
    ctx.setTransform(d * v.z, 0, 0, d * v.z, d * v.x, d * v.y);
    for (const o of pg.objects) { if (!o._hide) this.drawObj(ctx, o); }
    if (this.drag && this.drag.preview) this.drawObj(ctx, this.drag.preview);
    this.drawSelection(ctx);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    if (this.drag && this.drag.marquee) {
      const m = this.drag.marquee; const a = this.toScreen(Math.min(m.x0, m.x1), Math.min(m.y0, m.y1)); const b = this.toScreen(Math.max(m.x0, m.x1), Math.max(m.y0, m.y1));
      ctx.fillStyle = 'rgba(99,102,241,.12)'; ctx.strokeStyle = '#6366f1'; ctx.lineWidth = 1;
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.strokeRect(a.x + .5, a.y + .5, b.x - a.x, b.y - a.y);
    }
    if (this.tool === 'eraser' && this.hover && !('ontouchstart' in window)) {
      const s = this.toScreen(this.hover.x, this.hover.y);
      ctx.strokeStyle = 'rgba(120,120,120,.9)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(s.x, s.y, this.eraserR() * v.z, 0, 7); ctx.stroke();
    }
    this.layoutCursors();
    if (this.editing) this.layoutEditor();
    this.app.onViewChange && this.app.onViewChange(v.z);
  }
  drawBg(ctx, pg) {
    ctx.fillStyle = pg.color; ctx.fillRect(0, 0, this.w, this.h);
    const dark = lum(pg.color) < 0.4;
    const col = dark ? 'rgba(255,255,255,0.10)' : 'rgba(30,41,59,0.10)';
    const v = this.view;
    ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.beginPath();
    if (pg.bg === 'grid') {
      let step = 40 * v.z; while (step < 14) step *= 2;
      const ox = ((v.x % step) + step) % step, oy = ((v.y % step) + step) % step;
      for (let x = ox; x < this.w; x += step) { ctx.moveTo(Math.round(x) + .5, 0); ctx.lineTo(Math.round(x) + .5, this.h); }
      for (let y = oy; y < this.h; y += step) { ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(this.w, Math.round(y) + .5); }
    } else if (pg.bg === 'ruled') {
      let step = 36 * v.z; while (step < 14) step *= 2;
      const oy = ((v.y % step) + step) % step;
      for (let y = oy; y < this.h; y += step) { ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(this.w, Math.round(y) + .5); }
    }
    ctx.stroke();
  }
  fontOf(o) { return `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${o.fs || 24}px ${o.font ? '"' + o.font + '"' : 'Inter'}${FONT_TAIL}`; }
  layoutText(ctx, o, maxW) {
    const key = [o.text, maxW, o.font, o.fs, o.bold, o.italic].join('|');
    if (o._k === key) return o._lines;
    ctx.save(); ctx.font = this.fontOf(o);
    const lines = [];
    for (const para of String(o.text || '').split('\n')) {
      if (!para) { lines.push(''); continue; }
      let cur = '';
      for (const word of para.split(/(\s+)/)) {
        const t = cur + word;
        if (ctx.measureText(t).width > maxW && cur) { lines.push(cur.trimEnd()); cur = word.trimStart(); } else cur = t;
        while (ctx.measureText(cur).width > maxW && cur.length > 1) { // hard-break very long words
          let i = cur.length; while (i > 1 && ctx.measureText(cur.slice(0, i)).width > maxW) i--;
          lines.push(cur.slice(0, i)); cur = cur.slice(i);
        }
      }
      lines.push(cur);
    }
    ctx.restore();
    o._k = key; o._lines = lines;
    return lines;
  }
  textHeight(o, pad) { const ctx = this.ctx; return this.layoutText(ctx, o, Math.max(10, o.w - pad * 2)).length * (o.fs || 24) * 1.3 + pad * 2; }
  drawText(ctx, o, pad) {
    const lines = this.layoutText(ctx, o, Math.max(10, o.w - pad * 2));
    const lh = (o.fs || 24) * 1.3;
    ctx.font = this.fontOf(o); ctx.fillStyle = o.type === 'sticky' ? '#1f2937' : o.color || '#000'; ctx.textBaseline = 'top';
    const al = o.align || 'left'; ctx.textAlign = al;
    const tx = al === 'left' ? pad : al === 'center' ? o.w / 2 : o.w - pad;
    lines.forEach((ln, i) => {
      const y = pad + i * lh + (lh - (o.fs || 24)) / 2;
      ctx.fillText(ln, tx, y);
      if (o.underline && ln) {
        const w = ctx.measureText(ln).width; const x0 = al === 'left' ? tx : al === 'center' ? tx - w / 2 : tx - w;
        ctx.fillRect(x0, y + (o.fs || 24) * 1.08, w, Math.max(1, (o.fs || 24) / 16));
      }
    });
  }
  strokePath(ctx, o, pts, scale) {
    ctx.globalAlpha = o.tool === 'highlighter' ? 0.38 : o.tool === 'pencil' ? 0.85 : (o.op ?? 1);
    ctx.strokeStyle = ctx.fillStyle = o.color;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const base = o.tool === 'highlighter' ? o.size * 3.2 : o.tool === 'pencil' ? Math.max(1, o.size * 0.55) : o.size;
    ctx.lineWidth = base / scale;
    if (pts.length < 4) { ctx.beginPath(); ctx.arc(pts[0], pts[1], base / 2 / scale, 0, 7); ctx.fill(); return; }
    ctx.beginPath(); ctx.moveTo(pts[0], pts[1]);
    if (o.tool === 'pencil') { for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]); } else {
      for (let i = 2; i < pts.length - 2; i += 2) ctx.quadraticCurveTo(pts[i], pts[i + 1], (pts[i] + pts[i + 2]) / 2, (pts[i + 1] + pts[i + 3]) / 2);
      ctx.lineTo(pts[pts.length - 2], pts[pts.length - 1]);
    }
    ctx.stroke();
  }
  shapePath(ctx, s, w, h) {
    ctx.beginPath();
    const poly = (n, rot = -Math.PI / 2) => { for (let i = 0; i < n; i++) { const a = rot + (i * 2 * Math.PI) / n; const x = w / 2 + (w / 2) * Math.cos(a), y = h / 2 + (h / 2) * Math.sin(a); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } ctx.closePath(); };
    switch (s) {
      case 'ellipse': case 'circle': ctx.ellipse(w / 2, h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2); break;
      case 'triangle': ctx.moveTo(w / 2, 0); ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath(); break;
      case 'diamond': ctx.moveTo(w / 2, 0); ctx.lineTo(w, h / 2); ctx.lineTo(w / 2, h); ctx.lineTo(0, h / 2); ctx.closePath(); break;
      case 'pentagon': poly(5); break;
      case 'hexagon': poly(6, 0); break;
      case 'star': for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const r = i % 2 ? 0.42 : 1; const x = w / 2 + (w / 2) * r * Math.cos(a), y = h / 2 + (h / 2) * r * Math.sin(a); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } ctx.closePath(); break;
      default: ctx.rect(0, 0, w, h);
    }
  }
  arrowHead(ctx, x, y, ang, size, color) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang); ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-size, -size * 0.5); ctx.lineTo(-size, size * 0.5); ctx.closePath(); ctx.fill(); ctx.restore();
  }
  getImg(src) {
    let r = this.imgs.get(src);
    if (!r) {
      const im = new Image(); r = { im, ok: false, err: false };
      im.onload = () => { r.ok = true; this.dirty = true; r.resolve && r.resolve(); };
      im.onerror = () => { r.err = true; this.dirty = true; r.resolve && r.resolve(); };
      this.imgs.set(src, r);
      Promise.resolve(this.app.fileUrl ? this.app.fileUrl(src) : src).then((u) => { im.src = u; }, () => im.onerror());
    }
    return r;
  }
  drawObj(ctx, o) {
    ctx.save();
    if (o.type === 'line') {
      const [x1, y1, x2, y2] = o.p; const sz = o.size || 3;
      ctx.strokeStyle = o.color; ctx.lineWidth = sz; ctx.lineCap = 'round';
      const ang = Math.atan2(y2 - y1, x2 - x1); const hs = Math.max(12, sz * 4);
      const hasEnd = o.head === 'end' || o.head === 'both', hasStart = o.head === 'both';
      ctx.beginPath(); ctx.moveTo(hasStart ? x1 + Math.cos(ang) * hs * 0.8 : x1, hasStart ? y1 + Math.sin(ang) * hs * 0.8 : y1);
      ctx.lineTo(hasEnd ? x2 - Math.cos(ang) * hs * 0.8 : x2, hasEnd ? y2 - Math.sin(ang) * hs * 0.8 : y2); ctx.stroke();
      if (hasEnd) this.arrowHead(ctx, x2, y2, ang, hs, o.color);
      if (hasStart) this.arrowHead(ctx, x1, y1, ang + Math.PI, hs, o.color);
      ctx.restore(); return;
    }
    if (o.type === 'stroke' && o.live) { this.strokePath(ctx, o, o.pts, 1); ctx.restore(); return; }
    ctx.translate(o.x + o.w / 2, o.y + o.h / 2); if (o.rot) ctx.rotate(o.rot); ctx.translate(-o.w / 2, -o.h / 2);
    switch (o.type) {
      case 'stroke': {
        const sx = o.bw ? o.w / o.bw : 1, sy = o.bh ? o.h / o.bh : 1;
        ctx.scale(sx || 1, sy || 1); this.strokePath(ctx, o, o.pts || [0, 0], ((sx || 1) + (sy || 1)) / 2);
        break;
      }
      case 'shape': {
        this.shapePath(ctx, o.shape, o.w, o.h);
        if (o.fill && o.fill !== 'none' && o.fill !== 'transparent') { ctx.fillStyle = o.fill; ctx.fill(); }
        ctx.strokeStyle = o.color; ctx.lineWidth = o.size || 3; ctx.lineJoin = 'round'; ctx.stroke();
        break;
      }
      case 'text': if (!o._editing) this.drawText(ctx, o, 4); break;
      case 'sticky':
        ctx.shadowColor = 'rgba(0,0,0,.22)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 4;
        ctx.fillStyle = o.fill || '#fff176'; ctx.beginPath(); ctx.roundRect(0, 0, o.w, o.h, 6); ctx.fill();
        ctx.shadowColor = 'transparent';
        if (!o._editing) this.drawText(ctx, o, 12);
        break;
      case 'image': {
        const r = this.getImg(o.src);
        if (r.ok) ctx.drawImage(r.im, 0, 0, o.w, o.h);
        else { ctx.fillStyle = 'rgba(128,128,128,.18)'; ctx.fillRect(0, 0, o.w, o.h); ctx.fillStyle = '#888'; ctx.font = '14px sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; ctx.fillText(r.err ? 'Image unavailable' : 'Loading…', o.w / 2, o.h / 2); }
        break;
      }
    }
    ctx.restore();
  }
  handles(o) {
    const cs = this.corners(o);
    const c = this.center(o);
    const top = { x: (cs[0].x + cs[1].x) / 2, y: (cs[0].y + cs[1].y) / 2 };
    const dx = top.x - c.x, dy = top.y - c.y; const l = Math.hypot(dx, dy) || 1;
    const off = 28 / this.view.z;
    return { corners: cs, rot: { x: top.x + (dx / l) * off, y: top.y + (dy / l) * off }, top };
  }
  drawSelection(ctx) {
    const sel = this.selObjs().filter((o) => !o._editing);
    if (!sel.length) return;
    const z = this.view.z; const accent = '#6366f1';
    ctx.lineWidth = 1.5 / z; ctx.strokeStyle = accent; ctx.fillStyle = '#fff';
    const hs = 5 / z;
    if (sel.length === 1) {
      const o = sel[0];
      if (o.type === 'line') {
        ctx.beginPath(); ctx.moveTo(o.p[0], o.p[1]); ctx.lineTo(o.p[2], o.p[3]); ctx.setLineDash([4 / z, 4 / z]); ctx.stroke(); ctx.setLineDash([]);
        for (const [x, y] of [[o.p[0], o.p[1]], [o.p[2], o.p[3]]]) { ctx.beginPath(); ctx.arc(x, y, hs * 1.2, 0, 7); ctx.fill(); ctx.stroke(); }
        return;
      }
      const h = this.handles(o);
      ctx.beginPath(); h.corners.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(h.top.x, h.top.y); ctx.lineTo(h.rot.x, h.rot.y); ctx.stroke();
      ctx.beginPath(); ctx.arc(h.rot.x, h.rot.y, hs * 1.2, 0, 7); ctx.fill(); ctx.stroke();
      for (const p of h.corners) { ctx.beginPath(); ctx.rect(p.x - hs, p.y - hs, hs * 2, hs * 2); ctx.fill(); ctx.stroke(); }
    } else {
      for (const o of sel) { const b = this.bounds(o); ctx.setLineDash([3 / z, 3 / z]); ctx.strokeRect(b.x, b.y, b.w, b.h); ctx.setLineDash([]); }
      const u = this.union(sel); ctx.strokeRect(u.x, u.y, u.w, u.h);
    }
  }
  layoutCursors() {
    const layer = this.app.els.cursors; const now = Date.now(); const pid = this.pid();
    for (const [id, c] of this.remoteCursors) {
      let e = this.cursorEls.get(id);
      const p = this.app.state.participants.get(id);
      if (!p || !p.online || c.page !== pid || now - c.t > 6000) { if (e) e.style.display = 'none'; continue; }
      if (!e) {
        e = document.createElement('div'); e.className = 'rcursor';
        e.innerHTML = '<svg width="16" height="20" viewBox="0 0 16 20"><path d="M1 1l13 7-6 2-3 8z" fill="currentColor" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg><span></span>';
        layer.append(e); this.cursorEls.set(id, e);
      }
      e.style.display = ''; e.style.color = p.color; e.lastChild.textContent = p.name; e.lastChild.style.background = p.color;
      const s = this.toScreen(c.x, c.y); e.style.transform = `translate(${s.x}px,${s.y}px)`;
    }
    for (const [id, e] of this.cursorEls) if (!this.app.state.participants.has(id)) { e.remove(); this.cursorEls.delete(id); this.remoteCursors.delete(id); }
  }
  setRemoteCursor(id, x, y, page) { this.remoteCursors.set(id, { x, y, page, t: Date.now() }); this.dirty = true; setTimeout(() => (this.dirty = true), 6100); }

  // ───────── viewport ─────────
  zoomAt(factor, sx, sy) {
    const v = this.view; const nz = clamp(v.z * factor, 0.1, 8); const f = nz / v.z;
    v.x = sx - (sx - v.x) * f; v.y = sy - (sy - v.y) * f; v.z = nz; this.dirty = true;
  }
  zoomBy(f) { this.zoomAt(f, this.w / 2, this.h / 2); }
  resetZoom() { const c = this.toWorld(this.cv.getBoundingClientRect().left + this.w / 2, this.cv.getBoundingClientRect().top + this.h / 2); this.view.z = 1; this.view.x = this.w / 2 - c.x; this.view.y = this.h / 2 - c.y; this.dirty = true; }
  fit() {
    const objs = this.page.objects.filter((o) => !o.live);
    if (!objs.length) { this.view = { x: this.w / 2, y: this.h / 2, z: 1 }; this.view.x = 40; this.view.y = 40; this.dirty = true; return; }
    const u = this.union(objs); const pad = 60;
    const z = clamp(Math.min((this.w - pad * 2) / Math.max(u.w, 1), (this.h - pad * 2) / Math.max(u.h, 1)), 0.1, 2);
    this.view = { z, x: (this.w - u.w * z) / 2 - u.x * z, y: (this.h - u.h * z) / 2 - u.y * z }; this.dirty = true;
  }
  viewCenter() { const r = this.cv.getBoundingClientRect(); return this.toWorld(r.left + this.w / 2, r.top + this.h / 2); }

  // ───────── tools / props ─────────
  setTool(t) {
    this.endEdit(); this.tool = t;
    if (t !== 'select') { this.sel.clear(); this.app.onSelection && this.app.onSelection(); }
    this.cv.dataset.tool = t; this.dirty = true; this.app.onTool && this.app.onTool(t);
  }
  eraserR() { return Math.max(8, this.props.size * 2.2); }
  setSel(ids) { this.sel = new Set(ids); this.dirty = true; this.app.onSelection && this.app.onSelection(); }
  setProp(key, val) {
    this.props[key] = val;
    const targets = this.selObjs();
    if (this.editing && !targets.includes(this.editing.o)) targets.push(this.editing.o);
    const fwd = [], inv = [];
    for (const o of targets) {
      const patch = {};
      const t = o.type;
      if (key === 'color' && ['stroke', 'line', 'shape', 'text'].includes(t)) patch.color = val;
      if (key === 'fill' && t === 'shape') patch.fill = val;
      if (key === 'sticky' && t === 'sticky') patch.fill = val;
      if (key === 'size' && ['stroke', 'line', 'shape'].includes(t)) patch.size = val;
      if (['fs', 'font', 'bold', 'italic', 'underline', 'align'].includes(key) && (t === 'text' || t === 'sticky')) patch[key] = val;
      if (key === 'head' && t === 'line') patch.head = val;
      if (key === 'shape' && t === 'shape') { patch.shape = val; if (val === 'square' || val === 'circle') { const s = Math.max(o.w, o.h); patch.w = s; patch.h = s; } }
      if (!Object.keys(patch).length) continue;
      const regrow = t === 'text' && ['fs', 'font', 'bold', 'italic'].some((k) => k in patch);
      const invPatch = this.inv(o, [...Object.keys(patch), ...(regrow ? ['h'] : [])]);
      if (regrow) { const keep = { ...o }; Object.assign(o, patch); o._k = null; patch.h = Math.max((o.fs || 24) * 1.3 + 8, this.textHeight(o, 4)); Object.assign(o, keep); o._k = null; }
      fwd.push(this.updOp(o, patch)); inv.push(this.updOp(o, invPatch));
    }
    if (fwd.length) {
      if (this.editing) { for (const op of fwd) Object.assign(this.page.map.get(op.id), op.patch); this.dirty = true; if (!this.editing.isNew) this.app.net.send({ t: 'op', ops: fwd }); }
      else this.exec(fwd, inv);
    }
    this.dirty = true;
    this.app.onSelection && this.app.onSelection();
  }

  // ───────── object creation helpers ─────────
  base(type, extra) { return { id: uid(10), type, x: 0, y: 0, w: 0, h: 0, rot: 0, ...extra }; }
  addObjects(objs, select = true) {
    const fwd = objs.map((o) => ({ k: 'add', page: this.pid(), obj: o }));
    const inv = [{ k: 'del', page: this.pid(), ids: objs.map((o) => o.id) }];
    if (this.exec(fwd, inv) && select) { this.setTool('select'); this.setSel(objs.map((o) => o.id)); }
  }
  async placeImage(file, at) {
    if (!this.app.canEdit()) return this.app.toast('The board is locked.', 'warn');
    try {
      const up = await this.app.upload(file, 'board');
      if (!up.image) return this.app.toast('That file is not an image.', 'warn');
      const r = this.getImg(up.url);
      if (!r.ok && !r.err) await new Promise((res) => { r.resolve = res; });
      if (r.err) throw new Error('Image could not be loaded');
      const nw = r.im.naturalWidth || 400, nh = r.im.naturalHeight || 300;
      const k = Math.min(1, 600 / Math.max(nw, nh));
      const c = at || this.viewCenter();
      const o = this.base('image', { src: up.url, w: Math.round(nw * k), h: Math.round(nh * k) });
      o.x = Math.round(c.x - o.w / 2); o.y = Math.round(c.y - o.h / 2);
      this.addObjects([o]);
    } catch (e) { this.app.toast(e.message || 'Upload failed', 'error'); }
  }
  addTextAt(p, text = '') {
    const o = this.base('text', { x: p.x, y: p.y, w: 260, h: this.props.fs * 1.3 + 8, text, color: this.props.color, fs: this.props.fs, font: this.props.font, bold: this.props.bold, italic: this.props.italic, underline: this.props.underline, align: this.props.align });
    if (text) { this.addObjects([o]); return o; }
    const pg = this.page; pg.objects.push(o); pg.map.set(o.id, o);
    this.startEdit(o, true); return o;
  }
  addSticky(p) {
    const o = this.base('sticky', { x: p.x - 90, y: p.y - 90, w: 180, h: 180, text: '', fill: this.props.sticky, fs: 20, font: this.props.font, bold: false, italic: false, underline: false, align: 'left' });
    const pg = this.page; pg.objects.push(o); pg.map.set(o.id, o);
    this.startEdit(o, true);
  }

  // ───────── text editing ─────────
  startEdit(o, isNew) {
    if (!this.app.canEdit()) return;
    this.endEdit();
    const ta = this.app.els.editor;
    this.editing = { o, isNew, start: o.text || '' };
    o._editing = true; this.sel = new Set([o.id]);
    ta.hidden = false; ta.value = o.text || '';
    this.layoutEditor(); const focus = () => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }; focus(); setTimeout(focus, 0); setTimeout(() => { if (this.editing && document.activeElement !== ta) focus(); }, 60);
    const send = throttle(() => { if (!isNew) this.app.net.send({ t: 'op', ops: [this.updOp(o, { text: o.text, h: o.h })] }); }, 150);
    ta.oninput = () => {
      o.text = ta.value.slice(0, 5000);
      if (o.type === 'text') o.h = Math.max(o.fs * 1.3 + 8, this.textHeight(o, 4));
      send(); this.dirty = true;
    };
    const t0 = Date.now();
    ta.onblur = () => { if (Date.now() - t0 < 250) { setTimeout(focus, 0); return; } this.endEdit(); };
    ta.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); ta.blur(); } };
    this.dirty = true; this.app.onSelection && this.app.onSelection();
  }
  layoutEditor() {
    const { o } = this.editing; const ta = this.app.els.editor; const z = this.view.z;
    const s = this.toScreen(o.x, o.y); const pad = (o.type === 'sticky' ? 12 : 4) * z;
    Object.assign(ta.style, {
      left: s.x + 'px', top: s.y + 'px', width: o.w * z + 'px', height: Math.max(o.h, o.fs * 1.3 + 8) * z + 'px', padding: pad + 'px',
      font: this.fontOf({ ...o, fs: o.fs * z }), lineHeight: '1.3', color: o.type === 'sticky' ? '#1f2937' : o.color,
      textAlign: o.align || 'left', textDecoration: o.underline ? 'underline' : 'none', transform: `rotate(${o.rot || 0}rad)`, transformOrigin: 'center center',
      background: o.type === 'sticky' ? o.fill : 'transparent',
    });
  }
  endEdit() {
    if (!this.editing) return;
    const { o, isNew, start } = this.editing; const ta = this.app.els.editor;
    this.editing = null; ta.hidden = true; ta.onblur = null; ta.oninput = null; o._editing = false; o._k = null;
    const txt = (o.text || '');
    if (isNew) {
      const pg = this.page; pg.objects = pg.objects.filter((x) => x.id !== o.id); pg.map.delete(o.id);
      if (txt.trim()) { if (o.type === 'text') o.h = Math.max(o.fs * 1.3 + 8, this.textHeight(o, 4)); this.addObjects([o], true); }
      else this.setSel([]);
    } else if (txt !== start) {
      if (!txt.trim() && o.type === 'text') this.deleteIds([o.id]);
      else {
        const patch = { text: txt }; if (o.type === 'text') patch.h = o.h;
        const fwd = [this.updOp(o, patch)]; const inv = [this.updOp(o, { text: start })];
        this.app.net.send({ t: 'op', ops: fwd }); this.push(fwd, inv);
      }
    }
    this.dirty = true; this.app.onSelection && this.app.onSelection();
  }

  // ───────── editing commands ─────────
  deleteIds(ids) {
    const objs = ids.map((id) => this.page.map.get(id)).filter(Boolean); if (!objs.length) return;
    const pg = this.page;
    const fwd = [{ k: 'del', page: this.pid(), ids: objs.map((o) => o.id) }];
    const inv = objs.map((o) => ({ k: 'add', page: this.pid(), obj: clone(this.strip(o)), idx: pg.objects.indexOf(o) }));
    inv.sort((a, b) => a.idx - b.idx);
    this.exec(fwd, inv); this.app.onSelection && this.app.onSelection();
  }
  strip(o) { const c = {}; for (const k of Object.keys(o)) if (!k.startsWith('_') && k !== 'by') c[k] = o[k]; return c; }
  deleteSelection() { if (this.sel.size) this.deleteIds([...this.sel]); }
  selectAll() { this.setTool('select'); this.setSel(this.page.objects.filter((o) => !o.live).map((o) => o.id)); }
  copy() { const objs = this.selObjs(); if (!objs.length) return false; this.clip = clone(objs.map((o) => this.strip(o))); return true; }
  pasteClip(at) {
    if (!this.clip || !this.clip.length) return;
    const objs = clone(this.clip).map((o) => { o.id = uid(10); return o; });
    const u = this.union(objs); const c = at || this.viewCenter();
    const dx = at ? c.x - u.x : 24 * (this.pasteN = ((this.pasteN || 0) % 5) + 1), dy = at ? c.y - u.y : 24 * this.pasteN;
    objs.forEach((o) => this.shift(o, dx, dy));
    this.addObjects(objs, true);
  }
  shift(o, dx, dy) { if (o.type === 'line') o.p = [o.p[0] + dx, o.p[1] + dy, o.p[2] + dx, o.p[3] + dy]; else { o.x += dx; o.y += dy; } }
  duplicate() { if (this.copy()) { this.pasteN = 0; this.pasteClip(); } }
  reorder(dir) {
    const o = this.selObjs()[0]; if (!o) return;
    const pg = this.page; const idx = pg.objects.indexOf(o);
    const fwd = [{ k: 'z', page: this.pid(), id: o.id, dir }];
    const inv = [{ k: 'z', page: this.pid(), id: o.id, dir: 'back' }];
    // exact inverse: restore index via delete+add (keeps order deterministic)
    const snap = clone(this.strip(o));
    this.exec(fwd, [{ k: 'del', page: this.pid(), ids: [o.id] }, { k: 'add', page: this.pid(), obj: snap, idx }]);
    void inv;
  }
  setBg(bg, color) {
    const pg = this.page; const fwd = [{ k: 'bg', page: pg.id, bg: bg || pg.bg, color: color || pg.color }];
    const inv = [{ k: 'bg', page: pg.id, bg: pg.bg, color: pg.color }];
    this.exec(fwd, inv);
  }

  // ───────── pointer interaction ─────────
  bind() {
    const cv = this.cv;
    cv.addEventListener('pointerdown', (e) => this.onDown(e));
    cv.addEventListener('pointermove', (e) => this.onMove(e));
    cv.addEventListener('pointerup', (e) => this.onUp(e));
    cv.addEventListener('pointercancel', (e) => this.onUp(e));
    cv.addEventListener('pointerleave', () => { this.hover = null; this.dirty = true; });
    cv.addEventListener('dblclick', (e) => this.onDbl(e));
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) this.zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      else { this.view.x -= e.deltaX; this.view.y -= e.deltaY; this.dirty = true; }
    }, { passive: false });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('dragover', (e) => { e.preventDefault(); });
    cv.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = [...(e.dataTransfer.files || [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return this.app.toast('Drop an image file to add it to the board.', 'warn');
      files.slice(0, 5).forEach((f, i) => this.placeImage(f, { ...this.toWorld(e.clientX, e.clientY), x: this.toWorld(e.clientX, e.clientY).x + i * 30, y: this.toWorld(e.clientX, e.clientY).y + i * 30 }));
    });
    window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !this.inField(e)) { if (!this.spaceDown) { this.spaceDown = true; this.cv.classList.add('panning'); } if (e.target === document.body || e.target === this.cv) e.preventDefault(); } });
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') { this.spaceDown = false; this.cv.classList.remove('panning'); } });
  }
  inField(e) { const t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); }
  hitHandle(o, p) {
    const z = this.view.z; const r = 11 / z;
    if (o.type === 'line') {
      if (Math.hypot(p.x - o.p[0], p.y - o.p[1]) <= r) return { kind: 'end', i: 0 };
      if (Math.hypot(p.x - o.p[2], p.y - o.p[3]) <= r) return { kind: 'end', i: 1 };
      return null;
    }
    const h = this.handles(o);
    if (Math.hypot(p.x - h.rot.x, p.y - h.rot.y) <= r) return { kind: 'rot' };
    for (let i = 0; i < 4; i++) if (Math.hypot(p.x - h.corners[i].x, p.y - h.corners[i].y) <= r) return { kind: 'size', i };
    return null;
  }
  onDbl(e) {
    if (!this.app.canEdit()) return;
    const p = this.toWorld(e.clientX, e.clientY);
    const o = this.topAt(p, (x) => x.type === 'text' || x.type === 'sticky');
    if (o) { this.startEdit(o, false); return; }
    if (this.tool === 'select' && !this.topAt(p)) this.addTextAt(p);
  }
  onDown(e) {
    if (this.editing) this.endEdit();
    this.cv.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) { this.abortDrag(); const [a, b] = [...this.pointers.values()]; this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: this.view.z, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; return; }
    if (this.pointers.size > 2) return;
    const p = this.toWorld(e.clientX, e.clientY);
    const canEdit = this.app.canEdit();
    const wantsPan = this.tool === 'pan' || this.spaceDown || e.button === 1 || e.button === 2 || !canEdit;
    if (wantsPan && !(e.button === 0 && this.tool === 'select' && canEdit && !this.spaceDown)) { this.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y }; this.cv.classList.add('panning'); return; }
    const pr = this.props, tool = this.tool;
    if (tool === 'select') {
      const sel = this.selObjs();
      if (sel.length === 1) {
        const hd = this.hitHandle(sel[0], p);
        if (hd) { this.startHandle(sel[0], hd, p); return; }
      }
      const o = this.topAt(p);
      if (o) {
        if (e.shiftKey) { this.sel.has(o.id) ? this.sel.delete(o.id) : this.sel.add(o.id); this.app.onSelection && this.app.onSelection(); }
        else if (!this.sel.has(o.id)) this.setSel([o.id]);
        const objs = this.selObjs();
        this.drag = { kind: 'move', start: p, orig: objs.map((x) => ({ id: x.id, x: x.x, y: x.y, p: x.p && [...x.p] })), moved: false };
      } else {
        if (!e.shiftKey) this.setSel([]);
        this.drag = { kind: 'marquee', marquee: { x0: p.x, y0: p.y, x1: p.x, y1: p.y }, base: e.shiftKey ? new Set(this.sel) : new Set() };
      }
      this.dirty = true; return;
    }
    if (tool === 'pen' || tool === 'pencil' || tool === 'highlighter') {
      const o = this.base('stroke', { tool, color: pr.color, size: pr.size, pts: [p.x, p.y], live: true });
      const pg = this.page; pg.objects.push(o); pg.map.set(o.id, o);
      this.app.net.send({ t: 'op', ops: [{ k: 'add', page: this.pid(), obj: clone(this.strip(o)) }] });
      this.drag = { kind: 'draw', o, sent: 2, timer: null };
      this.dirty = true; return;
    }
    if (tool === 'eraser') { this.drag = { kind: 'erase', removed: new Map() }; this.eraseAt(p); return; }
    if (tool === 'text') {
      const ex = this.topAt(p, (x) => x.type === 'text' || x.type === 'sticky');
      if (ex) this.startEdit(ex, false); else this.addTextAt(p);
      return;
    }
    if (tool === 'sticky') { this.addSticky(p); return; }
    if (tool === 'image') { this.app.pickImage(); return; }
    if (tool === 'shape') {
      this.drag = { kind: 'shape', start: p, preview: this.base('shape', { shape: pr.shape, color: pr.color, size: pr.size, fill: pr.fill, x: p.x, y: p.y }) };
      return;
    }
    if (tool === 'line' || tool === 'arrow') {
      this.drag = { kind: 'line', start: p, preview: this.base('line', { p: [p.x, p.y, p.x, p.y], color: pr.color, size: pr.size, head: tool === 'arrow' ? pr.head === 'none' ? 'end' : pr.head : 'none' }) };
      return;
    }
  }
  startHandle(o, hd, p) {
    const orig = this.strip(clone(o));
    if (hd.kind === 'end') this.drag = { kind: 'lineEnd', o, i: hd.i, orig };
    else if (hd.kind === 'rot') this.drag = { kind: 'rotate', o, orig, c: this.center(o) };
    else {
      const sx = hd.i === 0 || hd.i === 3 ? -1 : 1, sy = hd.i === 0 || hd.i === 1 ? -1 : 1;
      const c = this.center(o); const opp = rotPt(-sx * o.w / 2, -sy * o.h / 2, o.rot || 0);
      this.drag = { kind: 'resize', o, orig, sx, sy, anchor: { x: c.x + opp.x, y: c.y + opp.y } };
    }
  }
  abortDrag() {
    const d = this.drag; if (!d) return;
    if (d.kind === 'draw') this.finishStroke(d);
    this.drag = null; this.cv.classList.remove('panning'); this.dirty = true;
  }
  onMove(e) {
    const prev = this.pointers.get(e.pointerId);
    if (prev) { prev.x = e.clientX; prev.y = e.clientY; }
    const p = this.toWorld(e.clientX, e.clientY);
    this.sendCursor(p.x, p.y);
    if (this.pointers.size === 2 && this.pinch) {
      const [a, b] = [...this.pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; const r = this.cv.getBoundingClientRect();
      const nz = clamp(this.pinch.z * (d / this.pinch.d), 0.1, 8); const f = nz / this.view.z;
      const sx = mx - r.left, sy = my - r.top;
      this.view.x = sx - (sx - this.view.x) * f + (mx - this.pinch.mx); this.view.y = sy - (sy - this.view.y) * f + (my - this.pinch.my); this.view.z = nz;
      this.pinch.mx = mx; this.pinch.my = my; this.dirty = true; return;
    }
    if (this.tool === 'eraser') { this.hover = p; this.dirty = true; }
    const d = this.drag; if (!d) return;
    switch (d.kind) {
      case 'pan': this.view.x = d.vx + (e.clientX - d.sx); this.view.y = d.vy + (e.clientY - d.sy); this.dirty = true; break;
      case 'marquee': {
        d.marquee.x1 = p.x; d.marquee.y1 = p.y; const m = d.marquee;
        const x = Math.min(m.x0, m.x1), y = Math.min(m.y0, m.y1), w = Math.abs(m.x1 - m.x0), h = Math.abs(m.y1 - m.y0);
        const ids = new Set(d.base);
        for (const o of this.page.objects) { if (o.live) continue; const b = this.bounds(o); if (b.x < x + w && b.x + b.w > x && b.y < y + h && b.y + b.h > y) ids.add(o.id); }
        this.sel = ids; this.dirty = true; this.app.onSelection && this.app.onSelection(); break;
      }
      case 'move': {
        let dx = p.x - d.start.x, dy = p.y - d.start.y;
        if (!d.moved && Math.hypot(dx, dy) * this.view.z < 3) break;
        d.moved = true;
        const ops = [];
        for (const og of d.orig) {
          const o = this.page.map.get(og.id); if (!o) continue;
          if (o.type === 'line') { o.p = [og.p[0] + dx, og.p[1] + dy, og.p[2] + dx, og.p[3] + dy]; ops.push(this.updOp(o, { p: o.p })); }
          else { o.x = og.x + dx; o.y = og.y + dy; ops.push(this.updOp(o, { x: o.x, y: o.y })); }
        }
        this.dirty = true; if (this.app.canEdit()) this.sendUpd(ops); break;
      }
      case 'draw': {
        const o = d.o; const last = o.pts.length;
        if (Math.hypot(p.x - o.pts[last - 2], p.y - o.pts[last - 1]) * this.view.z < 1.2) break;
        o.pts.push(Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100); this.dirty = true;
        if (!d.timer) d.timer = setTimeout(() => this.flushStroke(d), 35);
        break;
      }
      case 'erase': this.eraseAt(p); break;
      case 'shape': {
        const pv = d.preview; let w = p.x - d.start.x, h = p.y - d.start.y;
        const sq = e.shiftKey || pv.shape === 'square' || pv.shape === 'circle';
        if (sq) { const s = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * s; h = Math.sign(h || 1) * s; }
        pv.x = Math.min(d.start.x, d.start.x + w); pv.y = Math.min(d.start.y, d.start.y + h); pv.w = Math.abs(w); pv.h = Math.abs(h); this.dirty = true; break;
      }
      case 'line': {
        let { x, y } = p; if (e.shiftKey) { const a = Math.atan2(y - d.start.y, x - d.start.x); const s = Math.round(a / (Math.PI / 4)) * (Math.PI / 4); const l = Math.hypot(x - d.start.x, y - d.start.y); x = d.start.x + Math.cos(s) * l; y = d.start.y + Math.sin(s) * l; }
        d.preview.p = [d.start.x, d.start.y, x, y]; this.dirty = true; break;
      }
      case 'lineEnd': {
        const o = d.o; const np = [...o.p]; np[d.i * 2] = p.x; np[d.i * 2 + 1] = p.y;
        if (e.shiftKey) { const ox = np[d.i ? 0 : 2], oy = np[d.i ? 1 : 3]; const a = Math.atan2(p.y - oy, p.x - ox); const s = Math.round(a / (Math.PI / 4)) * (Math.PI / 4); const l = Math.hypot(p.x - ox, p.y - oy); np[d.i * 2] = ox + Math.cos(s) * l; np[d.i * 2 + 1] = oy + Math.sin(s) * l; }
        o.p = np; this.dirty = true; this.sendUpd([this.updOp(o, { p: np })]); break;
      }
      case 'rotate': {
        const o = d.o; let a = Math.atan2(p.y - d.c.y, p.x - d.c.x) + Math.PI / 2;
        if (e.shiftKey) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
        o.rot = a; this.dirty = true; this.sendUpd([this.updOp(o, { rot: a })]); break;
      }
      case 'resize': {
        const o = d.o, th = o.rot || 0;
        const v = rotPt(p.x - d.anchor.x, p.y - d.anchor.y, -th);
        let w = Math.max(8, d.sx * v.x), h = Math.max(8, d.sy * v.y);
        const lock = o.type === 'image' ? this.props.lockAspect !== e.shiftKey : e.shiftKey && o.type !== 'text';
        if (lock && d.orig.w && d.orig.h) { const k = Math.max(w / d.orig.w, h / d.orig.h); w = d.orig.w * k; h = d.orig.h * k; }
        const np = rotPt(d.sx * w, d.sy * h, th); const c = { x: d.anchor.x + np.x / 2, y: d.anchor.y + np.y / 2 };
        o.w = w; o.h = h; o.x = c.x - w / 2; o.y = c.y - h / 2;
        const patch = { x: o.x, y: o.y, w, h };
        if (o.type === 'text') { o._k = null; o.h = Math.max(o.fs * 1.3 + 8, this.textHeight(o, 4)); patch.h = o.h; }
        this.dirty = true; this.sendUpd([this.updOp(o, patch)]); break;
      }
    }
  }
  flushStroke(d) {
    d.timer = null; const o = d.o;
    if (o.pts.length > d.sent) { this.app.net.send({ t: 'op', ops: [{ k: 'app', page: this.pid(), id: o.id, pts: o.pts.slice(d.sent) }] }); d.sent = o.pts.length; }
  }
  finishStroke(d) {
    clearTimeout(d.timer); this.flushStroke(d);
    const o = d.o; const pts = o.pts;
    // thin out points to keep payloads small
    let xs = [], ys = [];
    for (let i = 0; i < pts.length; i += 2) { xs.push(pts[i]); ys.push(pts[i + 1]); }
    const minx = Math.min(...xs), miny = Math.min(...ys), maxx = Math.max(...xs), maxy = Math.max(...ys);
    const rel = []; for (let i = 0; i < pts.length; i += 2) rel.push(Math.round((pts[i] - minx) * 100) / 100, Math.round((pts[i + 1] - miny) * 100) / 100);
    const patch = { x: minx, y: miny, w: maxx - minx, h: maxy - miny, bw: maxx - minx, bh: maxy - miny, pts: rel, live: false };
    Object.assign(o, patch);
    this.app.net.send({ t: 'op', ops: [this.updOp(o, patch)] });
    const full = clone(this.strip(o));
    this.push([{ k: 'add', page: this.pid(), obj: full }], [{ k: 'del', page: this.pid(), ids: [o.id] }]);
  }
  eraseAt(p) {
    const r = this.eraserR(); const pg = this.page;
    const hit = [];
    for (const o of pg.objects) { if (['stroke', 'line', 'shape'].includes(o.type) && !o.live && this.hit(o, p, r)) hit.push(o); }
    if (!hit.length) return;
    const d = this.drag;
    for (const o of hit) { if (d && d.removed) d.removed.set(o.id, { obj: clone(this.strip(o)), idx: pg.objects.indexOf(o) }); }
    const ops = [{ k: 'del', page: this.pid(), ids: hit.map((o) => o.id) }];
    this.applyOps(ops); this.app.net.send({ t: 'op', ops });
  }
  onUp(e) {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    const d = this.drag; if (!d) return;
    if (this.pointers.size > 0 && d.kind !== 'pan') return;
    this.drag = null; this.cv.classList.remove('panning');
    const p = this.toWorld(e.clientX, e.clientY);
    switch (d.kind) {
      case 'draw': this.finishStroke(d); break;
      case 'erase': {
        if (d.removed.size) {
          const items = [...d.removed.values()].sort((a, b) => a.idx - b.idx);
          this.push([{ k: 'del', page: this.pid(), ids: items.map((i) => i.obj.id) }], items.map((i) => ({ k: 'add', page: this.pid(), obj: i.obj, idx: i.idx })));
        } break;
      }
      case 'move': {
        if (!d.moved) { if (this.sel.size === 1) { const o = this.selObjs()[0]; if (o && (o.type === 'text' || o.type === 'sticky') && Date.now() - (this.lastTap || 0) < 350) this.startEdit(o, false); this.lastTap = Date.now(); } break; }
        const fwd = [], inv = [];
        for (const og of d.orig) {
          const o = this.page.map.get(og.id); if (!o) continue;
          if (o.type === 'line') { fwd.push(this.updOp(o, { p: [...o.p] })); inv.push(this.updOp(o, { p: og.p })); }
          else { fwd.push(this.updOp(o, { x: o.x, y: o.y })); inv.push(this.updOp(o, { x: og.x, y: og.y })); }
        }
        this.app.net.send({ t: 'op', ops: fwd }); this.push(fwd, inv); break;
      }
      case 'shape': {
        const pv = d.preview; if (pv.w < 6 && pv.h < 6) { pv.w = pv.shape === 'square' || pv.shape === 'circle' ? 110 : 140; pv.h = pv.shape === 'square' || pv.shape === 'circle' ? 110 : 90; pv.x = d.start.x; pv.y = d.start.y; }
        this.addObjects([pv]); break;
      }
      case 'line': {
        const pv = d.preview; if (Math.hypot(pv.p[2] - pv.p[0], pv.p[3] - pv.p[1]) < 4) { pv.p = [d.start.x, d.start.y, d.start.x + 140, d.start.y]; }
        this.addObjects([pv]); break;
      }
      case 'lineEnd': case 'rotate': case 'resize': {
        const o = d.o; const keys = d.kind === 'lineEnd' ? ['p'] : d.kind === 'rotate' ? ['rot'] : ['x', 'y', 'w', 'h'];
        const fwdPatch = {}; keys.forEach((k) => { fwdPatch[k] = clone(o[k]); });
        if (d.kind === 'resize' && o.type === 'text') fwdPatch.h = o.h;
        const invPatch = {}; Object.keys(fwdPatch).forEach((k) => { invPatch[k] = clone(d.orig[k]); });
        const fwd = [this.updOp(o, fwdPatch)]; this.app.net.send({ t: 'op', ops: fwd }); this.push(fwd, [this.updOp(o, invPatch)]); break;
      }
    }
    this.dirty = true;
    void p;
  }

  // ───────── snapshot rendering (for notes / export) ─────────
  async ensureImages(objs) {
    await Promise.all(objs.filter((o) => o.type === 'image').map((o) => { const r = this.getImg(o.src); return r.ok || r.err ? 0 : new Promise((res) => { r.resolve = res; }); }));
  }
  /** Render objects of a page to an offscreen canvas. opts: {objects, skipText, scale, maxPx} */
  async snapshot(page, opts = {}) {
    let objs = (opts.objects || page.objects).filter((o) => !o.live);
    if (opts.skipText) objs = objs.filter((o) => !['text', 'sticky'].includes(o.type));
    if (opts.only) objs = objs.filter((o) => opts.only.includes(o.type));
    if (!objs.length) return null;
    await this.ensureImages(objs);
    const u = this.union(objs); const pad = 24;
    let scale = opts.scale || 1; const maxPx = opts.maxPx || 2400;
    scale = Math.min(scale, maxPx / (u.w + pad * 2), maxPx / (u.h + pad * 2));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil((u.w + pad * 2) * scale)); cv.height = Math.max(1, Math.ceil((u.h + pad * 2) * scale));
    const ctx = cv.getContext('2d');
    ctx.fillStyle = opts.transparent ? 'rgba(0,0,0,0)' : page.color; if (!opts.transparent) ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.setTransform(scale, 0, 0, scale, (pad - u.x) * scale, (pad - u.y) * scale);
    for (const o of objs) { const prev = o._editing; o._editing = false; this.drawObj(ctx, o); o._editing = prev; }
    return cv;
  }
}
