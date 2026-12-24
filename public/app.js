// Podcasts — PWA, no build step, no dependencies. Styled with Raw.
import { hashStream, differences, mergeRanges } from './ads.js';

const $ = (s) => document.querySelector(s);
const audio = $('#audio');
const view = $('#view');

// ---------- persistent state ----------
const STORE_KEY = 'pod.state.v1';
const state = Object.assign(
  {
    subs: {}, progress: {}, current: null, queue: [], speed: 1, autoDelete: false, autoDownload: true, noAuto: [],
    wifiOnly: true, homeNets: [], // automatic downloads only in a network you marked as your home WLAN
    adScan: true, ads: {}, // ad search: id -> [[start, end], ...] in seconds of the downloaded file
  },
  JSON.parse(localStorage.getItem(STORE_KEY) || '{}')
);
const save = () => localStorage.setItem(STORE_KEY, JSON.stringify(state));

// ---------- API: the local server in development, the Cloudflare Worker on GitHub Pages ----------
const WORKER_URL = 'https://podcast-proxy.pauleburlon.workers.dev';
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
const API = isLocal ? '' : WORKER_URL;
const KEY_STORE = 'pod.key';
let keyRejected = false; // shown once on the key screen
const needsKey = () => !isLocal && !localStorage.getItem(KEY_STORE);

async function api(path, opts = {}) {
  const headers = isLocal ? opts.headers : { ...opts.headers, 'X-Podcast-Key': localStorage.getItem(KEY_STORE) || '' };
  const r = await fetch(API + path, { ...opts, headers });
  if (r.status === 401 && !isLocal) {
    localStorage.removeItem(KEY_STORE);
    keyRejected = true;
    if (location.hash.startsWith('#/key')) route();
    else location.hash = '#/key';
    throw new Error('Zugangsschlüssel fehlt oder ist falsch');
  }
  return r;
}

// Ask the browser not to evict our data (Safari honours this for home-screen apps).
navigator.storage?.persist?.().catch(() => {});

