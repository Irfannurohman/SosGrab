'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cobalt = require('../resolvers/cobalt');

test('classify: hasil sukses', () => {
  assert.equal(cobalt.classify(200, { status: 'tunnel', url: 'http://x/y' }), 'ok');
  assert.equal(cobalt.classify(200, { status: 'redirect', url: 'https://x/y' }), 'ok');
  assert.equal(cobalt.classify(200, { status: 'picker', picker: [{ url: 'https://a/1' }] }), 'ok');
});

test('classify: kegagalan dipetakan ke jenis penanganan', () => {
  assert.equal(cobalt.classify(429, {}), 'busy');
  assert.equal(cobalt.classify(401, {}), 'auth');
  assert.equal(cobalt.classify(403, {}), 'auth');
  assert.equal(cobalt.classify(400, { status: 'error', error: { code: 'error.api.auth.jwt.missing' } }), 'auth');
  assert.equal(cobalt.classify(200, { status: 'error', error: { code: 'content.no_valid_content' } }), 'unsupported');
  assert.equal(cobalt.classify(400, { status: 'error', error: { code: 'error.api.system.link.invalid' } }), 'invalid');
  assert.equal(cobalt.classify(200, {}), 'dead'); // 200 tapi bukan respons dikenal
  assert.equal(cobalt.classify(500, {}), 'dead');
});

test('fresh: instance yang di-skip tidak dipanggil, urutan asli dijaga', () => {
  const now = 1000000;
  const list = ['https://a.test', 'https://b.test', 'https://c.test', 'https://d.test'];
  const health = new Map([
    ['https://a.test', { kind: 'dead', until: now + 60000 }],
    ['https://b.test', { kind: 'busy', until: now - 1 }], // jendela sudah lewat → boleh dipakai lagi
  ]);
  assert.deepEqual(cobalt.fresh(list, health, now, 'www.youtube.com'), ['https://b.test', 'https://c.test', 'https://d.test']);
});

test('fresh: "tidak mendukung" hanya berlaku untuk host yang sama', () => {
  const now = 1000000;
  const list = ['https://a.test', 'https://b.test'];
  const health = new Map([['https://b.test|www.tiktok.com', { kind: 'unsupported', until: now + 60000 }]]);
  assert.deepEqual(cobalt.fresh(list, health, now, 'www.tiktok.com'), ['https://a.test']);
  assert.deepEqual(cobalt.fresh(list, health, now, 'www.youtube.com'), ['https://a.test', 'https://b.test']);
});

test('skipped: instance yang di-skip diurutkan dari yang paling cepat pulih', () => {
  const now = 1000;
  const list = ['https://a.test', 'https://b.test', 'https://c.test'];
  const health = new Map([
    ['https://a.test', { kind: 'dead', until: now + 500 }],
    ['https://c.test', { kind: 'busy', until: now + 10 }],
    ['https://b.test', { kind: 'auth', until: now + 99999 }],
  ]);
  assert.deepEqual(cobalt.skipped(list, health, now, 'x.y'), ['https://c.test', 'https://a.test', 'https://b.test']);
});

// fetch palsu: jawaban tiap instance dari tabel, tidak ada request sungguhan
function fakePool(answers) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const entry = answers.find(([prefix]) => url.startsWith(prefix));
    if (!entry) throw new Error('instance tak dikenal: ' + url);
    const { status, text, error } = entry[1];
    if (error) throw error;
    return { status, ok: status >= 200 && status < 300, text: async () => text || '' };
  };
  return { calls, fetchImpl };
}

const LINK = 'https://youtu.be/abc';
const OK = { status: 200, text: JSON.stringify({ status: 'tunnel', url: 'https://cdn.example.net/v' }) };
const POOL = [
  ['https://dead.test', { error: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) }],
  ['https://auth.test', { status: 401, text: '' }],
  ['https://ok.test', OK],
];
const INSTANCES = ['https://dead.test', 'https://auth.test', 'https://ok.test'];

test('pickDownloads: instance mati/butuh kunci dilewati, instance sehat dipakai', async () => {
  const pool = fakePool(POOL);
  const out = await cobalt.pickDownloads(LINK, { instances: INSTANCES, health: new Map(), fetchImpl: pool.fetchImpl });
  assert.deepEqual(out, { items: [{ url: 'https://cdn.example.net/v', type: 'video' }], source: 'cobalt (ok.test)' });
  assert.deepEqual(pool.calls, ['https://dead.test/', 'https://auth.test/', 'https://ok.test/']);
});

test('pickDownloads: kegagalan diingat — instance bermasalah tidak dicoba lagi', async () => {
  const pool = fakePool(POOL);
  const health = new Map();
  await cobalt.pickDownloads(LINK, { instances: INSTANCES, health, fetchImpl: pool.fetchImpl });
  pool.calls.length = 0;
  await cobalt.pickDownloads(LINK, { instances: INSTANCES, health, fetchImpl: pool.fetchImpl });
  assert.deepEqual(pool.calls, ['https://ok.test/']);
});

test('pickDownloads: instance yang di-skip dicoba sebagai upaya terakhir bila yang sehat gagal', async () => {
  const pool = fakePool([
    ['https://busy.test', { status: 429, text: '' }],
    ['https://skipped.test', OK],
  ]);
  const health = new Map([['https://skipped.test', { kind: 'dead', until: Date.now() + 60000 }]]);
  const out = await cobalt.pickDownloads(LINK, { instances: ['https://busy.test', 'https://skipped.test'], health, fetchImpl: pool.fetchImpl });
  assert.equal(out.source, 'cobalt (skipped.test)');
  assert.deepEqual(pool.calls, ['https://busy.test/', 'https://skipped.test/']);
  assert.equal(health.has('https://skipped.test'), false); // pulih → catatan dihapus
});

test('pickDownloads: semua gagal → pesan sebab terakhir, bukan kode mentah', async () => {
  const pool = fakePool([['https://a.test', { status: 429, text: '' }]]);
  await assert.rejects(
    cobalt.pickDownloads(LINK, { instances: ['https://a.test'], health: new Map(), fetchImpl: pool.fetchImpl }),
    /server unduhan penuh/
  );
});

test('pickDownloads: mode audio ditandai sebagai audio', async () => {
  const pool = fakePool([['https://ok.test', OK]]);
  const out = await cobalt.pickDownloads(LINK, {
    instances: ['https://ok.test'],
    health: new Map(),
    fetchImpl: pool.fetchImpl,
    audioOnly: true,
  });
  assert.equal(out.items[0].type, 'audio');
});
