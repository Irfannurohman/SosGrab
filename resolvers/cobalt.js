'use strict';

const { fetchWithTimeout } = require('./util');
const budget = require('./budget');

// Instance cobalt publik yang terverifikasi (27 Nov 2026). Urutan = urutan percobaan.
const INSTANCES = [
  'https://co.otomir23.me', // semua layanan + audio, respons ~1 dtk
  'https://dwnld.nichind.dev', // tanpa TikTok
];

const REQUEST_TIMEOUT = 10000; // instance sehat menjawab < 3 dtk
const MIN_MS = 1500; // sisa anggaran minimum untuk memulai percobaan
const LAST_RESORT_MS = 5000; // sisa anggaran untuk mencoba instance yang sedang di-skip

// Lama sebuah instance di-skip menurut jenis kegagalan
const SKIP_MS = {
  dead: 10 * 60 * 1000,
  busy: 20 * 1000,
  auth: 30 * 60 * 1000,
  unsupported: 10 * 60 * 1000,
};

const REASON = {
  busy: 'server unduhan penuh, coba lagi sebentar lagi',
  auth: 'server unduhan membutuhkan kunci API',
  dead: 'server unduhan tidak terjangkau',
  unsupported: 'server unduhan tidak mendukung link ini',
  invalid: 'link ditolak server unduhan (mungkin konten privat atau dibatasi)',
};

// kunci: "instance" untuk kondisi instance, "instance|host" untuk keterbatasan per layanan
const healthState = new Map();

function classify(status, data) {
  if (status === 429) return 'busy';
  if (status === 401 || status === 403) return 'auth';
  const code = (data && data.status === 'error' && data.error && data.error.code) || '';
  if (code.includes('auth')) return 'auth';
  if (code === 'content.no_valid_content') return 'unsupported';
  if (code) return 'invalid';
  if (data && ((data.status === 'tunnel' || data.status === 'redirect') && data.url)) return 'ok';
  if (data && data.status === 'picker' && Array.isArray(data.picker) && data.picker.length) return 'ok';
  return 'dead';
}

function mark(state, kind, instance, host) {
  state.set(kind === 'unsupported' ? instance + '|' + host : instance, { kind, until: Date.now() + SKIP_MS[kind] });
  if (state.size > 100) state.clear();
}

function clear(state, instance, host) {
  state.delete(instance);
  state.delete(instance + '|' + host);
}

function isSkipped(state, key, now) {
  const entry = state.get(key);
  return Boolean(entry && entry.until > now);
}

// Instance yang boleh dicoba lebih dulu (urutan asli dijaga)
function fresh(instances, state, now, host) {
  return instances.filter((i) => !isSkipped(state, i, now) && !isSkipped(state, i + '|' + host, now));
}

// Instance yang sedang di-skip, diurutkan dari yang paling cepat pulih
function skipped(instances, state, now, host) {
  return instances
    .filter((i) => !fresh([i], state, now, host).length)
    .map((i) => ({ i, until: Math.max((state.get(i) || {}).until || 0, (state.get(i + '|' + host) || {}).until || 0) }))
    .sort((a, b) => a.until - b.until)
    .map((x) => x.i);
}

function hostname(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function toItems(data, instance, audioOnly) {
  const source = 'cobalt (' + new URL(instance).hostname + ')';
  if ((data.status === 'tunnel' || data.status === 'redirect') && data.url) {
    return { items: [{ url: data.url, type: audioOnly ? 'audio' : 'video' }], source };
  }
  return {
    items: data.picker
      .filter((p) => p && p.url)
      .map((p) => ({ url: p.url, type: p.type === 'photo' ? 'photo' : 'video' })),
    source,
  };
}

async function request(instance, payload, fetchImpl) {
  const r = await fetchImpl(
    instance + '/',
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    REQUEST_TIMEOUT
  );
  const text = await r.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* bukan JSON: ditangani classify sebagai 'dead' */
  }
  return { status: r.status, data };
}

/**
 * Minta hasil unduh dari pool instance cobalt.
 * Instance yang gagal diingat (lihat SKIP_MS) agar tidak membuang waktu di request berikutnya,
 * dan tetap dicoba sebagai upaya terakhir bila instance yang sehat semuanya gagal.
 * Mengembalikan { items: [{ url, type }], source } atau melempar Error dengan pesan sebab.
 */
async function pickDownloads(
  url,
  { audioOnly = false, instances = INSTANCES, health = healthState, fetchImpl = fetchWithTimeout } = {}
) {
  const payload = { url, videoQuality: '1080', filenameStyle: 'pretty' };
  if (audioOnly) payload.downloadMode = 'audio';

  const host = hostname(url);
  const now = Date.now();
  const primary = fresh(instances, health, now, host);
  const lastResort = skipped(instances, health, now, host);

  let lastKind = '';
  for (const instance of [...primary, ...lastResort]) {
    const reserve = primary.includes(instance) ? MIN_MS : LAST_RESORT_MS;
    if (budget.remaining() < reserve) break;
    try {
      const r = await request(instance, payload, fetchImpl);
      const kind = classify(r.status, r.data);
      if (kind === 'ok') {
        clear(health, instance, host);
        return toItems(r.data, instance, audioOnly);
      }
      // 'invalid' berarti instance-nya sehat, hanya link ini yang ditolak: jangan hukum instance-nya
      if (kind !== 'invalid') mark(health, kind, instance, host);
      lastKind = kind;
    } catch (err) {
      if (err.code === 'BUDGET_EXHAUSTED') throw err;
      mark(health, 'dead', instance, host);
      lastKind = 'dead';
    }
  }
  throw new Error(REASON[lastKind] || 'tidak ada server unduhan yang bisa dihubungi');
}

/**
 * Minta satu tautan unduh. Mengembalikan { url, source } atau melempar Error.
 */
async function pickUrl(url, options = {}) {
  const { items, source } = await pickDownloads(url, options);
  if (!items.length) throw new Error('tidak ada media yang dikembalikan');
  return { url: items[0].url, source };
}

module.exports = { pickUrl, pickDownloads, classify, fresh, skipped, INSTANCES };
