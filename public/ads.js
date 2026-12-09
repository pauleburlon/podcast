// Finds dynamically inserted ads by comparing two downloads of the same episode.
// Hosts such as Podigee stitch ad spots into the MP3 when it is requested, and a different listener
// gets different spots. The episode itself is the same bytes in every copy, so every stretch of the
// first copy that the second copy does not contain is an ad. Works on MPEG audio (MP3) only.
// No DOM here, so Node can run it too.

const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0], // MPEG-1 Layer III
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0], // MPEG-2/2.5 Layer III
};
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

// Length in bytes and duration in seconds of the frame starting at buf[i], or null if none starts there.
function frameAt(buf, i) {
  if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (buf[i + 1] >> 3) & 3;
  const layer = (buf[i + 1] >> 1) & 3;
  if (version === 1 || layer !== 1) return null;
  const bitrate = buf[i + 2] >> 4;
  const rate = (buf[i + 2] >> 2) & 3;
  if (bitrate === 0 || bitrate === 15 || rate === 3) return null;
  const mpeg1 = version === 3;
  const sr = RATES[version][rate];
  const length = Math.floor(((mpeg1 ? 144 : 72) * BITRATES[mpeg1 ? 1 : 2][bitrate] * 1000) / sr) + ((buf[i + 2] >> 1) & 1);
  return { length, seconds: (mpeg1 ? 1152 : 576) / sr };
}

// Fingerprints every MP3 frame of a file that arrives in chunks: one 53-bit hash per frame and the
// time it starts at. Only the hashes are kept, so a second copy never has to be stored.
export class FrameHasher {
  constructor() {
    this.hashes = [];
    this.times = [];
    this.duration = 0;
    this.rest = new Uint8Array(0);
    this.skip = -1; // bytes of the ID3 tag still to skip; -1 until the start of the file is seen
  }

  push(chunk) {
    let buf = chunk;
    if (this.rest.length) {
      buf = new Uint8Array(this.rest.length + chunk.length);
      buf.set(this.rest);
      buf.set(chunk, this.rest.length);
    }
    this.rest = buf.subarray(this.scan(buf, false));
    // A copy, so the next push can't be confused by a reused chunk buffer.
    this.rest = this.rest.slice();
  }

  finish() {
    this.scan(this.rest, true);
    this.rest = new Uint8Array(0);
    return { hashes: this.hashes, times: this.times, duration: this.duration };
  }

  // Returns how far it got; the bytes after that wait for the next chunk.
  scan(buf, last) {
    let i = 0;
    if (this.skip === -1) {
      if (buf.length < 10 && !last) return 0;
      this.skip = 0;
      if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
        const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
        this.skip = 10 + size + (buf[5] & 0x10 ? 10 : 0);
      }
    }
    if (this.skip) {
      const n = Math.min(this.skip, buf.length);
      this.skip -= n;
      i = n;
      if (this.skip) return buf.length;
    }
    const n = buf.length;
    while (i + 4 <= n) {
      const f = frameAt(buf, i);
      if (f) {
        const end = i + f.length;
        if (end + 4 > n && !last) return i; // wait for the next header to confirm this one
        if (end <= n && (end + 4 > n || frameAt(buf, end))) {
          this.hashes.push(hashFrame(buf, i, end));
          this.times.push(this.duration);
          this.duration += f.seconds;
          i = end;
          continue;
        }
      }
      i++;
    }
    return last ? n : i;
  }
}

function hashFrame(buf, from, to) {
  let h1 = 0x811c9dc5;
  let h2 = to - from;
  for (let k = from; k < to; k++) {
    const c = buf[k];
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
    h2 ^= h2 >>> 15;
  }
  return (h2 >>> 11) * 4294967296 + (h1 >>> 0);
}

// Feeds a ReadableStream through a FrameHasher. onBytes reports progress.
export async function hashStream(stream, onBytes) {
  const hasher = new FrameHasher();
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hasher.push(value);
    onBytes?.(value.byteLength);
  }
  return hasher.finish();
}

