'use strict';

const { fetchWithTimeout, decodeEscaped, decodeEntities } = require('./util');

/**
 * Modul bersama: fallback render halaman via r.jina.ai (mode HTML).
 * DOM hasil render memuat JSON Instagram/Threads, mentah ("video_versions":[...)
 * maupun ter-escape (\"video_versions\":[...):
 *   "video_versions":[{"type":101,"width":720,"height":1280,"url":"https:\/\/...mp4?..."}]
 *   "image_versions2":{"candidates":[{"url":"https:\/\/...jpg?...","width":640,"height":1136}]}
 */

function unescapeUrl(s) {
  return decodeEscaped(s).replace(/&amp;/g, '&');
}

// posisi anchor "code":"<shortcode>" milik post target (varian mentah maupun ter-escape)
function findCodeAnchor(html, shortcode) {
  let at = html.indexOf(shortcode);
  while (at !== -1) {
    const before = html.slice(Math.max(0, at - 11), at);
    if (before.endsWith('"code":"') || before.endsWith('\\"code\\":\\"')) return at;
    at = html.indexOf(shortcode, at + 1);
  }
  return -1;
}

/**
 * Semua blok array milik `key` setelah fromIdx: daftar rentang [awal, akhir) isi array.
 * Kemunculan key tanpa '[' di dekatnya (mis. "video_versions":null) dilewati.
 */
function scanBlocks(html, key, fromIdx) {
  const ranges = [];
  let idx = html.indexOf(key, fromIdx);
  while (idx !== -1) {
    const arrStart = html.indexOf('[', idx);
    if (arrStart === -1) break;
    if (arrStart - idx > 40) {
      idx = html.indexOf(key, idx + key.length);
      continue;
    }
    const arrEnd = html.indexOf(']', arrStart);
    if (arrEnd === -1) break;
    ranges.push([arrStart + 1, arrEnd]);
    idx = html.indexOf(key, arrEnd);
  }
  return ranges;
}

// Perkiraan jumlah piksel sebuah kandidat. Field width/height tidak selalu ada;
// ukuran sering tertanam di URL: _s640x640 (kotak), _e35 / _e15 (tepi ±584 / 150 piksel),
// c116.0.351.350a_ (hasil potongan — yang dihitung ukuran daerah aslinya).
function sizeScore(url, w, h) {
  if (w && h) return w * h;
  const crop = url.match(/\bc\d+\.\d+\.(\d+)\.(\d+)a_/);
  if (crop) return Number(crop[1]) * Number(crop[2]);
  const box = url.match(/_s(\d+)x(\d+)/);
  if (box) return Number(box[1]) * Number(box[2]);
  const edge = url.match(/_e(\d+)(?![0-9])/);
  if (edge) return edge[1] === '15' ? 150 * 150 : 584 * 584;
  return 0;
}

// Kandidat dalam satu blok array: { score, url } (urutan field bebas, dimensi opsional)
function blockItems(block) {
  const items = [];
  for (const entry of block.match(/\{[^{}]*\}/g) || []) {
    const u = entry.match(/\\?"url\\?":\\?"((?:\\.|[^"\\])+?)\\?"/);
    if (!u) continue;
    const w = Number((entry.match(/\\?"width\\?":(\d+)/) || [])[1] || 0);
    const h = Number((entry.match(/\\?"height\\?":(\d+)/) || [])[1] || 0);
    const url = unescapeUrl(u[1]);
    items.push({ score: sizeScore(url, w, h), url });
  }
  return items;
}

// Kandidat terbesar; bila skornya sama, yang muncul lebih dulu (urutan data: terbesar dulu).
function largest(items) {
  return items.reduce((a, b) => (b.score > a.score ? b : a));
}

/**
 * Ekstrak media dari HTML hasil render jina.
 * - Video: blok `video_versions` pertama (setelah anchor post target) yang berisi URL;
 *   ambil kandidat beresolusi terbesar.
 * - Foto: blok `image_versions2` pertama yang berisi URL; ambil kandidat terbesar.
 */
function extractMedia(html, shortcode) {
  const out = {};
  const base = shortcode ? findCodeAnchor(html, shortcode) : -1;

  for (const [start, end] of scanBlocks(html, 'video_versions', base)) {
    const items = blockItems(html.slice(start, end));
    if (items.length) {
      out.video = largest(items).url;
      break;
    }
  }

  for (const [start, end] of scanBlocks(html, 'image_versions2', base)) {
    const items = blockItems(html.slice(start, end));
    if (items.length) {
      out.image = largest(items).url;
      break;
    }
  }

  const t = html.match(/<title>([^<]{2,150})<\/title>/i);
  if (t) out.title = decodeEntities(decodeEscaped(t[1])).trim();

  return out;
}

/**
 * Render halaman via r.jina.ai (mode HTML) dan ekstrak { video, image, title }.
 * attempts: jumlah percobaan (render bisa melewatkan video yang lazy-load).
 * Kena 429 (batas render) → berhenti; mengulang dalam jendela yang sama tidak menolong.
 */
async function fetchJinaMedia(pageUrl, shortcode, { attempts = 2, timeoutMs = 25000, pause429Ms = 8000, fetchImpl, pauseMs = 1500 } = {}) {
  const doFetch = fetchImpl || ((u, o, t) => fetchWithTimeout(u, o, t));
  const headers = { 'x-respond-with': 'html', 'x-no-cache': 'true' };
  if (process.env.JINA_API_KEY) headers.Authorization = ['Bearer', process.env.JINA_API_KEY].join(' ');
  for (let i = 0; i < attempts; i++) {
    let rateLimited = false;
    try {
      const r = await doFetch('https://r.jina.ai/' + pageUrl, { headers }, timeoutMs);
      if (r.status === 429) {
        // batas render per-menit: tunggu sebentar lalu coba lagi dalam anggaran yang sama
        rateLimited = true;
      } else if (r.ok) {
        const html = await r.text();
        const media = extractMedia(html, shortcode);
        if (media.video || media.image) return media;
      }
    } catch {
      /* percobaan berikutnya */
    }
    if (i < attempts - 1) {
      await new Promise((res) => setTimeout(res, rateLimited ? pause429Ms : pauseMs));
    }
  }
  return null;
}

module.exports = { fetchJinaMedia, extractMedia, sizeScore };
