![Stiker Bot WhatsApp](banner.png)
# 🔊 STIKER SUARA BOT (WhatsApp, Baileys, Termux)

Bot WhatsApp untuk mengubah video menjadi stiker. Untuk **stiker bersuara**, tersedia tiga cara: stiker bersuara asli WhatsApp (`!sv`), stiker animasi + VN (`!svvn`), atau video kotak bersuara (`!svv`).

## Fitur

| Command | Fungsi |
|---|---|
| `!stiker` / `!s` | Kirim video (caption `!s`) atau reply video, jadi stiker biasa (statis) |
| `!stikervoice` / `!sv` | Reply video max 10 detik, jadi **stiker bersuara asli WhatsApp** (1 pesan, ketuk untuk memutar suara). Kalau gagal dikirim, otomatis jadi stiker + VN |
| `!svvn` | Cadangan: stiker animasi + suara sebagai VN (VN di-reply ke stikernya) |
| `!sk <teks>` / `!stikerteks <teks>` | Buat stiker dari tulisan, mis. `!sk halo abang`. Bisa juga reply sebuah teks lalu ketik `!sk` |
| `!stikervideo` / `!svv` | Reply video max 10 detik, jadi video kotak 512x512 yang suaranya langsung terdengar saat diputar |
| `!help` | Tampilkan menu |
| `!ping` | Cek bot online |

## Cara Install di Termux

```bash
pkg update && pkg upgrade -y
pkg install nodejs ffmpeg git -y
git clone https://github.com/rixdyq/stiker-bot-whatsapp.git
cd stiker-bot
npm install
node index.js
```

Kalau tidak pakai git, salin semua file ke satu folder lalu jalankan `npm install` dan `node index.js`.


## Login

Edit `config.js` dulu:

- **Pairing Code** (default): isi `pairingNumber` dengan nomor bot (contoh `62812xxxx`), `usePairingCode: true`. Jalankan bot, muncul kode 8 huruf. Buka WhatsApp > Perangkat tertaut > Tautkan dengan nomor telepon > masukkan kode.
- **Scan QR**: ubah `usePairingCode: false`, lalu scan QR di terminal.

Session tersimpan di folder `session/`. **Jangan dihapus** supaya tidak perlu login ulang. Kalau bot logout, kosongkan isi folder itu lalu login lagi.

## Menjalankan di Latar Belakang (opsional)

```bash
pkg install tmux -y
tmux new -s bot
node index.js
# keluar tanpa menghentikan bot: tekan Ctrl+B lalu D
# masuk lagi: tmux attach -t bot
termux-wake-lock   # supaya Termux tidak tidur
```

## Stiker Teks (`!sk`)

Contoh: `!sk tidak ramah bintang 1` menghasilkan stiker 512x512 berlatar putih dengan huruf hitam besar rata kiri-atas. Ukuran huruf otomatis dibuat sebesar mungkin sampai pas di kotak, dan blok teks selalu berada tepat di tengah secara vertikal (jarak atas = jarak bawah), jadi teks pendek tampil raksasa dan teks panjang mengecil.

Pengaturan ada di `config.js` bagian `stikerTeks`:
- `maxKarakter`: batas panjang teks (default 150)
- `margin`: jarak teks dari tepi stiker
- `warnaLatar` / `warnaTeks`: mis. `'white'`, `'black'`, atau `'0xFFE0F0'`
- `jarakBaris`: jarak antar baris (default 1.07, kelipatan ukuran huruf). Makin besar makin renggang
- `tebal`: ketebalan huruf (default 1 = agak bold). 0 = normal, 2 = bold, 3 = sangat tebal
- `ukuranMaks`: batas ukuran huruf terbesar. Ukuran huruf otomatis, jadi kecilkan angka ini (mis. 200) kalau teks pendek terlalu raksasa
- `blur`: tingkat blur teks (default 2.5, agar tampil agak ngeblur seperti contoh). 0 = tajam, 1-2 = blur tipis, 4 = blur tebal

Catatan: emoji dan karakter di luar huruf latin tidak didukung font dan akan dibuang. Butuh FFmpeg dengan filter `drawtext` (di Termux: `pkg upgrade ffmpeg` kalau muncul error). Font Liberation Sans Narrow ada di folder `fonts/` beserta lisensinya.

## Stiker Bersuara Asli (`!sv`)

WhatsApp Android sedang meluncurkan fitur *Sound Stickers* secara bertahap (masih beta untuk sebagian pengguna). `lib/soundsticker.js` mengirim stiker + audio dalam **satu pesan** dengan format pesan WhatsApp yang sama, dengan menambal proses encode Baileys di memori (`node_modules` tidak diubah).