// ---------- helpers ----------
const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function fmtDur(sec) {
  if (!sec) return '';
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} Std. ${m % 60} Min.` : `${m} Min.`;
}
function fmtDate(d) {
  if (!d) return '';
  const date = new Date(d);
  if (isNaN(date)) return '';
  const days = Math.floor((Date.now() - date) / 86400000);
  if (days < 1) return 'heute';
  if (days < 2) return 'gestern';
  if (days < 7) return `vor ${days} Tagen`;
  return date.toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
function fmtBytes(b) {
  if (!b) return '0 MB';
  if (b >= 1e9) return `${(b / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB`;
  return `${Math.max(1, Math.round(b / 1e6)).toLocaleString('de-DE')} MB`;
}
function parseDuration(v) {
  if (!v) return 0;
  if (/^\d+$/.test(v.trim())) return Number(v);
  return v.split(':').reduce((acc, p) => acc * 60 + (Number(p) || 0), 0);
}
let toastTimer;
// Raw toast: a short message with at most one action.
function toast(msg, action) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button" class="raw-tap">${esc(action.label)}</button>` : ''}`;
  if (action)
    t.querySelector('button').onclick = () => {
      t.classList.add('hidden');
      action.fn();
    };
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), action ? 5000 : 2400);
}
const loading = () => '<p class="raw-meta">Lädt …</p>';

// Allowlist-based sanitizer for show notes (feeds contain arbitrary HTML).
const ALLOWED = new Set(['P', 'BR', 'A', 'B', 'STRONG', 'I', 'EM', 'UL', 'OL', 'LI', 'BLOCKQUOTE']);
function sanitize(html) {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  const walk = (node) => {
    for (const el of [...node.children]) {
      walk(el);
      if (!ALLOWED.has(el.tagName)) {
        el.replaceWith(...el.childNodes);
        continue;
      }
      const href = el.getAttribute('href');
      for (const a of [...el.attributes]) el.removeAttribute(a.name);
      if (el.tagName === 'A' && href && /^https?:/i.test(href)) {
        el.setAttribute('href', href);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      }
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
const plain = (html) => new DOMParser().parseFromString(html || '', 'text/html').body.textContent.trim();

// Artwork, or Raw's hatched placeholder when a podcast has none.
const art = (src, cls = '') =>
  src ? `<img class="art ${cls}" src="${esc(src)}" alt="" loading="lazy">` : `<span class="art raw-placeholder ${cls}"></span>`;

// Symbols, only where one says it as clearly as the word did. Drawn here because iOS likes to turn ▶ and ⏸
// into colourful emoji. The word lives on as aria-label, so VoiceOver doesn't have to guess.
const ICONS = {
  play: '<path d="M2 0v14l11-7z"/>',
  pause: '<path d="M2 1h4v12H2zM8 1h4v12H8z"/>',
  close: '<path class="line" d="M2 2l10 10M12 2L2 12"/>',
  load: '<path class="line" d="M7 0v9M3 5.5l4 4 4-4M1 13h12"/>',
  done: '<path class="line" d="M1 7.5l4 4L13 3"/>',
  more: '<path d="M0 5.5h3v3H0zM5.5 5.5h3v3h-3zM11 5.5h3v3h-3z"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 14 14" aria-hidden="true">${ICONS[name]}</svg>`;

// ---------- downloads (IndexedDB) ----------
// Audio is stored as a Blob and played through an object URL. Blobs read back from IndexedDB are
// disk-backed, so keeping a URL per download is cheap and lets playback start synchronously in the
// tap handler (iOS only allows play() from a user gesture).
const dbReady = new Promise((res, rej) => {
  const r = indexedDB.open('podcast', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('downloads', { keyPath: 'id' });
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function idb(mode, fn) {
  const db = await dbReady;
  return new Promise((res, rej) => {
    const tx = db.transaction('downloads', mode);
    const req = fn(tx.objectStore('downloads'));
    tx.oncomplete = () => res(req && req.result);
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
}

const downloads = new Map(); // id -> {ep, size, at, auto, url, artUrl}
const active = new Map(); // id -> {ep, ctrl, got, total, auto, waiting}

function register(rec) {
  const a = rec.audio instanceof Blob ? rec.audio : new Blob([rec.audio], { type: rec.type });
  const p = rec.art ? (rec.art instanceof Blob ? rec.art : new Blob([rec.art], { type: rec.artType })) : null;
  downloads.set(rec.id, { ep: rec.ep, size: rec.size, at: rec.at, auto: !!rec.auto, blob: a, url: URL.createObjectURL(a), artUrl: p ? URL.createObjectURL(p) : '' });
}

async function initDownloads() {
  try {
    (await idb('readonly', (s) => s.getAll())).forEach(register);
  } catch (e) {
    console.warn('Downloads nicht lesbar', e);
  }
  // Ad positions belong to one downloaded file; drop those whose file is gone.
  for (const id of Object.keys(state.ads)) if (!downloads.has(id)) delete state.ads[id];
  save();
}

// Some WebKit versions refuse Blobs in IndexedDB; fall back to ArrayBuffers there.
async function storeRecord(rec) {
  try {
    await idb('readwrite', (s) => s.put(rec));
    return rec;
  } catch (e) {
    if (e?.name === 'QuotaExceededError') throw e;
    const alt = {
      ...rec,
      type: rec.audio.type,
      audio: await rec.audio.arrayBuffer(),
      artType: rec.art?.type,
      art: rec.art ? await rec.art.arrayBuffer() : null,
    };
    await idb('readwrite', (s) => s.put(alt));
    return alt;
  }
}

function audioType(ct, url) {
  if (/^(audio|video)\//.test(ct)) return ct.split(';')[0];
  const ext = (url.split('?')[0].match(/\.(\w+)$/) || [])[1]?.toLowerCase();
  return { m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav' }[ext] || 'audio/mpeg';
}

// Downloads run one at a time: several 100 MB files in memory at once is too much for a phone.
// A download you start yourself goes to the front of the line, automatic ones to the back.
const waiting = [];
let pumping = false;

function startDownload(ep, { auto = false } = {}) {
  if (downloads.has(ep.id) || active.has(ep.id)) return;
  if (!navigator.onLine) return auto ? undefined : toast('Offline: Laden geht gerade nicht.');
  const job = { ep: slim(ep), ctrl: new AbortController(), got: 0, total: 0, auto, waiting: true };
  if (!auto) scanCtrl?.abort(); // your download comes first; the ad search resumes afterwards
  active.set(ep.id, job);
  if (auto) waiting.push(job);
  else waiting.unshift(job);
  refreshEp(ep.id);
  pump();
}

function cancelDownload(id, { byUser = true } = {}) {
  const job = active.get(id);
  if (!job) return;
  job.ctrl.abort();
  if (job.auto && byUser) rememberNoAuto(id); // you said no: don't fetch it again automatically
  if (job.waiting) {
    waiting.splice(waiting.indexOf(job), 1);
    active.delete(id);
    refreshEp(id);
    if (location.hash.startsWith('#/downloads')) route();
  }
}

function rememberNoAuto(id) {
  if (!state.noAuto.includes(id)) state.noAuto = [...state.noAuto, id].slice(-300);
  save();
}

// When no download is waiting, the same line searches downloaded episodes for ads, one at a time.
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      if (waiting.length) {
        const job = waiting[0];
        if (job.auto && !(await atHome())) {
          // Not (or no longer) in the home WLAN: automatic downloads wait for the next time.
          for (const j of [...waiting]) if (j.auto) cancelDownload(j.ep.id, { byUser: false });
          continue;
        }
        if (waiting[0] !== job) continue;
        waiting.shift();
        job.waiting = false;
        await runDownload(job);
        continue;
      }
      if (!(await scanNext())) break;
    }
  } finally {
    pumping = false;
  }
}

async function runDownload(job) {
  const ep = job.ep;
  refreshEp(ep.id);
  try {
    const r = await api(`/api/media?url=${encodeURIComponent(ep.audio)}`, { signal: job.ctrl.signal });
    if (!r.ok) throw new Error(await r.text());
    job.total = Number(r.headers.get('content-length')) || 0;
    const reader = r.body.getReader();
    const chunks = [];
    let last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      job.got += value.byteLength;
      if (Date.now() - last > 300) {
        last = Date.now();
        refreshEp(ep.id);
      }
    }
    const audioBlob = new Blob(chunks, { type: audioType(r.headers.get('content-type') || '', ep.audio) });
    let artBlob = null;
    if (ep.artwork) {
      try {
        const a = await api(`/api/media?url=${encodeURIComponent(ep.artwork)}`, { signal: job.ctrl.signal });
        if (a.ok) artBlob = await a.blob();
      } catch (e) {
        if (e.name === 'AbortError') throw e;
      }
    }
    const rec = await storeRecord({ id: ep.id, ep, audio: audioBlob, art: artBlob, size: audioBlob.size, at: Date.now(), auto: job.auto });
    delete state.ads[ep.id];
    save();
    register(rec);
    if (state.current?.id === ep.id && audio.paused) useLocalFile(false);
    if (!job.auto) toast('Geladen. Die Folge läuft jetzt auch offline.');
  } catch (e) {
    if (e.name === 'AbortError') toast('Download abgebrochen.');
    else if (e.name === 'QuotaExceededError') toast('Nicht genug Speicher auf dem Gerät.');
    else if (!job.auto) toast('Download fehlgeschlagen.');
  } finally {
    active.delete(ep.id);
    refreshEp(ep.id);
    if (location.hash.startsWith('#/downloads')) route();
  }
}

async function deleteDownload(id, { byUser = false } = {}) {
  const d = downloads.get(id);
  if (!d) return;
  if (byUser && d.auto && !state.progress[id]?.played) rememberNoAuto(id);
  if (d.scanning) scanCtrl?.abort();
  await idb('readwrite', (s) => s.delete(id));
  downloads.delete(id);
  delete state.ads[id];
  save();
  // If it is playing from the file, switch to streaming at the same position.
  if (state.current?.id === id && audio.src === d.url) {
    const wasPlaying = !audio.paused;
    pendingSeek = audio.currentTime;
    audio.src = state.current.audio;
    audio.playbackRate = audio.defaultPlaybackRate = state.speed;
    if (wasPlaying) audio.play().catch(() => {});
  }
  URL.revokeObjectURL(d.url);
  if (d.artUrl) URL.revokeObjectURL(d.artUrl);
  refreshEp(id);
  if (location.hash.startsWith('#/downloads')) route();
}

// ---------- home WLAN ----------
// Safari doesn't tell a web app whether it is on WLAN or mobile data. So the app remembers the network
// you said is your home WLAN (/api/net answers with an anonymous ID of the network a request comes from)
// and only downloads automatically there.
let net = { id: null, at: 0 };
async function networkId() {
  if (!navigator.onLine) return null;
  if (Date.now() - net.at < 60000) return net.id;
  let id = null;
  try {
    const r = await api('/api/net', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (r.ok) id = (await r.json()).net || null;
  } catch {}
  net = { id, at: Date.now() };
  return id;
}
async function atHome() {
  if (!state.wifiOnly) return navigator.onLine;
  const id = await networkId();
  return !!id && state.homeNets.includes(id);
}
async function markHomeNet() {
  net.at = 0;
  const id = await networkId();
  if (!id) return toast('Das Netz ließ sich nicht erkennen. Bist du online?');
  // A few, because the address of a home connection changes now and then.
  state.homeNets = [...state.homeNets.filter((n) => n !== id), id].slice(-10);
  save();
  toast('Gemerkt. In diesem WLAN wird automatisch geladen.');
  if (location.hash.startsWith('#/downloads')) route();
  scheduleSync();
}

// ---------- ad search ----------
// Every downloaded episode is fetched once or twice more in the home WLAN and compared with the file
// on the device (ads.js). What differs is ad spots the host stitched in; playback jumps over them.
let scanCtrl = null;
const scanFailed = new Map(); // id -> time of the last failed search, so a broken one isn't retried at once
const adTotal = (ads) => ads.reduce((sum, [s, e]) => sum + e - s, 0);

async function scanNext() {
  if (!state.adScan || !navigator.onLine) return false;
  const todo = [...downloads]
    .filter(([id, d]) => !d.scanning && !state.ads[id] && !state.progress[id]?.played && Date.now() - (scanFailed.get(id) || 0) > 15 * 60000)
    .sort(([a, x], [b, y]) => (b === state.current?.id) - (a === state.current?.id) || byDateDesc(x.ep, y.ep));
  if (!todo.length || !(await atHome())) return false;
  await scanAds(...todo[0]);
  return true;
}

async function scanAds(id, d) {
  const ctrl = (scanCtrl = new AbortController());
  d.scanning = true;
  refreshEp(id);
  try {
    const mine = await hashStream(d.blob.stream());
    const found = [];
    // Not MP3 (or no frames found): nothing to compare, the episode counts as searched.
    for (const copy of mine.hashes.length >= 100 ? [2, 3] : []) {
      const r = await api(`/api/media?url=${encodeURIComponent(d.ep.audio)}&v=${copy}`, { signal: ctrl.signal });
      if (!r.ok) throw new Error(await r.text());
      const other = await hashStream(r.body);
      // An error page instead of audio: try again later rather than call the episode ad-free.
      if (other.hashes.length < 100) throw new Error('Die Vergleichskopie ist kein MP3');
      const diff = differences(mine, other);
      if (!diff) break; // the copies don't line up (re-encoded audio): no comparison possible
      found.push(diff);
      // A spot can be the same in both copies; a third copy catches most of those. If the second copy
      // matched completely, this podcast inserts nothing, and a third one isn't worth the data.
      if (!diff.length) break;
    }
    if (!downloads.has(id)) return;
    state.ads[id] = mergeRanges(...found);
    save();
  } catch (e) {
    if (e.name !== 'AbortError') {
      console.warn('Werbesuche fehlgeschlagen', e);
      scanFailed.set(id, Date.now());
    }
  } finally {
    d.scanning = false;
    if (scanCtrl === ctrl) scanCtrl = null;
    refreshEp(id);
  }
}

// ---------- feeds ----------
const feedCache = new Map(); // feedUrl -> {podcast, episodes, at}
const metaHints = new Map(); // feedUrl -> {title, author, artwork} from search results

function kid(el, name, ns) {
  for (const c of el.children) {
    if (c.localName !== name) continue;
    const isItunes = c.prefix === 'itunes' || (c.namespaceURI || '').includes('itunes');
    if (ns === 'itunes' ? isItunes : ns === 'plain' ? !c.prefix : true) return c;
  }
  return null;
}
const txt = (el, name, ns) => kid(el, name, ns)?.textContent.trim() || '';

function parseFeed(xml, feedUrl) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const ch = doc.querySelector('channel');
  if (!ch) throw new Error('Kein gültiger RSS-Feed');
  const chArt = kid(ch, 'image', 'itunes')?.getAttribute('href') || kid(ch, 'image', 'plain')?.querySelector('url')?.textContent.trim() || '';
  const podcast = {
    feedUrl,
    title: plain(txt(ch, 'title', 'plain')) || 'Unbenannter Podcast',
    author: txt(ch, 'author', 'itunes') || txt(ch, 'managingEditor'),
    artwork: chArt || metaHints.get(feedUrl)?.artwork || '',
    description: txt(ch, 'summary', 'itunes') || txt(ch, 'description', 'plain'),
  };
  const episodes = [];
  for (const it of ch.querySelectorAll('item')) {
    const url = kid(it, 'enclosure')?.getAttribute('url');
    if (!url) continue;
    const notes =
      it.getElementsByTagNameNS('http://purl.org/rss/1.0/modules/content/', 'encoded')[0]?.textContent ||
      txt(it, 'description', 'plain') ||
      txt(it, 'summary', 'itunes');
    episodes.push({
      id: txt(it, 'guid') || url,
      title: plain(txt(it, 'title', 'plain')) || 'Ohne Titel',
      audio: url,
      pubDate: txt(it, 'pubDate'),
      duration: parseDuration(txt(it, 'duration', 'itunes')),
      artwork: kid(it, 'image', 'itunes')?.getAttribute('href') || podcast.artwork,
      notes,
      feedUrl,
      podcastTitle: podcast.title,
    });
  }
  episodes.sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate));
  return { podcast, episodes };
}

async function loadFeed(feedUrl, { force = false } = {}) {
  const c = feedCache.get(feedUrl);
  if (c && !force && Date.now() - c.at < 10 * 60 * 1000) return c;
  const r = await api(`/api/feed?url=${encodeURIComponent(feedUrl)}`);
  if (!r.ok) throw new Error(await r.text());
  const data = { ...parseFeed(await r.text(), feedUrl), at: Date.now() };
  feedCache.set(feedUrl, data);
  if (state.subs[feedUrl]) {
    const { title, author, artwork } = data.podcast;
    state.subs[feedUrl] = { ...state.subs[feedUrl], title, author, artwork };
    save();
  }
  return data;
}

// ---------- inbox: every unheard episode of every subscription ----------
const byDateDesc = (a, b) => (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0);

async function loadInbox() {
  const subs = Object.keys(state.subs);
  const results = await Promise.allSettled(subs.map((u) => loadFeed(u)));
  const episodes = results
    .filter((r) => r.status === 'fulfilled')
    .flatMap((r) => r.value.episodes)
    .filter((e) => !state.progress[e.id]?.played)
    .sort(byDateDesc);
  return { episodes, failed: results.filter((r) => r.status === 'rejected').length };
}

// Keep the AUTO_COUNT newest unheard episodes on the device. Automatic downloads that are heard,
// or have been pushed out by newer episodes, are removed again, so storage stays at about five episodes.
// Downloads you started yourself are never touched here.
const AUTO_COUNT = 5;
let syncTimer;
const scheduleSync = () => {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncAutoDownloads, 800);
};

async function syncAutoDownloads() {
  if (needsKey()) return;
  // Heard automatic downloads go first; this needs no network.
  for (const [id, d] of downloads)
    if (d.auto && state.progress[id]?.played && !(state.current?.id === id && !audio.paused)) await deleteDownload(id);
  if (!state.autoDownload || !navigator.onLine || !Object.keys(state.subs).length) return pump(); // ad search still runs
  const [home, { episodes, failed }] = await Promise.all([atHome(), loadInbox()]);
  const want = episodes.filter((e) => !state.noAuto.includes(e.id)).slice(0, AUTO_COUNT);
  const wantIds = new Set(want.map((e) => e.id));
  if (home) for (const e of want) startDownload(e, { auto: true });
  pump();
  // Waiting line: your own downloads first, then automatic ones newest first.
  const rank = new Map(want.map((e, i) => [e.id, i]));
  waiting.sort((a, b) => a.auto - b.auto || (a.auto ? (rank.get(a.ep.id) ?? 99) - (rank.get(b.ep.id) ?? 99) : 0));
  // Cancel queued automatic downloads that are no longer among the newest.
  for (const job of [...waiting]) if (job.auto && !wantIds.has(job.ep.id)) cancelDownload(job.ep.id, { byUser: false });
  // Only prune when every feed loaded; otherwise "not in the newest five" may just mean "feed missing".
  // And only in the home WLAN: away from it the newer episodes can't come in, so keep the older ones.
  if (failed || !home) return;
  for (const [id, d] of downloads)
    if (d.auto && !wantIds.has(id) && state.current?.id !== id) await deleteDownload(id);
}

// Strip large fields before persisting an episode.
const slim = (ep) => ({ ...ep, notes: (ep.notes || '').slice(0, 20000) });

// ---------- episode rows ----------
const episodeIndex = new Map(); // id -> episode, for click handlers

function epItem(ep, { showPodcast = false } = {}) {
  episodeIndex.set(ep.id, ep);
  const p = state.progress[ep.id];
  const isCur = state.current?.id === ep.id;
  const started = p && !p.played && p.t > 5;
  const pct = started && p.d ? Math.min(100, (p.t / p.d) * 100) : 0;
  const ads = downloads.has(ep.id) && state.ads[ep.id];
  const meta = [
    showPodcast && ep.podcastTitle,
    fmtDate(ep.pubDate),
    p?.played ? 'gehört' : started && p.d ? `noch ${fmtDur(p.d - p.t)}` : fmtDur(ep.duration),
    downloads.get(ep.id)?.auto && 'automatisch geladen',
    downloads.get(ep.id)?.scanning && 'sucht Werbung …',
    ads?.length && `überspringt ${fmtTime(adTotal(ads))} Werbung`,
  ]
    .filter(Boolean)
    .join(' · ');
  const job = active.get(ep.id);
  const progressText = job && (job.waiting ? 'Wartet' : job.total ? `${Math.floor((job.got / job.total) * 100)} %` : fmtBytes(job.got));
  const dl = downloads.has(ep.id)
    ? '<button type="button" class="raw-tap" data-action="menu" aria-pressed="true" aria-label="Offline verfügbar">' + icon('load') + '</button>'
    : job
      ? `<button type="button" class="raw-tap" data-action="cancel" aria-label="${progressText}, Abbrechen">${progressText} ${icon('close')}</button>`
      : '<button type="button" class="raw-tap" data-action="dl" aria-label="Laden">' + icon('load') + '</button>';
  const done = p?.played ? '' : '<button type="button" class="raw-tap" data-action="done" aria-label="Fertig">' + icon('done') + '</button>';
  const playLabel = isCur && !audio.paused ? 'Pause' : started ? 'Weiterhören' : 'Abspielen';
  const artSrc = downloads.get(ep.id)?.artUrl || ep.artwork;
  return `
    <li class="ep ${p?.played ? 'played' : ''}" data-ep="${esc(ep.id)}" data-show="${showPodcast ? 1 : 0}">
      <div class="ep-head ${showPodcast ? 'with-art' : ''}">
        ${showPodcast ? art(artSrc) : ''}
        <div>
          <div class="ep-title">${isCur ? '<span class="raw-chip raw-chip-accent">Aktuell</span>' : ''}${esc(ep.title)}</div>
          <div class="raw-meta">${esc(meta)}</div>
        </div>
      </div>
      ${pct ? `<div class="progress"><div style="width:${pct}%"></div></div>` : ''}
      <div class="ep-actions">
        <button type="button" class="raw-tap" data-action="play" aria-label="${playLabel}">${icon(playLabel === 'Pause' ? 'pause' : 'play')}</button>
        ${dl}
        ${done}
        <button type="button" class="raw-tap" data-action="menu" aria-label="Mehr">${icon('more')}</button>
      </div>
    </li>`;
}

// Re-render every visible row of one episode (download progress, play state).
function refreshEp(id) {
  if (!id) return;
  const ep = episodeIndex.get(id) || downloads.get(id)?.ep || active.get(id)?.ep;
  if (!ep) return;
  document.querySelectorAll(`[data-ep="${CSS.escape(id)}"]`).forEach((li) => {
    li.outerHTML = epItem(ep, { showPodcast: li.dataset.show === '1' });
  });
}

view.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  const row = e.target.closest('[data-ep]');
  if (!btn || !row) return;
  const ep = episodeIndex.get(row.dataset.ep);
  if (!ep) return;
  const action = btn.dataset.action;
  if (action === 'play') playEpisode(ep);
  if (action === 'dl') startDownload(ep);
  if (action === 'cancel') cancelDownload(ep.id);
  if (action === 'done') markFinished(ep);
  if (action === 'menu') openMenu(ep);
});

