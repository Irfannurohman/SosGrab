'use strict';

const { fetchWithTimeout, isHttp } = require('./util');
const budget = require('./budget');
const cobalt = require('./cobalt');
const jina = require('./jina');

const meta = {
  name: 'Instagram',
  hosts: ['instagram.com', 'instagr.am', 'ig.me'],
};

function isInstagramUrl(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    const ends = (d) => h === d || h.endsWith('.' + d);
    return ends('instagram.com') || h === 'instagr.am' || ends('instagr.am');
  } catch {
    return false;
  }
}

function extractShortcode(url) {
  const m = url.match(/instagram\.com\/(?:p|reel|reels|tv)\/([\w-]{5,})/i);
  return m ? m[1] : null;
}

// Keterangan post: baris pertama yang berisi, spasi dirapikan, maksimal 120 karakter.
function trimCaption(text) {
  const line = String(text || '')
    .split('\n')
    .map((s) => s.trim())
    .find(Boolean);
  if (!line) return '';
  const flat = line.replace(/\s+/g, ' ');
  return flat.length > 120 ? flat.slice(0, 119) + '…' : flat;
}

/**
 * Hanya terima URL final di CDN yang stabil. Endpoint asli (instagram.com/p/x/media/)
 * dan halaman login tidak diterima — tautannya bisa berubah jadi halaman login kapan saja.
 */
function pickMedia(url, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (!ct.startsWith('image/') && !ct.startsWith('video/')) return null;
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const okHost = host.endsWith('cdninstagram.com') || host.endsWith('fbcdn.net');
  if (!okHost) return null;
  return { type: ct.startsWith('image/') ? 'photo' : 'video', url };
}

/**
 * Endpoint media publik Instagram: /{p|reel}/{kode}/media/?size=l
 * Hanya diterima bila hasilnya URL final di CDN (bukan halaman login).
 */
async function viaMediaEndpoint(shortcode) {
  for (const pathType of ['p', 'reel']) {
    const mediaUrl = 'https://www.instagram.com/' + pathType + '/' + shortcode + '/media/?size=l';
    try {
      const r = await fetchWithTimeout(mediaUrl, { redirect: 'follow' }, 8000);
      const picked = pickMedia(r.url, r.headers.get('content-type'));
      if (r.body) r.body.cancel().catch(() => {});
      if (picked) return picked;
    } catch {
      /* coba varian berikutnya */
    }
  }
  return null;
}

// oEmbed publik: caption + nama akun. Sering dibatasi (401) — gagal berarti metadata kosong, bukan error.
async function oembed(url) {
  try {
    const r = await fetchWithTimeout('https://www.instagram.com/api/v1/oembed/?url=' + encodeURIComponent(url), {}, 8000);
    if (!r.ok) return { status: r.status };
    const j = await r.json();
    return { status: 200, title: j.title || '', author: j.author_name || '' };
  } catch {
    return { status: 0 };
  }
}

function build(kind, downloads, info, source) {
  return {
    kind,
    title: info.title || (kind === 'photo' ? 'Post Foto Instagram' : 'Video Instagram'),
    thumbnail: kind === 'photo' ? downloads[0].url : '',
    duration: 0,
    author: { name: info.author || '', handle: info.author ? '@' + info.author : '', avatar: '' },
    stats: {},
    downloads,
    source,
  };
}

/**
 * Urutan sumber (semuanya tanpa login):
 *   1. metadata via oEmbed (opsional; hanya memperkaya judul & akun)
 *   2. endpoint media — bila menghasilkan URL final di CDN
 *   3. render halaman — video reels atau foto (sumber utama saat ini)
 *   4. server cobalt — upaya terakhir
 * Catatan: tanpa login Instagram hanya menyajikan foto ±584px, bukan resolusi asli.
 */
async function resolve(url) {
  if (!isHttp(url)) throw new Error('URL tidak valid.');
  if (!isInstagramUrl(url)) throw new Error('Ini bukan link Instagram. Pilih platform yang benar.');
  const shortcode = extractShortcode(url);
  if (!shortcode) {
    throw new Error('Format link Instagram tidak dikenali. Gunakan link post (/p/) atau reels (/reel/).');
  }

  const isReel = /instagram\.com\/reels?\//i.test(url);

  return budget.run(45000, async () => {
    const info = {};
    const oe = await oembed(url);
    if (oe.status === 200) {
      info.title = trimCaption(oe.title);
      info.author = oe.author;
    }

    // 2) Endpoint media publik. Untuk reels, gambar = poster video → diabaikan (cari video sungguhan).
    const media = await viaMediaEndpoint(shortcode);
    if (media && !(isReel && media.type === 'photo')) {
      const isPhoto = media.type === 'photo';
      return build(
        isPhoto ? 'photo' : 'video',
        [
          {
            label: isPhoto ? 'Foto (resolusi besar)' : 'Video (kualitas sumber)',
            quality: isPhoto ? 'JPG' : 'MP4',
            ext: isPhoto ? 'jpg' : 'mp4',
            url: media.url,
          },
        ],
        info,
        'endpoint media Instagram'
      );
    }

    // 3) Render halaman (3 percobaan, render baru tanpa cache — video sering lazy-load)
    const j = await jina.fetchJinaMedia(url, shortcode, { attempts: 3, timeoutMs: 15000 });
    if (j && j.video) {
      const downloads = [{ label: 'Video (kualitas sumber)', quality: 'MP4', ext: 'mp4', url: j.video }];
      if (j.image) downloads.push({ label: 'Thumbnail (JPG)', quality: 'JPG', ext: 'jpg', url: j.image });
      return build('video', downloads, { ...info, title: info.title || j.title || '' }, 'render jina');
    }

    // Foto post /p/: gambar pratinjau sah sebagai hasil foto
    if (j && j.image && !isReel) {
      return build(
        'photo',
        [{ label: 'Foto (resolusi menengah)', quality: 'JPG', ext: 'jpg', url: j.image }],
        { ...info, title: info.title || j.title || '' },
        'render jina'
      );
    }

    // 4) Upaya terakhir: server cobalt
    try {
      const res = await cobalt.pickDownloads(url);
      const downloads = res.items.map((d) => ({
        label: d.type === 'photo' ? 'Foto' : 'Video',
        quality: d.type === 'photo' ? 'JPG' : 'MP4',
        ext: d.type === 'photo' ? 'jpg' : 'mp4',
        url: d.url,
      }));
      return build(downloads.some((d) => d.ext === 'mp4') ? 'video' : 'photo', downloads, info, res.source);
    } catch (err) {
      if (err.code === 'BUDGET_EXHAUSTED') throw err;
      // Reels = video. Bila video tak didapat, jangan sajikan thumbnail sebagai "foto".
      if (isReel) {
        throw new Error(
          'Video reels tidak bisa diambil saat ini — Instagram membatasi server cloud. ' +
            'Coba lagi 1-2 menit (biasanya berhasil); audio ikut dalam file video.'
        );
      }
      throw new Error(
        'Post Instagram tidak berhasil diunduh (' + err.message + '). ' +
          'Pastikan post PUBLIK — story dan akun private tidak didukung.'
      );
    }
  });
}

module.exports = { meta, isInstagramUrl, resolve, pickMedia, trimCaption };
