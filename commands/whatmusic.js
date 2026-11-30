const { findMedia, downloadMedia } = require("../lib/mediaUtil");
const { useEnergy, addEnergy } = require("../lib/energy");
const { musixSearch } = require("../lib/musixsearch");
const { toMp3 } = require("./converter");

const COST = 10;
const reply = (sock, jid, msg, text) => sock.sendMessage(jid, { text }, { quoted: msg });

// Cek isi file, bukan mimetype: WhatsApp melaporkan mimetype dari nama file, padahal
// file ".mp3" bisa saja kontainer MP4/AAC (mis. hasil unduhan YouTube).
// MP3 asli diawali tag "ID3" atau frame sync 0xFFEx; selain itu dikonversi dulu.
const isRealMp3 = b => b.length > 3 &&
    ((b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0));

async function handle(sock, msg, jid, user, text) {
    const m = /^\.(whatmusic|musixsearch|searchmusic|searchsong|musicrecognition)\b/i.exec(text.trim());
    if (!m) return false;

    const media = findMedia(msg, ["audio", "video"]);
    if (!media) {
        await reply(sock, jid, msg, "❌ Reply audio/VN/video dengan *.whatmusic*\nAtau kirim audionya dengan caption *.whatmusic*");
        return true;
    }
    if (!useEnergy(user, COST)) {
        await reply(sock, jid, msg, `❌ Energi kamu kurang (butuh ${COST}). Cek dengan .energi`);
        return true;
    }

    try {
        await reply(sock, jid, msg, "🎧 Bentar, tak dengerin dulu...");
        let buf = await downloadMedia(media);
        let mime = media.content.mimetype;
        if (!isRealMp3(buf)) {
            buf = await toMp3(buf, false);
            mime = "audio/mpeg";
        }
        const result = await musixSearch(buf, mime);
        if (!result) {
            addEnergy(user, COST);
            await reply(sock, jid, msg, "❌ Lagunya nggak ketemu. Coba audio yang lebih jelas dan minim noise.\n_Energi dikembalikan._");
        } else {
            await reply(sock, jid, msg, result);
        }
    } catch (e) {
        console.log("WHATMUSIC ERROR:", e.message);
        addEnergy(user, COST);
        await reply(sock, jid, msg, `❌ Gagal: ${e.message}\n_Energi dikembalikan._`);
    }
    return true;
}

module.exports = {
    handle,
    menu: {
        title: "🎶 *MUSIC RECOGNITION*", order: 36,
        items: [".whatmusic (reply audio/VN/video)"]
    }
};
