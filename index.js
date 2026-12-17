// ============================================================
// index.js - File utama bot WhatsApp Stiker Bersuara
// Library: Baileys | Proses media: FFmpeg
// ============================================================

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  downloadMediaMessage,
  normalizeMessageContent,
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const path = require('path');

const config = require('./config');
const sticker = require('./lib/sticker');
const { kirimStikerBersuara } = require('./lib/soundsticker');

const logger = pino({ level: 'silent' }); // matikan log Baileys biar terminal bersih
let sudahMintaPairing = false; // supaya kode pairing tidak diminta berulang
let sedangReconnect = false; // supaya tidak ada banyak koneksi ganda saat reconnect
let gagal405 = 0; // hitungan error 405 berturut-turut (server menolak versi klien)

// Cache LID -> nomor asli, biar gak panggil groupMetadata terus
// Bentuk: "123xxx@lid" -> "62812xxxx"
const petaLidKeNomor = new Map();

// ------------------------------------------------------------
// Antrean proses media (FFmpeg berat di HP, jadi dikerjakan satu per satu)
// ------------------------------------------------------------
const MAX_ANTREAN = 5;
let antrean = Promise.resolve();
let jumlahAntrean = 0;

/**
 * Memasukkan tugas ke antrean agar tidak jalan bersamaan.
 * @param {Function} tugas - fungsi async yang akan dijalankan
 * @returns {Promise<any>} hasil tugas
 */
function jalankanDiAntrean(tugas) {
  jumlahAntrean++;
  const hasil = antrean.then(tugas).finally(() => {
    jumlahAntrean--;
  });
  antrean = hasil.catch(() => {});
  return hasil;
}

// ------------------------------------------------------------
// Fungsi bantuan
// ------------------------------------------------------------

/**
 * Mengambil teks dari pesan (teks biasa, reply, atau caption media).
 * @param {object} konten - isi pesan yang sudah dinormalisasi
 * @returns {string} teks pesan
 */
function ambilTeks(konten) {
  return (
    konten.conversation ||
    konten.extendedTextMessage?.text ||
    konten.imageMessage?.caption ||
    konten.videoMessage?.caption ||
    ''
  );
}

/**
 * Menentukan label tipe pesan biar di log kelihatan jenisnya.
 * @param {object} konten - isi pesan yang sudah dinormalisasi
 * @returns {string} label tipe, misal 'TEKS', 'GAMBAR', 'VIDEO', 'STIKER'
 */
function tipePesan(konten) {
  if (konten.conversation || konten.extendedTextMessage) return 'TEKS';
  if (konten.imageMessage) return 'GAMBAR';
  if (konten.videoMessage) return 'VIDEO';
  if (konten.stickerMessage) return 'STIKER';
  if (konten.audioMessage) return 'AUDIO/VN';
  if (konten.documentMessage) return 'DOKUMEN';
  if (konten.contactMessage) return 'KONTAK';
  if (konten.locationMessage) return 'LOKASI';
  if (konten.pollCreationMessage) return 'POLLING';
  return 'LAINNYA';
}

/**
 * Mencari nomor asli dari LID lewat daftar member grup.
 * groupMetadata ngasih pasangan lid + nomor asli, jadi kita cocokin dari situ.
 * @param {object} sock - koneksi Baileys
 * @param {string} jidGrup - JID grup
 * @param {string} lid - LID yang mau dicari, misal "123xxx@lid"
 * @returns {Promise<string|null>} nomor asli "62812xxx" atau null kalau gak ketemu
 */
async function cariNomorDariLid(sock, jidGrup, lid) {
  if (!lid) return null;
  if (petaLidKeNomor.has(lid)) return petaLidKeNomor.get(lid);

  try {
    const meta = await sock.groupMetadata(jidGrup);
    for (const p of meta.participants || []) {
      // Bentuk di Baileys baru: p.id = nomor asli, p.lid = LID, p.phoneNumber = nomor asli
      // Bentuk di Baileys lama: p.id bisa LID, p.jid bisa nomor asli
      const nomorAsli = (p.phoneNumber || p.id || p.jid || '').split('@')[0];
      const lidMember = p.lid || (String(p.id || '').endsWith('@lid') ? p.id : null);

      if (lidMember) petaLidKeNomor.set(lidMember, nomorAsli);
      // Simpan juga kebalikannya biar gampang
      if (nomorAsli && lidMember) petaLidKeNomor.set(`${nomorAsli}@s.whatsapp.net`, nomorAsli);
    }
    return petaLidKeNomor.get(lid) || null;
  } catch {
    return null;
  }
}

