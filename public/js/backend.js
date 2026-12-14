// Chooses between the two ways the app can run:
//  'server' – a Node host (Fly, Railway, Render...) holds the rooms (WebSocket + /api/*)
//  'p2p'    – static host (Vercel): the room creator's browser holds the room (WebRTC)
// Detection is automatic; set window.ST_CONFIG.mode in /config.js to force one.
let modeP;
export function getMode() {
  if (!modeP) {
    modeP = (async () => {
      const c = window.ST_CONFIG || {};
      if (c.mode === 'server' || c.mode === 'p2p') return c.mode;
      try {
        const r = await fetch('/api/health', { cache: 'no-store' });
        if (r.ok) { const j = await r.json(); if (j && j.ok === true && typeof j.rooms === 'number') return 'server'; }
      } catch {}
      return 'p2p';
    })();
  }
  return modeP;
}

/** Turns a stored file reference (/files/<room>/<id>) into something an <img>/<a>/fetch can use. Set by room.js. */
export const files = { resolve: (u) => Promise.resolve(u) };
