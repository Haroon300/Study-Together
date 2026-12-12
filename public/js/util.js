// Small shared helpers: DOM, ids, toasts, modals, theme.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const A = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
export function uid(n = 10) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  let s = '';
  for (const x of b) s += A[x & 63];
  return s;
}

const P = {
  board: '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19z"/><path d="M14.5 6.5l3 3"/>',
  chat: '<path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><circle cx="17" cy="9" r="2.4"/><path d="M17 14.2c2.4 0 4 1.7 4 4.3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
  poll: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
  note: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  scratch: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 15l6-6 2 2-6 6H8z"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9.5 3h5"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1.8 2 5.2 2 7 0M9 9.5v.5M15 9.5v.5"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  clip: '<path d="M20 11l-8.5 8.5a5 5 0 01-7-7L13 4a3.3 3.3 0 014.7 4.7l-8.4 8.4a1.7 1.7 0 01-2.4-2.4L14 7"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 017.5-2"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 17l-5.2 2.7 1-5.9L3.5 9.7l5.9-.8z"/>',
  reply: '<path d="M10 7L4 12l6 5"/><path d="M4 12h9a7 7 0 017 7"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  mark: '<path d="M9 15l7-7 3 3-7 7H9z"/><path d="M4 21h7M14 6l4 4"/>',
  megaphone: '<path d="M4 10v4h3l8 4V6L7 10z"/><path d="M18.5 9.5a4 4 0 010 5"/>',
  bookmark: '<path d="M6 4h12v17l-6-4-6 4z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  wifioff: '<path d="M3 3l18 18M5 12.5a10 10 0 015-2.7M8.5 16a5 5 0 017 0M12 20h.01M19 12.5a10 10 0 00-5.5-2.7"/>',
  hourglass: '<path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9"/>',
  door: '<path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
  layers: '<path d="M12 4l9 5-9 5-9-5z"/><path d="M3 14l9 5 9-5"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 8"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  crown: '<path d="M4 8l4 4 4-7 4 7 4-4-2 11H6z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="M7 5l12 7-12 7z"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  upright: '<path d="M7 17L17 7M9 7h8v8"/>',
  right: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  leftright: '<path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4"/>',
  alignl: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  alignc: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  alignr: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  edit: '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19z"/><path d="M14.5 6.5l3 3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  grid: '<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M4 12h16M12 4v16"/>',
  broom: '<path d="M14 4l6 6-4 2-4-4zM12 8l-7 8 3 3 8-7M5 16l-2 4 4-1"/>',
  tofront: '<path d="M5 4h14M12 20V8M7 13l5-5 5 5"/>',
  toback: '<path d="M5 20h14M12 4v12M7 11l5 5 5-5"/>',
  like: '<path d="M7 11v9H4v-9zM7 11l4-7c1.7 0 2.5 1.3 2 3l-.8 3H19a2 2 0 012 2.3l-1.2 6A2 2 0 0117.8 20H7"/>',
  heart: '<path d="M12 20s-8-5-8-11a4.5 4.5 0 018-2.7A4.5 4.5 0 0120 9c0 6-8 11-8 11z"/>',
  clap: '<path d="M8 12V5.5a1.5 1.5 0 013 0V11m0-6.5a1.5 1.5 0 013 0V11m0-4a1.5 1.5 0 013 0v7a6 6 0 01-6 6h-.5A6 6 0 018 18.5l-3-5a1.5 1.5 0 012.5-1.6L8 12.6"/>',
  idea: '<path d="M9 18h6M10 21h4M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0012 3z"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1-1.5 2.2M12 17h.01"/>',
  celebrate: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
  laugh: '<circle cx="12" cy="12" r="9"/><path d="M8 13h8a4 4 0 01-8 0zM9 9.5v.5M15 9.5v.5"/>',
  theme: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18" /><path d="M12 3a9 9 0 010 18z" fill="currentColor"/>',
  wave: '<path d="M8 12V5.5a1.5 1.5 0 013 0V11m0-6.5a1.5 1.5 0 013 0V11m0-4a1.5 1.5 0 013 0v7a6 6 0 01-6 6h-.5A6 6 0 018 18.5l-3-5a1.5 1.5 0 012.5-1.6L8 12.6"/>',
  rooms: '<rect x="3" y="4" width="11" height="9" rx="2"/><rect x="10" y="11" width="11" height="9" rx="2"/>',
  back: '<path d="M15 5l-7 7 7 7"/>', fwd: '<path d="M9 5l7 7-7 7"/>', refresh: '<path d="M20 11a8 8 0 10-2.3 5.7M20 4v7h-7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
};
export function ic(name, cls = '') {
  const s = document.createElement('span'); s.className = 'ico ' + cls; s.setAttribute('aria-hidden', 'true');
  const fill = /fill$/.test(name); s.innerHTML = `<svg viewBox="0 0 24 24" class="i${fill ? ' fill' : ''}">${P[name.replace(/fill$/, '')] || ''}</svg>`; return s;
}
export function hydrateIcons(root = document) { root.querySelectorAll('[data-ic]').forEach((n) => { n.replaceChildren(...ic(n.dataset.ic).childNodes); n.classList.add('ico'); n.removeAttribute('data-ic'); }); }
export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'icon') continue;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  if (attrs && attrs.icon) { e.prepend(ic(attrs.icon)); e.classList.add('has-ic'); }
  return e;
}
export const lsGet = (k, d = null) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
export const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
export const ssGet = (k) => { try { return sessionStorage.getItem(k); } catch { return null; } };
export const ssSet = (k, v) => { try { sessionStorage.setItem(k, v); } catch {} };

