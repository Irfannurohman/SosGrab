'use strict';

const { fetchWithTimeout, absUrl, isHttp } = require('./util');
const cobalt = require('./cobalt');

const meta = {
  name: 'TikTok',
  hosts: ['tiktok.com', 'vt.tiktok.com', 'douyin.com'],
};

function isTikTokUrl(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h.endsWith('tiktok.com') || h.endsWith('douyin.com');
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

/* ---------- Sumber 1: API tikwm (dengan retry) ---------- */

async function viaTikwm(url) {
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    try {
      const body = new URLSearchParams({ url, hd: '1' }).toString();
      const r = await fetchWithTimeout(
        'https://www.tikwm.com/api/',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        },
        30000
      );
      if (!r.ok) {
        lastErr = new Error('HTTP ' + r.status);
      } else {
        const json = await r.json();
        if (json && json.code === 0 && json.data) return json.data;
        lastErr = new Error(mapTikwmError(json && json.msg));
      }
    } catch (err) {
      lastErr = err;
    }
    if (i < 2) await new Promise((res) => setTimeout(res, 1200 * (i + 1)));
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

/* ---------- Sumber 2: fallback cobalt ---------- */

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
  return finishCobalt(downloads, many, res);
}

function finishCobalt(downloads, many, res) {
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

  // 1) tikwm dengan retry
  try {
    const d = await viaTikwm(url);
    return buildTikwmResult(d);
  } catch (err) {
    if (String(err.message).includes('tidak dikenali')) throw err; // salah link, jangan diulang
    /* lanjut ke fallback cobalt */
  }

  // 2) fallback cobalt
  try {
    const res = await cobalt.pickDownloads(url);
    return await buildCobaltResult(res, url);
  } catch {
    throw new Error(
      'Server TikTok sedang sibuk (utama & cadangan). Ini biasanya sementara — tunggu 1-2 menit lalu coba lagi.'
    );
  }
}

module.exports = { meta, isTikTokUrl, resolve };
