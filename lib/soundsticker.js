// ============================================================
// lib/soundsticker.js
// Mengirim STIKER BERSUARA ASLI WhatsApp (1 pesan: stiker + audio).
//
// Baileys belum mengenal format ini, jadi kita "menambal" (patch)
// proses encode pesan di memori (TIDAK mengedit node_modules).
//
// Format di jaringan (hasil reverse engineering, bisa berubah
// kapan saja kalau WhatsApp update):
//   Message.field134 (audioStickerMessage)
//     └ field1 (Message)
//        └ field26 (stickerMessage)
//           ├ field24 = 0
//           ├ field25 = emoji
//           └ field26 = AudioMessage (audio Ogg/Opus yang diunggah)
// ============================================================

const {
  proto,
  prepareWAMessageMedia,
  generateWAMessageFromContent,
} = require('@whiskeysockets/baileys');

// Daftar stiker -> audio. Kunci: fileSha256 stiker (base64).
// Patch hanya aktif untuk stiker yang terdaftar di sini,
// jadi pesan lain tidak terpengaruh sama sekali.
const daftarAudio = new Map();

/**
 * Membuat angka varint protobuf.
 * @param {number} n - angka bulat >= 0
 * @returns {Buffer} byte varint
 */
function varint(n) {
  const out = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n >>>= 7;
  }
  out.push(n);
  return Buffer.from(out);
}

/**
 * Membuat field protobuf bertipe "length-delimited" (bytes/pesan/string).
 * @param {number} nomor - nomor field
 * @param {Buffer} isi - isi field
 * @returns {Buffer} byte field lengkap
 */
function fieldBytes(nomor, isi) {
  return Buffer.concat([varint(nomor * 8 + 2), varint(isi.length), isi]);
}

/**
 * Membuat field protobuf bertipe varint.
 * @param {number} nomor - nomor field
 * @param {number} nilai - nilai angka
 * @returns {Buffer} byte field lengkap
 */
function fieldVarint(nomor, nilai) {
  return Buffer.concat([varint(nomor * 8), varint(nilai)]);
}

/**
 * Memasang patch pada proto.Message.encode (sekali saja).
 * Kalau pesan berisi stiker yang terdaftar di daftarAudio, pesan
 * ditulis ulang ke format stiker bersuara (field 134).
 */
function pasangPatch() {
  if (proto.Message.__soundStickerPatch) return;

  const encodeAsli = proto.Message.encode;

  proto.Message.encode = function (m, w) {
    const sha = m && m.stickerMessage && m.stickerMessage.fileSha256;
    const audio = sha ? daftarAudio.get(Buffer.from(sha).toString('base64')) : null;

    // Bukan stiker bersuara -> pakai encode bawaan Baileys
    if (!audio) return encodeAsli.call(this, m, w);

    // 1. Encode stiker & audio jadi bytes
    const stikerBytes = Buffer.from(
      proto.Message.StickerMessage.encode(m.stickerMessage).finish()
    );
    const audioBytes = Buffer.from(proto.Message.AudioMessage.encode(audio).finish());

    // 2. Tambahkan field baru ke stiker: 24 = 0, 25 = emoji, 26 = audio
    const stikerLengkap = Buffer.concat([
      stikerBytes,
      fieldVarint(24, 0),
      fieldBytes(25, Buffer.from('🔊', 'utf-8')),
      fieldBytes(26, audioBytes),
    ]);

    // 3. Bungkus: Message{ stickerMessage } -> field 1 -> field 134
    const pesanDalam = fieldBytes(26, stikerLengkap); // Message { stickerMessage(26) }
    const pembungkus = fieldBytes(1, pesanDalam); // FutureProof { message(1) }

    // 4. Encode sisa pesan TANPA stiker, lalu tempel field 134
    const writer = encodeAsli.call(this, { ...m, stickerMessage: null }, w);
    writer.uint32(134 * 8 + 2).bytes(pembungkus);
    return writer;
  };

  proto.Message.__soundStickerPatch = true;
}

/**
 * Mengirim stiker bersuara asli dalam SATU pesan.
 *
 * @param {object} sock - koneksi Baileys
 * @param {string} jid - tujuan (nomor/grup)
 * @param {Buffer} stikerWebp - stiker .webp (sudah ada metadata)
 * @param {Buffer} audioOpus - audio Ogg/Opus
 * @param {number} detik - durasi audio (detik)
 * @param {object} [quoted] - pesan yang di-reply (opsional)
 */
async function kirimStikerBersuara(sock, jid, stikerWebp, audioOpus, detik, quoted) {
  pasangPatch();

  const opsiUpload = { upload: sock.waUploadToServer };

  // Upload stiker dan audio secara terpisah (dapat URL & kunci WhatsApp sungguhan)
  const stikerMedia = await prepareWAMessageMedia({ sticker: stikerWebp }, opsiUpload);
  const audioMedia = await prepareWAMessageMedia(
    {
      audio: audioOpus,
      // Mimetype HARUS persis begini, kalau tidak suara tidak diputar
      mimetype: 'audio/ogg; codecs=opus',
      ptt: false,
      seconds: Math.max(1, Math.ceil(detik)),
    },
    opsiUpload
  );

  const stikerMsg = stikerMedia.stickerMessage;
  const kunci = Buffer.from(stikerMsg.fileSha256).toString('base64');
  daftarAudio.set(kunci, audioMedia.audioMessage);

  try {
    const isi = generateWAMessageFromContent(
      jid,
      { stickerMessage: stikerMsg },
      { userJid: sock.user.id, quoted }
    );
    await sock.relayMessage(jid, isi.message, { messageId: isi.key.id });
  } finally {
    daftarAudio.delete(kunci); // bersihkan daftar
  }
}

module.exports = { kirimStikerBersuara };