// ───── theme ─────
export function initTheme() {
  const saved = lsGet('st_theme');
  const t = saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = t;
  $$('[data-theme-toggle]').forEach((b) => b.addEventListener('click', () => {
    const n = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = n;
    lsSet('st_theme', n);
    document.dispatchEvent(new CustomEvent('themechange', { detail: n }));
  }));
}

// ───── toasts ─────
export function toast(msg, type = 'info', ms = 3500) {
  let box = $('#toasts');
  if (!box) { box = el('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const t = el('div', { class: 'toast ' + type, text: msg });
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, ms);
}

// ───── modal ─────
export function modal({ title, body, actions = [], wide = false, onClose }) {
  const back = el('div', { class: 'modal-back' });
  const box = el('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  const close = () => { back.remove(); document.removeEventListener('keydown', esc); onClose && onClose(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const head = el('div', { class: 'modal-head' }, el('h3', { text: title }), el('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close, icon: 'x' }));
  const foot = el('div', { class: 'modal-foot' });
  for (const a of actions) {
    foot.append(el('button', { class: 'btn ' + (a.kind || ''), text: a.label, onclick: async () => { const r = a.onClick ? await a.onClick(box, close) : undefined; if (r !== false && a.close !== false) close(); } }));
  }
  box.append(head, el('div', { class: 'modal-body' }, body));
  if (actions.length) box.append(foot);
  back.append(box);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.body.append(back);
  document.addEventListener('keydown', esc);
  const first = box.querySelector('input,textarea,select,button.primary');
  first && first.focus();
  return { close, box };
}
export const confirmBox = (title, text, okLabel = 'Confirm', danger = false) => new Promise((res) => {
  let done = false;
  const m = modal({ title, body: el('p', { text }), onClose: () => { if (!done) res(false); }, actions: [
    { label: 'Cancel', onClick: () => { done = true; res(false); } },
    { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: () => { done = true; res(true); } },
  ] });
  return m;
});
export const promptBox = (title, label, value = '', okLabel = 'Save') => new Promise((res) => {
  let done = false;
  const input = el('input', { type: 'text', value, maxlength: 60, class: 'input' });
  const m = modal({ title, body: el('label', { class: 'field' }, el('span', { text: label }), input), onClose: () => { if (!done) res(null); }, actions: [
    { label: 'Cancel', onClick: () => { done = true; res(null); } },
    { label: okLabel, kind: 'primary', onClick: () => { done = true; res(input.value.trim() || null); } },
  ] });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { done = true; res(input.value.trim() || null); m.close(); } });
});
export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {
    const ta = el('textarea', { style: { position: 'fixed', opacity: 0 } }); ta.value = t; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {} ta.remove(); return ok;
  }
}
export const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const fmtDate = (ts) => new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const fmtBytes = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
export function safeHref(u) {
  try { const x = new URL(u); return ['http:', 'https:'].includes(x.protocol) ? x.href : ''; } catch { return ''; }
}
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export function throttle(fn, ms) {
  let last = 0, timer = null, args;
  return (...a) => {
    args = a; const n = Date.now();
    if (n - last >= ms) { last = n; fn(...args); } else if (!timer) { timer = setTimeout(() => { timer = null; last = Date.now(); fn(...args); }, ms - (n - last)); }
  };
}
export const ICON = {
  logo: '<img class="logo-img logo-for-light" src="/img/logo-light-t.png" alt="StudyTogether"><img class="logo-img logo-for-dark" src="/img/logo-dark-t.png" alt="" aria-hidden="true">',
  logoOld: '<svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true"><rect width="32" height="32" rx="9" fill="url(#g)"/><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#06b6d4"/></linearGradient></defs><path d="M8 20.5c2.2-5.2 4.3-8 6.3-8s2.1 3.4 3.8 3.4c1.6 0 2.5-2.6 5.9-6.4" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="24" cy="9.6" r="2" fill="#fff"/></svg>',
};
