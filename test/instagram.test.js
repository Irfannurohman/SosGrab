'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ig = require('../resolvers/instagram');

test('pickMedia: URL final di CDN dipakai', () => {
  assert.deepEqual(ig.pickMedia('https://scontent-sin6-1.cdninstagram.com/v/t51.1_x.jpg?x=1', 'image/jpeg'), {
    type: 'photo',
    url: 'https://scontent-sin6-1.cdninstagram.com/v/t51.1_x.jpg?x=1',
  });
  assert.deepEqual(ig.pickMedia('https://scontent.xx.fbcdn.net/v/t50.1_v.mp4', 'video/mp4'), {
    type: 'video',
    url: 'https://scontent.xx.fbcdn.net/v/t50.1_v.mp4',
  });
});

test('pickMedia: halaman login dan endpoint asli ditolak (tidak stabil)', () => {
  assert.equal(ig.pickMedia('https://www.instagram.com/accounts/login/?next=/p/x/media/', 'text/html; charset=utf-8'), null);
  assert.equal(ig.pickMedia('https://www.instagram.com/p/x/media/?size=l', 'image/jpeg'), null);
});

test('pickMedia: host asing dan tipe aneh ditolak', () => {
  assert.equal(ig.pickMedia('https://evil.example.net/a.jpg', 'image/jpeg'), null);
  assert.equal(ig.pickMedia('https://cdninstagram.com.evil.example.net/a.jpg', 'image/jpeg'), null);
  assert.equal(ig.pickMedia('https://scontent-sin6-1.cdninstagram.com/a', 'text/html'), null);
  assert.equal(ig.pickMedia('https://scontent-sin6-1.cdninstagram.com/a', ''), null);
  assert.equal(ig.pickMedia('bukan url', 'image/jpeg'), null);
  assert.equal(ig.pickMedia('', 'image/jpeg'), null);
});

test('isInstagramUrl: host mirip tidak lolos', () => {
  assert.equal(ig.isInstagramUrl('https://www.instagram.com/reel/abc/'), true);
  assert.equal(ig.isInstagramUrl('https://instagr.am/p/abc/'), true);
  assert.equal(ig.isInstagramUrl('https://notinstagram.com/p/abc/'), false);
  assert.equal(ig.isInstagramUrl('bukan url'), false);
});

test('trimCaption: baris pertama yang berisi, spasi dirapikan, maksimal 120 karakter', () => {
  assert.equal(ig.trimCaption('\n\n   Kucing   lucu\n#kucing'), 'Kucing lucu');
  assert.equal(ig.trimCaption('x'.repeat(200)).length, 120);
  assert.equal(ig.trimCaption('x'.repeat(200)).endsWith('…'), true);
  assert.equal(ig.trimCaption(''), '');
  assert.equal(ig.trimCaption(null), '');
  assert.equal(ig.trimCaption('\n  \n'), '');
});

test('resolve: reels tanpa video → error jujur, bukan thumbnail dikira foto', async () => {
  // semua sumber gagal / hanya og:image → jangan hambahkan ke pengguna sebagai "foto"
  process.env.JINA_API_KEY = '';
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push(String(url));
    const u = String(url);
    if (u.includes('/api/')) return realFetch(url, opts);
    if (u.startsWith('https://www.instagram.com/api/v1/oembed')) {
      return { ok: false, status: 401, json: async () => ({}) };
    }
    if (u.startsWith('https://www.instagram.com/reel/') || u.startsWith('https://www.instagram.com/p/')) {
      // endpoint media: redirect ke halaman login (perilaku nyata sekarang)
      return { ok: false, status: 302, url: 'https://www.instagram.com/accounts/login/', headers: new Map([['content-type', 'text/html']]), body: { cancel: async () => {} } };
    }
    // r.jina.ai: render dapat og:image saja (tanpa video_versions)
    return {
      status: 200, ok: true, headers: new Map(),
      text: async () => '<html><head><title>Reel</title><meta property="og:image" content="https://cdn.example.net/thumb.jpg"></head><body>shell</body></html>',
    };
  };
  try {
    await assert.rejects(
      ig.resolve('https://www.instagram.com/reel/DS8bgc1kqml'),
      /Instagram membatasi server cloud/
    );
    assert.equal(calls.some((c) => c.startsWith('https://r.jina.ai/')), true);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.JINA_API_KEY;
  }
});
