import { $, $$, el, ic, hydrateIcons, clamp, uid, lsGet, lsSet, ssGet, ssSet, initTheme, toast, modal, confirmBox, promptBox, copyText, fmtTime, fmtBytes, safeHref, ICON } from './util.js';
import { Net } from './net.js';
import { getMode, files } from './backend.js';
import { PeerNet, startHost, claimHostLock } from './p2p.js';
import { Board, ensureMap, SHAPE_LIST } from './board.js';
import { initBrowser } from './browser.js';
import { initNotes } from './notes.js';

initTheme(); hydrateIcons();
$('#logo').innerHTML = ICON.logo;

// ───────────────────────── boot ─────────────────────────
const rawId = ((location.pathname.match(/\/r\/([a-z0-9-]+)/i) || [])[1] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const roomId = rawId.length === 8 ? rawId.slice(0, 4) + '-' + rawId.slice(4) : '';
const deviceId = lsGet('st_device') || (lsSet('st_device', uid(16)), lsGet('st_device'));

function fatal(icon, title, text, btn = 'Back to home') {
  document.body.append(el('div', { class: 'overlay-page' }, el('div', {}, el('div', { class: 'fatal-ic' }, ic(icon)), el('h2', { text: title }), el('p', { class: 'muted', text }), el('a', { class: 'btn primary', href: '/', text: btn }))));
}
const EMOJIS = ['like', 'heart', 'clap', 'idea', 'question', 'celebrate'];
const MSG_EMOJIS = [...EMOJIS, 'laugh', 'check'];
const state = { room: null, me: null, ownerId: null, participants: new Map(), pages: [], activePage: null, chat: [], polls: [], timer: null, tOffset: 0 };
let net = { ready: false, send: () => false, close() {} }; // replaced in boot() by Net (server mode), LocalNet (room host) or PeerNet (participant)
let mode = 'server';
const app = { state, net, els: { editor: $('#editor'), cursors: $('#cursors') }, toast };
let board, browser, notes;
let wasConnected = false;

const isOwner = () => !!state.me && state.me.id === state.ownerId;
app.isOwner = isOwner;
app.canEdit = () => net.ready && state.room && !state.room.boardLocked;
app.page = () => state.pages.find((p) => p.id === state.activePage) || state.pages[0];

async function boot() {
  if (!roomId) return fatal('question', 'Invalid room link', 'That room code does not look right.');
  mode = await getMode(); app.mode = mode;
  const ownerTok = lsGet('st_owner_' + roomId);
  const sessTok = ssGet('st_tok_' + roomId);
  const name = lsGet('st_name', '');
  let info = null;
  if (mode === 'server') {
    try { const r = await fetch('/api/rooms/' + roomId); info = r.ok ? await r.json() : null; } catch { return fatal('wifioff', 'Cannot reach the server', 'Check your connection and try again.', 'Retry'); }
    if (!info) return fatal('hourglass', 'Room not found', 'This room does not exist or has expired. Rooms are temporary and disappear when they close or the server restarts.');
    if (info.locked && !ownerTok && !sessTok) return fatal('lock', 'This room is locked', 'The room owner has locked it, so new participants cannot join right now.');
    document.title = info.name + ' — StudyTogether';
  }
  if ((ownerTok || sessTok) && name) return start(name, lsGet('st_role', ''));
  const nm = el('input', { class: 'input', maxlength: 30, value: name, placeholder: 'e.g. Sam' });
  const role = el('select', { class: 'input' }, el('option', { value: '', text: 'Not specified' }), el('option', { value: 'student', text: 'Student' }), el('option', { value: 'teacher', text: 'Teacher' }));
  role.value = lsGet('st_role', '') || '';
  let joined = false;
  const m = modal({ title: info ? 'Join “' + info.name + '”' : 'Join study room ' + roomId.toUpperCase(), body: el('div', {}, el('p', { class: 'muted', text: info ? info.online + ' online now. No account needed.' : 'No account needed.' }),
    el('label', { class: 'field' }, el('span', { text: 'Your display name' }), nm), el('label', { class: 'field' }, el('span', { text: 'Your role (optional)' }), role)),
  onClose: () => { if (!joined) location.href = '/'; },
  actions: [{ label: 'Cancel' }, { label: 'Join room', kind: 'primary', onClick: () => {
    if (!nm.value.trim()) { toast('Please enter a display name.', 'warn'); return false; }
    joined = true; lsSet('st_name', nm.value.trim()); lsSet('st_role', role.value); start(nm.value.trim(), role.value);
  } }] });
  nm.addEventListener('keydown', (e) => { if (e.key === 'Enter') m.box.querySelector('.btn.primary').click(); });
}

async function start(name, role) {
  board = new Board($('#board'), app);
  app.board = board;
  buildToolbar(); buildPagebar(); buildSidebar(); buildBottom(); bindGlobal();
  browser = initBrowser(app, $('#pane-browser'));
  notes = initNotes(app);
  const ownerTok = lsGet('st_owner_' + roomId);
  if (mode === 'p2p') {
    if (ownerTok) { // this tab IS the room: it runs the room logic and everyone else connects to it
      if (!(await claimHostLock(roomId))) return fatal('layers', 'Room already open in another tab', 'This room is hosted by another tab of this browser. Close that tab first, or use it instead.');
      let h;
      try { h = await startHost(roomId, ownerTok, lsGetJSON('st_hostinit_' + roomId), onHostState); } catch (e) { return fatal('wifioff', 'Could not start the room', String(e && e.message || e)); }
      net = h.net; app.hostCore = h.host;
    } else net = new PeerNet(roomId);
  } else net = new Net();
  app.net = net;
  setupFiles();
  net.onstatus = onStatus;
  net.onmessage = onMessage;
  net.connect(() => ({ room: roomId, token: lsGet('st_owner_' + roomId) || ssGet('st_tok_' + roomId) || null, name: lsGet('st_name', name), role: lsGet('st_role', role) || '', deviceId }));
}
function lsGetJSON(k) { const v = lsGet(k, {}); return v && typeof v === 'object' ? v : {}; }
function onHostState(s) { const c = $('#conn'); if (!c || !net.ready) return; c.title = { listening: 'Room is online - others can join', waiting: 'Waiting for the previous session of this room to release its address…', offline: 'Lost the connection to the matchmaking server - people cannot join until it returns' }[s] || ''; if (s === 'offline') toast('Offline from the matchmaking server — new people cannot join until it reconnects.', 'warn'); }

/** File access: server mode serves /files/..., P2P mode asks the room host for the bytes. */
function setupFiles() {
  if (mode !== 'p2p') { files.resolve = (u) => Promise.resolve(u); return; }
  const cache = new Map();
  files.resolve = (url) => {
    if (!/^\/files\//.test(url)) return Promise.resolve(url);
    if (!cache.has(url)) cache.set(url, net.request({ t: 'getfile', url }).then((m) => { if (m.t !== 'file') throw new Error('That file is no longer available.'); return URL.createObjectURL(new Blob([m.data], { type: m.type })); }).catch((e) => { cache.delete(url); throw e; }));
    return cache.get(url);
  };
  files.remember = (url, blob) => cache.set(url, Promise.resolve(URL.createObjectURL(blob)));
}
app.fileUrl = (u) => files.resolve(u);

// ───────────────────────── connection / messages ─────────────────────────
function onStatus(s, code) {
  const c = $('#conn'); c.className = 'conn ' + (s === 'online' ? 'online' : s === 'closed' ? 'closed' : '');
  c.lastChild.textContent = { online: 'Connected', connecting: 'Connecting…', reconnecting: 'Reconnecting…', closed: 'Disconnected' }[s];
  if (s === 'reconnecting' && wasConnected) toast('Connection lost — trying to reconnect. Editing is paused.', 'warn');
  if (s === 'closed' && code === 4001) fatal('layers', 'Opened in another tab', 'This room was opened in another tab using the same identity.', 'Back to home');
  refreshLock(); renderProps();
}
function setActivePage(id, remote) {
  if (!state.pages.find((p) => p.id === id) || state.activePage === id) return;
  board && board.endEdit(); state.activePage = id; board && (board.sel.clear(), board.abortDrag(), board.invalidate());
  buildPagebar(); renderProps();
}
app.setActivePage = setActivePage;

function onMessage(m) {
  switch (m.t) {
    case 'welcome': {
      state.room = m.room; state.me = m.me; state.ownerId = m.ownerId;
      state.participants = new Map(m.participants.map((p) => [p.id, p]));
      state.pages = m.pages.map(ensureMap); state.activePage = m.activePage; state.chat = m.chat; state.polls = m.polls; state.timer = m.timer; state.tOffset = m.serverNow - Date.now();
      if (!isOwner()) ssSet('st_tok_' + roomId, m.token);
      if (m.me.name) lsSet('st_name', m.me.name);
      $('#roomName').textContent = state.room.name; $('#roomCode').textContent = roomId.toUpperCase();
      const sj = $('#roomSubject'); sj.hidden = !state.room.subject; sj.textContent = state.room.subject;
      document.title = state.room.name + ' — StudyTogether';
      $('#ownerBtn').hidden = !isOwner();
      const rec = lsGet('st_recent', []).filter((x) => x.id !== roomId); rec.unshift({ id: roomId, name: state.room.name, subject: state.room.subject, ts: Date.now(), owner: isOwner() }); lsSet('st_recent', rec.slice(0, 8));
      if (wasConnected) toast('Reconnected — board restored.', 'ok');
      wasConnected = true;
      board.sel.clear(); board.invalidate();
      buildPagebar(); renderPeople(); renderChat(true); renderPolls(); renderProps(); refreshLock(); renderTimer();
      break;
    }
    case 'op': board.applyOps(m.ops); break;
    case 'sync': state.pages = m.pages.map(ensureMap); state.activePage = m.activePage; board.sel.clear(); board.invalidate(); buildPagebar(); break;
    case 'active': setActivePage(m.page, true); break;
    case 'cur': board.setRemoteCursor(m.id, m.x, m.y, m.page); break;
    case 'presence': {
      const had = state.participants.has(m.p.id);
      state.participants.set(m.p.id, m.p);
      if (m.p.id !== state.me.id) {
        if (m.joined) { toast(m.p.name + ' joined', 'info', 2200); sysMsg(m.p.name + ' joined'); }
        else if (m.left) { sysMsg(m.p.name + ' left'); }
      }
      void had; renderPeople(); board.invalidate(); break;
    }
    case 'gone': state.participants.delete(m.id); if (m.kicked) { toast(m.name + ' was removed from the room', 'warn'); sysMsg(m.name + ' was removed'); } renderPeople(); board.invalidate(); break;
    case 'locks': {
      const bl = state.room.boardLocked !== m.boardLocked, rl = state.room.locked !== m.locked;
      state.room.boardLocked = m.boardLocked; state.room.locked = m.locked;
      if (bl) { toast(m.boardLocked ? `${m.by} locked the board` : `${m.by} unlocked the board`, m.boardLocked ? 'warn' : 'ok'); if (m.boardLocked) { board.endEdit(); board.abortDrag(); } }
      if (rl && isOwner()) toast(m.locked ? 'Room locked — nobody new can join.' : 'Room unlocked.', 'info');
      refreshLock(); renderProps(); buildPagebar(); break;
    }
    case 'cleared': state.pages.forEach((p) => { p.objects = []; p.map.clear(); }); board.sel.clear(); board.hist = []; board.redo = []; board.invalidate(); toast(m.by + ' cleared the board', 'warn'); renderProps(); break;
    case 'reject': if (m.reason === 'locked') toast('The board is locked, so that change was not applied.', 'warn'); else if (m.n) toast('Some changes were rejected by the server.', 'warn'); break;
    case 'chat': state.chat.push(m.m); if (state.chat.length > 300) state.chat.shift(); addMsgEl(m.m); if (m.m.shared && m.m.from !== state.me.id) toast(`${m.m.name} shared a link`, 'info'); break;
    case 'chatUpd': { const x = state.chat.find((c) => c.id === m.id); if (x) { Object.assign(x, m); refreshMsg(x); renderPins(); } break; }
    case 'react': showReaction(m.emoji, (state.participants.get(m.id) || {}).name || ''); break;
    case 'poll': { const i = state.polls.findIndex((p) => p.id === m.poll.id); const isNew = i < 0; if (isNew) state.polls.push(m.poll); else state.polls[i] = m.poll; renderPolls(); if (isNew && m.poll.by !== state.me.id) toast(`${m.by} started a poll`, 'info'); break; }
    case 'timer': state.timer = m.timer; state.tOffset = m.serverNow - Date.now(); renderTimer(); if (m.by) toast(`${m.by} updated the timer`, 'info', 1800); break;
    case 'notice': toast(m.msg, m.warn ? 'warn' : 'info', m.warn ? 8000 : 3500); break;
    case 'kicked': net.close(); fatal('door', 'You were removed', 'The room owner removed you from this room.'); break;
    case 'closed': net.close(); state.pages = []; if (isOwner()) { try { localStorage.removeItem('st_owner_' + roomId); localStorage.removeItem('st_hostinit_' + roomId); lsSet('st_recent', lsGet('st_recent', []).filter((x) => x.id !== roomId)); } catch {} } fatal('door', 'Room closed', m.reason === 'owner' ? 'The room owner closed this room. Its contents are gone.' : 'This room was closed after a period of inactivity.'); break;
    case 'error': if (['no-room'].includes(m.code)) { net.close(); fatal('hourglass', 'Room not found', m.msg); } else if (['banned', 'locked', 'full'].includes(m.code)) { net.close(); fatal('ban', 'Cannot join', m.msg); } break;
  }
}

function refreshLock() {
  const locked = !!(state.room && state.room.boardLocked);
  $('#lockbanner').hidden = !locked;
  $('#toolbar').classList.toggle('disabled', locked || !net.ready);
  if (board) {
    if (locked || !net.ready) { if (!['select', 'pan'].includes(board.tool)) { board._prevTool = board.tool; board.setTool('pan'); } }
    else if (board._prevTool) { const t = board._prevTool; board._prevTool = null; if (board.tool === 'pan') board.setTool(t); }
  }
  $('#pcount').textContent = [...state.participants.values()].filter((p) => p.online).length || 1;
  updateOwnerBtn(); updateButtons();
}

// ───────────────────────── toolbar ─────────────────────────
const IC = {
  select: '<path d="M5 3l13 8-6 1.8L9.5 19z"/>', pan: '<path d="M8 12V5.5a1.5 1.5 0 013 0V11m0-6.5a1.5 1.5 0 013 0V11m0-4a1.5 1.5 0 013 0v7a6 6 0 01-6 6h-.5A6 6 0 018 18.5l-3-5a1.5 1.5 0 012.5-1.6L8 12.6"/>',
  pen: '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19z"/><path d="M14.5 6.5l3 3"/>', pencil: '<path d="M4 20l.8-3.6L15 6.2a2 2 0 012.8 0l.9.9a2 2 0 010 2.8L8.5 20z" /><path d="M13 8l3 3M4 20h4"/>',
  highlighter: '<path d="M9 15l7-7 3 3-7 7H9z"/><path d="M4 21h7M14 6l4 4"/>', eraser: '<path d="M7 20h12M5.5 13.5l7-7a2 2 0 012.8 0l3.2 3.2a2 2 0 010 2.8L12 18H8.5z"/><path d="M10 10l5 5"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>', shape: '<rect x="3.5" y="3.5" width="10" height="10" rx="1.5"/><circle cx="15.5" cy="15.5" r="5"/>', line: '<path d="M5 19L19 5"/>', arrow: '<path d="M5 19L19 5M10 5h9v9"/>',
  sticky: '<path d="M5 4h14v10l-6 6H5z"/><path d="M13 20v-6h6"/>', image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 8"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>', redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>', paste: '<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3h6v2M9 12h6M9 16h4"/>',
  dup: '<rect x="3" y="3" width="12" height="12" rx="2"/><rect x="9" y="9" width="12" height="12" rx="2"/>', trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>', all: '<rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 3"/><path d="M9 12l2 2 4-4"/>',
};
const TOOLS = [['select', 'Select (V)'], ['pan', 'Pan (H) — or hold Space'], ['pen', 'Pen (P)'], ['pencil', 'Pencil (N)'], ['highlighter', 'Highlighter (M)'], ['eraser', 'Eraser (E)'], ['text', 'Text (T)'], ['shape', 'Shapes (S)'], ['line', 'Line (L)'], ['arrow', 'Arrow (A)'], ['sticky', 'Sticky note (K)'], ['image', 'Image (I)']];
const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[k]}</svg>`;
function tbBtn(key, title, extra = {}) { return el('button', { class: 'tb ' + (extra.tool ? 'tool' : ''), 'data-tool': extra.tool ? key : null, 'data-act': extra.act || null, title, 'aria-label': title, innerHTML: null, onclick: extra.onclick }); }
function buildToolbar() {
  const tb = $('#toolbar'); tb.replaceChildren();
  for (const [k, title] of TOOLS) {
    const b = tbBtn(k, title, { tool: true, onclick: () => { if (k === 'image') { board.setTool('select'); $('#imgInput').click(); } else board.setTool(k); } });
    b.innerHTML = svg(k); tb.append(b);
  }
  tb.append(el('hr'));
  const acts = [['undo', 'Undo (Ctrl+Z)', () => board.undo()], ['redo', 'Redo (Ctrl+Y)', () => board.redoOp()], ['copy', 'Copy (Ctrl+C)', () => { board.copy() ? toast('Copied', 'ok', 1200) : toast('Select something first', 'warn', 1500); }], ['paste', 'Paste (Ctrl+V)', () => pasteFromClipboard()],
    ['dup', 'Duplicate (Ctrl+D)', () => board.duplicate()], ['trash', 'Delete selected (Del)', () => board.deleteSelection()], ['all', 'Select all (Ctrl+A)', () => board.selectAll()]];
  for (const [k, title, fn] of acts) { const b = tbBtn(k, title, { act: k, onclick: () => { if (!app.canEdit() && k !== 'copy') return toast('The board is locked.', 'warn'); fn(); } }); b.innerHTML = svg(k); tb.append(b); }
  app.onTool = (t) => { $$('.tb.tool', tb).forEach((b) => b.classList.toggle('on', b.dataset.tool === t)); renderProps(); };
  app.onTool(board.tool);
  app.onSelection = () => { renderProps(); updateButtons(); };
  app.onHistory = updateButtons;
  app.onViewChange = (z) => { $('#zReset').textContent = Math.round(z * 100) + '%'; };
  app.pickImage = () => { board.setTool('select'); $('#imgInput').click(); };
  $('#zIn').onclick = () => board.zoomBy(1.25); $('#zOut').onclick = () => board.zoomBy(0.8); $('#zReset').onclick = () => board.resetZoom(); $('#zFit').onclick = () => board.fit();
  $('#tbToggle').onclick = () => tb.classList.toggle('collapsed');
  if (innerWidth <= 760) tb.classList.add('collapsed');
  board.setTool('pen');
  updateButtons();
}
function updateButtons() {
  const tb = $('#toolbar'); if (!tb || !board) return;
  const set = (a, d) => { const b = tb.querySelector(`[data-act="${a}"]`); if (b) b.disabled = d; };
  const ed = app.canEdit();
  set('undo', !ed || !board.hist.length); set('redo', !ed || !board.redo.length); set('trash', !ed || !board.sel.size); set('dup', !ed || !board.sel.size); set('copy', !board.sel.size); set('paste', !ed); set('all', !ed);
}
async function pasteFromClipboard() {
  try {
    if (navigator.clipboard && navigator.clipboard.read) {
      const items = await navigator.clipboard.read();
      for (const it of items) { const t = it.types.find((x) => x.startsWith('image/')); if (t) { const f = new File([await it.getType(t)], 'pasted.' + t.split('/')[1], { type: t }); return board.placeImage(f); } }
    }
    const txt = navigator.clipboard && (await navigator.clipboard.readText());
    if (txt) return pasteText(txt);
  } catch {}
  if (board.clip) board.pasteClip(); else toast('Nothing to paste. Tip: Ctrl+V pastes images and text.', 'info');
}
function pasteText(txt) {
  if (txt.startsWith('studytogether:')) { try { board.clip = JSON.parse(txt.slice(14)); board.pasteN = 0; board.pasteClip(); return; } catch {} }
  if (txt.trim()) board.addTextAt(board.viewCenter(), txt.slice(0, 2000));
}

// ───────────────────────── properties bar ─────────────────────────
const COLORS = ['#1f2937', '#e03131', '#f08c00', '#2f9e44', '#1971c2', '#7048e8', '#d6336c', '#ffffff'];
const FILLS = ['none', '#ffd8d8', '#ffe8cc', '#d3f9d8', '#d0ebff', '#e5dbff', '#ffffff', '#1f2937'];
const STICKY = ['#fff176', '#ffb3c1', '#b9f6ca', '#81d4fa', '#ce93d8', '#ffcc80'];
const FONTS = ['Inter', 'Georgia', 'Courier New', 'Comic Sans MS', 'Arial', 'Times New Roman', 'Verdana', 'Trebuchet MS'];
function renderProps() {
  const bar = $('#propsbar'); if (!bar || !board) return;
  if (document.activeElement && document.activeElement.type === 'range' && bar.contains(document.activeElement)) return;
  const sel = board.selObjs(); const tool = board.tool;
  const toolType = { pen: 'stroke', pencil: 'stroke', highlighter: 'stroke', text: 'text', shape: 'shape', line: 'line', arrow: 'line', sticky: 'sticky' }[tool];
  const types = new Set(tool === 'select' ? sel.map((o) => o.type) : toolType ? [toolType] : []);
  const first = tool === 'select' ? sel[0] : null; const P = board.props;
  const val = (k, d) => (first && first[k] !== undefined ? first[k] : d);
  const ed = app.canEdit(); const g = [];
  const group = (label, ...kids) => el('div', { class: 'pgroup' }, label ? el('label', { text: label }) : null, ...kids);
  const sw = (colors, key, cur, none) => colors.map((c) => el('button', { class: 'sw' + (cur === c ? ' on' : '') + (c === 'none' ? ' none' : ''), style: c === 'none' ? {} : { background: c }, title: c === 'none' ? 'No fill' : c, 'aria-label': c, disabled: !ed, onclick: () => board.setProp(key, c) }));
  if (!ed && tool !== 'select') { bar.replaceChildren(); return; }
  if (['stroke', 'line', 'shape', 'text'].some((t) => types.has(t))) {
    const cur = val('color', P.color);
    g.push(group('Color', ...sw(COLORS, 'color', cur), el('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(cur) ? cur : '#000000', title: 'Custom color', 'aria-label': 'Custom color', disabled: !ed, oninput: (e) => board.setProp('color', e.target.value) })));
  }
  if (['stroke', 'line', 'shape'].some((t) => types.has(t)) || tool === 'eraser') {
    g.push(group(tool === 'eraser' ? 'Eraser size' : 'Width', el('input', { type: 'range', min: 1, max: 24, value: val('size', P.size), 'aria-label': 'Line thickness', oninput: (e) => board.setProp('size', +e.target.value) }), el('span', { class: 'muted', text: String(val('size', P.size)) })));
  }
  if (types.has('shape')) {
    g.push(group('Shape', el('select', { 'aria-label': 'Shape type', onchange: (e) => board.setProp('shape', e.target.value) }, ...SHAPE_LIST.map((s) => el('option', { value: s, text: s[0].toUpperCase() + s.slice(1), selected: val('shape', P.shape) === s })))));
    g.push(group('Fill', ...sw(FILLS, 'fill', val('fill', P.fill))));
  }
  if (types.has('line') && (tool === 'arrow' || first)) g.push(group('Ends', el('select', { 'aria-label': 'Arrow heads', onchange: (e) => board.setProp('head', e.target.value) }, ...[['none', 'Plain line'], ['end', 'Arrow at end'], ['both', 'Arrow at both ends']].map(([v, t]) => el('option', { value: v, text: t, selected: val('head', P.head) === v })))));
  if (types.has('text') || types.has('sticky')) {
    const o = first && (first.type === 'text' || first.type === 'sticky') ? first : P;
    const tgl = (k, label, style) => el('button', { class: 'pbtn' + (val(k, P[k]) ? ' on' : ''), style, title: label, 'aria-label': label, 'aria-pressed': !!val(k, P[k]), disabled: !ed, text: label[0], onclick: () => board.setProp(k, !val(k, P[k])) });
    g.push(group('Text',
      el('select', { 'aria-label': 'Font family', disabled: !ed, onchange: (e) => board.setProp('font', e.target.value) }, ...FONTS.map((f) => el('option', { value: f, text: f, selected: (o.font || P.font) === f }))),
      el('input', { type: 'number', min: 8, max: 200, value: o.fs || P.fs, title: 'Font size', 'aria-label': 'Font size', disabled: !ed, onchange: (e) => board.setProp('fs', clamp(+e.target.value || 24, 8, 200)) }),
      tgl('bold', 'Bold', { fontWeight: 800 }), tgl('italic', 'Italic', { fontStyle: 'italic' }), tgl('underline', 'Underline', { textDecoration: 'underline' }),
      ...['left', 'center', 'right'].map((a) => el('button', { class: 'pbtn' + (val('align', P.align) === a ? ' on' : ''), title: 'Align ' + a, 'aria-label': 'Align ' + a, disabled: !ed, icon: { left: 'alignl', center: 'alignc', right: 'alignr' }[a], onclick: () => board.setProp('align', a) }))));
  }
  if (types.has('sticky')) g.push(group('Note', ...sw(STICKY, 'sticky', val('fill', P.sticky))));
  if (types.has('image')) g.push(group('Image', el('label', { style: { display: 'flex', gap: '5px', alignItems: 'center', fontSize: '13px' } }, el('input', { type: 'checkbox', checked: P.lockAspect, onchange: (e) => { P.lockAspect = e.target.checked; } }), 'Keep aspect ratio (Shift = toggle)')));
  if (sel.length === 1) g.push(group('Order', ...[['back', 'toback', 'Send to back'], ['bwd', 'down', 'Send backward'], ['fwd', 'up', 'Bring forward'], ['front', 'tofront', 'Bring to front']].map(([d, t, title]) => el('button', { class: 'pbtn', title, 'aria-label': title, disabled: !ed, icon: t, onclick: () => board.reorder(d) }))));
  bar.replaceChildren(...g);
}

// ───────────────────────── pages ─────────────────────────
function buildPagebar() {
  const bar = $('#pagebar'); if (!bar) return; bar.replaceChildren();
  const ed = app.canEdit();
  for (const p of state.pages) {
    bar.append(el('button', { class: 'pg' + (p.id === state.activePage ? ' on' : ''), title: ed ? 'Switch page for everyone (double-click to rename)' : 'Board is locked', disabled: !ed && p.id !== state.activePage, text: p.name,
      onclick: () => { if (p.id !== state.activePage && ed) board.exec([{ k: 'pset', page: p.id }]); },
      ondblclick: async () => { if (!ed) return; const n = await promptBox('Rename page', 'Page name', p.name); if (n) board.exec([{ k: 'pren', page: p.id, name: n }]), buildPagebar(); } }));
  }
  const btn = (txt, title, fn) => el('button', { class: 'pg', title, 'aria-label': title, icon: txt, disabled: !ed, onclick: fn });
  bar.append(
    btn('plus', 'Add page', () => { const id = uid(8); const i = state.pages.findIndex((p) => p.id === state.activePage); const name = 'Page ' + (state.pages.length + 1); board.exec([{ k: 'padd', id, name, at: i + 1, page: { id, name, bg: 'grid', color: '#ffffff', objects: [] } }, { k: 'pset', page: id }]); buildPagebar(); }),
    btn('edit', 'Rename current page', async () => { const p = app.page(); const n = await promptBox('Rename page', 'Page name', p.name); if (n) { board.exec([{ k: 'pren', page: p.id, name: n }]); buildPagebar(); } }),
    btn('trash', 'Delete current page', async () => {
      if (state.pages.length <= 1) return toast('A board needs at least one page.', 'warn');
      const p = app.page(); if (!(await confirmBox('Delete page?', `Delete “${p.name}” for everyone? This cannot be undone.`, 'Delete page', true))) return;
      const i = state.pages.indexOf(p); board.exec([{ k: 'pdel', page: p.id, active: state.pages[Math.max(0, i - 1) === i ? 1 : Math.max(0, i - 1)].id }]); buildPagebar();
    }),
    btn('grid', 'Page background', () => bgDialog()));
}
app.onBoardChange = (ops) => { if (ops.some((o) => ['padd', 'pdel', 'pren', 'pset'].includes(o.k))) buildPagebar(); if (ops.some((o) => o.k === 'del' || o.k === 'add')) updateButtons(); };
function bgDialog() {
  const p = app.page(); let bg = p.bg; const color = el('input', { type: 'color', value: p.color });
  const seg = el('div', { class: 'seg' }, ...[['grid', 'Grid'], ['ruled', 'Ruled paper'], ['blank', 'Blank']].map(([k, t]) => el('button', { class: bg === k ? 'on' : '', text: t, onclick: (e) => { bg = k; $$('button', seg).forEach((b) => b.classList.remove('on')); e.target.classList.add('on'); } })));
  modal({ title: 'Page background', body: el('div', {}, el('p', { class: 'muted', text: 'Applies to this page for everyone in the room.' }), seg, el('label', { class: 'field', style: { marginTop: '14px' } }, el('span', { text: 'Background color' }), color), el('div', { class: 'pgroup' }, ...['#ffffff', '#fffbe6', '#e8f5e9', '#e3f2fd', '#1e1f26', '#0f172a'].map((c) => el('button', { class: 'sw', style: { background: c }, 'aria-label': c, onclick: () => { color.value = c; } })))),
    actions: [{ label: 'Cancel' }, { label: 'Apply', kind: 'primary', onClick: () => { board.setBg(bg, color.value); } }] });
}

// ───────────────────────── sidebar: tabs ─────────────────────────
let curTab = 'chat'; let unread = 0;
function showTab(t) {
  curTab = t;
  if (innerWidth <= 760) document.body.classList.add('sb-open'); else document.body.classList.remove('sb-collapsed');
  $$('#sidebar .tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  $$('#sidebar .pane').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + t));
  if (t === 'chat') { unread = 0; updateUnread(); const m = $('#msgs'); m.scrollTop = m.scrollHeight; }
}
app.showTab = showTab;
function chatVisible() { return curTab === 'chat' && !document.hidden && !document.body.classList.contains('sb-collapsed') && !(innerWidth <= 760 && !document.body.classList.contains('sb-open')); }
function updateUnread() { const b = $('#unread'); b.hidden = !unread; b.textContent = unread; }
app.toggleWide = () => { const w = document.body.classList.toggle('sb-wide'); document.documentElement.style.setProperty('--sbw', w ? Math.round(innerWidth * 0.7) + 'px' : (lsGet('st_sbw', 340) + 'px')); };

function showMenu(anchor, items) {
  $$('.menu').forEach((m) => m.remove());
  const menu = el('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it.hr) menu.append(el('hr')); else if (it.head) menu.append(el('div', { class: 'mhead', text: it.head }));
    else if (it.custom) menu.append(it.custom);
    else menu.append(el('button', { role: 'menuitem', class: it.danger ? 'danger' : '', disabled: it.disabled, icon: it.icon, text: it.label, onclick: () => { menu.remove(); it.onClick && it.onClick(); } }));
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect(); const mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = clamp(r.left, 8, innerWidth - mw - 8) + 'px';
  menu.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 6) : r.bottom + 6) + 'px';
  const close = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('pointerdown', close, true); } };
  setTimeout(() => document.addEventListener('pointerdown', close, true), 0);
  return menu;
}
app.showMenu = showMenu;

function buildSidebar() {
  $$('#sidebar .tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  const w = lsGet('st_sbw', 340); document.documentElement.style.setProperty('--sbw', w + 'px');
  const rs = $('#resizer');
  rs.addEventListener('pointerdown', (e) => {
    rs.setPointerCapture(e.pointerId); rs.classList.add('drag');
    const mv = (ev) => { const nw = clamp(innerWidth - ev.clientX, 260, Math.round(innerWidth * 0.75)); document.documentElement.style.setProperty('--sbw', nw + 'px'); lsSet('st_sbw', nw); document.body.classList.remove('sb-wide'); };
    const up = () => { rs.classList.remove('drag'); rs.removeEventListener('pointermove', mv); rs.removeEventListener('pointerup', up); };
    rs.addEventListener('pointermove', mv); rs.addEventListener('pointerup', up);
  });
  if (innerWidth <= 760) document.body.classList.remove('sb-open');
  buildChat(); buildPolls();
}

// ───────────────────────── chat ─────────────────────────
let replyTo = null, filter = 'all';
const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
function linkify(text) {
  const frag = document.createDocumentFragment(); const urls = [];
  text.split(URL_RE).forEach((part, i) => {
    if (i % 2) { const u = safeHref(part.replace(/[).,;!?]+$/, '')); const trail = part.slice(part.replace(/[).,;!?]+$/, '').length); if (u) { urls.push(u); frag.append(el('a', { href: u, target: '_blank', rel: 'noopener noreferrer nofollow', text: u }), trail); } else frag.append(part); } else frag.append(part);
  });
  return { frag, urls };
}
function msgEl(m) {
  const mine = m.from === state.me.id;
  const box = el('div', { class: 'msg' + (mine ? ' me' : ''), 'data-id': m.id });
  const acts = el('div', { class: 'acts' },
    el('button', { title: 'Reply', 'aria-label': 'Reply', icon: 'reply', onclick: () => setReply(m) }),
    el('button', { title: 'React', 'aria-label': 'React', icon: 'smile', onclick: (e) => reactMenu(e.currentTarget, m) }),
    el('button', { title: m.pinned ? 'Unpin' : 'Pin message', 'aria-label': 'Pin', icon: 'pin', onclick: () => net.send({ t: 'chatPin', id: m.id }) }),
    el('button', { title: 'Mark important', 'aria-label': 'Mark important', icon: 'star', onclick: () => net.send({ t: 'chatMark', id: m.id, field: 'important' }) }),
    el('button', { title: 'Copy message', 'aria-label': 'Copy', icon: 'copy', onclick: async () => toast((await copyText(m.text || (m.file && m.file.name) || '')) ? 'Copied' : 'Could not copy', 'ok', 1200) }));
  if (m.kind === 'question') acts.prepend(el('button', { title: m.status === 'answered' ? 'Mark unanswered' : 'Mark answered', 'aria-label': 'Toggle answered', icon: m.status === 'answered' ? 'undo' : 'check', onclick: () => net.send({ t: 'chatMark', id: m.id, field: 'status', value: m.status === 'answered' ? 'unanswered' : 'answered' }) }));
  box.append(acts, el('div', { class: 'mh' }, el('span', { class: 'dot', style: { background: m.color, width: '8px', height: '8px' } }), el('b', { text: m.name }), el('span', { text: fmtTime(m.ts) })));
  if (m.reply) box.append(el('div', { class: 'reply', text: `${m.reply.name}: ${m.reply.text}`, onclick: () => scrollToMsg(m.reply.id) }));
  const tags = el('div', { class: 'tags' });
  if (m.kind === 'question') tags.append(el('span', { class: 'tag q', icon: 'question', text: 'Question' }), el('span', { class: 'tag ' + (m.status === 'answered' ? 'ans' : ''), icon: m.status === 'answered' ? 'check' : null, text: m.status === 'answered' ? 'Answered' : 'Unanswered' }));
  if (m.important) tags.append(el('span', { class: 'tag imp', icon: 'star', text: 'Important' }));
  if (m.pinned) tags.append(el('span', { class: 'tag', icon: 'pin', text: 'Pinned' }));
  if (tags.children.length) box.append(tags);
  if (m.text) {
    const { frag, urls } = linkify(m.text);
    box.append(el('div', { class: 'body' }, frag));
    if (urls.length) box.append(el('div', { class: 'linkchip' }, el('button', { class: 'btn small', text: 'Open in panel', onclick: () => browser.open(urls[0]) }), el('button', { class: 'btn small', text: 'New tab', onclick: () => window.open(urls[0], '_blank', 'noopener,noreferrer') }), m.shared ? el('span', { class: 'muted', icon: 'megaphone', text: 'shared with everyone' }) : null));
  }
  if (m.file) {
    if (m.file.image) box.append(attImg(m.file), el('div', { class: 'linkchip' }, el('button', { class: 'btn small', text: 'Add to board', onclick: () => addUrlToBoard(m.file.url) })));
    else box.append(el('a', { class: 'filechip', href: mode === 'p2p' ? '#' : m.file.url, download: m.file.name, onclick: mode === 'p2p' ? (e) => { e.preventDefault(); downloadFile(m.file); } : null }, ic('file'), el('span', { text: m.file.name }), el('small', { class: 'muted', text: fmtBytes(m.file.size) })));
  }
  const rx = Object.entries(m.reactions || {});
  if (rx.length) box.append(el('div', { class: 'rx' }, ...rx.map(([e, ids]) => el('button', { class: ids.includes(state.me.id) ? 'mine' : '', title: ids.map((i) => (state.participants.get(i) || {}).name || '?').join(', '), icon: e, text: String(ids.length), onclick: () => net.send({ t: 'chatReact', id: m.id, emoji: e }) }))));
  return box;
}
function attImg(f) {
  const im = el('img', { class: 'att', alt: f.name, loading: 'lazy', onclick: () => lightbox(f.url) });
  app.fileUrl(f.url).then((u) => { im.src = u; }).catch(() => { im.alt = 'Image unavailable'; });
  return im;
}
async function downloadFile(f) { try { const u = await app.fileUrl(f.url); const a = el('a', { href: u, download: f.name }); document.body.append(a); a.click(); a.remove(); } catch { toast('That file is no longer available.', 'error'); } }
async function lightbox(url) { try { const src = await app.fileUrl(url); const b = el('div', { class: 'lightbox', onclick: () => b.remove() }, el('img', { src, alt: 'Shared image' })); document.body.append(b); } catch { toast('Image unavailable.', 'error'); } }
async function addUrlToBoard(url) {
  try { const blob = await (await fetch(await app.fileUrl(url))).blob(); await board.placeImage(new File([blob], 'shared.' + (blob.type.split('/')[1] || 'png'), { type: blob.type })); toast('Added to the board', 'ok'); } catch { toast('Could not add that image.', 'error'); }
}
function matchesFilter(m) { return filter === 'all' || (filter === 'q' && m.kind === 'question') || (filter === 'pin' && m.pinned) || (filter === 'imp' && m.important); }
function renderChat(scroll) {
  const box = $('#msgs'); box.replaceChildren();
  if (!state.chat.length) box.append(el('div', { class: 'empty', id: 'chatEmpty', text: 'No messages yet. Say hello, or ask a question.' }));
  for (const m of state.chat) if (matchesFilter(m)) box.append(msgEl(m));
  renderPins(); if (scroll) box.scrollTop = box.scrollHeight;
}
function addMsgEl(m) {
  const box = $('#msgs'); const empty = $('#chatEmpty'); if (empty) empty.remove();
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  if (matchesFilter(m)) box.append(msgEl(m));
  if (near || m.from === state.me.id) box.scrollTop = box.scrollHeight;
  if (m.from !== state.me.id && !chatVisible()) { unread++; updateUnread(); }
  renderPins();
}
function sysMsg(text) { const box = $('#msgs'); if (!box) return; const e = $('#chatEmpty'); if (e) e.remove(); box.append(el('div', { class: 'msg sys', text: text + ' · ' + fmtTime(Date.now()) })); box.scrollTop = box.scrollHeight; }
function refreshMsg(m) { const old = $(`.msg[data-id="${m.id}"]`); if (old) { if (matchesFilter(m)) old.replaceWith(msgEl(m)); else old.remove(); } else if (matchesFilter(m)) renderChat(); }
function renderPins() {
  const pins = state.chat.filter((m) => m.pinned); const box = $('#pins'); box.hidden = !pins.length || filter === 'pin';
  box.replaceChildren(el('b', { icon: 'pin', text: 'Pinned' }), ...pins.map((m) => el('div', { text: m.name + ': ' + (m.text || m.file.name), title: m.text, onclick: () => scrollToMsg(m.id) })));
}
function scrollToMsg(id) { const e = $(`.msg[data-id="${id}"]`); if (e) { e.scrollIntoView({ block: 'center', behavior: 'smooth' }); e.animate([{ outline: '2px solid var(--accent)' }, { outline: '2px solid transparent' }], { duration: 1400 }); } }
function reactMenu(anchor, m) { showMenu(anchor, [{ custom: el('div', { class: 'emoji-row' }, ...MSG_EMOJIS.map((e) => el('button', { icon: e, title: e, 'aria-label': 'React ' + e, onclick: () => { net.send({ t: 'chatReact', id: m.id, emoji: e }); $$('.menu').forEach((x) => x.remove()); } }))) }]); }
function setReply(m) { replyTo = m; const r = $('#replying'); r.hidden = false; r.replaceChildren(el('span', { text: `Replying to ${m.name}: ${(m.text || m.file.name).slice(0, 50)}` }), el('button', { class: 'icon-btn', style: { width: '20px', height: '20px' }, icon: 'x', 'aria-label': 'Cancel reply', onclick: clearReply })); $('#chatInput').focus(); }
function clearReply() { replyTo = null; $('#replying').hidden = true; }
function sendChat() {
  const inp = $('#chatInput'); const text = inp.value.trim(); if (!text) return;
  if (!net.send({ t: 'chat', text, replyTo: replyTo && replyTo.id, kind: $('#askToggle').checked ? 'question' : 'msg' })) return toast('Not connected — message not sent.', 'error');
  inp.value = ''; inp.style.height = ''; clearReply(); $('#askToggle').checked = false;
}
function buildChat() {
  $('#sendBtn').onclick = sendChat;
  const inp = $('#chatInput');
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } });
  inp.addEventListener('input', () => { inp.style.height = 'auto'; inp.style.height = Math.min(120, inp.scrollHeight) + 'px'; });
  $('#attachBtn').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = async (e) => {
    for (const f of e.target.files) {
      try { const up = await app.upload(f, 'chat'); net.send({ t: 'chat', file: { url: up.url }, text: '', replyTo: replyTo && replyTo.id }); clearReply(); } catch (err) { toast(err.message, 'error'); }
    }
    e.target.value = '';
  };
  $$('#chatFilters button').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.f; $$('#chatFilters button').forEach((x) => x.classList.toggle('on', x === b)); renderChat(); }));
  const sb = $('#msgs'); sb.addEventListener('scroll', () => {});
  document.addEventListener('visibilitychange', () => { if (chatVisible()) { unread = 0; updateUnread(); } });
}

// ───────────────────────── people ─────────────────────────
function renderPeople() {
  const box = $('#plist'); if (!box) return; box.replaceChildren();
  const list = [...state.participants.values()].sort((a, b) => (b.owner - a.owner) || (b.online - a.online) || a.name.localeCompare(b.name));
  const online = list.filter((p) => p.online).length;
  $('#pcount').textContent = online || 1;
  box.append(el('div', { class: 'muted', style: { padding: '2px 8px 8px', fontSize: '13px' }, text: `${online} online · ${list.length - online} offline` }));
  for (const p of list) {
    const me = state.me && p.id === state.me.id;
    box.append(el('div', { class: 'prow' }, el('span', { class: 'dot', style: { background: p.color, opacity: p.online ? 1 : 0.35 } }),
      el('span', { class: 'nm' + (p.online ? '' : ' off'), text: p.name + (me ? ' (you)' : '') }),
      p.owner ? el('span', { class: 'lab', title: 'Room creator', icon: 'crown', text: 'Owner' }) : null,
      p.role ? el('span', { class: 'lab', text: p.role === 'teacher' ? 'Teacher' : 'Student' }) : null,
      el('span', { class: 'muted', style: { fontSize: '12px' }, text: p.online ? 'online' : 'offline' }),
      me ? el('button', { class: 'btn small', text: 'Rename', onclick: renameMe }) : null,
      isOwner() && !p.owner ? el('button', { class: 'btn small danger-ghost', text: 'Remove', onclick: async () => { if (await confirmBox('Remove participant?', `Remove ${p.name}? They won't be able to rejoin this room.`, 'Remove', true)) net.send({ t: 'kick', id: p.id }); } }) : null));
  }
  box.append(el('div', { class: 'warn-box', style: { margin: '14px 6px' } }, 'Room contents are temporary and live only in server memory. They disappear when the room closes, expires, or the server restarts.'));
}
async function renameMe() { const n = await promptBox('Change display name', 'Display name', state.me.name); if (n) { lsSet('st_name', n); state.me.name = n; net.send({ t: 'rename', name: n }); } }
$('#peopleBtn').onclick = () => showTab('people');

