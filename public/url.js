(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SosUrl = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  /**
   * Ambil URL pertama dari teks bebas (termasuk teks bagikan aplikasi:
   * caption + link + hashtag). Tanda baca penutup ikut dibuang.
   */
  function extractUrl(text) {
    if (!text) return '';
    const m = String(text).match(/https?:\/\/[^\s<>"')\]]+/);
    if (!m) return '';
    return m[0].replace(/[.,!?;:)\]}>\"']+$/, '');
  }

  // host persis atau subdomain (ends dengan '.domain') — host tiruan tidak lolos
  function detectPlatform(url) {
    try {
      const h = new URL(url).hostname.toLowerCase();
      const ends = (d) => h === d || h.endsWith('.' + d);
      if (ends('tiktok.com') || ends('douyin.com')) return 'tiktok';
      if (h === 'youtu.be' || ends('youtube.com') || ends('youtube-nocookie.com')) return 'youtube';
      if (ends('facebook.com') || h === 'fb.watch' || h === 'fb.me') return 'facebook';
      if (ends('instagram.com') || h === 'instagr.am' || ends('instagr.am')) return 'instagram';
      if (ends('threads.net') || ends('threads.com')) return 'threads';
    } catch {
      /* bukan URL */
    }
    return null;
  }

  /**
   * Platform final untuk sebuah link.
   * Link yang dikenali SELALU menang atas tab manual (tab manual hanya pilihan format).
   * Link tak dikenali → platform manual bila dipilih, null bila mode auto.
   */
  function pickPlatform(url, selected) {
    const d = detectPlatform(url);
    if (d) return d;
    return selected && selected !== 'auto' ? selected : null;
  }

  return { extractUrl, detectPlatform, pickPlatform };
});