// "Fertig": mark as heard. In Neu the row disappears; the toast offers to undo it.
function markFinished(ep) {
  const wasPlaying = state.current?.id === ep.id && !audio.paused;
  const before = state.progress[ep.id] ? { ...state.progress[ep.id] } : null;
  state.progress[ep.id] = { t: 0, d: state.progress[ep.id]?.d || ep.duration, played: true };
  state.queue = state.queue.filter((q) => q.id !== ep.id);
  save();
  if (wasPlaying) {
    audio.pause();
    playNext();
  }
  removeFromNew(ep.id);
  refreshEp(ep.id);
  const d = downloads.get(ep.id);
  if (d && !d.auto && state.autoDelete) deleteDownload(ep.id);
  scheduleSync();
  toast('Als fertig markiert.', {
    label: 'Rückgängig',
    fn: () => {
      if (before) state.progress[ep.id] = before;
      else delete state.progress[ep.id];
      save();
      if (location.hash.startsWith('#/new')) route();
      else refreshEp(ep.id);
      scheduleSync();
    },
  });
}

function removeFromNew(id) {
  if (!location.hash.startsWith('#/new')) return;
  document.querySelectorAll(`#view [data-ep="${CSS.escape(id)}"]`).forEach((li) => li.remove());
  const count = $('#newCount');
  if (count) count.textContent = Math.max(0, Number(count.textContent) - 1);
}

