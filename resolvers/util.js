'use strict';

const budget = require('./budget');

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Request keluar dengan batas waktu. Di dalam anggaran request (lihat budget.js):
// - bila timeout sendiri <= sisa anggaran → batasnya timeout sendiri (AbortError biasa);
// - bila sisa anggaran lebih ketat → serahkan pada sinyal anggaran (BudgetError deterministik).
async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const left = budget.remaining();
  if (left <= 0) throw new budget.BudgetError();

  const parent = budget.signal();
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (parent) parent.addEventListener('abort', onAbort);
  let timer;
  if (timeoutMs <= left) timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { 'User-Agent': DEFAULT_UA, ...(options.headers || {}) },
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (parent) parent.removeEventListener('abort', onAbort);
  }
}

// Facebook menyematkan URL dengan escape ala JSON (\u0025 dst).
function decodeEscaped(s) {
  try {
    return JSON.parse('"' + s.replace(/"/g, '\\"') + '"');
  } catch {
    return s;
  }
}

// Dekode entitas HTML bernama yang umum (untuk judul/teks tampilan).
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#039': "'", '#39': "'" };

function decodeEntities(s) {
  return String(s).replace(/&([a-z]+|#0?39);/gi, (whole, name) => {
    const key = name.toLowerCase();
    return Object.hasOwn(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : whole;
  });
}

function absUrl(base, u) {
  if (!u) return '';
  if (u.startsWith('http')) return u;
  return base.replace(/\/$/, '') + '/' + u.replace(/^\//, '');
}

function isHttp(url) {
  try {
    return /^https?:$/.test(new URL(url).protocol);
  } catch {
    return false;
  }
}

module.exports = { DEFAULT_UA, fetchWithTimeout, decodeEscaped, decodeEntities, absUrl, isHttp };