/**
 * Mengambil nomor WA asli dari pesan.
 * Urutan: Pn / Alt dulu -> kalau masih LID, cocokin lewat groupMetadata.
 * @param {object} sock - koneksi Baileys
 * @param {object} msg - pesan asli dari Baileys
 * @returns {Promise<{nomor: string, isLID: boolean, isGrup: boolean}>} nomor + info
 */
async function ambilNomor(sock, msg) {
  const jid = msg.key.remoteJid;
  const isGrup = jid.endsWith('@g.us');

  // 1. Coba field nomor asli yang dikasih Baileys (namanya beda-beda tiap versi)
  const kandidatPn = isGrup
    ? msg.key.participantPn || msg.key.participantAlt || msg.key.participant
    : msg.key.remoteJidPn || msg.key.remoteJidAlt || jid;

  // Kalau kandidatnya udah nomor asli (bukan @lid), langsung pakai
  if (kandidatPn && !kandidatPn.endsWith('@lid')) {
    return { nomor: kandidatPn.split('@')[0], isLID: false, isGrup };
  }

  // 2. Masih LID -> coba cocokin lewat member grup
  if (isGrup) {
    const nomorDariGrup = await cariNomorDariLid(sock, jid, kandidatPn);
    if (nomorDariGrup) {
      return { nomor: nomorDariGrup, isLID: false, isGrup };
    }
  } else {
    // PC tapi remoteJid-nya LID: coba dari cache, kalau gak ada ya emang gak dikasih WA
    const dariCache = petaLidKeNomor.get(kandidatPn);
    if (dariCache) return { nomor: dariCache, isLID: false, isGrup };
  }

  // 3. Mentok, emang WA gak ngasih nomornya -> balikin LID apa adanya
  return { nomor: (kandidatPn || '-').split('@')[0], isLID: true, isGrup };
}

/**
 * Log semua chat masuk ke terminal: jam + PC/Grup + nama + nomor + isi pesan.
 * Dipanggil sebelum filter command, jadi semua pesan ke-log, bukan cuma command.
 * @param {object} sock - koneksi Baileys
 * @param {object} msg - pesan asli dari Baileys
 */
async function logChat(sock, msg) {
  try {
    const jid = msg.key.remoteJid;
    const isDariBot = msg.key.fromMe;
    const { nomor: nomorPengirim, isLID, isGrup } = await ambilNomor(sock, msg);
    const namaPengirim = msg.pushName || '-';

    const konten = normalizeMessageContent(msg.message) || {};
    const teks = ambilTeks(konten).trim();
    const tipe = tipePesan(konten);
    const isi = teks || `[${tipe}]`;

    const jam = new Date().toLocaleTimeString('id-ID', { hour12: false });

    let label = '';
    let namaGrup = '';
    if (isDariBot) {
      label = '🤖 BOT';
    } else if (isGrup) {
      try {
        const meta = await sock.groupMetadata(jid);
        namaGrup = meta.subject ? ` ${meta.subject}` : '';
      } catch {}
      label = `👥 GRUP${namaGrup}`;
    } else {
      label = '👤 PC';
    }

    // Kalau masih LID (mentok gak ketemu nomornya), kasih penanda '- LID'
    const tampilNomor = isLID ? `${nomorPengirim} - LID` : nomorPengirim;

    console.log(`[${jam}] ${label} | ${namaPengirim} (${tampilNomor}) | ${isi}`);
  } catch (err) {
    console.error('[ERROR] logChat:', err.message);
  }
}

/**
 * Mencari media (video/gambar) yang akan diubah jadi stiker.
 * Prioritas: media di pesan itu sendiri (caption command),
 * kalau tidak ada, cari di pesan yang di-reply.
 *
 * @param {object} msg - pesan asli dari Baileys
 * @param {object} konten - isi pesan yang sudah dinormalisasi
 * @returns {{tipe: string, pesan: object, detik: number}|null} info media, atau null
 */
