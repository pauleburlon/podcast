// Minimal server: serves the PWA from ./public and proxies podcast search + RSS feeds
// (most RSS feeds don't send CORS headers, so the browser can't fetch them directly).
// No dependencies — run with: node server.js
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';

const PORT = Number(process.env.PORT) || 3000;
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const MAX_FEED_BYTES = 15 * 1024 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-cache', ...headers });
  res.end(body);
}

function isAllowedUrl(raw) {
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    // Block obvious local/private targets so the proxy can't be used to reach the LAN.
    const h = u.hostname;
    if (h === 'localhost' || h.endsWith('.local') || h === '[::1]') return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

// Follows redirects manually so every hop is checked against isAllowedUrl
// (podcast audio usually goes through several tracking redirects).
async function safeFetch(url, opts = {}, hops = 8) {
  let u = url;
  for (let i = 0; i <= hops; i++) {
    if (!isAllowedUrl(u)) throw new Error('Ungültige URL');
    const r = await fetch(u, { ...opts, redirect: 'manual' });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) {
      u = new URL(loc, u).href;
      continue;
    }
    return r;
  }
  throw new Error('Zu viele Weiterleitungen');
}

// Streams an audio file (or artwork) through the server, because most podcast
// CDNs don't send CORS headers and the browser can't fetch() them directly.
// copy 2 and 3 are the extra copies for the ad search: ad servers pick spots per listener
// (address and User-Agent), so a different User-Agent gets different spots.
async function proxyMedia(req, res, mediaUrl, copy = 1) {
  if (!isAllowedUrl(mediaUrl)) return send(res, 400, 'Ungültige URL');
  const ctrl = new AbortController();
  res.on('close', () => ctrl.abort());
  try {
    const ua = copy > 1 ? `PodcastWebApp/1.0 copy-${copy}` : 'PodcastWebApp/1.0';
    const r = await safeFetch(mediaUrl, { headers: { 'User-Agent': ua }, signal: ctrl.signal });
    if (!r.ok || !r.body) return send(res, 502, `Server antwortet mit ${r.status}`);
    const headers = { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (r.headers.get('content-length')) headers['Content-Length'] = r.headers.get('content-length');
    res.writeHead(200, headers);
    Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res);
  } catch (e) {
    if (!res.headersSent) send(res, 502, `Nicht erreichbar: ${e.message}`);
    else res.destroy();
  }
}

async function proxyFeed(res, feedUrl) {
  if (!isAllowedUrl(feedUrl)) return send(res, 400, 'Ungültige Feed-URL');
  try {
    const r = await safeFetch(feedUrl, {
      headers: { 'User-Agent': 'PodcastWebApp/1.0', Accept: 'application/rss+xml, application/xml, text/xml, */*' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return send(res, 502, `Feed antwortet mit ${r.status}`);
    const len = Number(r.headers.get('content-length') || 0);
    if (len > MAX_FEED_BYTES) return send(res, 502, 'Feed zu groß');
    const text = await r.text();
    if (text.length > MAX_FEED_BYTES) return send(res, 502, 'Feed zu groß');
    send(res, 200, text, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'max-age=300' });
  } catch (e) {
    send(res, 502, `Feed nicht erreichbar: ${e.message}`);
  }
}

async function proxySearch(res, q) {
  if (!q) return send(res, 400, 'q fehlt');
  const url = `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=30&term=${encodeURIComponent(q)}`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    const json = await r.text();
    send(res, r.status, json, { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' });
  } catch (e) {
    send(res, 502, JSON.stringify({ error: e.message }), { 'Content-Type': 'application/json' });
  }
}

async function serveStatic(res, pathname) {
  let p = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  if (p.endsWith('/')) p += 'index.html';
  const file = join(ROOT, p);
  if (!file.startsWith(ROOT)) return send(res, 403, 'Forbidden');
  try {
    const s = await stat(file);
    if (!s.isFile()) throw new Error('not a file');
    const body = await readFile(file);
    send(res, 200, body, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
  } catch {
    // SPA fallback
    const body = await readFile(join(ROOT, 'index.html'));
    send(res, 200, body, { 'Content-Type': TYPES['.html'] });
  }
}

http
  .createServer((req, res) => {
    const u = new URL(req.url, `http://${req.headers.host}`);
    if (u.pathname === '/api/ping') return send(res, 204, '');
    if (u.pathname === '/api/net') {
      // Same idea as the Worker: a hash of the address the request comes from, never the address itself.
      const net = createHash('sha256').update(`local|${req.socket.remoteAddress || ''}`).digest('hex').slice(0, 16);
      return send(res, 200, JSON.stringify({ net }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    }
    if (u.pathname === '/api/media') return proxyMedia(req, res, u.searchParams.get('url') || '', Number(u.searchParams.get('v')) || 1);
    if (u.pathname === '/api/feed') return proxyFeed(res, u.searchParams.get('url') || '');
    if (u.pathname === '/api/search') return proxySearch(res, (u.searchParams.get('q') || '').trim());
    return serveStatic(res, u.pathname);
  })
  .listen(PORT, '0.0.0.0', () => {
    console.log(`Podcast-App läuft auf http://localhost:${PORT}`);
  });
