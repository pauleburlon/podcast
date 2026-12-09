// Podcasts proxy — Cloudflare Worker.
// Fetches podcast feeds, search results and audio files for the app, because most feed and audio
// servers don't let a browser read them directly (no CORS headers).
// Only the app may use it: requests need the access key (secret ACCESS_KEY) in the X-Podcast-Key
// header, so the Worker can't be used as an open proxy by anyone who finds its address.

const ALLOWED_ORIGINS = ['https://pauleburlon.github.io', 'http://localhost:3000'];
const UA = 'PodcastWebApp/1.0 (+https://pauleburlon.github.io/podcast/)';

function cors(req) {
  const origin = req.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'X-Podcast-Key',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

const text = (req, status, body) =>
  new Response(body, { status, headers: { ...cors(req), 'Content-Type': 'text/plain; charset=utf-8' } });

// Constant-time comparison, so the key can't be guessed byte by byte from response times.
function sameKey(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// The network a request comes from: the IPv4 address, or the /64 prefix of an IPv6 address
// (an iPhone changes the rest of its IPv6 address now and then, the prefix stays per network).
function networkOf(ip) {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// The app only compares this value with the one it saw in your home WLAN, so it gets a salted hash
// instead of your address.
async function networkId(ip, salt) {
  const data = new TextEncoder().encode(`${salt}|${networkOf(ip)}`);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function targetUrl(raw) {
  try {
    const u = new URL(raw);
    return ['http:', 'https:'].includes(u.protocol) ? u : null;
  } catch {
    return null;
  }
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    if (req.method !== 'GET') return text(req, 405, 'Nur GET');
    if (!sameKey(req.headers.get('X-Podcast-Key') || '', env.ACCESS_KEY || '')) return text(req, 401, 'Zugangsschlüssel fehlt oder ist falsch');

    const url = new URL(req.url);

    // Lets the app check a key without fetching anything.
    if (url.pathname === '/api/ping') return new Response(null, { status: 204, headers: cors(req) });

    // Which network the phone is on, so automatic downloads can wait for the home WLAN.
    if (url.pathname === '/api/net') {
      const net = await networkId(req.headers.get('CF-Connecting-IP') || '', env.ACCESS_KEY);
      return new Response(JSON.stringify({ net }), {
        headers: { ...cors(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    // Kept as a fallback; the app queries Apple's search directly, because Apple throttles
    // requests coming from Cloudflare's shared addresses.
    if (url.pathname === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return text(req, 400, 'q fehlt');
      const r = await fetch(`https://itunes.apple.com/search?media=podcast&entity=podcast&limit=30&term=${encodeURIComponent(q)}`);
      return new Response(r.body, { status: r.status, headers: { ...cors(req), 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } });
    }

    if (url.pathname === '/api/feed' || url.pathname === '/api/media') {
      const target = targetUrl(url.searchParams.get('url') || '');
      if (!target) return text(req, 400, 'Ungültige URL');
      const isFeed = url.pathname === '/api/feed';
      // v=2, v=3: the extra copies for the ad search. Ad servers pick spots per listener (address and
      // User-Agent), so a different User-Agent gets different spots.
      const copy = Number(url.searchParams.get('v')) || 1;
      let r;
      try {
        r = await fetch(target, {
          headers: { 'User-Agent': copy > 1 ? `${UA} copy-${copy}` : UA, Accept: isFeed ? 'application/rss+xml, application/xml, text/xml, */*' : '*/*' },
          redirect: 'follow',
        });
      } catch (e) {
        return text(req, 502, `Nicht erreichbar: ${e.message}`);
      }
      if (!r.ok) return text(req, 502, `Server antwortet mit ${r.status}`);
      const headers = {
        ...cors(req),
        'Content-Type': r.headers.get('content-type') || (isFeed ? 'application/xml' : 'application/octet-stream'),
        'Cache-Control': isFeed ? 'max-age=300' : 'no-store',
      };
      if (r.headers.get('content-length')) headers['Content-Length'] = r.headers.get('content-length');
      // The body is streamed through, so large audio files never sit in the Worker's memory.
      return new Response(r.body, { status: 200, headers });
    }

    return text(req, 404, 'Unbekannter Pfad');
  },
};
