'use strict';

const express = require('express');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const { DEFAULT_UA } = require('./resolvers/util');
const budget = require('./resolvers/budget');
const tiktok = require('./resolvers/tiktok');
const youtube = require('./resolvers/youtube');
const facebook = require('./resolvers/facebook');
const instagram = require('./resolvers/instagram');
const threads = require('./resolvers/threads');

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1';

app.disable('x-powered-by');
// JS/CSS/HTML selalu divalidasi ulang (ETag → 304) supaya pengunjung tidak pernah
// memakai frontend lama setelah ada deploy baru. Ikon/berkas media tetap di-cache.
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, filePath) => {
      const ext = path.extname(filePath);
      if (['.html', '.js', '.css', '.json', '.svg'].includes(ext)) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

const RESOLVERS = { tiktok, youtube, facebook, instagram, threads };

// Identitas build: commit SHA saat deploy di Vercel, waktu mulai saat dijalankan lokal.
const BUILD_ID =
  (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || 'dev-' + Date.now().toString(36);

app.get('/api/version', (req, res) => {
  res.json({ ok: true, version: BUILD_ID });
});

app.get('/api/platforms', (req, res) => {
  res.json({
    ok: true,
    platforms: Object.keys(RESOLVERS).map((id) => ({
      id,
      name: RESOLVERS[id].meta.name,
      hosts: RESOLVERS[id].meta.hosts,
    })),
  });
});

app.get('/api/resolve/:platform', async (req, res) => {
  const platform = req.params.platform;
  const url = String(req.query.url || '').trim();

  if (!RESOLVERS[platform]) return res.status(400).json({ ok: false, error: 'Platform tidak dikenal: ' + platform });
  if (!url) return res.status(400).json({ ok: false, error: 'URL masih kosong. Tempel tautan dulu ya.' });

  try {
    const result = await budget.run(45000, () => RESOLVERS[platform].resolve(url));
    res.json({ ok: true, platform, ...result });
  } catch (err) {
    if (err.code === 'BUDGET_EXHAUSTED') {
      return res.status(504).json({
        ok: false,
        error: 'Waktu proses habis (45 dtk). Server sumber lambat — coba sekali lagi, biasanya berhasil.',
      });
    }
    res.status(422).json({ ok: false, error: err.message || 'Gagal memproses link.' });
  }
});

// Kesehatan layanan. ?probe=1 → coba resolve tiap platform (butuh ~10-45 dtk).
app.get('/api/health', async (req, res) => {
  const out = { ok: true, uptime: Math.round(process.uptime()), platforms: Object.keys(RESOLVERS) };
  if (req.query.probe === '1') {
    const SAMPLES = {
      tiktok: 'https://www.tiktok.com/@tiktok/video/7106594312292453675',
      youtube: 'https://youtu.be/dQw4w9WgXcQ',
      facebook: 'https://www.facebook.com/watch/?v=2691010191115440',
      instagram: 'https://www.instagram.com/p/BsOGulcndj-/',
      threads: 'https://www.threads.com/@mattnavarra/post/Db3kxs2Cqcl',
    };
    const probed = await Promise.allSettled(
      Object.entries(SAMPLES).map(([p, u]) =>
        budget.run(25000, () => RESOLVERS[p].resolve(u)).then((r) => ({
          platform: p,
          ok: true,
          kind: r.kind,
          downloads: (r.downloads || []).length,
          source: r.source || '',
        }))
      )
    );
    out.probe = probed.map((r, i) =>
      r.status === 'fulfilled' ? r.value : { platform: Object.keys(SAMPLES)[i], ok: false, error: String((r.reason && r.reason.message) || r.reason).slice(0, 140) }
    );
  }
  res.json(out);
});

// Host privat dilarang lewat proxy (anti-SSRF)
const dns = require('dns').promises;
const net = require('net');
const { Agent } = require('undici');

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    if (low === '::' || low === '::1') return true;
    if (/^f[cd]/.test(low)) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(low)) return true; // link-local fe80::/10
    if (low.startsWith('::ffff:')) return isPrivateIp(low.slice(7)); // IPv4-mapped
    return false;
  }
  return true; // format tak dikenal → anggap privat
}

