'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const jina = require('../resolvers/jina');

// Format nyata di HTML hasil render: JSON tertanam mentah, garis miring ditulis \/ , dan \u0025 = %
const VIDEO_HTML = [
  '<html><head><title>Kucing lucu &amp; imut</title></head><body><script>',
  'x={"code":"ABC123xyz",',
  '"image_versions2":{"candidates":[',
  '{"height":1136,"width":640,"url":"https:\\/\\/cdn.example.net\\/big.jpg?stp=e35"},',
  '{"height":150,"width":150,"url":"https:\\/\\/cdn.example.net\\/small.jpg?stp=e15"}]},',
  '"video_versions":[',
  '{"height":1280,"width":720,"type":101,"url":"https:\\/\\/cdn.example.net\\/v1080.mp4?sig=1\\u00253D"},',
  '{"height":640,"width":360,"type":102,"url":"https:\\/\\/cdn.example.net\\/v360.mp4"}]};',
  '</script></body></html>',
].join('');

const PHOTO_HTML = [
  '<html><body><script>',
  'x={"code":"PHOTO00001","image_versions2":{"candidates":[',
  '{"url":"https:\\/\\/cdn.example.net\\/thumb.jpg?stp=e15","width":150,"height":150},',
  '{"url":"https:\\/\\/cdn.example.net\\/full.jpg","width":1080,"height":1080}]},',
  '"video_versions":null};',
  '</script></body></html>',
].join('');

// post lain (dengan video) muncul duluan di halaman → harus diabaikan
const OTHER_FIRST_HTML = [
  '<html><body><script>',
  'y={"code":"ZZZother1","video_versions":[{"width":10,"height":10,"url":"https:\\/\\/cdn.example.net\\/WRONG.mp4"}]};',
  'x={"code":"TARGET0001","video_versions":null,"image_versions2":{"candidates":[{"url":"https:\\/\\/cdn.example.net\\/RIGHT.jpg","width":500,"height":500}]}};',
  '</script></body></html>',
].join('');

test('extractMedia: video terbesar + foto terbesar + judul', () => {
  assert.deepEqual(jina.extractMedia(VIDEO_HTML, 'ABC123xyz'), {
    video: 'https://cdn.example.net/v1080.mp4?sig=1%3D',
    image: 'https://cdn.example.net/big.jpg?stp=e35',
    title: 'Kucing lucu & imut',
  });
});

test('extractMedia: kandidat kecil yang muncul duluan tidak dipilih', () => {
  const m = jina.extractMedia(PHOTO_HTML, 'PHOTO00001');
  assert.equal(m.image, 'https://cdn.example.net/full.jpg');
  assert.equal(m.video, undefined);
});

test('extractMedia: post target dipakai, bukan post lain yang muncul duluan', () => {
  const m = jina.extractMedia(OTHER_FIRST_HTML, 'TARGET0001');
  assert.equal(m.image, 'https://cdn.example.net/RIGHT.jpg');
  assert.equal(m.video, undefined);
});

test('extractMedia: halaman tanpa media → objek kosong', () => {
  assert.deepEqual(jina.extractMedia('<html><body>silakan login</body></html>', 'ABC123xyz'), {});
});

test('extractMedia: varian JSON ter-escape (\\") juga terbaca', () => {
  const html = [
    '<html><body><script>',
    'x={\\"code\\":\\"ESC1234567\\",\\"image_versions2\\":{\\"candidates\\":[{\\"url\\":\\"https:\\/\\/cdn.example.net\\/a.jpg\\",\\"width\\":320,\\"height\\":640}]},',
    '\\"video_versions\\":[{\\"width\\":1280,\\"height\\":720,\\"url\\":\\"https:\\/\\/cdn.example.net\\/v.mp4?sig=9\\"}]};',
    '</script></body></html>',
  ].join('');
  const m = jina.extractMedia(html, 'ESC1234567');
  assert.equal(m.video, 'https://cdn.example.net/v.mp4?sig=9');
  assert.equal(m.image, 'https://cdn.example.net/a.jpg');
});

