'use strict';

const { fetchWithTimeout, absUrl, isHttp } = require('./util');
const budget = require('./budget');
const cobalt = require('./cobalt');

const meta = {
  name: 'TikTok',
  hosts: ['tiktok.com', 'vt.tiktok.com', 'douyin.com'],
};

function isTikTokUrl(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    const ends = (d) => h === d || h.endsWith('.' + d);
    return ends('tiktok.com') || ends('douyin.com');
  } catch {
    return false;
  }
}

function mapTikwmError(msg) {
  const m = String(msg || '').toLowerCase();
  if (m.includes('invalid') || m.includes('not found') || m.includes('url')) {
    return 'Link TikTok tidak dikenali. Pastikan link lengkap (bukan halaman profil).';
  }
  if (m.includes('blocked') || m.includes('region')) {
    return 'Video ini diblokir di region server. Coba link lain.';
  }
  return 'Gagal memproses link TikTok (' + (msg || 'unknown') + '). Coba lagi beberapa saat.';
}

/**
 * Ulangi percobaan hanya bila kegagalannya cepat (mis. 502/rate-limit langsung).
 * Yang menggantung sampai timeout tidak diulang — cukup sekali, lalu fallback.
 */
function shouldRetry(err, elapsedMs) {
  if (err.code === 'BUDGET_EXHAUSTED' || err.code === 'BAD_LINK') return false;
  return elapsedMs < 5000; // hanya gagal cepat yang diulang; yang lambat/menggantung langsung fallback
}

/* ---------- Sumber 1: API tikwm (retry untuk gagal cepat) ---------- */

async function viaTikwm(url) {
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    const started = Date.now();
    try {
      const body = new URLSearchParams({ url, hd: '1' }).toString();
      const r = await fetchWithTimeout(
        'https://www.tikwm.com/api/',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        },
        10000
      );
      if (!r.ok) lastErr = new Error('HTTP ' + r.status);
      else {
        const json = await r.json();
        if (json && json.code === 0 && json.data) return json.data;
        const e = new Error(mapTikwmError(json && json.msg));
        if (e.message.includes('tidak dikenali')) e.code = 'BAD_LINK';
        lastErr = e;
      }
    } catch (err) {
      lastErr = err;
    }
    const elapsed = Date.now() - started;
    if (!shouldRetry(lastErr, elapsed)) break;
    if (i < 2) await new Promise((res) => setTimeout(res, 800));
  }
  throw lastErr || new Error('tikwm gagal');
}

function buildTikwmResult(d) {
  const base = 'https://www.tikwm.com';
  const images = Array.isArray(d.images) ? d.images : [];
  const isPhoto = images.length > 0;
  const downloads = [];

  if (isPhoto) {
    images.forEach((img, i) => {
      downloads.push({ label: 'Foto ' + (i + 1), quality: 'JPG', ext: 'jpg', url: absUrl(base, img) });
    });
  } else {
    if (d.hdplay)
      downloads.push({ label: 'Video HD · tanpa watermark', quality: 'HD', ext: 'mp4', size: d.hd_size || 0, url: absUrl(base, d.hdplay) });
    if (d.play && d.play !== d.hdplay)
      downloads.push({ label: 'Video SD · tanpa watermark', quality: 'SD', ext: 'mp4', size: d.size || 0, url: absUrl(base, d.play) });
    if (d.wmplay)
      downloads.push({ label: 'Video · dengan watermark', quality: 'SD', ext: 'mp4', url: absUrl(base, d.wmplay) });
  }
  if (d.music)
    downloads.push({ label: isPhoto ? 'Audio / musik post' : 'Audio saja', quality: 'MP3', ext: 'mp3', size: d.music_size || 0, url: absUrl(base, d.music) });

  if (!downloads.length) throw new Error('Video ditemukan, tapi tidak ada tautan unduhan. Coba link lain.');

  return {
    ok: true,
    kind: isPhoto ? 'photo' : 'video',
    title: d.title || (isPhoto ? 'Post Foto TikTok' : 'Video TikTok'),
    thumbnail: absUrl(base, isPhoto ? images[0] : (d.origin_cover || d.cover || '')),
    duration: isPhoto ? 0 : (d.duration || 0),
    author: {
      name: (d.author && d.author.nickname) || '',
      handle: d.author && d.author.unique_id ? '@' + d.author.unique_id : '',
      avatar: absUrl(base, (d.author && d.author.avatar) || ''),
    },
    stats: {
      plays: (d.stats && d.stats.play_count) || d.play_count || 0,
      likes: (d.stats && d.stats.digg_count) || d.digg_count || 0,
      comments: (d.stats && d.stats.comment_count) || d.comment_count || 0,
      shares: (d.stats && d.stats.share_count) || d.share_count || 0,
    },
    downloads,
    source: 'api tikwm',
  };
}

/* ---------- Sumber 2: fallback cobalt (server cadangan) ---------- */

async function buildCobaltResult(res, url) {
  const many = res.items.length > 1;
  const downloads = res.items.map((d, i) => {
    const isPhoto = d.type === 'photo';
    return {
      label: isPhoto ? (many ? 'Foto ' + (i + 1) : 'Foto') : many ? 'Video ' + (i + 1) : 'Video (server cadangan)',
      quality: isPhoto ? 'JPG' : 'MP4',
      ext: isPhoto ? 'jpg' : 'mp4',
      url: d.url,
    };
  });
  try {
    const a = await cobalt.pickUrl(url, { audioOnly: true });
    downloads.push({ label: 'Audio saja (MP3)', quality: 'Audio', ext: 'mp3', url: a.url });
  } catch {
    /* audio opsional */
  }
  return {
    ok: true,
    kind: downloads.some((d) => d.ext === 'mp4') && !many ? 'video' : 'photo',
    title: 'Video TikTok',
    thumbnail: '',
    duration: 0,
    author: { name: '', handle: '', avatar: '' },
    stats: {},
    downloads,
    source: res.source,
  };
}

/* ---------- Resolver utama ---------- */

async function resolve(url) {
  if (!isHttp(url)) throw new Error('URL tidak valid.');
  if (!isTikTokUrl(url)) throw new Error('Ini bukan link TikTok. Pilih platform yang benar.');

  return budget.run(45000, async () => {
    // 1) tikwm dengan retry terbatas
    try {
      const d = await viaTikwm(url);
      return buildTikwmResult(d);
    } catch (err) {
      if (err.code === 'BAD_LINK') throw err; // salah link, jangan diulang
      if (err.code === 'BUDGET_EXHAUSTED') throw err;
      /* lanjut ke fallback cobalt */
    }

    // 2) fallback cobalt (pool sehat menangani TikTok + audio)
    try {
      const res = await cobalt.pickDownloads(url);
      return await buildCobaltResult(res, url);
    } catch {
      throw new Error(
        'Server TikTok sedang sibuk (utama & cadangan). Ini biasanya sementara — tunggu 1-2 menit lalu coba lagi.'
      );
    }
  });
}

module.exports = { meta, isTikTokUrl, resolve, shouldRetry };
