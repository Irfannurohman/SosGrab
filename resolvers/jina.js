'use strict';

const { fetchWithTimeout, decodeEscaped } = require('./util');

/**
 * Modul bersama: fallback render halaman via r.jina.ai (mode HTML).
 * DOM hasil render memuat JSON Instagram/Threads:
 *   \"video_versions\":[{\"type\":101,\"url\":\"https:\\/\\/...mp4?...\"
 *   \"image_versions2\":{\"candidates\":[{\"url\":\"https:\\/\\/...jpg?...\"
 */

function unescapeUrl(s) {
  return decodeEscaped(s).replace(/&amp;/g, '&');
}

function firstUrlAfter(html, key, fromIdx) {
  const seg = html.slice(fromIdx, fromIdx + 4000);
  const m = seg.match(new RegExp('\\\\?"' + key + '\\\\?":\\\\?"(https:[^"]+?)\\\\?"'));
  return m ? unescapeUrl(m[1]) : null;
}

/**
 * Ekstrak media dari HTML render. Prioritas: post dengan `shortcode`
 * (anchor \"code\":\"<shortcode>\") → kemudian kemunculan pertama apa pun.
 */
function extractMedia(html, shortcode) {
  const out = {};
  let anchor = -1;
  if (shortcode) {
    try {
      anchor = html.search(new RegExp('code\\\\?":\\\\?"' + shortcode));
    } catch {
      anchor = -1;
    }
  }

  // video_versions (skip yang null / tanpa URL)
  let idx = anchor !== -1 ? html.indexOf('video_versions', anchor) : -1;
  if (idx === -1) idx = html.indexOf('video_versions');
  while (idx !== -1) {
    const u = firstUrlAfter(html, 'url', idx);
    if (u) {
      out.video = u;
      break;
    }
    idx = html.indexOf('video_versions', idx + 1);
  }

  // image_versions2 → candidates[0].url
  idx = anchor !== -1 ? html.indexOf('image_versions2', anchor) : -1;
  if (idx === -1) idx = html.indexOf('image_versions2');
  while (idx !== -1) {
    const u = firstUrlAfter(html, 'url', idx);
    if (u) {
      out.image = u;
      break;
    }
    idx = html.indexOf('image_versions2', idx + 1);
  }

  // og:title bila tersedia
  const t = html.match(/<title>([^<]{2,150})<\/title>/i);
  if (t) out.title = decodeEscaped(t[1]).trim();

  return out;
}

/**
 * Render halaman via r.jina.ai dan ekstrak { video, image, title }.
 * attempts: jumlah percobaan (render bisa melewatkan video yang lazy-load).
 */
async function fetchJinaMedia(pageUrl, shortcode, { attempts = 2, timeoutMs = 25000 } = {}) {
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await fetchWithTimeout(
        'https://r.jina.ai/' + pageUrl,
        { headers: { 'x-respond-with': 'html' } },
        timeoutMs
      );
      if (r.ok) {
        const html = await r.text();
        const media = extractMedia(html, shortcode);
        if (media.video || media.image) return media;
      }
    } catch {
      /* percobaan berikutnya */
    }
    if (i < attempts - 1) await new Promise((res) => setTimeout(res, 1500));
  }
  return null;
}

module.exports = { fetchJinaMedia, extractMedia };
