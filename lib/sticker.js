// ============================================================
// lib/sticker.js
// Kumpulan fungsi untuk: cek video, convert ke WebP, ambil audio,
// dan menempelkan metadata (packname & author) ke stiker.
// Semua proses memakai FFmpeg / FFprobe yang terpasang di Termux.
// ============================================================

const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const webp = require('node-webpmux');
const config = require('../config');
const layoutTeks = require('./teks-layout');

const execFileAsync = promisify(execFile);

// Folder sementara untuk file proses (otomatis dibuat)
const TEMP_DIR = path.join(__dirname, '..', 'temp');
fs.mkdirSync(TEMP_DIR, { recursive: true });

// Batas ukuran stiker animasi WhatsApp (sekitar 1 MB, kita pakai 900 KB biar aman)
const MAX_STICKER_BYTES = 900 * 1024;

// Resize ke 512x512 dengan crop tengah (tidak gepeng)
const FILTER_UKURAN = 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512';

/**
 * Membuat path file sementara dengan nama acak.
 * @param {string} ext - ekstensi file, contoh: 'mp4'
 * @returns {string} path lengkap file sementara
 */
function tempPath(ext) {
  const nama = crypto.randomBytes(8).toString('hex');
  return path.join(TEMP_DIR, `${nama}.${ext}`);
}

/**
 * Menyimpan buffer ke file sementara.
 * @param {Buffer} buffer - data file
 * @param {string} ext - ekstensi file
 * @returns {Promise<string>} path file yang dibuat
 */
async function simpanBuffer(buffer, ext) {
  const file = tempPath(ext);
  await fs.promises.writeFile(file, buffer);
  return file;
}

/**
 * Menghapus banyak file sementara tanpa error kalau file tidak ada.
 * @param {string[]} files - daftar path file
 */
async function hapusFile(...files) {
  for (const f of files) {
    if (f) await fs.promises.unlink(f).catch(() => {});
  }
}

/**
 * Menjalankan FFmpeg dengan argumen tertentu.
 * Kalau gagal, dilempar Error dengan pesan yang jelas.
 * @param {string[]} args - argumen ffmpeg
 */
async function jalankanFfmpeg(args) {
  try {
    await execFileAsync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
      maxBuffer: 20 * 1024 * 1024,
      timeout: 120000, // maksimal 2 menit
    });
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error('FFmpeg belum terinstall. Jalankan: pkg install ffmpeg -y');
    }
    const detail = (err.stderr || err.message || '').toString().trim().split('\n').slice(-3).join(' | ');
    throw new Error(`FFmpeg gagal: ${detail}`);
  }
}

/**
 * Mengambil durasi media (detik) memakai ffprobe.
 * @param {string} file - path file media
 * @returns {Promise<number>} durasi dalam detik (0 kalau tidak terbaca)
 */
async function ambilDurasi(file) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      file,
    ]);
    const durasi = parseFloat(stdout.trim());
    return Number.isFinite(durasi) ? durasi : 0;
  } catch {
    return 0;
  }
}

/**
 * Mengecek apakah video punya track audio.
 * @param {string} file - path video
 * @returns {Promise<boolean>} true kalau ada suara
 */
async function adaAudio(file) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'a',
      '-show_entries', 'stream=codec_type',
      '-of', 'csv=p=0',
      file,
    ]);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Menempelkan metadata (packname & author) ke buffer WebP.
 * @param {Buffer} bufferWebp - stiker WebP
 * @returns {Promise<Buffer>} stiker WebP yang sudah ada metadata
 */
async function tambahMetadata(bufferWebp) {
  const json = {
    'sticker-pack-id': crypto.randomBytes(16).toString('hex'),
    'sticker-pack-name': config.packName,
    'sticker-pack-publisher': config.author,
    emojis: ['🔊'],
  };

  // Header EXIF standar yang dipakai WhatsApp untuk stiker
  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
    0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf-8');
  const exif = Buffer.concat([exifHeader, jsonBuffer]);
  exif.writeUIntLE(jsonBuffer.length, 14, 4);

  const img = new webp.Image();
  await img.load(bufferWebp);
  img.exif = exif;
  return await img.save(null);
}

/**
 * Convert video/gambar menjadi stiker WebP 512x512 (crop tengah).
 * - animated = true  : WebP animasi (fps 15, loop, kualitas 70, max 10 detik)
 * - animated = false : WebP statis (1 frame pertama)
 * Kalau hasil animasi kebesaran, otomatis dicoba lagi dengan kualitas lebih rendah.
 *
 * @param {string} inputFile - path video/gambar sumber
 * @param {boolean} animated - true untuk animasi
 * @returns {Promise<Buffer>} stiker WebP lengkap dengan metadata
 */
async function buatStikerWebp(inputFile, animated) {
  const filterUkuran = FILTER_UKURAN;
  const output = tempPath('webp');

  try {
    if (!animated) {
      // ---- Stiker statis ----
      await jalankanFfmpeg([
        '-i', inputFile,
        '-vf', filterUkuran,
        '-frames:v', '1',
        '-c:v', 'libwebp',
        '-quality', '70',
        '-an',
        output,
      ]);
      return await tambahMetadata(await fs.promises.readFile(output));
    }

    // ---- Stiker animasi: coba beberapa level kualitas sampai ukurannya pas ----
    const percobaan = [
      { fps: 15, kualitas: 70 }, // pengaturan utama
      { fps: 12, kualitas: 50 },
      { fps: 10, kualitas: 35 },
      { fps: 8, kualitas: 20 },
    ];

    let hasil = null;
    for (const p of percobaan) {
      await jalankanFfmpeg([
        '-t', String(config.maxStickerSeconds),
        '-i', inputFile,
        '-vf', `fps=${p.fps},${filterUkuran}`,
        '-c:v', 'libwebp',
        '-lossless', '0',
        '-quality', String(p.kualitas),
        '-compression_level', '6',
        '-preset', 'default',
        '-loop', '0',
        '-an',
        output,
      ]);
      hasil = await tambahMetadata(await fs.promises.readFile(output));
      if (hasil.length <= MAX_STICKER_BYTES) break;
    }
    return hasil;
  } finally {
    await hapusFile(output);
  }
}