function cariMedia(msg, konten) {
  // 1. Media langsung di pesan (kirim video + caption !s)
  if (konten.videoMessage) {
    return { tipe: 'video', pesan: msg, detik: konten.videoMessage.seconds || 0 };
  }
  if (konten.imageMessage) {
    return { tipe: 'image', pesan: msg, detik: 0 };
  }

  // 2. Media di pesan yang di-reply
  const ctx = konten.extendedTextMessage?.contextInfo;
  if (!ctx?.quotedMessage) return null;

  const quoted = normalizeMessageContent(ctx.quotedMessage);
  if (!quoted) return null;

  // Bentuk "pesan palsu" supaya bisa didownload oleh Baileys
  const pesanQuoted = {
    key: {
      remoteJid: msg.key.remoteJid,
      id: ctx.stanzaId,
      participant: ctx.participant,
      fromMe: false,
    },
    message: ctx.quotedMessage,
  };

  if (quoted.videoMessage) {
    return { tipe: 'video', pesan: pesanQuoted, detik: quoted.videoMessage.seconds || 0 };
  }
  if (quoted.imageMessage) {
    return { tipe: 'image', pesan: pesanQuoted, detik: 0 };
  }
  return null;
}

/**
 * Membuat teks menu bantuan (tampilan kartu ringkas untuk layar HP).
 * @returns {string} teks menu
 */
function teksHelp() {
  const p = config.prefix;
  const garis = '━━━━━━━━━━━━━━━━━━';
  return (
    `╭${garis}╮\n` +
    `┃  🎧 *${config.botName}*\n` +
    `┃  _Ubah video & tulisan jadi stiker_\n` +
    `╰${garis}╯\n\n` +
    `✦ *STIKER*\n` +
    `┃ *${p}s*  ›  foto / video\n` +
    `┃ *${p}sk*  ›  tulisan (${p}sk halo abang)\n\n` +
    `✦ *STIKER BERSUARA*\n` +
    `┃ *${p}sv*  ›  stiker asli + suara ✨\n` +
    `┃ *${p}svvn*  ›  stiker + VN (cadangan)\n` +
    `┃ *${p}svv*  ›  video kotak bersuara\n\n` +
    `✦ *LAINNYA*\n` +
    `┃ *${p}ping*  ›  cek bot online\n` +
    `┃ *${p}help*  ›  tampilkan menu ini\n\n` +
    `${garis}\n` +
    `💡 *Cara pakai*\n` +
    `› Kirim atau reply video + perintah\n` +
    `› Video maksimal ${config.maxInputSeconds} detik\n` +
    `› Reply sebuah teks + *${p}sk* juga bisa\n\n` +
    `_Alias: ${p}stiker ${p}stikerteks ${p}stikervoice ${p}stikervideo_\n`
  );
}

// ------------------------------------------------------------
// Handler command
// ------------------------------------------------------------

/**
 * Menangani command stiker. Ada 3 mode:
 *  - 'statis' : !stiker / !s    → stiker biasa (1 frame)
 *  - 'asli'   : !sv             → stiker bersuara ASLI WhatsApp (1 pesan)
 *  - 'suara'  : !svvn           → stiker animasi + audio VN (di-reply ke stikernya)
 *  - 'video'  : !svv            → video kotak 512x512 dengan suara langsung
 *
 * @param {object} sock - koneksi Baileys
 * @param {object} msg - pesan asli
 * @param {object} konten - isi pesan yang sudah dinormalisasi
 * @param {'statis'|'asli'|'suara'|'video'} mode - jenis hasil
 */