Catatan penting:
- Format ini hasil reverse engineering dan bisa berubah kapan saja saat WhatsApp update.
- Penerima harus memakai WhatsApp Android yang sudah mendukung Sound Stickers. Kalau belum, stiker bersuara mungkin tidak tampil atau tidak berbunyi. Untuk kasus itu pakai `!svvn`.
- Kalau pengiriman asli melempar error, bot otomatis kirim stiker + VN (atur lewat `fallbackKeVN` di `config.js`). Error yang tidak melempar tapi tidak berbunyi di sisi penerima tidak bisa dideteksi bot.

## Cara Kerja Cadangan: Stiker + VN (`!svvn`)

Stiker WhatsApp **tidak bisa memutar suara**. Jadi bot:

1. Mengubah video menjadi stiker animasi `.webp` (512x512, crop tengah, max 10 detik, fps 15, loop, kualitas 70).
2. Mengekstrak audio video menjadi `.opus`.
3. Mengirim stiker, lalu audio sebagai VN, lalu keterangan:
   *"Stiker WA tidak bisa ada suara, jadi suara dikirim sebagai VN setelah stiker."*

Kalau video tidak ada suara, hanya stiker yang dikirim dengan info *"Video tidak ada suara"*.

### Mode `!svv` (video kotak bersuara)

Karena stiker asli tidak bisa bersuara, `!svv` mengirim **video** 512x512 (H.264 + AAC, crop tengah, max 10 detik). Tampilannya kotak seperti stiker dan suaranya terdengar langsung, tapi **bukan stiker sungguhan**: tidak bisa disimpan ke koleksi stiker dan tampil sebagai gelembung video.

### Kenapa tidak pakai stiker video `.mp4`?

WhatsApp hanya menerima stiker berformat `.webp` (statis maupun animasi). Tidak ada format "stiker video mp4" yang bisa dikirim lewat Baileys, dan format apa pun tetap tanpa audio. Jadi pendekatan stiker + VN adalah cara paling mungkin.

## Penanganan Error

- Video lebih dari 15 detik: ditolak, user diminta memotong dulu (batas bisa diubah di `config.js`).
- Video 10 sampai 15 detik: diterima, stiker dan audio dipotong otomatis jadi 10 detik.
- Video tanpa suara: tetap dibuat stiker, ada info.
- FFmpeg gagal / belum terinstall: bot mengirim pesan error yang jelas.
- Stiker animasi kebesaran (lebih dari sekitar 900 KB): otomatis dicoba ulang dengan fps dan kualitas lebih rendah.
- Koneksi putus: auto reconnect setelah 3 detik (tanpa koneksi ganda).
- Banyak permintaan sekaligus: diproses satu per satu lewat antrean (maks 5), supaya HP tidak overload. Selebihnya diminta mencoba lagi.

## Struktur File

```
stiker-bot/
├── index.js        # file utama bot
├── config.js       # pengaturan (nama, prefix, owner, packname)
├── package.json
├── lib/
│   ├── teks-layout.js   # atur baris & ukuran huruf stiker teks
│   ├── sticker.js       # fungsi FFmpeg: webp, audio, video, metadata
│   └── soundsticker.js  # kirim stiker bersuara asli (patch encode Baileys)
├── session/        # session Baileys (jangan dihapus)
├── temp/           # file sementara (dibuat otomatis)
└── .gitignore
```

## Troubleshooting

| Masalah | Solusi |
|---|---|
| `npm error code EALLOWGIT` | npm 12 memblokir dependensi git. File `.npmrc` di proyek sudah berisi `allow-git=all`. Kalau masih muncul, jalankan `npm install --allow-git=all` |
| `npm error code EALLOWREMOTE` | Jalankan `npm install --allow-git=all --allow-remote=all` |
| `Koneksi terputus (kode 405)` | Server WhatsApp menolak versi klien. Bot sekarang memakai versi WA Web terbaru dan berhenti setelah 3x gagal. Jalankan `npm install @whiskeysockets/baileys@latest`, kosongkan folder `session` kalau belum pernah login, lalu `node index.js` lagi |
| `ffmpeg: command not found` | `pkg install ffmpeg -y` |
| Gagal `npm install` karena git | `pkg install git -y` lalu ulangi |
| Pairing code tidak muncul | Pastikan `pairingNumber` benar (tanpa `+`), internet stabil |
| Error `libopus` / `libwebp` | `pkg upgrade ffmpeg` |
| Bot sering putus | Jalankan `termux-wake-lock`, matikan penghemat baterai untuk Termux |
