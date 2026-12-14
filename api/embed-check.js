'use strict';
// Vercel serverless function: tells the Research Browser whether a website allows being shown inside an iframe.
// Stateless; SSRF-guarded (private / loopback / link-local addresses are refused, including after redirects).
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');

function safeUrl(u) {
  try { const x = new URL(String(u).trim()); if (!['http:', 'https:'].includes(x.protocol)) return ''; return x.href.slice(0, 2000); } catch { return ''; }
}
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb');
  }
  return true;
}
function guardedLookup(hostname, opts, cb) {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = addrs.filter((a) => !isPrivateIp(a.address));
    if (!ok.length) return cb(new Error('blocked address'));
    if (opts && opts.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}
function headRequest(urlStr, method, hops = 0) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(urlStr); } catch { return resolve({ error: 'bad url' }); }
    if (!['http:', 'https:'].includes(u.protocol)) return resolve({ error: 'bad protocol' });
    if (net.isIP(u.hostname) && isPrivateIp(u.hostname)) return resolve({ error: 'blocked' });
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, lookup: guardedLookup, timeout: 5000, headers: { 'User-Agent': 'StudyTogether-EmbedCheck/1.0', Accept: 'text/html' } }, (r) => {
      r.resume();
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && hops < 3) {
        let next; try { next = new URL(r.headers.location, u).href; } catch { return resolve({ error: 'bad redirect' }); }
        return resolve(headRequest(next, method, hops + 1));
      }
      resolve({ status: r.statusCode, headers: r.headers, finalUrl: u.href });
    });
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.on('error', () => resolve({ error: 'unreachable' }));
    req.end();
  });
}
async function embedCheck(url) {
  let r = await headRequest(url, 'HEAD');
  if (r.error || r.status >= 400) r = await headRequest(url, 'GET');
  if (r.error) return { embeddable: false, reason: r.error === 'unreachable' || r.error === 'timeout' ? 'unreachable' : 'blocked' };
  const xfo = String(r.headers['x-frame-options'] || '').toLowerCase();
  const csp = String(r.headers['content-security-policy'] || '').toLowerCase();
  const fa = /frame-ancestors([^;]*)/.exec(csp);
  if (xfo.includes('deny') || xfo.includes('sameorigin')) return { embeddable: false, reason: 'x-frame-options', finalUrl: r.finalUrl };
  if (fa && !/\*/.test(fa[1])) return { embeddable: false, reason: 'frame-ancestors', finalUrl: r.finalUrl };
  return { embeddable: true, finalUrl: r.finalUrl };
}

// light per-instance rate limit (serverless instances do not share memory, so this is best-effort)
const hits = new Map();
function limited(key, max, windowMs) {
  const t = Date.now(); let h = hits.get(key);
  if (!h || t - h.t > windowMs) h = { t, n: 0 };
  h.n++; hits.set(key, h);
  if (hits.size > 2000) for (const [k, v] of hits) if (t - v.t > windowMs) hits.delete(k);
  return h.n > max;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  // only our own pages may use this endpoint
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return res.status(403).json({ error: 'Forbidden' });
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
  if (limited(ip, 30, 60e3)) return res.status(429).json({ error: 'Slow down.' });
  const target = safeUrl(new URL(req.url, 'http://x').searchParams.get('url'));
  if (!target) return res.status(400).json({ error: 'Invalid URL' });
  res.status(200).json(await embedCheck(target));
};