/**
 * Mengambil audio dari video dan mengubahnya ke format .opus (cocok untuk VN WhatsApp).
 * Audio dipotong sesuai batas durasi stiker agar sinkron.
 *
 * @param {string} inputFile - path video sumber
 * @returns {Promise<Buffer>} data audio opus
 */
async function ambilAudioOpus(inputFile) {
  const output = tempPath('opus');
  try {
    await jalankanFfmpeg([
      '-t', String(config.maxStickerSeconds),
      '-i', inputFile,
      '-map', '0:a:0',
      '-vn',
      '-c:a', 'libopus',
      '-b:a', '48k',
      '-ar', '48000',
      '-ac', '1',
      '-f', 'ogg',
      output,
    ]);
    return await fs.promises.readFile(output);
  } finally {
    await hapusFile(output);
  }
}

/**
 * Membuat video persegi 512x512 (H.264 + AAC) yang BISA berbunyi saat diputar di chat.
 * Ini alternatif "stiker bersuara" paling mendekati: tampilannya kotak seperti stiker,
 * tapi dikirim sebagai video (bukan stiker sungguhan), jadi suaranya ikut terdengar.
 *
 * @param {string} inputFile - path video sumber
 * @returns {Promise<Buffer>} data video mp4
 */
async function buatVideoBersuara(inputFile) {
  const output = tempPath('mp4');
  try {
    await jalankanFfmpeg([
      '-t', String(config.maxStickerSeconds),
      '-i', inputFile,
      '-map', '0:v:0',
      '-map', '0:a:0?', // audio opsional (kalau tidak ada, tetap jalan)
      '-vf', `fps=24,${FILTER_UKURAN},format=yuv420p`,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '28',
      '-profile:v', 'baseline',
      '-level', '3.0',
      '-c:a', 'aac',
      '-b:a', '64k',
      '-ar', '44100',
      '-ac', '1',
      '-movflags', '+faststart',
      output,
    ]);
    return await fs.promises.readFile(output);
  } finally {
    await hapusFile(output);
  }
}

/**
 * Membuat stiker dari teks: latar polos, huruf besar rata kiri-atas,
 * ukuran huruf otomatis dibuat sebesar mungkin supaya pas di kotak 512x512.
 *
 * @param {string} teks - kata-kata yang mau dijadikan stiker
 * @returns {Promise<Buffer>} data stiker webp (sudah ada metadata)
 */
async function buatStikerTeks(teks) {
  const st = config.stikerTeks;
  const tata = layoutTeks.susun(teks, {
    lebar: 512,
    tinggi: 512,
    margin: st.margin,
    ukuranMaks: st.ukuranMaks,
    jarakBaris: st.jarakBaris,
    tebal: st.tebal,
  });
  if (!tata) throw new Error('Teks kosong atau hanya berisi karakter yang tidak didukung (mis. emoji).');

  const kutip = (p) => `'${p.replace(/'/g, "'\\''")}'`; // path aman untuk filter FFmpeg
  const fontfile = path.join(__dirname, '..', 'fonts', 'LiberationSansNarrow-Regular.ttf');
  const png = tempPath('png');
  const fileBaris = [];

  try {
    // Satu filter drawtext per baris, supaya posisi tiap baris bisa diatur presisi
    const filters = [];
    for (const { teks: isiBaris, y } of tata.baris) {
      if (!isiBaris) continue; // baris kosong tidak perlu digambar
      const fileTeks = tempPath('txt');
      fileBaris.push(fileTeks);
      await fs.promises.writeFile(fileTeks, isiBaris, 'utf-8');

      let f =
        `drawtext=fontfile=${kutip(fontfile)}:textfile=${kutip(fileTeks)}` +
        `:fontsize=${tata.ukuran}:fontcolor=${st.warnaTeks}:x=${st.margin}:y=${y}`;
      // Menebalkan huruf: garis tepi dengan warna sama seperti huruf
      if (st.tebal > 0) f += `:borderw=${Math.round(st.tebal)}:bordercolor=${st.warnaTeks}`;
      filters.push(f);
    }
    if (st.blur > 0) filters.push(`gblur=sigma=${st.blur}`);

    try {
      await jalankanFfmpeg([
        '-f', 'lavfi',
        '-i', `color=c=${st.warnaLatar}:s=512x512:d=1`,
        '-vf', filters.join(','),
        '-frames:v', '1',
        png,
      ]);
    } catch (err) {
      if (/drawtext|No such filter/i.test(err.message)) {
        throw new Error(
          'FFmpeg di perangkat ini belum mendukung teks (filter drawtext). ' +
            'Coba perbarui dengan: pkg upgrade ffmpeg'
        );
      }
      throw err;
    }
    return await buatStikerWebp(png, false);
  } finally {
    await hapusFile(png, ...fileBaris);
  }
}

module.exports = {
  simpanBuffer,
  hapusFile,
  ambilDurasi,
  adaAudio,
  buatStikerWebp,
  ambilAudioOpus,
  buatVideoBersuara,
  buatStikerTeks,
};