// Mark every episode of the same podcast published before `ref` as heard (ref itself stays).
const olderUnheard = (episodes, ref) => {
  const t = Date.parse(ref.pubDate) || 0;
  return episodes.filter((e) => e.id !== ref.id && (Date.parse(e.pubDate) || 0) < t && !state.progress[e.id]?.played);
};

async function markOlderFinished(ref) {
  let data;
  try {
    data = await loadFeed(ref.feedUrl);
  } catch {
    return toast('Der Feed ließ sich nicht laden.');
  }
  const older = olderUnheard(data.episodes, ref);
  if (!older.length) return toast('Keine älteren ungehörten Folgen.');
  const before = new Map(older.map((e) => [e.id, state.progress[e.id] ? { ...state.progress[e.id] } : null]));
  for (const e of older) state.progress[e.id] = { t: 0, d: state.progress[e.id]?.d || e.duration, played: true };
  state.queue = state.queue.filter((q) => !before.has(q.id));
  save();
  route();
  scheduleSync();
  toast(`${older.length} ältere ${older.length === 1 ? 'Folge' : 'Folgen'} als fertig markiert.`, {
    label: 'Rückgängig',
    fn: () => {
      for (const [id, p] of before) {
        if (p) state.progress[id] = p;
        else delete state.progress[id];
      }
      save();
      route();
      scheduleSync();
    },
  });
}

function toggleQueue(ep) {
  if (state.queue.some((q) => q.id === ep.id)) {
    state.queue = state.queue.filter((q) => q.id !== ep.id);
    toast('Aus der Warteschlange entfernt.');
  } else {
    state.queue.push(slim(ep));
    toast('In die Warteschlange gelegt.');
  }
  save();
  if (location.hash.startsWith('#/queue')) route();
}

function togglePlayed(ep) {
  const p = (state.progress[ep.id] ||= { t: 0, d: ep.duration });
  p.played = !p.played;
  if (!p.played) p.t = 0;
  save();
  refreshEp(ep.id);
  scheduleSync();
}

// Action sheet: a Raw sheet with tall buttons.
function openMenu(ep) {
  const m = $('#menu');
  const inQueue = state.queue.some((q) => q.id === ep.id);
  const played = state.progress[ep.id]?.played;
  const items = [
    [inQueue ? 'Aus der Warteschlange nehmen' : 'In die Warteschlange', () => toggleQueue(ep)],
    played ? ['Als ungehört markieren', () => togglePlayed(ep)] : ['Fertig', () => markFinished(ep)],
    downloads.has(ep.id)
      ? [`Download löschen (${fmtBytes(downloads.get(ep.id).size)})`, () => deleteDownload(ep.id, { byUser: true })]
      : active.has(ep.id)
        ? ['Download abbrechen', () => cancelDownload(ep.id)]
        : ['Laden für offline', () => startDownload(ep)],
    ['Alle älteren als fertig markieren', () => markOlderFinished(ep)],
  ];
  m.innerHTML = `
    <h3>${esc(ep.title)}</h3>
    <p class="raw-meta">${esc(ep.podcastTitle)}</p>
    <div class="menu-items">
      ${items.map((it, i) => `<button type="button" class="raw-block" data-i="${i}">${esc(it[0])}</button>`).join('')}
      <button type="button" class="raw-block" data-i="x">Abbrechen</button>
    </div>`;
  m.querySelectorAll('[data-i]').forEach(
    (b) =>
      (b.onclick = () => {
        m.close();
        items[b.dataset.i]?.[1]();
      })
  );
  m.showModal();
}

// Tap on the backdrop closes a sheet.
for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', (e) => e.target === d && d.close());

// ---------- views ----------
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;