test('extractMedia: "shortcode" bukan "code" tidak dianggap anchor post', () => {
  // data post lain memuat "shortcode":"TARGET0001" → tidak boleh menggeser anchor
  const html = [
    'x={"code":"OTHER00001","shortcode":"TARGET0001","video_versions":[{"url":"https:\\/\\/cdn.example.net\\/WRONG.mp4","width":10,"height":10}]};',
    'y={"code":"TARGET0001","video_versions":[{"url":"https:\\/\\/cdn.example.net\\/RIGHT.mp4","width":10,"height":10}]};',
  ].join('');
  assert.equal(jina.extractMedia(html, 'TARGET0001').video, 'https://cdn.example.net/RIGHT.mp4');
});

// data nyata Instagram: kandidat tanpa width/height, ukuran tertanam di URL
const IG_REAL = [
  '<html><body><script>',
  'x={"code":"REALPOST001","image_versions2":{"candidates":[',
  '{"url":"https:\\/\\/cdn.example.net\\/v\\/egg_n.jpg?stp=dst-jpg_e35_tt6&_nc_cat=104"},',
  '{"url":"https:\\/\\/cdn.example.net\\/v\\/egg_n.jpg?stp=dst-jpg_e35_s480x480_tt6"},',
  '{"url":"https:\\/\\/cdn.example.net\\/v\\/egg_n.jpg?stp=c116.0.351.350a_dst-jpg_e35_s640x640_tt6"},',
  '{"url":"https:\\/\\/cdn.example.net\\/v\\/egg_n.jpg?stp=dst-jpg_e35_s150x150_tt6"}]}};',
  '</script></body></html>',
].join('');

test('extractMedia: kandidat Instagram tanpa dimensi → varian utuh terbesar, bukan potongan', () => {
  const m = jina.extractMedia(IG_REAL, 'REALPOST001');
  assert.equal(m.image, 'https://cdn.example.net/v/egg_n.jpg?stp=dst-jpg_e35_tt6&_nc_cat=104');
});

test('sizeScore: dimensi field, lalu kotak, potongan, tepi', () => {
  assert.equal(jina.sizeScore('https://x/a.jpg', 1080, 1080), 1166400);
  assert.equal(jina.sizeScore('https://x/a.jpg?stp=dst-jpg_e35_s640x640_tt6', 0, 0), 409600);
  assert.equal(jina.sizeScore('https://x/a.jpg?stp=c116.0.351.350a_dst-jpg_e35_s640x640_tt6', 0, 0), 122850);
  assert.equal(jina.sizeScore('https://x/a.jpg?stp=dst-jpg_e35_tt6', 0, 0), 341056);
  assert.equal(jina.sizeScore('https://x/a.jpg?stp=dst-jpg_e15_tt6', 0, 0), 22500);
  assert.equal(jina.sizeScore('https://x/a.jpg', 0, 0), 0);
});

test('fetchJinaMedia: 429 → tunggu jeda khusus lalu tetap dicoba sampai batas percobaan', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { status: 429, ok: false, headers: new Map(), text: async () => '' };
  };
  const out = await jina.fetchJinaMedia('https://www.threads.com/@a/post/ABC123xyz', 'ABC123xyz', {
    attempts: 3,
    fetchImpl,
    pause429Ms: 1,
  });
  assert.equal(out, null);
  assert.equal(calls, 3);
});

test('fetchJinaMedia: render kosong diulang sampai dapat media', async () => {
  const pages = ['<html><body>shell</body></html>', VIDEO_HTML];
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls++;
    assert.equal(opts.headers['x-respond-with'], 'html');
    assert.equal(opts.headers['x-no-cache'], 'true'); // render baru, bukan cache lama
    return { status: 200, ok: true, headers: new Map(), text: async () => pages.shift() };
  };
  const out = await jina.fetchJinaMedia('https://www.threads.com/@a/post/ABC123xyz', 'ABC123xyz', { attempts: 3, fetchImpl, pauseMs: 1 });
  assert.equal(out.video, 'https://cdn.example.net/v1080.mp4?sig=1%3D');
  assert.equal(calls, 2);
});

test('fetchJinaMedia: API key dari env ikut sebagai header Authorization', async () => {
  process.env.JINA_API_KEY = 'kunci-uji';
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = opts.headers.Authorization;
    return { status: 429, ok: false, headers: new Map(), text: async () => '' };
  };
  await jina.fetchJinaMedia('https://www.threads.com/@a/post/ABC123xyz', 'ABC123xyz', {
    attempts: 1,
    fetchImpl,
    pause429Ms: 1,
  });
  delete process.env.JINA_API_KEY;
  assert.equal(seen, 'Bearer kunci-uji');
});
