'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const budget = require('../resolvers/budget');
const { fetchWithTimeout } = require('../resolvers/util');

// URLcontoh: fetch selalu dipalsukan di berkas ini, tidak ada request sungguhan.
const TARGET = 'https://unit.test/slow';
const realFetch = globalThis.fetch;

function stubFetch(behaviour) {
  const calls = [];
  globalThis.fetch = (url, opts) => {
    calls.push(String(url));
    return behaviour(opts);
  };
  return calls;
}

// fetch palsu yang baru gagal saat sinyalnya dibatalkan (seperti koneksi menggantung)
const hang = (opts) =>
  new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => {
      const e = new Error('This operation was aborted');
      e.name = 'AbortError';
      reject(e);
    });
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test('tanpa anggaran: timeout milik sendiri tetap dipakai', async () => {
  const calls = stubFetch(hang);
  const t0 = Date.now();
  await assert.rejects(fetchWithTimeout(TARGET, {}, 40), { name: 'AbortError' });
  const ms = Date.now() - t0;
  assert.ok(ms >= 30 && ms < 900, 'dibatalkan sekitar 40ms, dapat ' + ms);
  assert.equal(calls.length, 1);
});

test('anggaran memangkas timeout yang lebih panjang', async () => {
  const calls = stubFetch(hang);
  const t0 = Date.now();
  await assert.rejects(budget.run(50, () => fetchWithTimeout(TARGET, {}, 10000)), { code: 'BUDGET_EXHAUSTED' });
  const ms = Date.now() - t0;
  assert.ok(ms < 900, 'harus berhenti karena anggaran 50ms, bukan 10 dtk; dapat ' + ms);
  assert.equal(calls.length, 1);
});

test('anggaran habis: fetch berikutnya ditolak tanpa request', async () => {
  const calls = stubFetch(hang);
  let inner;
  const outer = budget.run(30, async () => {
    await sleep(60);
    try {
      await fetchWithTimeout(TARGET, {}, 5000);
      inner = 'resolved';
    } catch (e) {
      inner = e.code || e.name;
    }
  });
  await assert.rejects(outer, { code: 'BUDGET_EXHAUSTED' });
  await sleep(150); // tunggu bagian di dalam anggaran selesai
  assert.equal(inner, 'BUDGET_EXHAUSTED');
  assert.equal(calls.length, 0);
});

test('fungsi yang melewati anggaran → BudgetError', async () => {
  const t0 = Date.now();
  await assert.rejects(budget.run(30, () => sleep(2000)), { code: 'BUDGET_EXHAUSTED' });
  assert.ok(Date.now() - t0 < 900, 'tidak menunggu fungsi selesai');
});

test('di luar anggaran: sisa tak terbatas', () => {
  assert.equal(budget.remaining(), Infinity);
  assert.equal(budget.exhausted(), false);
});

test('anggaran cukup: hasil fungsi dikembalikan apa adanya', async () => {
  assert.equal(await budget.run(5000, async () => 42), 42);
});

test('anggaran bersarang: yang lebih longgar tidak menimpa anggaran luar', async () => {
  const calls = stubFetch(hang);
  const t0 = Date.now();
  await assert.rejects(budget.run(40, () => budget.run(45000, () => fetchWithTimeout(TARGET, {}, 5000))), {
    code: 'BUDGET_EXHAUSTED',
  });
  assert.ok(Date.now() - t0 < 900, 'harus berhenti mengikuti anggaran luar (40ms)');
  assert.equal(calls.length, 1);
});
