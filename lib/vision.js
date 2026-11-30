/*
 * lib/vision.js — ambil foto / stiker dari pesan WhatsApp menjadi inlineData untuk Gemini.
 */

const sharp = require("sharp");
const { downloadContentFromMessage } = require("./baileys");
const { getQuoted } = require("./utils");

const MAX_SIDE = 1280;
const MAX_BYTES = 4 * 1024 * 1024;

function usable(c) {
    return Boolean(c && (c.mediaKey || c.directPath || c.url));
}

function pickMedia(msg) {
    const own = (msg && msg.message) || {};
    const quoted = getQuoted(msg) || {};
    const list = [
        [own.imageMessage, "image"],
        [own.stickerMessage, "sticker"],
        [quoted.imageMessage, "image"],
        [quoted.stickerMessage, "sticker"]
    ];
    return list.find(([c]) => usable(c)) || null;
}

function hasMedia(msg) {
    return Boolean(pickMedia(msg));
}

async function download(content, kind) {
    const stream = await downloadContentFromMessage(content, kind === "sticker" ? "sticker" : "image");
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    const buf = Buffer.concat(chunks);
    if (!buf.length) throw new Error("gagal mengunduh media");
    return buf;
}

async function inlineData(content, kind) {
    const raw = await download(content, kind);

    let buf, mime;
    if (kind === "sticker") {
        // stiker webp (termasuk animasi) -> png frame pertama
        buf = await sharp(raw, { animated: false }).png().toBuffer();
        mime = "image/png";
    } else {
        const meta = await sharp(raw).metadata().catch(() => ({}));
        const big = (meta.width || 0) > MAX_SIDE || (meta.height || 0) > MAX_SIDE;
        buf = await sharp(raw).rotate()
            .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: big ? 78 : 88 })
            .toBuffer();
        mime = "image/jpeg";
    }

    if (buf.length > MAX_BYTES) throw new Error("gambar terlalu besar");
    return { inlineData: { mimeType: mime, data: buf.toString("base64") } };
}

/* return array inlineData (maks 2 media: milik pesan + kutipan) */
async function mediaToParts(msg) {
    const own = (msg && msg.message) || {};
    const quoted = getQuoted(msg) || {};
    const list = [
        [own.imageMessage, "image"],
        [own.stickerMessage, "sticker"],
        [quoted.imageMessage, "image"],
        [quoted.stickerMessage, "sticker"]
    ].filter(([c]) => usable(c));

    const parts = [];
    for (const [content, kind] of list.slice(0, 2)) {
        try {
            parts.push(await inlineData(content, kind));
        } catch (e) {
            console.log("[VISION] gagal proses media:", e.message);
        }
    }
    return parts;
}

module.exports = { pickMedia, hasMedia, mediaToParts };
