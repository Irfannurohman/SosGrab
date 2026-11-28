'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

const store = new AsyncLocalStorage();

class BudgetError extends Error {
  constructor() {
    super('Anggaran waktu request habis');
    this.name = 'BudgetError';
    this.code = 'BUDGET_EXHAUSTED';
  }
}

/**
 * Jalankan fn dengan anggaran waktu (ms). Setiap fetchWithTimeout di dalam fn
 * otomatis dibatasi sisa anggarannya, dan bila anggaran habis fn langsung ditolak
 * dengan BudgetError — request tidak pernah menggantung sampai batas platform.
 */
async function run(ms, fn) {
  // Sudah di dalam anggaran yang sama/lebih ketat → pakai anggaran itu (tidak menumpuk anggaran baru).
  const outer = store.getStore();
  if (outer && outer.deadline <= Date.now() + ms) return fn();

  const state = { deadline: Date.now() + ms, controller: new AbortController() };
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      state.controller.abort();
      reject(new BudgetError());
    }, ms);
  });
  try {
    return await Promise.race([store.run(state, fn), expired]);
  } catch (err) {
    // kegagalan apa pun setelah anggaran terlewati berakar pada anggaran
    if (state.controller.signal.aborted) throw new BudgetError();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Sisa anggaran request yang sedang berjalan (Infinity bila di luar anggaran).
function remaining() {
  const s = store.getStore();
  return s ? s.deadline - Date.now() : Infinity;
}

function exhausted() {
  return remaining() <= 0;
}

function signal() {
  const s = store.getStore();
  return s ? s.controller.signal : null;
}

module.exports = { run, remaining, exhausted, signal, BudgetError };
