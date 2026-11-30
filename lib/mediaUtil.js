const fs = require("fs");
const sharp = require("sharp");
const { downloadContentFromMessage } = require("../lib/baileys");
const { runFfmpeg, tmpFile } = require("./sticker");

const KEY = {
    image: "imageMessage",
    video: "videoMessage",
    sticker: "stickerMessage",
    audio: "audioMessage",
    document: "documentMessage"
};

function unwrap(m) {
    let x = m || {};
    for (let i = 0; i < 4; i++) {
        const n = x.viewOnceMessage?.message || x.viewOnceMessageV2?.message ||
                  x.viewOnceMessageV2Extension?.message || x.ephemeralMessage?.message ||
                  x.documentWithCaptionMessage?.message;
        if (!n) break;
        x = n;
    }
    return x;
}

const canDownload = c => Boolean(c?.mediaKey?.length && (c.directPath || c.url));

function quotedOf(msg) {
    const m = unwrap(msg.message);
    const ctx = Object.values(m).find(v => v && typeof v === "object" && v.contextInfo)?.contextInfo;
    return ctx?.quotedMessage ? unwrap(ctx.quotedMessage) : null;
}

function findMedia(msg, types) {
    const sources = [unwrap(msg.message), quotedOf(msg)].filter(Boolean);
    for (const src of sources) {
        for (const type of types) {
            const content = src[KEY[type]];
            if (canDownload(content)) return { type, content };
        }
    }
    return null;
}

async function downloadMedia({ type, content }) {
    const chunks = [];
    for await (const c of await downloadContentFromMessage(content, type)) chunks.push(c);
    const buf = Buffer.concat(chunks);
    if (!buf.length) throw new Error("Media kosong / gagal diunduh");
    return buf;
}

async function animatedWebpToMp4(webp) {
    const gif = await sharp(webp, { animated: true }).gif().toBuffer();
    const inp = tmpFile("gif"), out = tmpFile("mp4");
    try {
        fs.writeFileSync(inp, gif);
        await runFfmpeg([
            "-y", "-loglevel", "error", "-i", inp,
            "-movflags", "+faststart", "-pix_fmt", "yuv420p",
            "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-c:v", "libx264", "-preset", "veryfast", out
        ]);
        return fs.readFileSync(out);
    } finally {
        for (const f of [inp, out]) { try { fs.unlinkSync(f); } catch {} }
    }
}

module.exports = { findMedia, downloadMedia, canDownload, unwrap, animatedWebpToMp4 };
