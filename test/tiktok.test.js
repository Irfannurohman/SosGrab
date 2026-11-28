'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const tiktok = require('../resolvers/tiktok');

test('shouldRetry: gagal cepat (502 / rate-limit) boleh diulang', () => {
  assert.equal(tiktok.shouldRetry(new Error('HTTP 502'), 600), true);
  assert.equal(tiktok.shouldRetry(new Error('HTTP 429'), 300), true);
});

test('shouldRetry: menggantung sampai timeout tidak diulang', () => {
  const e = new Error('The operation was aborted due to timeout');
  e.name = 'AbortError';
  assert.equal(tiktok.shouldRetry(e, 8000), false);
});

test('shouldRetry: link salah / anggaran habis tidak diulang', () => {
  assert.equal(tiktok.shouldRetry(Object.assign(new Error('Link TikTok tidak dikenali'), { code: 'BAD_LINK' }), 200), false);
  assert.equal(tiktok.shouldRetry(Object.assign(new Error('x'), { code: 'BUDGET_EXHAUSTED' }), 10), false);
});

test('shouldRetry: gagal lambat tapi bukan timeout (mis. 5 dtk) tidak diulang', () => {
  assert.equal(tiktok.shouldRetry(new Error('HTTP 502'), 5000), false);
});
