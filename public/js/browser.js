// Research browser panel. Pages that forbid framing are detected server-side (headers only) and shown with a friendly fallback.
import { el, ic, toast, copyText, lsGet, lsSet, safeHref, uid } from './util.js';

const QUICK = [
  ['Wikipedia', 'https://en.wikipedia.org/'], ['Wikibooks', 'https://en.wikibooks.org/'], ['Khan Academy', 'https://www.khanacademy.org/'],
  ['Desmos Graphing Calculator', 'https://www.desmos.com/calculator'], ['PhET Simulations', 'https://phet.colorado.edu/'],
  ['Wolfram Alpha', 'https://www.wolframalpha.com/'], ['MDN Web Docs', 'https://developer.mozilla.org/'],
];
const ENGINES = {
  wikipedia: ['Wikipedia', (q) => 'https://en.wikipedia.org/w/index.php?search=' + encodeURIComponent(q)],
  duckduckgo: ['DuckDuckGo', (q) => 'https://duckduckgo.com/?q=' + encodeURIComponent(q)],
  google: ['Google', (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q)],
  bing: ['Bing', (q) => 'https://www.bing.com/search?q=' + encodeURIComponent(q)],
};

export function initBrowser(app, root) {
  const tabs = []; let active = null; let seq = 0;
  let engine = lsGet('st_engine', 'wikipedia'); if (!ENGINES[engine]) engine = 'wikipedia';
  const bar = el('div', { class: 'br-tabs' });
  const back = el('button', { class: 'icon-btn', title: 'Back', 'aria-label': 'Back', icon: 'back', onclick: () => go(-1) });
  const fwd = el('button', { class: 'icon-btn', title: 'Forward', 'aria-label': 'Forward', icon: 'fwd', onclick: () => go(1) });
  const refresh = el('button', { class: 'icon-btn', title: 'Refresh', 'aria-label': 'Refresh', icon: 'refresh', onclick: () => active && active.url && navigate(active, active.url, false) });
  const addr = el('input', { class: 'input', type: 'text', placeholder: 'Search or enter a web address', 'aria-label': 'Address or search', onkeydown: (e) => { if (e.key === 'Enter') submit(); } });
  const eng = el('select', { class: 'input', style: { width: '104px' }, title: 'Search engine', 'aria-label': 'Search engine', onchange: () => { engine = eng.value; lsSet('st_engine', engine); } },
    ...Object.entries(ENGINES).map(([k, v]) => el('option', { value: k, text: v[0] })));
  eng.value = engine;
  const nav = el('div', { class: 'br-nav' }, back, fwd, refresh, addr, eng);
  const bookmarkBtn = el('button', { class: 'icon-btn', title: 'Bookmark this page', 'aria-label': 'Bookmark', icon: 'star', onclick: toggleBookmark });
  const acts = el('div', { class: 'br-nav' },
    el('button', { class: 'icon-btn', title: 'New tab', 'aria-label': 'New tab', icon: 'plus', onclick: () => newTab() }),
    el('button', { class: 'icon-btn', title: 'Copy URL', 'aria-label': 'Copy URL', icon: 'copy', onclick: async () => { if (active && active.url) toast((await copyText(active.url)) ? 'URL copied' : 'Could not copy', 'ok'); } }),
    bookmarkBtn,
    el('button', { class: 'icon-btn', title: 'Bookmarks', 'aria-label': 'Bookmarks', icon: 'bookmark', onclick: (e) => bookmarksMenu(e.currentTarget) }),
    el('span', { class: 'spacer' }),
    el('button', { class: 'btn small primary', icon: 'megaphone', text: 'Share with Everyone', onclick: () => shareCurrent() }),
    el('button', { class: 'icon-btn', title: 'Open in new browser tab', 'aria-label': 'Open in new browser tab', icon: 'upright', onclick: () => active && active.url && window.open(active.url, '_blank', 'noopener,noreferrer') }),
    el('button', { class: 'icon-btn', title: 'Maximize / restore browser panel', 'aria-label': 'Maximize browser', icon: 'expand', onclick: () => app.toggleWide() }));
  const body = el('div', { class: 'br-body' });
  root.append(bar, nav, acts, body);

  function normalize(v) {
    v = v.trim(); if (!v) return '';
    if (/^https?:\/\//i.test(v)) return safeHref(v);
    if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(v)) return safeHref('https://' + v);
    return ENGINES[engine][1](v);
  }
  function submit() { const u = normalize(addr.value); if (!u) return; if (!active) newTab(); navigate(active, u); }
  function newTab(url) {
    const t = { id: ++seq, url: '', title: 'New tab', hist: [], idx: -1, state: 'blank', iframe: null, reason: '' };
    tabs.push(t); active = t; render(); if (url) navigate(t, url); else if (root.classList.contains('on')) addr.focus(); return t;
  }
  function closeTab(t) {
    const i = tabs.indexOf(t); if (i < 0) return;
    t.iframe && t.iframe.remove(); tabs.splice(i, 1);
    if (!tabs.length) newTab(); else if (active === t) active = tabs[Math.max(0, i - 1)];
    render();
  }
  function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } }
  async function navigate(t, url, push = true) {
    url = safeHref(url); if (!url) return toast('Only http(s) web addresses can be opened.', 'warn');
    t.url = url; t.title = host(url); t.state = 'loading'; t.reason = '';
    if (push) { t.hist = t.hist.slice(0, t.idx + 1); t.hist.push(url); t.idx = t.hist.length - 1; }
    const stamp = (t.stamp = uid(4)); render();
    let res = { embeddable: true };
    try { const r = await fetch('/api/embed-check?url=' + encodeURIComponent(url)); if (r.ok) res = await r.json(); } catch {}
    if (t.stamp !== stamp || !tabs.includes(t)) return;
    if (!res.embeddable) { t.state = 'blocked'; t.reason = res.reason || ''; if (t.iframe) t.iframe.src = 'about:blank'; render(); return; }
    if (!t.iframe) {
      t.iframe = el('iframe', { title: 'Research page', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation', referrerpolicy: 'no-referrer', loading: 'eager', allow: '' });
      t.iframe.addEventListener('load', () => { if (t.state === 'loading') { t.state = 'ok'; render(); } });
      body.append(t.iframe);
    }
    t.iframe.src = res.finalUrl || url;
    setTimeout(() => { if (t.stamp === stamp && t.state === 'loading') { t.state = 'ok'; render(); } }, 6000);
    render();
  }
  function go(d) { const t = active; if (!t) return; const i = t.idx + d; if (i < 0 || i >= t.hist.length) return; t.idx = i; navigate(t, t.hist[i], false); }
  const marks = () => lsGet('st_bookmarks', []);
  function toggleBookmark() {
    if (!active || !active.url) return toast('Open a page first.', 'warn');
    let m = marks(); const has = m.some((b) => b.url === active.url);
    m = has ? m.filter((b) => b.url !== active.url) : [{ url: active.url, title: active.title }, ...m].slice(0, 40);
    lsSet('st_bookmarks', m); toast(has ? 'Bookmark removed' : 'Bookmarked', 'ok'); render();
  }
  function bookmarksMenu(anchor) {
    const m = marks();
    app.showMenu(anchor, m.length ? [{ head: 'Bookmarks (saved in this browser)' }, ...m.map((b) => ({ label: b.title || b.url, onClick: () => { if (!active) newTab(); navigate(active, b.url); } }))] : [{ head: 'No bookmarks yet — click the star on a page.' }]);
  }
  function shareCurrent(url) {
    url = url || (active && active.url);
    if (!url) return toast('Open a page first, then share it.', 'warn');
    if (!app.net.send({ t: 'share', url })) toast('Not connected.', 'error'); else toast('Link shared with everyone', 'ok');
  }
  function card(t) {
    if (t.state === 'blank') {
      return el('div', { class: 'br-card' }, el('div', { class: 'big' }, ic('search')), el('h3', { text: 'Research without leaving the room' }),
        el('p', { class: 'muted', text: 'Search above or open a site. Pages that block embedding will offer to open in a new tab instead.' }),
        el('div', { class: 'br-links' }, ...QUICK.map(([n, u]) => el('button', { text: n, onclick: () => navigate(t, u) }))));
    }
    if (t.state === 'blocked') {
      const unreachable = t.reason === 'unreachable' || t.reason === 'blocked';
      return el('div', { class: 'br-card' }, el('div', { class: 'big' }, ic(unreachable ? 'wifioff' : 'lock')),
        el('h3', { text: unreachable ? "We couldn't reach this page" : "This site can't be shown here" }),
        el('p', { class: 'muted', text: unreachable ? 'The address may be wrong or the site is unavailable.' : `${host(t.url)} doesn't allow itself to be embedded in other pages. That's a security setting we respect, so open it in a new tab instead.` }),
        el('p', { style: { wordBreak: 'break-all' }, class: 'muted', text: t.url }),
        el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' } },
          el('button', { class: 'btn primary', text: 'Open in New Tab', onclick: () => window.open(t.url, '_blank', 'noopener,noreferrer') }),
          el('button', { class: 'btn', text: 'Share link with the group', onclick: () => shareCurrent(t.url) }),
          el('button', { class: 'btn', text: 'Copy URL', onclick: () => copyText(t.url).then(() => toast('URL copied', 'ok')) })));
    }
    if (t.state === 'loading') return el('div', { class: 'br-card', style: { background: 'transparent', pointerEvents: 'none' } }, el('p', { class: 'muted', text: 'Loading ' + host(t.url) + '…' }));
    return null;
  }
  function render() {
    bar.replaceChildren(...tabs.map((t) => el('button', { class: 'br-tab' + (t === active ? ' on' : ''), title: t.url || 'New tab', onclick: () => { active = t; render(); } },
      el('span', { text: t.title }), el('i', { icon: 'x', title: 'Close tab', onclick: (e) => { e.stopPropagation(); closeTab(t); } }))));
    for (const t of tabs) if (t.iframe) t.iframe.style.display = t === active && (t.state === 'ok' || t.state === 'loading') ? '' : 'none';
    body.querySelectorAll('.br-card').forEach((c) => c.remove());
    const c = active && card(active); if (c) body.append(c);
    if (document.activeElement !== addr) addr.value = active ? active.url : '';
    back.disabled = !active || active.idx <= 0; fwd.disabled = !active || active.idx >= active.hist.length - 1;
    bookmarkBtn.replaceChildren(ic(active && marks().some((b) => b.url === active.url) ? 'starfill' : 'star'));
  }
  newTab();
  return {
    open(url) { app.showTab('browser'); if (active && active.state === 'blank') navigate(active, url); else newTab(url); },
    share: shareCurrent,
  };
}
