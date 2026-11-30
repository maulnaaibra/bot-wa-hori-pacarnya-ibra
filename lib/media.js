/*
 * lib/media.js — ambil media mentah (Buffer) dari pesan WhatsApp.
 * Dipakai untuk tool edit foto (butuh bytes asli, bukan inlineData base64).
 */

const { downloadContentFromMessage, downloadMediaMessage } = require("./baileys");
const { getQuoted } = require("./utils");

function usable(c) {
    return Boolean(c && (c.mediaKey || c.directPath || c.url));
}

/* cari gambar/stiker di pesan sendiri atau yang di-reply */
function pick(msg) {
    const own = (msg && msg.message) || {};
    const q = getQuoted(msg) || {};
    const list = [
        [own.imageMessage, "image"],
        [own.stickerMessage, "sticker"],
        [q.imageMessage, "image"],
        [q.stickerMessage, "sticker"],
        [own.audioMessage, "audio"],
        [q.audioMessage, "audio"],
        [own.documentMessage, "document"],
        [q.documentMessage, "document"]
    ];
    return list.find(([c]) => usable(c)) || null;
}

async function rawBuffer(msg, sock) {
    // 1. cara utama: downloadMediaMessage (bisa minta upload ulang ke pengirim)
    if (typeof downloadMediaMessage === "function") {
        try {
            const opts = sock ? { reuploadRequest: sock } : {};
            const buf = await downloadMediaMessage(msg, "buffer", opts);
            if (buf && buf.length) return buf;
        } catch (e) {
            console.log("[MEDIA] downloadMediaMessage gagal:", e.message);
        }
    }

    // 2. cadangan: cara lama (butuh mediaKey di content)
    const found = pick(msg);
    if (!found) return null;
    const [content, kind] = found;
    try {
        const tipe = kind === "sticker" ? "sticker" : kind === "audio" ? "audio" : kind === "document" ? "document" : "image";
        const stream = await downloadContentFromMessage(content, tipe);
        const chunks = [];
        for await (const c of stream) chunks.push(c);
        const buf = Buffer.concat(chunks);
        return buf.length ? buf : null;
    } catch (e) {
        console.log("[MEDIA] gagal unduh:", e.message);
        return null;
    }
}

module.exports = { rawBuffer, pick };
