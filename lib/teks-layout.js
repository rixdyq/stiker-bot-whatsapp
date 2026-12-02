// ============================================================
// lib/teks-layout.js
// Menyusun teks untuk stiker teks:
//  1. membagi teks jadi baris,
//  2. mencari ukuran huruf TERBESAR yang masih muat,
//  3. menghitung posisi tiap baris supaya blok teks berada TEPAT DI TENGAH
//     secara vertikal (jarak atas = jarak bawah, dihitung dari tinta huruf,
//     bukan dari kotak baris).
// Data huruf dibaca dari fonts/metrik-narrow.json (tanpa library tambahan).
// ============================================================

const metrik = require('../fonts/metrik-narrow.json');

const SATUAN = metrik.upm; // unit font per 1 em
const LEBAR_RATA2 = metrik.widths['110'] || SATUAN / 2; // lebar huruf "n"
const LONGGAR = 0.985; // cadangan 1,5% lebar (kerning tidak ikut dihitung)

/**
 * Membersihkan teks: hapus karakter yang tidak ada di font (emoji, dll)
 * dan karakter kontrol, rapikan spasi.
 * @param {string} teks - teks mentah dari user
 * @returns {string} teks bersih (baris baru tetap dipertahankan)
 */
function bersihkan(teks) {
  return Array.from(String(teks).replace(/\r/g, '').replace(/\t/g, ' '))
    .filter((ch) => ch === '\n' || metrik.widths[String(ch.codePointAt(0))] !== undefined)
    .join('')
    .split('\n')
    .map((baris) => baris.replace(/ +/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Menghitung lebar teks (piksel) pada ukuran huruf tertentu.
 * @param {string} teks - teks satu baris
 * @param {number} ukuran - ukuran huruf (px)
 * @returns {number} lebar dalam piksel
 */
function lebarTeks(teks, ukuran) {
  let total = 0;
  for (const ch of teks) {
    total += metrik.widths[String(ch.codePointAt(0))] ?? LEBAR_RATA2;
  }
  return (total * ukuran) / SATUAN;
}

/**
 * Mencari batas atas dan bawah gambar huruf dalam satu baris (satuan font).
 * @param {string} teks - teks satu baris
 * @returns {{atas: number, bawah: number}|null} atas = titik tertinggi di atas
 *   garis dasar, bawah = titik terendah (negatif kalau ada ekor seperti g, p, y);
 *   null kalau baris tidak punya gambar (kosong)
 */
function batasTinta(teks) {
  let atas = null;
  let bawah = null;
  for (const ch of teks) {
    const b = metrik.bounds[String(ch.codePointAt(0))];
    if (!b) continue;
    atas = atas === null ? b[1] : Math.max(atas, b[1]);
    bawah = bawah === null ? b[0] : Math.min(bawah, b[0]);
  }
  return atas === null ? null : { atas, bawah };
}

/**
 * Membagi satu paragraf jadi baris-baris yang muat di lebar tertentu.
 * @param {string} paragraf - teks tanpa baris baru
 * @param {number} ukuran - ukuran huruf (px)
 * @param {number} lebarMax - lebar maksimal (px)
 * @param {boolean} pecahKata - true = kata yang terlalu panjang dipotong per huruf
 * @returns {string[]|null} daftar baris, atau null kalau ada kata yang tidak muat
 */
function bungkusParagraf(paragraf, ukuran, lebarMax, pecahKata) {
  if (!paragraf) return [''];
  const hasil = [];
  let baris = '';

  for (let kata of paragraf.split(' ')) {
    // Kata tunggal terlalu lebar
    while (lebarTeks(kata, ukuran) > lebarMax) {
      if (!pecahKata) return null;
      let potong = '';
      for (const ch of kata) {
        if (lebarTeks(potong + ch, ukuran) > lebarMax && potong) break;
        potong += ch;
      }
      if (baris) {
        hasil.push(baris);
        baris = '';
      }
      hasil.push(potong);
      kata = kata.slice(potong.length);
    }
    if (!kata) continue;

    const calon = baris ? `${baris} ${kata}` : kata;
    if (lebarTeks(calon, ukuran) <= lebarMax) {
      baris = calon;
    } else {
      hasil.push(baris);
      baris = kata;
    }
  }
  if (baris) hasil.push(baris);
  return hasil;
}

/**
 * Menghitung tinggi blok teks (dari ujung atas huruf pertama sampai ujung
 * bawah huruf terakhir) dan posisi garis dasar baris pertama.
 *
 * @param {string[]} baris - baris teks
 * @param {number} ukuran - ukuran huruf (px)
 * @param {number} jarak - jarak antar garis dasar (px)
 * @param {number} tebal - tambahan tebal garis tepi (px)
 * @returns {{tinggi: number, atas: number}} tinggi blok dan jarak ujung atas ke garis dasar pertama
 */
function ukurBlok(baris, ukuran, jarak, tebal) {
  const k = ukuran / SATUAN;
  const pertama = batasTinta(baris[0]) || { atas: 0, bawah: 0 };
  const terakhir = batasTinta(baris[baris.length - 1]) || { atas: 0, bawah: 0 };
  const atas = pertama.atas * k + tebal; // ujung atas huruf ke garis dasar baris pertama
  const bawah = (baris.length - 1) * jarak - terakhir.bawah * k + tebal; // garis dasar pertama ke ujung bawah
  return { tinggi: atas + bawah, atas };
}

/**
 * Menyusun teks: ukuran huruf terbesar yang muat + posisi vertikal di tengah.
 *
 * @param {string} teks - teks dari user
 * @param {object} opsi
 * @param {number} opsi.lebar - lebar kanvas (px)
 * @param {number} opsi.tinggi - tinggi kanvas (px)
 * @param {number} opsi.margin - jarak minimal teks ke tepi (px)
 * @param {number} [opsi.ukuranMaks=400] - batas ukuran huruf terbesar (px)
 * @param {number} [opsi.jarakBaris=1.07] - jarak antar baris (kelipatan ukuran huruf)
 * @param {number} [opsi.tebal=0] - tebal garis tepi huruf (px)
 * @returns {{ukuran: number, baris: {teks: string, y: number}[]}|null}
 *   y = nilai "y" untuk filter drawtext FFmpeg; null kalau teks kosong
 */
function susun(teks, { lebar, tinggi, margin, ukuranMaks = 400, jarakBaris = 1.07, tebal = 0 }) {
  const bersih = bersihkan(teks);
  if (!bersih) return null;

  const lebarMax = (lebar - margin * 2) * LONGGAR;
  const tinggiMax = tinggi - margin * 2;
  const paragraf = bersih.split('\n');
  const UKURAN_MIN = 14;

  const awal = Math.max(UKURAN_MIN, Math.floor(ukuranMaks / 2) * 2);
  for (let ukuran = awal; ukuran >= UKURAN_MIN; ukuran -= 2) {
    const pecah = ukuran === UKURAN_MIN; // pecah kata hanya sebagai pilihan terakhir
    const baris = [];
    let muat = true;
    for (const p of paragraf) {
      const b = bungkusParagraf(p, ukuran, lebarMax, pecah);
      if (!b) {
        muat = false;
        break;
      }
      baris.push(...b);
    }
    if (!muat) continue;

    const jarak = ukuran * jarakBaris;
    const blok = ukurBlok(baris, ukuran, jarak, tebal);
    if (blok.tinggi > tinggiMax && ukuran > UKURAN_MIN) continue;

    // Tengahkan secara vertikal: jarak ujung atas = jarak ujung bawah
    const celah = (tinggi - blok.tinggi) / 2;
    const garisDasar0 = celah + blok.atas;
    const k = ukuran / SATUAN;

    return {
      ukuran,
      baris: baris.map((teksBaris, i) => {
        const tinta = batasTinta(teksBaris);
        // drawtext meletakkan ujung atas huruf tertinggi di baris itu pada nilai y
        const y = tinta ? Math.round(garisDasar0 + i * jarak - tinta.atas * k) : 0;
        return { teks: teksBaris, y };
      }),
    };
  }
  return null;
}

module.exports = { susun, bersihkan, lebarTeks };