// ───────────────────────── polls ─────────────────────────
function buildPolls() {
  const p = $('#pane-polls'); p.replaceChildren(el('div', { class: 'polls', id: 'pollList' }), el('div', { class: 'composer' }, el('button', { class: 'btn primary', style: { width: '100%' }, icon: 'plus', text: 'New poll', onclick: newPollDialog })));
}
function renderPolls() {
  const box = $('#pollList'); if (!box) return; box.replaceChildren();
  if (!state.polls.length) box.append(el('div', { class: 'empty', text: 'No polls yet. Start a quick informal poll — e.g. “Should we take a break?”' }));
  for (const poll of [...state.polls].reverse()) {
    const counts = poll.options.map((_, i) => Object.values(poll.votes).filter((v) => v === i).length); const total = counts.reduce((a, b) => a + b, 0); const mine = poll.votes[state.me.id];
    box.append(el('div', { class: 'poll' }, el('h4', { text: poll.q }),
      ...poll.options.map((o, i) => el('button', { class: 'opt' + (mine === i ? ' mine' : ''), disabled: poll.closed, onclick: () => net.send({ t: 'pollVote', id: poll.id, idx: i }) }, el('div', { class: 'bar', style: { width: (total ? (counts[i] / total) * 100 : 0) + '%' } }), el('span', {}, el('b', { text: o }), el('span', { text: `${counts[i]} (${total ? Math.round((counts[i] / total) * 100) : 0}%)` })))),
      el('div', { class: 'muted', style: { fontSize: '12px', display: 'flex', justifyContent: 'space-between' } }, el('span', { text: `${total} vote${total === 1 ? '' : 's'}${poll.closed ? ' · closed' : ''}` }), !poll.closed && (poll.by === state.me.id || isOwner()) ? el('button', { class: 'btn small', text: 'Close poll', onclick: () => net.send({ t: 'pollClose', id: poll.id }) }) : null)));
  }
}
function newPollDialog() {
  const q = el('input', { class: 'input', maxlength: 140, placeholder: 'Ask the group…' });
  const opts = el('textarea', { class: 'input', rows: 4, placeholder: 'One option per line (2–8)' });
  const tpl = [['Take a break?', 'Should we take a break?', 'Yes\nNo'], ['Understand?', 'Does everyone understand?', 'Yes\nNot yet\nNeed more time'], ['Next topic', 'Which topic should we study?', 'Topic A\nTopic B']];
  modal({ title: 'New poll', body: el('div', {}, el('div', { class: 'pgroup', style: { flexWrap: 'wrap', marginBottom: '12px' } }, ...tpl.map(([l, a, b]) => el('button', { class: 'btn small', text: l, onclick: () => { q.value = a; opts.value = b; } }))), el('label', { class: 'field' }, el('span', { text: 'Question' }), q), el('label', { class: 'field' }, el('span', { text: 'Options' }), opts), el('p', { class: 'muted', text: 'An informal poll — not a quiz. Everyone can vote and see results.' })),
    actions: [{ label: 'Cancel' }, { label: 'Start poll', kind: 'primary', onClick: () => { const o = opts.value.split('\n').map((s) => s.trim()).filter(Boolean); if (!q.value.trim() || o.length < 2) { toast('Enter a question and at least two options.', 'warn'); return false; } net.send({ t: 'pollNew', q: q.value, options: o }); showTab('polls'); } }] });
}