function setHeader(title, back = false) {
  $('#title').textContent = title;
  document.title = title === 'Bibliothek' ? 'Podcasts' : `${title} – Podcasts`;
  $('#backBtn').classList.toggle('hidden', !back);
  const tab = (location.hash || '#/library').slice(2).split('/')[0];
  document.querySelectorAll('.tabs a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

const offlineNote = () => (navigator.onLine ? '' : '<p><mark>Offline</mark> Nur geladene Folgen lassen sich abspielen.</p>');

function viewLibrary() {
  setHeader('Bibliothek');
  const subs = Object.values(state.subs).sort((a, b) => a.title.localeCompare(b.title));
  let html = offlineNote();
  if (isIOS && !isStandalone)
    html += '<p class="raw-meta">Tipp: In Safari auf Teilen → Zum Home-Bildschirm tippen. Dann läuft die App im Vollbild, und Abos und Downloads bleiben dauerhaft gespeichert.</p>';
  if (state.queue.length) html += `<p><a href="#/queue">Warteschlange (${state.queue.length})</a></p>`;
  if (!subs.length) {
    html += '<p>Noch keine Abos.</p><p><a href="#/search">Podcasts suchen</a></p>';
  } else {
    html += `<p class="label">Abos</p><ul class="list">${subs
      .map(
        (s) => `<li><button type="button" class="raw-bare pod" data-feed="${esc(s.feedUrl)}">${art(s.artwork)}
          <span><b>${esc(s.title)}</b><span class="raw-meta">${esc(s.author || '')}</span></span></button></li>`
      )
      .join('')}</ul>`;
  }
  view.innerHTML = html;
  view.querySelectorAll('[data-feed]').forEach((b) => (b.onclick = () => openPodcast(b.dataset.feed)));
}

let newToken = 0;
async function viewNew() {
  setHeader('Neu');
  const subs = Object.keys(state.subs);
  if (!subs.length) {
    view.innerHTML = '<p>Abonniere Podcasts, dann stehen hier ihre neuesten Folgen.</p><p><a href="#/search">Podcasts suchen</a></p>';
    return;
  }
  const token = ++newToken;
  view.innerHTML = offlineNote() + loading();
  const { episodes: eps, failed } = await loadInbox();
  if (token !== newToken || !location.hash.startsWith('#/new')) return;
  const PAGE = 50;
  view.innerHTML =
    offlineNote() +
    `<p class="raw-meta"><span id="newCount">${eps.length}</span> ungehörte Folgen, die neueste zuerst.${
      state.autoDownload ? ` Die neuesten ${AUTO_COUNT} werden ${state.wifiOnly ? 'im Heim-WLAN ' : ''}automatisch geladen.` : ''
    }${state.autoDownload && state.wifiOnly && !state.homeNets.length ? ' <a href="#/downloads">Heim-WLAN festlegen</a>' : ''}</p>` +
    (failed ? `<p class="raw-meta">${failed} Feed(s) ließen sich nicht laden.</p>` : '') +
    (eps.length
      ? `<ul class="list" id="newList">${eps.slice(0, PAGE).map((e) => epItem(e, { showPodcast: true })).join('')}</ul>` +
        (eps.length > PAGE ? '<button type="button" class="raw-block" id="more">Ältere Folgen</button>' : '')
      : '<p>Alles gehört.</p>');
  let shown = PAGE;
  const more = $('#more');
  if (more)
    more.onclick = () => {
      // skip anything marked as heard since the list was built
      const next = eps.slice(shown, shown + PAGE).filter((e) => !state.progress[e.id]?.played);
      $('#newList').insertAdjacentHTML('beforeend', next.map((e) => epItem(e, { showPodcast: true })).join(''));
      shown += PAGE;
      if (shown >= eps.length) more.remove();
    };
}

async function viewDownloads() {
  setHeader('Downloads');
  const items = [...downloads.values()].sort((a, b) => b.at - a.at);
  const running = [...active.values()];
  const total = items.reduce((s, d) => s + d.size, 0);
  let usage = '';
  try {
    const est = await navigator.storage?.estimate?.();
    if (est?.quota) usage = ` · ${fmtBytes(est.usage)} von ${fmtBytes(est.quota)} Speicher belegt`;
  } catch {}
  const netId = state.wifiOnly && navigator.onLine ? await networkId() : null;
  if (!location.hash.startsWith('#/downloads')) return;
  const home = !!netId && state.homeNets.includes(netId);
  const netNote = !state.wifiOnly
    ? ''
    : !navigator.onLine
      ? ''
      : !netId
        ? '<p class="raw-meta">Das Netz ließ sich gerade nicht erkennen.</p>'
        : home
          ? '<p class="raw-meta">Du bist gerade in deinem Heim-WLAN.</p>'
          : `<p class="raw-meta">${
              state.homeNets.length
                ? 'Dieses Netz kennt die App nicht. Bist du zu Hause, hat dein Anschluss eine neue Adresse bekommen.'
                : 'Noch kein Heim-WLAN festgelegt. Tippe hier, während dein iPhone zu Hause im WLAN ist (nicht über Mobilfunk).'
            }</p><p><button type="button" class="raw-tap" id="homeNet">Das ist mein Heim-WLAN</button></p>`;
  const anyPlayed = items.some((d) => state.progress[d.ep.id]?.played);
  view.innerHTML = `
    ${offlineNote()}
    <p class="raw-meta">${items.length} ${items.length === 1 ? 'Folge' : 'Folgen'} · ${fmtBytes(total)}${usage}</p>
    <label class="check"><input type="checkbox" class="raw-check" id="autoDl" ${state.autoDownload ? 'checked' : ''}> Die ${AUTO_COUNT} neuesten ungehörten Folgen automatisch laden</label>
    <label class="check"><input type="checkbox" class="raw-check" id="autoDel" ${state.autoDelete ? 'checked' : ''}> Selbst geladene Folgen nach dem Hören löschen</label>
    <p class="raw-meta">Automatisch geladene Folgen verschwinden von selbst, sobald sie gehört sind oder neuere nachrücken.</p>
    <label class="check"><input type="checkbox" class="raw-check" id="wifiOnly" ${state.wifiOnly ? 'checked' : ''}> Automatisch nur im Heim-WLAN laden</label>
    ${netNote}
    <label class="check"><input type="checkbox" class="raw-check" id="adScan" ${state.adScan ? 'checked' : ''}> Eingefügte Werbung überspringen</label>
    <p class="raw-meta">Im Heim-WLAN holt die App jede geladene Folge ein- bis zweimal neu und vergleicht die Kopien. Viele Podcasts setzen bei jedem Abruf andere Werbespots ein; was sich unterscheidet, ist Werbung und wird beim Abspielen übersprungen. Werbung, die die Moderatoren selbst sprechen, bleibt drin.</p>
    ${anyPlayed ? '<p><button type="button" class="raw-tap" id="delPlayed">Gehörte löschen</button></p>' : ''}
    ${running.length ? `<p class="label">Wird geladen</p><ul class="list">${running.map((j) => epItem(j.ep, { showPodcast: true })).join('')}</ul>` : ''}
    ${
      items.length
        ? `<p class="label">Auf dem Gerät</p><ul class="list">${items.map((d) => epItem(d.ep, { showPodcast: true })).join('')}</ul>`
        : running.length
          ? ''
          : `<p>Noch nichts geladen. Tippe bei einer Folge auf ${icon('load')}, dann läuft sie auch ohne Netz.</p>`
    }`;
  $('#autoDl').onchange = (e) => {
    state.autoDownload = e.target.checked;
    save();
    if (state.autoDownload) scheduleSync();
    else for (const job of [...waiting]) if (job.auto) cancelDownload(job.ep.id, { byUser: false });
  };
  $('#autoDel').onchange = (e) => {
    state.autoDelete = e.target.checked;
    save();
  };
  $('#wifiOnly').onchange = (e) => {
    state.wifiOnly = e.target.checked;
    save();
    route();
    scheduleSync();
  };
  $('#adScan').onchange = (e) => {
    state.adScan = e.target.checked;
    save();
    if (state.adScan) pump();
    else scanCtrl?.abort();
  };
  const homeBtn = $('#homeNet');
  if (homeBtn) homeBtn.onclick = markHomeNet;
  const del = $('#delPlayed');
  if (del)
    del.onclick = async () => {
      const ids = items.filter((d) => state.progress[d.ep.id]?.played).map((d) => d.ep.id);
      for (const id of ids) await deleteDownload(id);
      toast(`${ids.length} ${ids.length === 1 ? 'Folge' : 'Folgen'} gelöscht.`);
    };
}

let searchTimer, lastQuery = '';
function viewSearch() {
  setHeader('Suche');
  view.innerHTML = `
    <input id="q" type="text" inputmode="search" enterkeyhint="search" placeholder="Podcast oder Feed-URL" aria-label="Podcast oder Feed-URL" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" style="width:100%" value="${esc(lastQuery)}">
    <p class="raw-meta">Durchsucht das Apple-Podcast-Verzeichnis, bei Bedarf fyyd.de. Eine RSS-Feed-URL geht auch.</p>
    <div id="results"></div>`;
  const q = $('#q');
  q.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => doSearch(q.value.trim()), 350);
  };
  // Must not return a value: a handler property that returns false cancels the key press,
  // which swallowed every typed character on the iPhone.
  q.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    q.blur();
    doSearch(q.value.trim());
  });
  if (lastQuery) doSearch(lastQuery);
  else if (!isIOS) q.focus();
}

