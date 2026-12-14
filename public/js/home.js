import { $, el, lsGet, lsSet, initTheme, modal, toast, ICON, fmtDate, hydrateIcons } from './util.js';
import { getMode } from './backend.js';
import { newRoomId, token } from './roomcore.mjs';

initTheme(); hydrateIcons();
for (const id of ['logo', 'logo2']) $('#' + id).innerHTML = ICON.logo;
$('#yr').textContent = new Date().getFullYear();
const mail = (window.ST_CONFIG || {}).contactEmail;
$('#contactText').innerHTML = mail ? '' : 'Contact details have not been configured for this installation yet.';
if (mail) { const a = el('a', { href: 'mailto:' + mail, text: mail }); $('#contactText').append('Reach us at ', a, '.'); }

const saved = () => ({ name: lsGet('st_name', ''), role: lsGet('st_role', '') });

function recent() {
  const list = lsGet('st_recent', []);
  const box = $('#recent'); box.replaceChildren();
  $('#recentSec').hidden = !list.length;
  for (const r of list) {
    box.append(el('a', { href: '/r/' + r.id }, el('div', { class: 'card' }, el('h3', { text: r.name }), el('p', { text: (r.subject ? r.subject + ' · ' : '') + r.id.toUpperCase() }), el('p', { text: (r.owner ? 'You created this · ' : '') + fmtDate(r.ts) }))));
  }
}
recent();
// drop recent rooms that no longer exist
(async () => {
  if ((await getMode()) !== 'server') return; // in peer-to-peer mode there is no server to ask
  const list = lsGet('st_recent', []); const keep = [];
  for (const r of list) { try { const x = await fetch('/api/rooms/' + r.id); if (x.ok) keep.push(r); } catch { keep.push(r); } }
  if (keep.length !== list.length) { lsSet('st_recent', keep); recent(); }
})();

function openCreate() {
  const s = saved();
  const f = {
    name: el('input', { class: 'input', maxlength: 60, placeholder: 'e.g. Physics Study Group', required: true }),
    subject: el('input', { class: 'input', maxlength: 60, placeholder: 'e.g. Mechanics (optional)', list: 'subj' }),
    me: el('input', { class: 'input', maxlength: 30, value: s.name, placeholder: 'e.g. Alex', required: true }),
    role: el('select', { class: 'input' }, el('option', { value: '', text: 'Not specified' }), el('option', { value: 'student', text: 'Student' }), el('option', { value: 'teacher', text: 'Teacher' })),
  };
  f.role.value = s.role || '';
  const dl = el('datalist', { id: 'subj' }, ...['Physics', 'Mathematics', 'Biology', 'Chemistry', 'General Study', 'Computer Science'].map((v) => el('option', { value: v })));
  const body = el('form', { onsubmit: (e) => e.preventDefault() },
    el('label', { class: 'field' }, el('span', { text: 'Room name' }), f.name),
    el('label', { class: 'field' }, el('span', { text: 'Subject (optional)' }), f.subject, dl),
    el('label', { class: 'field' }, el('span', { text: 'Your display name' }), f.me),
    el('label', { class: 'field' }, el('span', { text: 'Your role (optional)' }), f.role));
  const m = modal({ title: 'Create a study room', body, actions: [
    { label: 'Cancel' },
    { label: 'Create room', kind: 'primary', close: false, onClick: async (box, close) => {
      if (!f.name.value.trim() || !f.me.value.trim()) { toast('Please enter a room name and your display name.', 'warn'); return false; }
      try {
        let j;
        if ((await getMode()) === 'p2p') { // the room is created inside this browser; the room page starts hosting it
          j = { id: newRoomId(), token: token(24) };
          lsSet('st_hostinit_' + j.id, { name: f.name.value.trim(), subject: f.subject.value.trim() });
        } else {
          const r = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: f.name.value, subject: f.subject.value }) });
          j = await r.json(); if (!r.ok) throw new Error(j.error || 'Could not create the room');
        }
        lsSet('st_name', f.me.value.trim()); lsSet('st_role', f.role.value);
        lsSet('st_owner_' + j.id, j.token);
        const rec = lsGet('st_recent', []).filter((x) => x.id !== j.id); rec.unshift({ id: j.id, name: f.name.value.trim(), subject: f.subject.value.trim(), ts: Date.now(), owner: true }); lsSet('st_recent', rec.slice(0, 8));
        location.href = '/r/' + j.id;
      } catch (e) { toast(e.message, 'error'); return false; }
    } },
  ] });
  body.addEventListener('keydown', (e) => { if (e.key === 'Enter') m.box.querySelector('.btn.primary').click(); });
}
function codeFrom(v) {
  v = String(v || '').trim();
  try { const u = new URL(v); const m = /\/r\/([a-z0-9-]+)/i.exec(u.pathname); if (m) v = m[1]; } catch {}
  return v.toLowerCase().replace(/[^a-z0-9]/g, '');
}
function openJoin() {
  const s = saved();
  const f = {
    code: el('input', { class: 'input', placeholder: 'abcd-efgh or paste the invitation link', autocomplete: 'off' }),
    me: el('input', { class: 'input', maxlength: 30, value: s.name, placeholder: 'e.g. Sam' }),
    role: el('select', { class: 'input' }, el('option', { value: '', text: 'Not specified' }), el('option', { value: 'student', text: 'Student' }), el('option', { value: 'teacher', text: 'Teacher' })),
  };
  f.role.value = s.role || '';
  const body = el('form', { onsubmit: (e) => e.preventDefault() },
    el('label', { class: 'field' }, el('span', { text: 'Room code or invitation link' }), f.code),
    el('label', { class: 'field' }, el('span', { text: 'Your display name' }), f.me),
    el('label', { class: 'field' }, el('span', { text: 'Your role (optional)' }), f.role));
  const m = modal({ title: 'Join a study room', body, actions: [
    { label: 'Cancel' },
    { label: 'Join room', kind: 'primary', close: false, onClick: async () => {
      const c = codeFrom(f.code.value);
      if (c.length !== 8) { toast('That does not look like a valid room code.', 'warn'); return false; }
      if (!f.me.value.trim()) { toast('Please enter your display name.', 'warn'); return false; }
      try {
        let id = c.slice(0, 4) + '-' + c.slice(4);
        if ((await getMode()) === 'server') {
          const r = await fetch('/api/rooms/' + c);
          const j = await r.json();
          if (!r.ok || !j.exists) { toast('No room found with that code. It may have expired.', 'error'); return false; }
          if (j.locked && !lsGet('st_owner_' + j.id)) { toast('This room is locked by its owner.', 'warn'); return false; }
          id = j.id;
        }
        lsSet('st_name', f.me.value.trim()); lsSet('st_role', f.role.value);
        location.href = '/r/' + id;
      } catch { toast('Could not reach the server.', 'error'); return false; }
    } },
  ] });
  body.addEventListener('keydown', (e) => { if (e.key === 'Enter') m.box.querySelector('.btn.primary').click(); });
}
for (const id of ['navCreate', 'heroCreate']) $('#' + id).addEventListener('click', openCreate);
$('#heroJoin').addEventListener('click', openJoin);
if (location.hash === '#create') openCreate();
if (location.hash === '#join') openJoin();