async function prosesStiker(sock, msg, konten, mode) {
  const jid = msg.key.remoteJid;
  const balas = (teks) => sock.sendMessage(jid, { text: teks }, { quoted: msg });
  const butuhVideo = mode !== 'statis';
  const contohCmd = { statis: 's', asli: 'sv', suara: 'svvn', video: 'svv' }[mode];

  // --- 1. Cari media ---
  const media = cariMedia(msg, konten);
  if (!media) {
    return balas(
      `❌ Kirim video dengan caption *${config.prefix}${contohCmd}* ` +
        `atau reply sebuah video dengan command tersebut.`
    );
  }

  // --- 2. Validasi awal (dari info WhatsApp, sebelum download) ---
  if (butuhVideo && media.tipe !== 'video') {
    return balas('❌ Mode bersuara hanya bisa dari *video*.');
  }
  if (media.tipe === 'video' && media.detik > config.maxInputSeconds) {
    return balas(
      `❌ Video terlalu panjang (${media.detik} detik).\n` +
        `Maksimal ${config.maxInputSeconds} detik. Silakan potong dulu videonya.`
    );
  }

  // --- 3. Antrean ---
  if (jumlahAntrean >= MAX_ANTREAN) {
    return balas('⏳ Bot sedang sibuk, antrean penuh. Coba lagi beberapa saat lagi.');
  }
  if (jumlahAntrean > 0) {
    await balas(`⏳ Masuk antrean (di depanmu ada ${jumlahAntrean} proses)...`);
  } else {
    await balas('⏳ Sedang diproses, tunggu sebentar...');
  }

  return jalankanDiAntrean(async () => {
    let fileInput = null;
    try {
      // --- 4. Download media jadi buffer lalu simpan sementara ---
      const buffer = await downloadMediaMessage(
        media.pesan,
        'buffer',
        {},
        { logger, reuploadRequest: sock.updateMediaMessage }
      );
      fileInput = await sticker.simpanBuffer(buffer, media.tipe === 'video' ? 'mp4' : 'jpg');

      // --- 5. Cek durasi sebenarnya dengan ffprobe (lebih akurat) ---
      if (media.tipe === 'video') {
        const durasi = await sticker.ambilDurasi(fileInput);
        if (durasi > config.maxInputSeconds + 0.5) {
          return await balas(
            `❌ Video terlalu panjang (${Math.round(durasi)} detik).\n` +
              `Maksimal ${config.maxInputSeconds} detik. Silakan potong dulu videonya.`
          );
        }
      }

      // --- 6a. Stiker biasa (statis) ---
      if (mode === 'statis') {
        const stiker = await sticker.buatStikerWebp(fileInput, false);
        return await sock.sendMessage(jid, { sticker: stiker }, { quoted: msg });
      }

      const punyaSuara = await sticker.adaAudio(fileInput);

      // --- 6b. Video kotak dengan suara langsung ---
      if (mode === 'video') {
        const video = await sticker.buatVideoBersuara(fileInput);
        await sock.sendMessage(
          jid,
          { video, mimetype: 'video/mp4', caption: punyaSuara ? '' : '🔇 Video ini tidak ada suara.' },
          { quoted: msg }
        );
        return;
      }

      // --- 6c. Stiker animasi (dipakai mode 'asli' dan 'suara') ---
      const stikerAnimasi = await sticker.buatStikerWebp(fileInput, true);

      // Cadangan: stiker + audio VN terpisah (di-reply ke stikernya)
      const kirimStikerPlusVN = async () => {
        const pesanStiker = await sock.sendMessage(jid, { sticker: stikerAnimasi }, { quoted: msg });
        if (!punyaSuara) {
          return balas('🔇 Video tidak ada suara, jadi hanya stiker animasi yang dikirim.');
        }
        const audio = await sticker.ambilAudioOpus(fileInput);
        await sock.sendMessage(
          jid,
          { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true },
          { quoted: pesanStiker || msg }
        );
      };

      // --- 6d. Mode VN: langsung kirim stiker + VN ---
      if (mode === 'suara') return await kirimStikerPlusVN();

      // --- 6e. Mode asli: STIKER BERSUARA asli WhatsApp (1 pesan) ---
      if (!punyaSuara) return await kirimStikerPlusVN(); // tidak ada suara -> stiker biasa + info

      try {
        const audio = await sticker.ambilAudioOpus(fileInput);
        const durasiVideo = await sticker.ambilDurasi(fileInput);
        const durasiAudio = Math.min(durasiVideo || config.maxStickerSeconds, config.maxStickerSeconds);
        await kirimStikerBersuara(sock, jid, stikerAnimasi, audio, durasiAudio, msg);
      } catch (err) {
        console.error('[ERROR] kirimStikerBersuara:', err);
        if (!config.fallbackKeVN) throw err;
        await kirimStikerPlusVN();
        await balas('ℹ️ Stiker bersuara asli gagal dikirim, jadi dikirim sebagai stiker + VN.');
      }
    } catch (err) {
      console.error('[ERROR] prosesStiker:', err);
      await balas(`❌ Gagal membuat stiker.\n\n*Penyebab:* ${err.message}`);
    } finally {
      // --- 7. Bersihkan file sementara ---
      await sticker.hapusFile(fileInput);
    }
  });
}

/**
 * Mengambil teks dari pesan yang di-reply (kalau ada).
 * @param {object} konten - isi pesan yang sudah dinormalisasi
 * @returns {string} teks pesan yang di-reply, atau string kosong
 */
