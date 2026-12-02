// ============================================================
// config.js - Pengaturan bot. Edit di sini saja, tidak perlu
// mengubah file lain.
// ============================================================

module.exports = {
  // Nama bot (tampil di menu !help)
  botName: 'RIX BOT',

  // Prefix command. Contoh: '!' => !s, !sv, !help
  prefix: '!',

  // Nomor owner (format internasional tanpa + dan tanpa spasi), tampil di menu !help
  ownerNumber: '6281234567890',

  // Stiker teks (!sk)
  stikerTeks: {
    maxKarakter: 150, // batas panjang teks
    tebal: 1, // ketebalan huruf: 0 = normal, 1 = agak bold, 2 = bold, 3 = sangat tebal
    ukuranMaks: 400, // batas ukuran huruf terbesar (px). Kecilkan kalau teks pendek terlalu raksasa
    jarakBaris: 1.07, // jarak antar baris (kelipatan ukuran huruf). Makin besar makin renggang
    margin: 12, // jarak teks dari tepi stiker (px)
    warnaLatar: 'white', // warna latar, mis. white / black / 0xFFE0F0
    warnaTeks: 'black', // warna huruf
    blur: 2.5, // tingkat blur teks. 0 = tajam, 1-2 = tipis, 2.5 = mirip contoh, 4 = tebal
  },

  // Metadata stiker (muncul di info stiker WhatsApp)
  packName: 'STIKER BY',
  author: 'RIX BOT',

  // Login: true = pakai Pairing Code (kode 8 huruf), false = scan QR
  usePairingCode: true,
  // Nomor WA yang dipakai bot (WAJIB diisi kalau usePairingCode = true)
  pairingNumber: '6281234567890',

  // Batas durasi video yang diterima (detik). Lebih dari ini ditolak.
  maxInputSeconds: 15,

  // Durasi maksimal stiker hasil (detik). Video dipotong otomatis.
  maxStickerSeconds: 10,

  // Kalau pengiriman stiker bersuara asli gagal, otomatis kirim stiker + VN
  fallbackKeVN: true,

  // Folder penyimpanan session Baileys (jangan dihapus)
  sessionDir: 'session',
};