// Two directories, both searchable straight from the browser: Apple first, fyyd.de if Apple fails or finds
// nothing. (Not via the Worker: Apple throttles requests from Cloudflare's shared addresses.)
async function searchApple(term) {
  const r = await fetch(`https://itunes.apple.com/search?media=podcast&entity=podcast&limit=30&term=${encodeURIComponent(term)}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`Status ${r.status}`);
  const { results = [] } = await r.json();
  return results
    .filter((p) => p.feedUrl)
    .map((p) => ({ feedUrl: p.feedUrl, title: p.collectionName, author: p.artistName, thumb: p.artworkUrl100, artwork: p.artworkUrl600 || p.artworkUrl100 }));
}

async function searchFyyd(term) {
  const r = await fetch(`https://api.fyyd.de/0.2/search/podcast?title=${encodeURIComponent(term)}&count=30`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Status ${r.status}`);
  const { data = [] } = await r.json();
  return data
    .filter((p) => p.xmlURL)
    .map((p) => ({ feedUrl: p.xmlURL, title: p.title, author: p.author, thumb: p.smallImageURL || p.imgURL, artwork: p.imgURL }));
}

async function searchDirectories(term) {
  const errors = [];
  for (const source of [searchApple, searchFyyd]) {
    try {
      const list = await source(term);
      if (list.length) return list;
    } catch (e) {
      const name = source === searchApple ? 'Apple' : 'fyyd';
      errors.push(`${name}: ${e.name === 'TimeoutError' ? 'keine Antwort' : e.message}`);
    }
  }
  if (errors.length === 2) throw new Error(errors.join(' · '));
  return [];
}

async function doSearch(term) {
  lastQuery = term;
  const box = $('#results');
  if (!box) return;
  if (!term) return (box.innerHTML = '');
  if (/^https?:\/\//i.test(term)) {
    box.innerHTML = '<button type="button" class="raw-block" id="openFeed">Feed öffnen</button>';
    $('#openFeed').onclick = () => openPodcast(term);
    return;
  }
  if (!navigator.onLine) return (box.innerHTML = '<p>Offline: Suchen geht gerade nicht.</p>');
  box.innerHTML = loading();
  try {
    const list = await searchDirectories(term);
    if (term !== lastQuery) return;
    for (const p of list) metaHints.set(p.feedUrl, { title: p.title, author: p.author, artwork: p.artwork });
    box.innerHTML = list.length
      ? `<ul class="list">${list
          .map(
            (p) => `<li><button type="button" class="raw-bare pod" data-feed="${esc(p.feedUrl)}">${art(p.thumb)}
              <span><b>${esc(p.title)}</b><span class="raw-meta">${esc(p.author || '')}${state.subs[p.feedUrl] ? ' · abonniert' : ''}</span></span></button></li>`
          )
          .join('')}</ul>`
      : '<p>Nichts gefunden.</p>';
    box.querySelectorAll('[data-feed]').forEach((b) => (b.onclick = () => openPodcast(b.dataset.feed)));
  } catch (e) {
    if (term !== lastQuery) return;
    box.innerHTML = `<p>Die Suche ist fehlgeschlagen.</p><p class="raw-meta">${esc(e.message)}</p>`;
  }
}

function openPodcast(feedUrl) {
  location.hash = `#/podcast/${encodeURIComponent(feedUrl)}`;
}

async function viewPodcast(feedUrl) {
  const hint = state.subs[feedUrl] || metaHints.get(feedUrl);
  setHeader(hint?.title || 'Podcast', true);
  view.innerHTML = loading();
  let data;
  try {
    data = await loadFeed(feedUrl);
  } catch (e) {
    view.innerHTML = `<p>Der Feed ließ sich nicht laden.</p><p class="raw-meta">${esc(e.message)}</p>`;
    return;
  }
  if (!location.hash.includes(encodeURIComponent(feedUrl))) return;
  const { podcast, episodes } = data;
  setHeader(podcast.title, true);
  const subbed = !!state.subs[feedUrl];
  view.innerHTML = `
    <div class="hero">
      ${art(podcast.artwork, 'big')}
      <div>
        <p class="raw-meta">${esc(podcast.author)}</p>
        <button type="button" class="raw-tap" id="subBtn" aria-pressed="${subbed}">${subbed ? 'Abonniert' : 'Abonnieren'}</button>
      </div>
    </div>
    <p class="desc" id="desc">${esc(plain(podcast.description))}</p>
    ${
      episodes.length && olderUnheard(episodes, episodes[0]).length
        ? '<p><button type="button" class="raw-tap" id="olderBtn">Alles außer der neuesten Folge als fertig markieren</button></p>'
        : ''
    }
    <p class="label">${episodes.length} Folgen · ${episodes.filter((e) => !state.progress[e.id]?.played).length} ungehört</p>
    <ul class="list" id="eps">${episodes.slice(0, 50).map((e) => epItem(e)).join('')}</ul>
    ${episodes.length > 50 ? '<button type="button" class="raw-block" id="more">Ältere Folgen</button>' : ''}`;
  $('#desc').onclick = (e) => {
    e.currentTarget.classList.toggle('open');
  };
  const olderBtn = $('#olderBtn');
  if (olderBtn) olderBtn.onclick = () => markOlderFinished(episodes[0]);
  $('#subBtn').onclick = () => {
    if (state.subs[feedUrl]) {
      delete state.subs[feedUrl];
      toast('Abo beendet.');
    } else {
      state.subs[feedUrl] = { feedUrl, title: podcast.title, author: podcast.author, artwork: podcast.artwork };
      toast('Abonniert.');
    }
    save();
    scheduleSync();
    const b = $('#subBtn');
    b.setAttribute('aria-pressed', String(!!state.subs[feedUrl]));
    b.textContent = state.subs[feedUrl] ? 'Abonniert' : 'Abonnieren';
  };
  let shown = 50;
  const more = $('#more');
  if (more)
    more.onclick = () => {
      $('#eps').insertAdjacentHTML('beforeend', episodes.slice(shown, shown + 50).map((e) => epItem(e)).join(''));
      shown += 50;
      if (shown >= episodes.length) more.remove();
    };
}

function viewQueue() {
  setHeader('Warteschlange', true);
  view.innerHTML = state.queue.length
    ? `<ul class="list">${state.queue.map((e) => epItem(e, { showPodcast: true })).join('')}</ul>`
    : `<p>Die Warteschlange ist leer. Unter ${icon('more')} legst du eine Folge hinein.</p>`;
}

// Asked once per device: the key that lets the app use its Cloudflare Worker.
function viewKey() {
  setHeader('Zugang');
  document.querySelectorAll('.tabs a').forEach((a) => a.removeAttribute('aria-current'));
  view.innerHTML = `
    <p>Gib einmal den Zugangsschlüssel ein. Danach merkt sich die App ihn auf diesem Gerät.</p>
    <input id="keyInput" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Zugangsschlüssel" placeholder="Zugangsschlüssel" style="width:100%">
    <p class="raw-meta" id="keyMsg">${keyRejected ? 'Der Schlüssel stimmt nicht.' : ''}</p>
    <button type="button" class="raw-block" id="keySave">Speichern</button>`;
  keyRejected = false;
  $('#keySave').onclick = async () => {
    const key = $('#keyInput').value.trim();
    if (!key) return;
    localStorage.setItem(KEY_STORE, key);
    $('#keyMsg').textContent = 'Prüfe …';
    try {
      const r = await api('/api/ping');
      if (!r.ok) throw new Error(String(r.status));
      location.hash = '#/library';
      scheduleSync();
    } catch {
      // A wrong key re-renders this screen with its message (see api()); anything else is the network.
      if (localStorage.getItem(KEY_STORE)) $('#keyMsg').textContent = 'Keine Verbindung. Bist du online?';
    }
  };
}

function route() {
  const h = location.hash || '#/library';
  if (needsKey() || h.startsWith('#/key')) return viewKey();
  if (h.startsWith('#/podcast/')) return viewPodcast(decodeURIComponent(h.slice(10)));
  if (h.startsWith('#/new')) return viewNew();
  if (h.startsWith('#/downloads')) return viewDownloads();
  if (h.startsWith('#/search')) return viewSearch();
  if (h.startsWith('#/queue')) return viewQueue();
  return viewLibrary();
}
window.addEventListener('hashchange', () => {
  route();
  window.scrollTo(0, 0);
});
// Going on- or offline re-renders the page for the offline note, but never while you are typing:
// rebuilding the page would throw away the text field and the keyboard.
const typing = () => document.activeElement?.matches?.('#view input, #view textarea');
window.addEventListener('online', () => ((net.at = 0), typing() || route(), scheduleSync()));
window.addEventListener('offline', () => typing() || route());
$('#backBtn').onclick = (e) => {
  e.preventDefault();
  if (history.length > 1) history.back();
  else location.hash = '#/library';
};

// ---------- player ----------
let pendingSeek = null;

function loadEpisode(ep, autoplay) {
  const prev = state.current?.id;
  state.current = slim(ep);
  save();
  const p = state.progress[ep.id];
  pendingSeek = p && !p.played && p.t > 5 ? p.t : 0;
  audio.src = downloads.get(ep.id)?.url || ep.audio;
  audio.playbackRate = audio.defaultPlaybackRate = state.speed;
  updatePlayerUI();
  setMediaSession(ep);
  if (autoplay) audio.play().catch((e) => toast(`Wiedergabe fehlgeschlagen: ${e.message}`));
  if (prev && prev !== ep.id) refreshEp(prev);
  refreshEp(ep.id);
}

// Switch the loaded episode to its downloaded file, at the same position.
function useLocalFile(play) {
  const local = downloads.get(state.current?.id)?.url;
  if (!local || audio.src === local) return false;
  pendingSeek = audio.currentTime || state.progress[state.current.id]?.t || 0;
  audio.src = local;
  audio.playbackRate = audio.defaultPlaybackRate = state.speed;
  if (play) audio.play().catch(() => {});
  updatePlayerUI();
  return true;
}

// ---------- staying awake while paused ----------
// iOS freezes a home-screen web app a few seconds after its audio pauses in the background. Play on the
// lock screen or on AirPods then calls code that isn't running, and nothing happens. So during a pause an
// inaudible Web Audio tone keeps the page awake for a while. Web Audio doesn't appear on the lock screen,
// which keeps showing the paused episode with its play button. After that the page may sleep, and play and
// pause go back to iOS, which then drives the <audio> element itself.
const AWAKE_AFTER_PAUSE = 30 * 60000;
let keeper = null; // AudioContext
let keeperTimer = null;

// Starts or resumes the tone. iOS only allows that from a tap, so every play button calls it.
function keepAwake() {
  clearTimeout(keeperTimer);
  try {
    if (!keeper) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      keeper = new Ctx();
      const tone = keeper.createOscillator();
      const level = keeper.createGain();
      tone.frequency.value = 20; // below hearing, and at −80 dB on top
      level.gain.value = 0.0001;
      tone.connect(level);
      level.connect(keeper.destination);
      tone.start();
    }
    if (keeper.state !== 'running') keeper.resume().catch(() => {});
  } catch {}
}

