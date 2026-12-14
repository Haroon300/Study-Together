// Deployment settings. Safe to edit; nothing here is secret.
// Auto-detects the hosting style: with a Node server (Fly / Railway / Render) rooms live on the server,
// on static hosting such as Vercel rooms live in the creator's browser (peer-to-peer).
window.ST_CONFIG = Object.assign({
  contactEmail: '',
  // mode: 'p2p',            // force 'server' or 'p2p' instead of auto-detect
  // iceServers: [ { urls: 'stun:stun.l.google.com:19302' }, { urls: 'turn:YOUR_TURN_HOST:3478', username: '...', credential: '...' } ],
  // peerServer: { host: 'your-peerserver.example.com', port: 443, path: '/', secure: true, key: 'peerjs' },
}, window.ST_CONFIG || {});