// Validasi DNS: SEMUA alamat hasil resolve harus publik (cegah DNS rebinding)
// dan kembalikan alamatnya untuk di-pin ke fetch (anti TOCTOU).
async function resolvePublicHost(hostname) {
  const looked = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!looked.length) throw new Error('host tidak ditemukan');
  for (const a of looked) {
    if (isPrivateIp(a.address)) throw new Error('host privat: ' + a.address);
  }
  return looked;
}

// Dispatcher yang MEMAKSA koneksi hanya ke alamat yang sudah divalidasi.
// IPv4 diprioritaskan (beberapa CDN bertindak lain lewat IPv6 untuk request tanpa cookie).
function pinnedAgent(addresses) {
  const v4 = addresses.filter((a) => a.family === 4);
  const list = v4.length ? v4 : addresses;
  return new Agent({
    connect: {
      lookup: (h, opt, cb) => cb(null, list.map((a) => ({ address: a.address, family: a.family }))),
    },
  });
}

// Proxy unduhan: memaksa browser menyimpan file (Content-Disposition: attachment)
app.get('/api/download', async (req, res) => {
  const target = String(req.query.u || '');
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return res.status(400).json({ ok: false, error: 'URL tidak valid' });
  }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) {
    return res.status(403).json({ ok: false, error: 'URL tidak diizinkan' });
  }
  if (net.isIP(parsed.hostname) && isPrivateIp(parsed.hostname)) {
    return res.status(403).json({ ok: false, error: 'URL tidak diizinkan' });
  }

  try {
    // resolve DNS + validasi tiap hop redirect secara manual (anti-SSRF via redirect),
    // lalu PIN alamat IP hasil validasi ke fetch (anti DNS-rebinding TOCTOU)
    let current = parsed;
    let upstream = null;
    let addrs = null;
    for (let hop = 0; hop < 6; hop++) {
      addrs = net.isIP(current.hostname)
        ? [{ address: current.hostname, family: net.isIPv4(current.hostname) ? 4 : 6 }]
        : await resolvePublicHost(current.hostname);
      upstream = await fetch(current, {
        redirect: 'manual',
        headers: { 'User-Agent': DEFAULT_UA, Referer: current.origin },
        dispatcher: pinnedAgent(addrs),
      });
      if ([301, 302, 303, 307, 308].includes(upstream.status) && upstream.headers.get('location')) {
        const next = new URL(upstream.headers.get('location'), current);
        if (!/^https?:$/.test(next.protocol)) {
          return res.status(403).json({ ok: false, error: 'Redirect tidak diizinkan' });
        }
        if (upstream.body) upstream.body.cancel().catch(() => {});
        current = next;
        continue;
      }
      break;
    }
    if (!upstream) return res.status(502).json({ ok: false, error: 'Tidak bisa mengikuti redirect' });

    // Range header diteruskan ke hop terakhir (tetap dengan alamat ter-pin)
    if (req.headers.range && upstream.status === 200) {
      try { await upstream.body.cancel(); } catch { /* abaikan */ }
      upstream = await fetch(current, {
        redirect: 'manual',
        headers: { 'User-Agent': DEFAULT_UA, Referer: current.origin, Range: req.headers.range },
        dispatcher: pinnedAgent(addrs),
      });
    }

    if (!upstream.ok && upstream.status !== 206) {
      return res.status(502).json({ ok: false, error: 'Server sumber menolak (HTTP ' + upstream.status + ')' });
    }

    const headers = {};
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag']) {
      const v = upstream.headers.get(h);
      if (v) headers[h] = v;
    }
    if (!req.query.inline) {
      const filename =
        String(req.query.filename || '')
          .replace(/[\\/:*?"<>|\r\n]/g, '')
          .trim() || 'download.mp4';
      headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(filename);
      if (!headers['content-type']) headers['content-type'] = 'application/octet-stream';
    }
    res.status(upstream.status).set(headers);
    if (!upstream.body) return res.end();
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (err) {
    if (!res.headersSent) res.status(502).json({ ok: false, error: 'Gagal mengambil file: ' + err.message });
    else res.destroy();
  }
});

app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'Endpoint tidak ditemukan' }));

// Jalankan server lokal hanya saat dieksekusi langsung.
// Di Vercel, app ini di-export sebagai serverless function (lihat api/index.js).
if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log('');
    console.log('  DOWNLOADER siap dipakai!');
    console.log('  Buka di browser: http://localhost:' + PORT);
    console.log('');
  });
}

module.exports = app;