function sleepLater() {
  clearTimeout(keeperTimer);
  if (keeper) keeperTimer = setTimeout(letSleep, AWAKE_AFTER_PAUSE);
}

function letSleep() {
  clearTimeout(keeperTimer);
  keeper?.close().catch(() => {});
  keeper = null;
  setPlayHandlers(false);
}

// Play from any button: in the app, on the lock screen, on AirPods.
function resumePlayback() {
  if (!state.current || !audio.src) return;
  keepAwake();
  if (useLocalFile(true)) return;
  // After a long pause a stream's connection may be gone and the element stuck in an error: load it anew.
  if (audio.error) {
    pendingSeek = audio.currentTime > 0 ? audio.currentTime : state.progress[state.current.id]?.t || 0;
    audio.src = downloads.get(state.current.id)?.url || state.current.audio;
    audio.playbackRate = audio.defaultPlaybackRate = state.speed;
  }
  audio.play().catch(() => {});
}

function playEpisode(ep) {
  if (state.current?.id === ep.id && audio.src) {
    audio.paused ? resumePlayback() : audio.pause();
    return;
  }
  if (!navigator.onLine && !downloads.has(ep.id)) return toast('Offline: Diese Folge ist nicht geladen.');
  state.queue = state.queue.filter((q) => q.id !== ep.id);
  keepAwake();
  loadEpisode(ep, true);
}

audio.addEventListener('loadedmetadata', () => {
  if (pendingSeek) audio.currentTime = pendingSeek;
  pendingSeek = null;
  audio.playbackRate = state.speed; // iOS resets it on a new source
});

function saveProgress() {
  if (!state.current || pendingSeek) return;
  const p = (state.progress[state.current.id] ||= {});
  p.t = audio.currentTime;
  p.d = audio.duration || state.current.duration;
  save();
}

// Ad positions are those of the downloaded file; a stream gets other spots, so only the file skips.
let adHeard = null; // the ad you chose to hear after all
function skipAds() {
  const id = state.current.id;
  const d = downloads.get(id);
  const ads = state.ads[id];
  // Only while playing: a saved position inside an ad is skipped once you press play, not on start-up.
  if (!d || !ads?.length || audio.src !== d.url || audio.paused) return;
  const t = audio.currentTime;
  const ad = ads.find(([s, e]) => t >= s - 0.25 && t < e - 0.5);
  if (!ad || adHeard === `${id}@${ad[0]}`) return;
  audio.currentTime = ad[1];
  toast(`Werbung übersprungen (${fmtTime(ad[1] - ad[0])})`, {
    label: 'Anhören',
    fn: () => {
      adHeard = `${id}@${ad[0]}`;
      audio.currentTime = ad[0];
    },
  });
}

let lastSave = 0;
audio.addEventListener('timeupdate', () => {
  if (!state.current || pendingSeek) return;
  skipAds();
  updateProgressUI();
  if (Date.now() - lastSave > 5000) {
    lastSave = Date.now();
    saveProgress();
    updatePositionState();
  }
});
audio.addEventListener('pause', () => {
  saveProgress();
  updatePlayButtons();
  sleepLater();
});
// Also when iOS started the element itself (lock screen while the page slept): take the buttons back.
audio.addEventListener('play', () => {
  updatePlayButtons();
  keepAwake();
  setPlayHandlers(true);
});
audio.addEventListener('ended', () => {
  const ep = state.current;
  if (ep) {
    state.progress[ep.id] = { t: 0, d: audio.duration, played: true };
    save();
  }
  if (sleepMode === 'end') {
    setSleep('off');
    letSleep();
  } else playNext();
  if (ep) {
    removeFromNew(ep.id);
    const d = downloads.get(ep.id);
    if (d && !d.auto && state.autoDelete) deleteDownload(ep.id);
  }
  scheduleSync(); // removes heard automatic downloads and fetches the next one
});
audio.addEventListener('error', () => state.current && audio.src && toast('Audio ließ sich nicht laden.'));