// ───────────────────────── timer / reactions ─────────────────────────
const fmtT = (s) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
function remaining() { const t = state.timer; if (!t) return 0; return t.running ? Math.max(0, Math.ceil((t.endsAt - (Date.now() + state.tOffset)) / 1000)) : t.remaining; }
let doneFor = 0;
function renderTimer() {
  const t = state.timer; if (!t) return; const r = remaining();
  $('#timerLabel').textContent = t.running || r !== t.duration ? fmtT(r) : 'Timer';
  const big = $('#timerBig'); if (big) { big.textContent = fmtT(r); { const b = $('#timerStart'); b.classList.add('has-ic'); b.replaceChildren(...(t.running ? [ic('pause'), 'Pause'] : r === 0 ? ['Done'] : [ic('play'), 'Start'])); } $('#timerStart').disabled = r === 0 && !t.running; $$('#timerModes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === t.mode)); }
  if (t.running && r === 0 && doneFor !== t.endsAt) { doneFor = t.endsAt; toast('Time is up!', 'ok', 6000); beep(); }
}
setInterval(renderTimer, 250);
function beep() { try { const c = new (window.AudioContext || window.webkitAudioContext)(); const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.35); } catch {} }
function timerDialog() {
  const big = el('div', { class: 'timer-big', id: 'timerBig' });
  const modes = el('div', { class: 'timer-modes', id: 'timerModes' }, ...[['focus', 'Focus 25'], ['short', 'Short break 5'], ['long', 'Long break 15']].map(([k, l]) => el('button', { class: 'btn small', 'data-mode': k, text: l, onclick: () => net.send({ t: 'timer', action: 'set', mode: k }) })));
  const cm = el('input', { class: 'input', type: 'number', min: 1, max: 360, value: 10, style: { width: '84px' } });
  modal({ title: 'Focus timer (shared with the room)', body: el('div', {}, big, modes, el('div', { class: 'timer-modes' }, el('span', { class: 'muted', text: 'Custom (minutes):' }), cm, el('button', { class: 'btn small', text: 'Set', onclick: () => net.send({ t: 'timer', action: 'set', mode: 'custom', duration: clamp(+cm.value || 10, 1, 360) * 60 }) })),
    el('div', { class: 'timer-modes' }, el('button', { class: 'btn primary', id: 'timerStart', onclick: () => net.send({ t: 'timer', action: state.timer.running ? 'pause' : 'start' }) }), el('button', { class: 'btn', icon: 'undo', text: 'Reset', onclick: () => net.send({ t: 'timer', action: 'reset' }) })), el('p', { class: 'muted', style: { textAlign: 'center' }, text: 'Everyone in the room sees the same timer.' })),
    actions: [{ label: 'Close' }] });
  renderTimer();
}
function showReaction(emoji, name) {
  const e = el('div', { class: 'float-react r-' + emoji, style: { left: 8 + Math.random() * 78 + '%' } }, ic(emoji), el('small', { text: name })); $('#reactions').append(e); setTimeout(() => e.remove(), 2700);
}

// ───────────────────────── bottom bar / owner / export ─────────────────────────
function updateOwnerBtn() { const b = $('#ownerBtn'); if (b) b.hidden = !isOwner(); }
function buildBottom() {
  $('#notesBtn').onclick = () => notes.openNotes(); $('#scratchBtn').onclick = () => notes.openScratchpad();
  $('#timerBtn').onclick = timerDialog;
  $('#reactBtn').onclick = (e) => showMenu(e.currentTarget, [{ custom: el('div', { class: 'emoji-row' }, ...EMOJIS.map((x) => el('button', { icon: x, title: x, 'aria-label': 'React ' + x, onclick: () => { net.send({ t: 'react', emoji: x }); showReaction(x, 'You'); } }))) }]);
  $('#exportBtn').onclick = (e) => showMenu(e.currentTarget, [{ head: 'Export the whiteboard' },
    { icon: 'image', label: 'Current page as PNG', onClick: () => notes.exportPng() }, { icon: 'file', label: 'Whole board as PDF', onClick: () => notes.quickExport('pdf', 'all') }, { icon: 'note', label: 'Whole board as Word (.docx)', onClick: () => notes.quickExport('docx', 'all') },
    { icon: 'file', label: 'Current page as PDF', onClick: () => notes.quickExport('pdf', 'page') }, { icon: 'note', label: 'Current page as Word (.docx)', onClick: () => notes.quickExport('docx', 'page') }, { hr: true }, { icon: 'note', label: 'Open Notes (save, edit, search)…', onClick: () => notes.openNotes() }]);
  const fs = $('#fsBtn');
  fs.onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(() => toast('Full screen is not available here.', 'warn')); };
  document.addEventListener('fullscreenchange', () => { $('#fsLabel').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen'; });
  $('#sbToggle').onclick = () => { if (innerWidth <= 760) document.body.classList.toggle('sb-open'); else document.body.classList.toggle('sb-collapsed'); if (chatVisible()) { unread = 0; updateUnread(); } };
  $('#codeBtn').onclick = async () => toast((await copyText(roomId.toUpperCase())) ? 'Room code copied' : 'Could not copy', 'ok');
  const link = () => location.origin + '/r/' + roomId;
  $('#copyLink').onclick = async () => toast((await copyText(link())) ? 'Invitation link copied' : 'Could not copy', 'ok');
  $('#shareBtn').onclick = async (e) => {
    const data = { title: 'Join my study room on StudyTogether', text: `Join “${state.room.name}” — code ${roomId.toUpperCase()}`, url: link() };
    if (navigator.share) { try { await navigator.share(data); return; } catch (err) { if (err && err.name === 'AbortError') return; } }
    showMenu(e.currentTarget, [{ head: 'Share this room' }, { label: 'Copy invitation link', onClick: async () => toast((await copyText(link())) ? 'Link copied' : 'Could not copy', 'ok') }, { label: 'Copy room code', onClick: async () => toast((await copyText(roomId.toUpperCase())) ? 'Code copied' : 'Could not copy', 'ok') },
      { label: 'Share via email', onClick: () => window.open('mailto:?subject=' + encodeURIComponent(data.title) + '&body=' + encodeURIComponent(data.text + '\n' + data.url)) }, { label: 'Share via WhatsApp', onClick: () => window.open('https://wa.me/?text=' + encodeURIComponent(data.text + ' ' + data.url), '_blank', 'noopener') }]);
  };
  $('#ownerBtn').onclick = (e) => {
    const r = state.room;
    showMenu(e.currentTarget, [{ head: 'Only you (the creator) can do these' },
      { icon: r.boardLocked ? 'unlock' : 'lock', label: r.boardLocked ? 'Unlock Board' : 'Lock Board', onClick: () => net.send({ t: 'lockBoard', value: !r.boardLocked }) },
      { icon: r.locked ? 'unlock' : 'lock', label: r.locked ? 'Unlock Room' : 'Lock Room (no new joiners)', onClick: () => net.send({ t: 'lockRoom', value: !r.locked }) },
      { icon: 'broom', label: 'Clear Entire Board…', danger: true, onClick: async () => { if (await confirmBox('Clear the entire board?', 'This removes everything on ALL pages for EVERYONE in the room and cannot be undone.', 'Clear board', true)) net.send({ t: 'clearBoard' }); } },
      { hr: true }, { icon: 'people', label: 'Manage participants', onClick: () => showTab('people') },
      { icon: 'ban', label: 'Close Room…', danger: true, onClick: async () => { if (await confirmBox('Close this room?', 'Everyone will be disconnected and the room contents will be deleted.', 'Close room', true)) net.send({ t: 'closeRoom' }); } }]);
  };
  $('#leaveBtn').onclick = async () => { if (await confirmBox('Leave this room?', isOwner() ? (mode === 'p2p' ? 'Your browser hosts this room. While you are away nobody can join or sync; you can come back with this browser and the room will be restored. Use Room controls → Close Room to end it for everyone.' : 'You can come back with this browser while the room exists. Use Room controls → Close Room to end it for everyone.') : 'You can rejoin with the invitation link while the room exists.', 'Leave')) { net.close(); if (!isOwner()) { try { sessionStorage.removeItem('st_tok_' + roomId); } catch {} } location.href = '/'; } };
}

// ───────────────────────── uploads, paste, shortcuts ─────────────────────────
async function prepImage(file) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file); const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size < 700 * 1024 && ['image/png', 'image/jpeg'].includes(file.type)) return file;
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((r) => cv.toBlob(r, type, 0.86));
    return blob && (blob.size < file.size || k < 1) ? new File([blob], file.name.replace(/\.\w+$/, '') + (type === 'image/png' ? '.png' : '.jpg'), { type }) : file;
  } catch { return file; }
}
app.upload = async (file, purpose) => {
  const f = await prepImage(file);
  const maxMb = 6; if (f.size > maxMb * 1048576) throw new Error(`File too large (max ${maxMb} MB).`);
  toast('Uploading…', 'info', 8000);
  if (mode === 'p2p') {
    const data = new Uint8Array(await f.arrayBuffer());
    let m; try { m = await net.request({ t: 'upload', name: f.name || 'file', purpose, data }); } catch (e) { throw new Error(e.message || 'Upload failed — check your connection.'); }
    if (m.t === 'uploadErr') throw new Error(m.error || 'Upload failed');
    files.remember && files.remember(m.url, new Blob([data], { type: m.type }));
    return { url: m.url, name: m.name, type: m.type, size: m.size, image: m.image };
  }
  const tok = lsGet('st_owner_' + roomId) || ssGet('st_tok_' + roomId);
  let res;
  try { res = await fetch(`/api/rooms/${roomId}/upload`, { method: 'POST', headers: { 'x-token': tok || '', 'x-filename': encodeURIComponent(f.name || 'file'), 'x-purpose': purpose, 'Content-Type': 'application/octet-stream' }, body: f }); } catch { throw new Error('Upload failed — check your connection.'); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'Upload failed');
  return j;
};
function bindGlobal() {
  $('#imgInput').onchange = (e) => { [...e.target.files].slice(0, 5).forEach((f, i) => { const c = board.viewCenter(); board.placeImage(f, { x: c.x + i * 30, y: c.y + i * 30 }); }); e.target.value = ''; };
  const inField = (e) => { const t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); };
  document.addEventListener('paste', (e) => {
    if (inField(e) || document.querySelector('.modal-back')) return;
    const items = [...(e.clipboardData ? e.clipboardData.items : [])]; const imgs = items.filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
    if (imgs.length) { e.preventDefault(); if (!app.canEdit()) return toast('The board is locked.', 'warn'); imgs.forEach((f, i) => { const c = board.viewCenter(); board.placeImage(f, { x: c.x + i * 30, y: c.y + i * 30 }); }); return; }
    const txt = e.clipboardData && e.clipboardData.getData('text/plain');
    if (txt && app.canEdit()) { e.preventDefault(); pasteText(txt); }
  });
  document.addEventListener('copy', (e) => { if (inField(e) || document.querySelector('.modal-back')) return; if (board.sel.size && board.copy()) { e.preventDefault(); e.clipboardData.setData('text/plain', 'studytogether:' + JSON.stringify(board.clip)); } });
  document.addEventListener('cut', (e) => { if (inField(e) || !app.canEdit()) return; if (board.sel.size && board.copy()) { e.preventDefault(); e.clipboardData.setData('text/plain', 'studytogether:' + JSON.stringify(board.clip)); board.deleteSelection(); } });
  window.addEventListener('keydown', (e) => {
    if (inField(e) || document.querySelector('.modal-back')) return;
    const mod = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? board.redoOp() : board.undo(); }
    else if (mod && k === 'y') { e.preventDefault(); board.redoOp(); }
    else if (mod && k === 'a') { e.preventDefault(); if (app.canEdit()) board.selectAll(); }
    else if (mod && k === 'd') { e.preventDefault(); if (app.canEdit()) board.duplicate(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { if (board.sel.size && app.canEdit()) { e.preventDefault(); board.deleteSelection(); } }
    else if (e.key === 'Escape') { board.setSel([]); if (board.tool !== 'select') board.setTool('select'); }
    else if (!mod && !e.altKey) {
      const map = { v: 'select', h: 'pan', p: 'pen', n: 'pencil', m: 'highlighter', e: 'eraser', t: 'text', s: 'shape', l: 'line', a: 'arrow', k: 'sticky' };
      if (map[k]) { if (!app.canEdit() && !['select', 'pan'].includes(map[k])) return; e.preventDefault(); board.setTool(map[k]); }
      else if (k === 'i') { e.preventDefault(); if (app.canEdit()) $('#imgInput').click(); }
      else if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(k) && board.sel.size && app.canEdit()) {
        e.preventDefault(); const st = e.shiftKey ? 10 : 1; const dx = k === 'arrowleft' ? -st : k === 'arrowright' ? st : 0, dy = k === 'arrowup' ? -st : k === 'arrowdown' ? st : 0;
        const ops = [], inv = []; for (const o of board.selObjs()) { if (o.type === 'line') { inv.push(board.updOp(o, { p: [...o.p] })); board.shift(o, dx, dy); ops.push(board.updOp(o, { p: [...o.p] })); } else { inv.push(board.updOp(o, { x: o.x, y: o.y })); o.x += dx; o.y += dy; ops.push(board.updOp(o, { x: o.x, y: o.y })); } }
        net.send({ t: 'op', ops }); board.push(ops, inv); board.invalidate();
      }
    }
  });
  document.addEventListener('themechange', () => board.invalidate());
  window.addEventListener('beforeunload', (e) => { if (isOwner() && state.pages.some((p) => p.objects.length)) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('resize', () => { board.resize(); if (innerWidth > 760) document.body.classList.remove('sb-open'); });
}

boot();