const MIN_AD = 5; // seconds; shorter differences are file headers, not ads
const JOIN_GAP = 1.5; // seconds; ad spots this close together are one block

// Stretches of a (in seconds) that b does not contain, as [[start, end], ...].
// Returns null when the copies share too little to be compared (another format, re-encoded audio).
export function differences(a, b) {
  const nA = a.hashes.length, nB = b.hashes.length;
  if (nA < 100 || nB < 100) return null;

  // Anchors: frames that occur exactly once in each copy (patience diff). Silence repeats, speech doesn't.
  const countA = new Map(), countB = new Map(), posB = new Map();
  for (const h of a.hashes) countA.set(h, (countA.get(h) || 0) + 1);
  b.hashes.forEach((h, j) => {
    countB.set(h, (countB.get(h) || 0) + 1);
    posB.set(h, j);
  });
  const pairA = [], pairB = [];
  a.hashes.forEach((h, i) => {
    if (countA.get(h) === 1 && countB.get(h) === 1) {
      pairA.push(i);
      pairB.push(posB.get(h));
    }
  });

  // The longest run of anchors in the same order in both copies is the episode; an ad that happens to
  // appear at another spot in the other copy falls out here.
  const tails = [], prev = new Int32Array(pairB.length).fill(-1);
  for (let k = 0; k < pairB.length; k++) {
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairB[tails[mid]] < pairB[k]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  }
  // match[i] is the frame of b that frame i of a equals, or -1.
  const match = new Int32Array(nA).fill(-1);
  for (let k = tails.length ? tails[tails.length - 1] : -1; k !== -1; k = prev[k]) {
    const i0 = pairA[k], j0 = pairB[k];
    match[i0] = j0;
    for (let i = i0 + 1, j = j0 + 1; i < nA && j < nB && match[i] < 0 && a.hashes[i] === b.hashes[j]; i++, j++) match[i] = j;
    for (let i = i0 - 1, j = j0 - 1; i >= 0 && j >= 0 && match[i] < 0 && a.hashes[i] === b.hashes[j]; i--, j--) match[i] = j;
  }
  // Frames without an anchor nearby (repeated silence, a jingle) still match when they line up with the
  // start or end of the gap in b between the same neighbours.
  for (let i = 0; i < nA; i++) {
    if (match[i] >= 0) continue;
    let k = i;
    while (k + 1 < nA && match[k + 1] < 0) k++;
    const jFrom = i > 0 ? match[i - 1] + 1 : 0;
    const jTo = k + 1 < nA ? match[k + 1] - 1 : nB - 1;
    let x = i, y = jFrom;
    while (x <= k && y <= jTo && a.hashes[x] === b.hashes[y]) match[x++] = y++;
    let u = k, v = jTo;
    while (u >= x && v >= y && a.hashes[u] === b.hashes[v]) match[u--] = v--;
    i = k;
  }
  const matched = match.map((j) => (j >= 0 ? 1 : 0));

  const end = (i) => (i + 1 < nA ? a.times[i + 1] : a.duration);
  const runs = [];
  for (let i = 0; i < nA; i++) {
    if (matched[i]) continue;
    let k = i;
    while (k + 1 < nA && !matched[k + 1]) k++;
    const last = runs[runs.length - 1];
    if (last && a.times[i] - last[1] < JOIN_GAP) last[1] = end(k);
    else runs.push([a.times[i], end(k)]);
    i = k;
  }
  const ads = runs.filter(([s, e]) => e - s >= MIN_AD);
  const total = ads.reduce((sum, [s, e]) => sum + e - s, 0);
  if (total > a.duration * 0.5) return null;
  return ads.map(([s, e]) => [Math.round(s * 100) / 100, Math.round(e * 100) / 100]);
}

// Joins the ad stretches found by several comparisons.
export function mergeRanges(...lists) {
  const all = lists.flat().sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [s, e] of all) {
    const last = out[out.length - 1];
    if (last && s - last[1] < JOIN_GAP) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}
