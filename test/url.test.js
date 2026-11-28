'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractUrl, detectPlatform, pickPlatform } = require('../public/url');

test('extractUrl: link polos', () => {
  assert.equal(extractUrl('  https://youtu.be/dQw4w9WgXcQ  '), 'https://youtu.be/dQw4w9WgXcQ');
});

test('extractUrl: teks bagikan aplikasi (caption + link + hashtag)', () => {
  assert.equal(
    extractUrl('Lihat video baru aku! https://vt.tiktok.com/ZSu2bX1xY/ #fyp @aku'),
    'https://vt.tiktok.com/ZSu2bX1xY/'
  );
});

test('extractUrl: buang tanda baca penutup', () => {
  assert.equal(
    extractUrl('tonton ini https://www.instagram.com/reel/Cx1AbCdEfGh/?igsh=abc.'),
    'https://www.instagram.com/reel/Cx1AbCdEfGh/?igsh=abc'
  );
  assert.equal(extractUrl('(https://youtu.be/dQw4w9WgXcQ?) coba'), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(extractUrl('link: https://fb.watch/abc123/,'), 'https://fb.watch/abc123/');
  assert.equal(extractUrl('https://www.threads.com/@a/post/Cx1AbCdEfGh!'), 'https://www.threads.com/@a/post/Cx1AbCdEfGh');
});

test('extractUrl: tanpa link', () => {
  assert.equal(extractUrl('halo apa kabar'), '');
  assert.equal(extractUrl(''), '');
  assert.equal(extractUrl(null), '');
});

test('detectPlatform: semua platform termasuk short link', () => {
  const cases = [
    ['https://www.tiktok.com/@a/video/123', 'tiktok'],
    ['https://vt.tiktok.com/ZSxy/', 'tiktok'],
    ['https://m.tiktok.com/t/ZSxy/', 'tiktok'],
    ['https://www.youtube.com/watch?v=abc&t=5s', 'youtube'],
    ['https://youtu.be/abc?si=xyz', 'youtube'],
    ['https://youtube.com/shorts/abc', 'youtube'],
    ['https://music.youtube.com/watch?v=abc', 'youtube'],
    ['https://www.facebook.com/watch/?v=123', 'facebook'],
    ['https://fb.watch/abc/', 'facebook'],
    ['https://fb.me/abc', 'facebook'],
    ['https://www.instagram.com/p/abc/', 'instagram'],
    ['https://www.instagram.com/reel/abc/?igsh=xyz', 'instagram'],
    ['https://instagr.am/p/abc/', 'instagram'],
    ['https://www.threads.com/@a/post/abc', 'threads'],
    ['https://www.threads.net/@a/post/abc', 'threads'],
  ];
  for (const [u, want] of cases) assert.equal(detectPlatform(u), want, u);
});

test('detectPlatform: host mirip-mirip tidak boleh lolos', () => {
  assert.equal(detectPlatform('https://tiktok.com.evil.example/video/1'), null);
  assert.equal(detectPlatform('https://evilyoutube.com/watch?v=1'), null);
  assert.equal(detectPlatform('https://notinstagram.com/p/1'), null);
  assert.equal(detectPlatform('bukan url'), null);
  assert.equal(detectPlatform(''), null);
});

test('pickPlatform: link yang dikenali selalu menang atas tab manual', () => {
  assert.equal(pickPlatform('https://www.threads.com/@a/post/abc', 'youtube'), 'threads');
  assert.equal(pickPlatform('https://youtu.be/abc', 'threads'), 'youtube');
  assert.equal(pickPlatform('https://youtu.be/abc', 'auto'), 'youtube');
});

test('pickPlatform: link tak dikenali → tab manual bila dipilih', () => {
  assert.equal(pickPlatform('https://contoh.abc/x', 'youtube'), 'youtube');
  assert.equal(pickPlatform('https://contoh.abc/x', 'auto'), null);
  assert.equal(pickPlatform('https://contoh.abc/x', undefined), null);
});
