'use strict';

// Uji langsung semua resolver (in-process, tanpa server HTTP).
//   node test/smoke.js                  → semua platform
//   node test/smoke.js youtube threads  → hanya platform tertentu
// Link contoh terkunci di berkas ini; skrip tidak menerima URL dari luar.
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SAMPLES = [
  ['tiktok', 'https://www.tiktok.com/@tiktok/video/7106594312292453675'],
  ['youtube', 'https://youtu.be/dQw4w9WgXcQ'],
  ['facebook', 'https://www.facebook.com/watch/?v=2691010191115440'],
  ['instagram', 'https://www.instagram.com/p/BsOGulcndj-/'],
  ['threads', 'https://www.threads.com/@mattnavarra/post/Db3kxs2Cqcl'],
];
const LIMIT = 50000; // batas waktu wajar satu resolve (function Vercel: 60 dtk)

// resolver dimuat lewat pemetaan statis (tanpa penyusunan path dinamis)
const RESOLVERS = {
  tiktok: () => require('../resolvers/tiktok'),
  youtube: () => require('../resolvers/youtube'),
  facebook: () => require('../resolvers/facebook'),
  instagram: () => require('../resolvers/instagram'),
  threads: () => require('../resolvers/threads'),
};

function withLimit(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('TIMEOUT >' + ms + 'ms')), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// syarat hasil yang sah untuk frontend
function validate(r) {
  const problems = [];
  if (!r || typeof r !== 'object') return ['hasil bukan objek'];
  if (!['video', 'photo'].includes(r.kind)) problems.push('kind tidak valid: ' + r.kind);
  if (!Array.isArray(r.downloads) || !r.downloads.length) problems.push('downloads kosong');
  else {
    r.downloads.forEach((d, i) => {
      if (!d || typeof d.url !== 'string' || !/^https?:\/\//.test(d.url)) problems.push(`downloads[${i}].url tidak valid`);
      if (!d || !d.label) problems.push(`downloads[${i}].label kosong`);
      if (!d || !d.ext) problems.push(`downloads[${i}].ext kosong`);
    });
  }
  if (typeof r.title !== 'string' || !r.title) problems.push('title kosong');
  return problems;
}

(async () => {
  const only = process.argv.slice(2);
  const samples = only.length ? SAMPLES.filter(([p]) => only.includes(p)) : SAMPLES;
  if (!samples.length) {
    console.error('Platform tidak dikenal. Pilihan: ' + SAMPLES.map(([p]) => p).join(', '));
    process.exit(2);
  }

  let failed = 0;
  for (const [platform, url] of samples) {
    const started = Date.now();
    try {
      const result = await withLimit(RESOLVERS[platform]().resolve(url), LIMIT);
      const problems = validate(result);
      const ms = Date.now() - started;
      if (problems.length) {
        failed++;
        console.log(`[ERR] ${platform.padEnd(10)} ${String(ms).padStart(6)}ms  hasil tidak sah: ${problems.join('; ')}`);
      } else {
        const labels = result.downloads.map((d) => d.label).join(' | ');
        console.log(`[OK ] ${platform.padEnd(10)} ${String(ms).padStart(6)}ms  kind=${result.kind} [${labels}]`);
      }
    } catch (err) {
      failed++;
      console.log(`[ERR] ${platform.padEnd(10)} ${String(Date.now() - started).padStart(6)}ms  ${err.message}`);
    }
  }
  console.log(failed ? `\nGAGAL: ${failed}/${samples.length}` : `\nLULUS: ${samples.length}/${samples.length}`);
  process.exit(failed ? 1 : 0);
})();