function ambilTeksQuoted(konten) {
  const q = (konten.extendedTextMessage || konten.imageMessage || konten.videoMessage)?.contextInfo
    ?.quotedMessage;
  if (!q) return '';
  return q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || '';
}

/**
 * Menangani command !sk: membuat stiker dari teks.
 * Teks diambil dari isi command, atau dari pesan yang di-reply.
 *
 * @param {object} sock - koneksi Baileys
 * @param {object} msg - pesan asli
 * @param {object} konten - isi pesan yang sudah dinormalisasi
 * @param {string} isi - teks setelah command
 */
async function prosesStikerTeks(sock, msg, konten, isi) {
  const jid = msg.key.remoteJid;
  const balas = (teks) => sock.sendMessage(jid, { text: teks }, { quoted: msg });
  const batas = config.stikerTeks.maxKarakter;

  const teksStiker = (isi || ambilTeksQuoted(konten)).trim();
  if (!teksStiker) {
    return balas(
      `❌ Masukkan teksnya.\nContoh: *${config.prefix}sk halo abang*\n` +
        `Atau reply sebuah teks dengan *${config.prefix}sk*.`
    );
  }
  if (Array.from(teksStiker).length > batas) {
    return balas(`❌ Teks terlalu panjang. Maksimal ${batas} karakter.`);
  }
  if (jumlahAntrean >= MAX_ANTREAN) {
    return balas('⏳ Bot sedang sibuk, antrean penuh. Coba lagi beberapa saat lagi.');
  }

  return jalankanDiAntrean(async () => {
    try {
      const stiker = await sticker.buatStikerTeks(teksStiker);
      await sock.sendMessage(jid, { sticker: stiker }, { quoted: msg });
    } catch (err) {
      console.error('[ERROR] prosesStikerTeks:', err);
      await balas(`❌ Gagal membuat stiker teks.\n\n*Penyebab:* ${err.message}`);
    }
  });
}

/**
 * Memproses satu pesan masuk: log dulu ke terminal, baru baca command lalu jalankan.
 *
 * @param {object} sock - koneksi Baileys
 * @param {object} msg - pesan masuk
 */
async function tanganiPesan(sock, msg) {
  if (!msg.message) return;
  if (msg.key.remoteJid === 'status@broadcast') return;

  // Log SEMUA chat ke terminal (sebelum filter command)
  await logChat(sock, msg);

  const konten = normalizeMessageContent(msg.message);
  if (!konten) return;

  const teks = ambilTeks(konten).trim();
  if (!teks.startsWith(config.prefix)) return;

  // Pisahkan command dari argumen. Contoh: "!sv" => "sv"
  const command = teks.slice(config.prefix.length).trim().split(/\s+/)[0].toLowerCase();
  const jid = msg.key.remoteJid;

  switch (command) {
    case 'stiker':
    case 's':
      await prosesStiker(sock, msg, konten, 'statis');
      break;

    case 'stikervoice':
    case 'sv':
      await prosesStiker(sock, msg, konten, 'asli');
      break;

    case 'sk':
    case 'stikerteks':
      await prosesStikerTeks(
        sock,
        msg,
        konten,
        teks.slice(config.prefix.length).trim().slice(command.length)
      );
      break;

    case 'svvn':
      await prosesStiker(sock, msg, konten, 'suara');
      break;

    case 'stikervideo':
    case 'svv':
      await prosesStiker(sock, msg, konten, 'video');
      break;

    case 'help':
    case 'menu':
      await sock.sendMessage(jid, { text: teksHelp() }, { quoted: msg });
      break;

    case 'ping':
      await sock.sendMessage(jid, { text: '🏓 *Pong!* Bot online ✅' }, { quoted: msg });
      break;

    default:
      break; // command tidak dikenal, abaikan
  }
}

// ------------------------------------------------------------
// Koneksi bot
// ------------------------------------------------------------

/**
 * Membandingkan dua versi WhatsApp Web, mis. [2,3000,1035194821].
 * @returns {number} positif kalau a lebih baru dari b
 */
function bandingkanVersi(a, b) {
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  }
  return 0;
}

/**
 * Mengambil versi WhatsApp Web terbaru langsung dari web.whatsapp.com,
 * dibandingkan dengan versi bawaan Baileys, lalu dipakai yang lebih baru.
 * Versi yang kedaluwarsa adalah penyebab umum error 405.
 * @returns {Promise<number[]>} versi, mis. [2, 3000, 1044015310]
 */
