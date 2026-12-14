// Private notes (IndexedDB), scratchpad (localStorage) and PDF / DOCX / PNG export. Nothing here is sent to the server.
import { $, el, uid, lsGet, lsSet, toast, modal, confirmBox, fmtDate, debounce, clone } from './util.js';
import { files } from './backend.js';

// ───────── IndexedDB ─────────
const DB = () => new Promise((res, rej) => {
  const r = indexedDB.open('studytogether', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('notes', { keyPath: 'id' });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const tx = async (mode, fn) => { const db = await DB(); return new Promise((res, rej) => { const t = db.transaction('notes', mode); const out = fn(t.objectStore('notes')); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }); };
const allNotes = () => tx('readonly', (s) => s.getAll());
const putNote = (n) => tx('readwrite', (s) => s.put(n));
const delNote = (id) => tx('readwrite', (s) => s.delete(id));

// ───────── helpers ─────────
function download(blob, name) { const a = el('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }
const safeName = (s) => (s || 'notes').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 60) || 'notes';
const blobToDataURL = (b) => new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
const imgSize = (src) => new Promise((r) => { const i = new Image(); i.onload = () => r({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => r({ w: 400, h: 300 }); i.src = src; });
async function urlToBlock(url, type = 'image') {
  const blob = await (await fetch(await files.resolve(url))).blob();
  let data = await blobToDataURL(blob);
  const s = await imgSize(data);
  if (!/^data:image\/(png|jpeg)/.test(data)) { // gif/webp → png for PDF/DOCX compatibility
    const cv = document.createElement('canvas'); cv.width = s.w; cv.height = s.h; cv.getContext('2d').drawImage(await createImageBitmap(blob), 0, 0); data = cv.toDataURL('image/png');
  }
  return { type, data, w: s.w, h: s.h };
}
const canvasBlock = (cv, type = 'drawing') => ({ type, data: cv.toDataURL('image/png'), w: cv.width, h: cv.height });
const needsRaster = (t) => /[^\u0000-ÿ‘’“”–—•…]/.test(t);
function rasterText(text, widthPx, { size = 11, bold = false } = {}) { // for scripts jsPDF's built-in fonts cannot draw (Urdu, Arabic, math symbols…)
  const sc = 2, f = size * 1.3333 * sc, W = widthPx * sc; const cv = document.createElement('canvas'); const ctx = cv.getContext('2d');
  const font = `${bold ? 'bold ' : ''}${f}px system-ui, "Noto Nastaliq Urdu", "Segoe UI", sans-serif`; ctx.font = font;
  const rtl = /[֐-ࣿ]/.test(text); const lines = [];
  for (const para of text.split('\n')) { let cur = ''; for (const w of para.split(/(\s+)/)) { if (ctx.measureText(cur + w).width > W && cur) { lines.push(cur.trim()); cur = w.trimStart(); } else cur += w; } lines.push(cur); }
  const lh = f * 1.5; cv.width = W; cv.height = Math.ceil(lines.length * lh + 6);
  ctx.font = font; ctx.fillStyle = '#111'; ctx.textBaseline = 'top'; ctx.direction = rtl ? 'rtl' : 'ltr'; ctx.textAlign = rtl ? 'right' : 'left';
  lines.forEach((l, i) => ctx.fillText(l, rtl ? W : 0, i * lh + 3));
  return cv;
}
function loadScript(src) { return new Promise((res, rej) => { if ([...document.scripts].some((s) => s.src.endsWith(src))) return res(); const s = el('script', { src }); s.onload = res; s.onerror = () => rej(new Error('Could not load export library')); document.head.append(s); }); }

// ───────── exporters ─────────
export async function exportPDF(title, meta, blocks) {
  await loadScript('/vendor/jspdf.js');
  const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
  const PW = doc.internal.pageSize.getWidth(), PH = doc.internal.pageSize.getHeight(), M = 48, CW = PW - M * 2; let y = M;
  const need = (h) => { if (y + h > PH - M) { doc.addPage(); y = M; } };
  const para = (text, size, bold, hl) => {
    if (needsRaster(text)) { const cv = rasterText(text, CW * 1.0 / 0.75 * 0.75, { size, bold }); const h = cv.height / 2 * 0.75; need(Math.min(h, PH - 2 * M)); if (hl) { doc.setFillColor(255, 243, 163); doc.rect(M - 3, y - 2, CW + 6, h + 4, 'F'); } doc.addImage(cv.toDataURL('image/png'), 'PNG', M, y, cv.width / 2 * 0.75, h); y += h + 6; return; }
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size);
    for (const ln of doc.splitTextToSize(text, CW)) { need(size * 1.45); if (hl) { doc.setFillColor(255, 243, 163); doc.rect(M - 2, y - size * 0.85, CW + 4, size * 1.4, 'F'); } doc.setTextColor(20); doc.text(ln, M, y); y += size * 1.45; }
    y += 4;
  };
  para(title, 22, true); doc.setTextColor(110); para(meta, 10, false); y += 6;
  for (const b of blocks) {
    if (b.type === 'heading') { y += 8; para(b.text, 15, true); }
    else if (b.type === 'text') para(b.text, 11, false, b.hl);
    else if (b.type === 'comment') para('Comment: ' + b.text, 10.5, false, true);
    else if (b.data) { let w = Math.min(CW, b.w * 0.75), h = w * b.h / b.w; if (h > PH - 2 * M) { h = PH - 2 * M; w = h * b.w / b.h; } need(h + 6); doc.addImage(b.data, 'PNG', M, y, w, h); y += h + 10; }
  }
  doc.save(safeName(title) + '.pdf');
}
export async function exportDOCX(title, meta, blocks) {
  await loadScript('/vendor/docx.js');
  const D = window.docx; const kids = [];
  kids.push(new D.Paragraph({ heading: D.HeadingLevel.TITLE, children: [new D.TextRun({ text: title })] }), new D.Paragraph({ children: [new D.TextRun({ text: meta, color: '666666', size: 20 })] }));
  const rtl = (t) => /[֐-ࣿ]/.test(t);
  for (const b of blocks) {
    if (b.type === 'heading') kids.push(new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, spacing: { before: 280 }, children: [new D.TextRun({ text: b.text })] }));
    else if (b.type === 'text' || b.type === 'comment') {
      const lines = b.text.split('\n');
      kids.push(new D.Paragraph({ bidirectional: rtl(b.text), children: lines.flatMap((l, i) => [new D.TextRun({ text: (b.type === 'comment' && i === 0 ? 'Comment: ' : '') + l, highlight: b.hl || b.type === 'comment' ? 'yellow' : undefined, break: i ? 1 : 0, rightToLeft: rtl(b.text) })]) }));
    } else if (b.data) {
      const w = Math.min(560, b.w), h = Math.round(w * b.h / b.w); const bin = atob(b.data.split(',')[1]); const u8 = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      kids.push(new D.Paragraph({ children: [new D.ImageRun({ data: u8, type: b.data.startsWith('data:image/jpeg') ? 'jpg' : 'png', transformation: { width: w, height: h } })] }));
    }
  }
  const doc = new D.Document({ sections: [{ children: kids }] });
  download(await D.Packer.toBlob(doc), safeName(title) + '.docx');
}
const runExport = async (fmt, title, meta, blocks) => { try { await (fmt === 'pdf' ? exportPDF : exportDOCX)(title, meta, blocks); toast('Download started', 'ok'); } catch (e) { console.error(e); toast('Export failed: ' + e.message, 'error'); } };

// ───────── module ─────────
export function initNotes(app) {
  const { state } = app; const board = () => app.board;

  async function capture({ pageIds, objectIds }) {
    const blocks = [];
    for (const p of state.pages.filter((x) => pageIds.includes(x.id))) {
      let objs = p.objects.filter((o) => !o.live); if (objectIds) objs = objs.filter((o) => objectIds.has(o.id));
      if (!objs.length) continue;
      blocks.push({ type: 'heading', text: 'Page: ' + p.name });
      const texts = objs.filter((o) => o.type === 'text' || o.type === 'sticky').sort((a, b) => a.y - b.y || a.x - b.x);
      for (const t of texts) if ((t.text || '').trim()) blocks.push({ type: 'text', text: t.text, hl: t.type === 'sticky' });
      for (const im of objs.filter((o) => o.type === 'image')) { try { blocks.push(await urlToBlock(im.src, 'image')); } catch {} }
      const cv = await board().snapshot(p, { objects: objs, only: ['stroke', 'line', 'shape'], scale: 1.5, maxPx: 1800 });
      if (cv) blocks.push(canvasBlock(cv, 'drawing'));
    }
    return blocks;
  }
  const meta = () => `${state.room.name}${state.room.subject ? ' · ' + state.room.subject : ''} · ${fmtDate(Date.now())}`;
  const pagesFor = (scope) => (scope === 'page' ? [state.activePage] : state.pages.map((p) => p.id));

  async function quickExport(fmt, scope) {
    toast('Preparing…', 'info', 1500);
    const blocks = await capture({ pageIds: pagesFor(scope) });
    if (!blocks.length) return toast('Nothing on the board to export yet.', 'warn');
    await runExport(fmt, state.room.name, meta(), blocks);
  }
  async function exportPng() {
    const p = app.page(); const cv = await board().snapshot(p, { scale: 2, maxPx: 4000 });
    if (!cv) return toast('The page is empty.', 'warn');
    cv.toBlob((b) => download(b, safeName(state.room.name + ' ' + p.name) + '.png'));
  }

  // ───── notes manager ─────
  async function openNotes() {
    let list = (await allNotes().catch(() => [])) || []; let cur = null; let query = '';
    const listBox = el('div', { class: 'notes-list' }); const edit = el('div', { class: 'note-edit' });
    const search = el('input', { class: 'input', type: 'search', placeholder: 'Search notes…', 'aria-label': 'Search notes', oninput: (e) => { query = e.target.value.toLowerCase(); renderList(); } });
    const text = (n) => [n.title, n.section, n.roomName, n.subject, ...n.blocks.map((b) => b.text || '')].join(' ').toLowerCase();
    function renderList() {
      listBox.replaceChildren(search, el('button', { class: 'btn primary small', style: { width: '100%', margin: '8px 0' }, icon: 'plus', text: 'Save whiteboard as notes', onclick: saveDialog }));
      const shown = list.filter((n) => !query || text(n).includes(query)).sort((a, b) => b.updatedAt - a.updatedAt);
      if (!shown.length) listBox.append(el('div', { class: 'empty', text: list.length ? 'No notes match your search.' : 'No notes yet. Save the whiteboard to create your first private note.' }));
      const sections = [...new Set(shown.map((n) => n.section || ''))].sort();
      for (const s of sections) {
        if (sections.length > 1 || s) listBox.append(el('div', { class: 'muted', style: { fontSize: '12px', fontWeight: 700, margin: '8px 2px 4px' }, text: s || 'No section' }));
        for (const n of shown.filter((x) => (x.section || '') === s)) listBox.append(el('div', { class: 'nitem' + (cur && cur.id === n.id ? ' on' : ''), tabindex: 0, onclick: () => { cur = n; renderList(); renderEdit(); } }, el('b', { text: n.title }), el('small', { text: `${n.roomName} · ${fmtDate(n.updatedAt)}` })));
      }
    }
    const save = debounce(() => { if (cur) { cur.updatedAt = Date.now(); putNote(cur).catch(() => toast('Could not save locally (storage full?).', 'error')); } }, 400);
    function renderEdit() {
      if (!cur) return edit.replaceChildren(el('div', { class: 'empty' }, el('p', { text: 'Select a note to preview or edit it.' }), el('p', { class: 'muted', text: 'Notes are private to you and stored only in this browser (IndexedDB). Clearing browser data or switching device can remove them — download PDF/Word to keep a copy.' })));
      const n = cur;
      const title = el('input', { class: 'input', value: n.title, 'aria-label': 'Note title', style: { fontWeight: 700, fontSize: '17px' }, oninput: (e) => { n.title = e.target.value; save(); } });
      const sec = el('input', { class: 'input', value: n.section || '', placeholder: 'Section (e.g. Mechanics)', 'aria-label': 'Section', oninput: (e) => { n.section = e.target.value; save(); } });
      const blocks = el('div');
      const draw = () => {
        blocks.replaceChildren(...n.blocks.map((b, i) => {
          const ctl = el('div', { class: 'ctl' }, el('button', { class: 'icon-btn', title: 'Move up', icon: 'up', disabled: !i, onclick: () => { n.blocks.splice(i - 1, 0, n.blocks.splice(i, 1)[0]); save(); draw(); } }), el('button', { class: 'icon-btn', title: 'Move down', icon: 'down', disabled: i === n.blocks.length - 1, onclick: () => { n.blocks.splice(i + 1, 0, n.blocks.splice(i, 1)[0]); save(); draw(); } }),
            b.type === 'text' ? el('button', { class: 'icon-btn', title: 'Highlight', icon: 'mark', onclick: () => { b.hl = !b.hl; save(); draw(); } }) : null, el('button', { class: 'icon-btn', title: 'Delete block', icon: 'trash', onclick: () => { n.blocks.splice(i, 1); save(); draw(); } }));
          const body = b.data ? el('img', { src: b.data, alt: b.type === 'drawing' ? 'Diagram' : 'Image' }) : b.type === 'heading' ? el('input', { class: 'input', value: b.text, style: { fontWeight: 800 }, oninput: (e) => { b.text = e.target.value; save(); } }) : el('textarea', { class: 'input', rows: Math.min(8, (b.text || '').split('\n').length + 1), oninput: (e) => { b.text = e.target.value; save(); } }, b.text);
          if (b.type === 'text' || b.type === 'comment') body.value = b.text;
          return el('div', { class: 'nblock' + (b.hl ? ' hl' : '') }, body, ctl);
        }));
        if (!n.blocks.length) blocks.append(el('div', { class: 'empty', text: 'This note is empty.' }));
      };
      draw();
      const add = (type) => { n.blocks.push({ type, text: '' }); save(); draw(); };
      edit.replaceChildren(el('div', { style: { display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '8px', marginBottom: '8px' } }, title, sec),
        el('p', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 10px' }, text: `${n.roomName}${n.subject ? ' · ' + n.subject : ''} · saved ${fmtDate(n.createdAt)}` }), blocks,
        el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', margin: '10px 0' } }, el('button', { class: 'btn small', icon: 'plus', text: 'Heading', onclick: () => add('heading') }), el('button', { class: 'btn small', icon: 'plus', text: 'Text', onclick: () => add('text') }), el('button', { class: 'btn small', icon: 'plus', text: 'Personal comment', onclick: () => add('comment') })),
        el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, el('button', { class: 'btn primary', icon: 'download', text: 'Download PDF', onclick: () => runExport('pdf', n.title, `${n.roomName} · ${fmtDate(n.createdAt)}`, n.blocks) }), el('button', { class: 'btn primary', icon: 'download', text: 'Download Word (.docx)', onclick: () => runExport('docx', n.title, `${n.roomName} · ${fmtDate(n.createdAt)}`, n.blocks) }),
          el('button', { class: 'btn danger-ghost', text: 'Delete note', onclick: async () => { if (await confirmBox('Delete note?', 'This private note will be removed from this browser.', 'Delete', true)) { await delNote(n.id); list = list.filter((x) => x.id !== n.id); cur = null; renderList(); renderEdit(); } } })));
    }
    function saveDialog() {
      const title = el('input', { class: 'input', value: `${state.room.name} — ${new Date().toLocaleDateString()}` });
      const section = el('input', { class: 'input', placeholder: 'e.g. Mechanics (optional)', value: state.room.subject || '' });
      const comment = el('textarea', { class: 'input', rows: 3, placeholder: 'Add a personal comment (optional)' });
      let scope = 'all'; const radios = [['all', 'Entire whiteboard (all pages)'], ['page', 'Current page only'], ['pages', 'Choose pages…'], ['sel', 'Selected objects only']];
      const pageBoxes = el('div', { style: { margin: '6px 0 6px 22px', display: 'none' } }, ...state.pages.map((p) => el('label', { style: { display: 'block' } }, el('input', { type: 'checkbox', value: p.id, checked: true }), ' ' + p.name)));
      const rBox = el('div', {}, ...radios.map(([v, l]) => el('label', { style: { display: 'block', margin: '3px 0' } }, el('input', { type: 'radio', name: 'scope', value: v, checked: v === 'all', disabled: v === 'sel' && !board().sel.size, onchange: () => { scope = v; pageBoxes.style.display = v === 'pages' ? 'block' : 'none'; } }), ' ' + l)), pageBoxes);
      const dl = el('select', { class: 'input' }, el('option', { value: '', text: 'Just save' }), el('option', { value: 'pdf', text: 'Save and download PDF' }), el('option', { value: 'docx', text: 'Save and download Word' }));
      modal({ title: 'Save whiteboard as notes', body: el('div', {}, el('p', { class: 'muted', text: 'Text stays editable. Images are kept and drawings/diagrams are saved as pictures. Typed maths symbols are kept as text.' }), el('label', { class: 'field' }, el('span', { text: 'Title' }), title), el('label', { class: 'field' }, el('span', { text: 'Section' }), section), el('div', { class: 'field' }, el('span', { text: 'What to save' }), rBox), el('label', { class: 'field' }, el('span', { text: 'Personal comment' }), comment), el('label', { class: 'field' }, el('span', { text: 'After saving' }), dl)),
        actions: [{ label: 'Cancel' }, { label: 'Save notes', kind: 'primary', onClick: async () => {
          const pageIds = scope === 'page' ? [state.activePage] : scope === 'pages' ? [...pageBoxes.querySelectorAll('input:checked')].map((i) => i.value) : scope === 'sel' ? [state.activePage] : state.pages.map((p) => p.id);
          if (!pageIds.length) { toast('Choose at least one page.', 'warn'); return false; }
          const blocks = await capture({ pageIds, objectIds: scope === 'sel' ? new Set(board().sel) : null });
          if (!blocks.length) { toast('Nothing to save there yet.', 'warn'); return false; }
          if (comment.value.trim()) blocks.push({ type: 'comment', text: comment.value.trim() });
          const n = { id: uid(10), title: title.value.trim() || 'Untitled notes', section: section.value.trim(), roomName: state.room.name, subject: state.room.subject, createdAt: Date.now(), updatedAt: Date.now(), blocks };
          try { await putNote(n); } catch { toast('Could not save in this browser (storage unavailable). Downloading instead.', 'warn'); }
          list.push(n); cur = n; renderList(); renderEdit(); toast('Saved to your private notes', 'ok');
          if (dl.value) await runExport(dl.value, n.title, `${n.roomName} · ${fmtDate(n.createdAt)}`, n.blocks);
        } }] });
    }
    renderList(); renderEdit();
    modal({ title: 'My notes (private)', wide: true, body: el('div', { class: 'notes-grid' }, listBox, edit), actions: [{ label: 'Close' }] });
  }

  // ───── scratchpad ─────
  function openScratchpad() {
    const key = 'st_scratch_' + state.room.id; const saved = lsGet(key, { text: '', draw: '' });
    const ta = el('textarea', { class: 'input', placeholder: 'Private notes, calculations, ideas… only you can see this.', value: saved.text, 'aria-label': 'Scratchpad text' }); ta.value = saved.text;
    const cv = el('canvas', { width: 700, height: 420 }); const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 700, 420);
    let color = '#1f2937', erase = false;
    const persist = debounce(() => { if (!lsSet(key, { text: ta.value, draw: cv.toDataURL('image/png') })) toast('Could not save the scratchpad locally.', 'warn'); }, 500);
    if (saved.draw) { const i = new Image(); i.onload = () => ctx.drawImage(i, 0, 0); i.src = saved.draw; }
    let last = null;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * 700 / r.width, y: (e.clientY - r.top) * 420 / r.height }; };
    cv.onpointerdown = (e) => { cv.setPointerCapture(e.pointerId); last = pos(e); };
    cv.onpointermove = (e) => { if (!last) return; const p = pos(e); ctx.strokeStyle = erase ? '#fff' : color; ctx.lineWidth = erase ? 18 : 3; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; };
    cv.onpointerup = () => { last = null; persist(); };
    ta.oninput = persist;
    const tools = el('div', { style: { display: 'flex', gap: '6px', margin: '6px 0', alignItems: 'center', flexWrap: 'wrap' } }, el('input', { type: 'color', value: color, 'aria-label': 'Pen color', oninput: (e) => { color = e.target.value; erase = false; } }), el('button', { class: 'btn small', text: 'Pen', onclick: () => (erase = false) }), el('button', { class: 'btn small', text: 'Eraser', onclick: () => (erase = true) }), el('button', { class: 'btn small', text: 'Clear sketch', onclick: () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 700, 420); persist(); } }));
    const blocks = () => { const b = [{ type: 'heading', text: 'Scratchpad' }]; if (ta.value.trim()) b.push({ type: 'text', text: ta.value }); b.push({ type: 'drawing', data: cv.toDataURL('image/png'), w: 700, h: 420 }); return b; };
    modal({ title: 'Personal scratchpad (private)', wide: true, body: el('div', {}, el('p', { class: 'muted', style: { marginTop: 0 }, text: 'Only visible to you. Saved automatically in this browser — clearing browser data or using another device may remove it.' }), el('div', { class: 'scratch-grid' }, ta, el('div', {}, cv, tools))),
      actions: [{ label: 'Download PDF', onClick: () => { runExport('pdf', 'Scratchpad — ' + state.room.name, meta(), blocks()); return false; } }, { label: 'Download Word', onClick: () => { runExport('docx', 'Scratchpad — ' + state.room.name, meta(), blocks()); return false; } }, { label: 'Close', kind: 'primary' }] });
  }
  return { openNotes, openScratchpad, quickExport, exportPng };
}