function playNext() {
  const next = state.queue.shift();
  save();
  if (next) loadEpisode(next, true);
  else {
    updatePlayButtons();
    letSleep(); // nothing left to resume
  }
}

function skip(sec) {
  audio.currentTime = Math.max(0, Math.min((audio.duration || Infinity) - 1, audio.currentTime + sec));
  updateProgressUI();
}

function updatePlayButtons() {
  const label = audio.paused ? 'Abspielen' : 'Pause';
  for (const b of [$('#play'), $('#miniPlay')]) {
    b.innerHTML = icon(audio.paused ? 'play' : 'pause');
    b.setAttribute('aria-label', label);
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
  refreshEp(state.current?.id);
}

function updateProgressUI() {
  const d = audio.duration || state.current?.duration || 0;
  const t = audio.currentTime;
  $('#miniBar').style.width = d ? `${(t / d) * 100}%` : '0';
  if (seeking) return; // the finger is on the handle: line and times follow it, not the playback
  seek.value = d ? Math.round((t / d) * 1000) : 0;
  seek.style.setProperty('--played', seek.value / 1000);
  $('#cur').textContent = fmtTime(t);
  $('#rem').textContent = `-${fmtTime(d - t)}`;
}

function updatePlayerUI() {
  const ep = state.current;
  $('#mini').classList.toggle('hidden', !ep);
  if (!ep) return;
  $('#sheetArt').innerHTML = art(downloads.get(ep.id)?.artUrl || ep.artwork);
  $('#miniTitle').textContent = $('#sheetTitle').textContent = ep.title;
  $('#miniShow').textContent = $('#sheetShow').textContent = ep.podcastTitle + (downloads.has(ep.id) ? ' · offline' : '');
  $('#sheetNotes').innerHTML = sanitize(ep.notes);
  $('#speed').textContent = `Tempo ${String(state.speed).replace('.', ',')}×`;
  updatePlayButtons();
  updateProgressUI();
}

const togglePlay = () => (audio.paused ? resumePlayback() : audio.pause());
$('#miniPlay').onclick = togglePlay;
$('#play').onclick = togglePlay;
$('#back15').onclick = () => skip(-15);
$('#fwd30').onclick = () => skip(30);
$('#miniOpen').onclick = () => $('#sheet').showModal();
$('#sheetClose').innerHTML = icon('close');
$('#sheetClose').onclick = () => $('#sheet').close();
$('#queueBtn').onclick = () => {
  $('#sheet').close();
  location.hash = '#/queue';
};

// Swipe down from the top of the sheet closes it. The sheet follows the finger (no motion after release:
// it is simply gone, or back in place). Not from the slider: seeking with a sloppy thumb is not a goodbye.
let touchY = null;
$('#sheet').addEventListener('touchstart', (e) => {
  touchY = $('#sheet').scrollTop <= 0 && e.touches.length === 1 && e.target !== seek ? e.touches[0].clientY : null;
}, { passive: true });
$('#sheet').addEventListener('touchmove', (e) => {
  if (touchY === null) return;
  // The first 8px don't count, or every tap would make the sheet wobble.
  const dy = $('#sheet').scrollTop <= 0 ? e.touches[0].clientY - touchY - 8 : 0;
  $('#sheet').style.transform = dy > 0 ? `translateY(${dy}px)` : '';
}, { passive: true });
$('#sheet').addEventListener('touchend', (e) => {
  $('#sheet').style.transform = '';
  if (touchY !== null && e.changedTouches[0].clientY - touchY > 90) $('#sheet').close();
  touchY = null;
});
$('#sheet').addEventListener('touchcancel', () => {
  $('#sheet').style.transform = '';
  touchY = null;
});

let seeking = false;
const seek = $('#seek');
seek.addEventListener('input', () => {
  seeking = true;
  const d = audio.duration || state.current?.duration || 0;
  const t = (seek.value / 1000) * d;
  seek.style.setProperty('--played', seek.value / 1000);
  $('#cur').textContent = fmtTime(t);
  $('#rem').textContent = `-${fmtTime(d - t)}`;
});
seek.addEventListener('change', () => {
  if (audio.duration) audio.currentTime = (seek.value / 1000) * audio.duration;
  seeking = false;
  updateProgressUI();
});
// Dragged away and back to the same spot there is no change event, so letting go ends the seeking too.
seek.addEventListener('pointerup', () => (seeking = false));
seek.addEventListener('pointercancel', () => (seeking = false));

const SPEEDS = [0.8, 1, 1.2, 1.5, 1.75, 2];
$('#speed').onclick = () => {
  state.speed = SPEEDS[(SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length] || 1;
  audio.playbackRate = audio.defaultPlaybackRate = state.speed;
  $('#speed').textContent = `Tempo ${String(state.speed).replace('.', ',')}×`;
  save();
};

// Sleep timer
let sleepMode = 'off', sleepTimer = null;
const SLEEP = ['off', 15, 30, 60, 'end'];
function setSleep(mode) {
  sleepMode = mode;
  clearTimeout(sleepTimer);
  // Asleep: no need to keep the page awake for the lock screen.
  if (typeof mode === 'number') sleepTimer = setTimeout(() => (audio.pause(), letSleep(), setSleep('off')), mode * 60000);
  const b = $('#sleep');
  b.textContent = mode === 'off' ? 'Timer aus' : mode === 'end' ? 'Bis Folgenende' : `Timer ${mode} Min.`;
  b.setAttribute('aria-pressed', String(mode !== 'off'));
}
$('#sleep').onclick = () => setSleep(SLEEP[(SLEEP.indexOf(sleepMode) + 1) % SLEEP.length]);

// Lock screen / Control Center / AirPods
function setMediaSession(ep) {
  if (!('mediaSession' in navigator)) return;
  const src = downloads.get(ep.id)?.artUrl || ep.artwork;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: ep.title,
    artist: ep.podcastTitle,
    album: ep.podcastTitle,
    artwork: src ? [{ src, sizes: '512x512' }] : [],
  });
}
function updatePositionState() {
  if (!('mediaSession' in navigator) || !audio.duration || !isFinite(audio.duration)) return;
  try {
    navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate });
  } catch {}
}
function onMedia(action, fn) {
  try {
    navigator.mediaSession?.setActionHandler(action, fn);
  } catch {}
}
// While the page is awake, play runs resumePlayback (switches to the downloaded file, recovers a dropped
// stream). Without handlers iOS plays and pauses the <audio> element itself, which works while the page sleeps.
function setPlayHandlers(on) {
  onMedia('play', on ? resumePlayback : null);
  onMedia('pause', on ? () => audio.pause() : null);
}
if ('mediaSession' in navigator) {
  const h = onMedia;
  setPlayHandlers(true);
  h('seekbackward', (d) => skip(-(d.seekOffset || 15)));
  h('seekforward', (d) => skip(d.seekOffset || 30));
  h('seekto', (d) => {
    audio.currentTime = d.seekTime;
    updatePositionState();
  });
  h('nexttrack', () => state.queue.length && playNext());
  audio.addEventListener('ratechange', updatePositionState);
  audio.addEventListener('seeked', updatePositionState);
}

// Hidden: save the position. Visible again: check feeds for new episodes to fetch.
// The phone may be in another network by then, so the network is checked anew.
document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? saveProgress() : ((net.at = 0), scheduleSync())));

// ---------- boot ----------
// Tell iOS this is a media player (iOS 17+): playback, also with the ring/silent switch on silent.
try {
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
} catch {}
await initDownloads();
if (state.current) loadEpisode(state.current, false);
setSleep('off');
route();
scheduleSync();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