async function ambilVersi() {
  let versiWeb = null;
  let versiBaileys = null;

  try {
    if (typeof fetchLatestWaWebVersion === 'function') {
      const r = await fetchLatestWaWebVersion();
      if (r?.version) versiWeb = r.version;
    }
  } catch {
    // diabaikan, pakai versi cadangan di bawah
  }
  try {
    versiBaileys = (await fetchLatestBaileysVersion()).version;
  } catch {
    // diabaikan
  }

  const pilihan = [versiWeb, versiBaileys].filter(Boolean);
  if (!pilihan.length) return undefined; // biarkan Baileys pakai versi bawaannya
  return pilihan.sort(bandingkanVersi).pop();
}

/**
 * Menjalankan bot: login, pasang event, dan auto reconnect.
 */
async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, config.sessionDir));
  const version = await ambilVersi();
  console.log(`ℹ️ Versi WhatsApp Web yang dipakai: ${version ? version.join('.') : 'bawaan Baileys'}`);

  const sock = makeWASocket({
    version,
    logger,
    auth: state,
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    syncFullHistory: false,
    markOnlineOnConnect: false,
  });

  // Simpan session setiap ada perubahan
  sock.ev.on('creds.update', saveCreds);

  // Login dengan Pairing Code (kalau diaktifkan & belum login)
  if (config.usePairingCode && !sock.authState.creds.registered && !sudahMintaPairing) {
    sudahMintaPairing = true;
    setTimeout(async () => {
      try {
        const kode = await sock.requestPairingCode(config.pairingNumber);
        console.log(`\n🔑 KODE PAIRING: ${kode}`);
        console.log('Buka WhatsApp > Perangkat tertaut > Tautkan dengan nomor telepon > masukkan kode.\n');
      } catch (err) {
        console.error('Gagal meminta pairing code:', err.message);
        sudahMintaPairing = false;
      }
    }, 3000);
  }

  // Status koneksi + auto reconnect
  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    // Tampilkan QR kalau mode QR
    if (qr && !config.usePairingCode) {
      console.log('📱 Scan QR berikut dengan WhatsApp:');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      gagal405 = 0;
      console.log(`✅ ${config.botName} terhubung dan siap dipakai!`);
    }

    if (connection === 'close') {
      const kode = lastDisconnect?.error?.output?.statusCode;

      // Kalau belum login, izinkan koneksi berikutnya meminta kode pairing lagi
      if (!sock.authState.creds.registered) sudahMintaPairing = false;

      const sambungUlang = (detik) => {
        if (sedangReconnect) return;
        sedangReconnect = true;
        setTimeout(() => {
          sedangReconnect = false;
          startBot();
        }, detik * 1000);
      };

      if (kode === DisconnectReason.loggedOut) {
        console.log('⚠️ Bot logout. Hapus isi folder "session" lalu jalankan ulang untuk login lagi.');
      } else if (kode === 405) {
        // 405 = server WhatsApp menolak versi klien. Mengulang terus tidak ada gunanya.
        gagal405++;
        if (gagal405 >= 3) {
          console.log(
            '\n❌ Error 405 berulang: server WhatsApp menolak koneksi dari versi Baileys ini.\n' +
              '   Coba urutan ini:\n' +
              '   1. npm install @whiskeysockets/baileys@latest\n' +
              '   2. Kalau belum pernah login: kosongkan folder "session" (sisakan .gitkeep)\n' +
              '   3. Jalankan ulang: node index.js\n' +
              '   Kalau masih 405 di versi terbaru, kemungkinan masalah ada di Baileys-nya;\n' +
              '   cek issue terbaru di github.com/WhiskeySockets/Baileys.\n'
          );
        } else {
          console.log(`🔄 Error 405 (percobaan ${gagal405}/3). Menyambung ulang dalam 5 detik...`);
          sambungUlang(5);
        }
      } else {
        console.log(`🔄 Koneksi terputus (kode ${kode}). Menyambung ulang dalam 3 detik...`);
        sambungUlang(3);
      }
    }
  });

  // Pesan masuk
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      // Tidak di-await supaya pesan lain (mis. !ping) tidak ikut menunggu proses FFmpeg
      tanganiPesan(sock, msg).catch((err) => console.error('[ERROR] tanganiPesan:', err));
    }
  });
}

// Jangan biarkan bot mati karena error tak terduga
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));

startBot();