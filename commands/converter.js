const fs    = require("fs");
const sharp = require("sharp");
const { findMedia, downloadMedia, animatedWebpToMp4 } = require("../lib/mediaUtil");
const { useEnergy, addEnergy } = require("../lib/energy");
const { runFfmpeg, tmpFile, imageToSticker } = require("../lib/sticker");

const reply = (sock, jid, msg, text) => sock.sendMessage(jid, { text }, { quoted: msg });
const rm = (...files) => files.forEach(f => { try { fs.unlinkSync(f); } catch {} });

async function toMp3(buf, voiceNote) {
    const inp = tmpFile("bin"), out = tmpFile(voiceNote ? "ogg" : "mp3");
    try {
        fs.writeFileSync(inp, buf);
        await runFfmpeg([
            "-y", "-loglevel", "error", "-i", inp, "-vn",
            ...(voiceNote
                ? ["-c:a", "libopus", "-b:a", "48k", "-ar", "48000", "-ac", "1"]
                : ["-c:a", "libmp3lame", "-b:a", "128k"]),
            out
        ], 120000);
        return fs.readFileSync(out);
    } finally { rm(inp, out); }
}

async function burikImage(buf, width) {
    const meta = await sharp(buf).metadata();
    const w = Math.min(width, meta.width || width);
    const small = await sharp(buf).resize(w).png().toBuffer();
    return sharp(small)
        .resize(meta.width, meta.height, { kernel: "nearest" })
        .jpeg({ quality: 12 })
        .toBuffer();
}

async function burikVideo(buf, width) {
    const inp = tmpFile("mp4"), out = tmpFile("mp4");
    const w = Math.max(16, Math.round(width / 2) * 2);
    const factor = Math.max(2, Math.round(480 / w));
    try {
        fs.writeFileSync(inp, buf);
        await runFfmpeg([
            "-y", "-loglevel", "error", "-i", inp, "-t", "30",
            "-vf", `scale=${w}:-2:flags=bilinear,scale=iw*${factor}:ih*${factor}:flags=neighbor`,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "38", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "32k", "-movflags", "+faststart", out
        ], 180000);
        return fs.readFileSync(out);
    } finally { rm(inp, out); }
}

async function toVideo(ctx, cmd) {
    const { sock, jid, msg } = ctx;
    const media = findMedia(msg, ["sticker", "video"]);
    if (!media || (media.type === "sticker" && !media.content.isAnimated)) {
        return reply(sock, jid, msg, `❌ Reply stiker *animasi* atau video dengan *.${cmd}*`);
    }
    return ctx.run(10, async () => {
        const buf = await downloadMedia(media);
        const video = media.type === "video" ? buf : await animatedWebpToMp4(buf);
        await sock.sendMessage(jid, { video, mimetype: "video/mp4", gifPlayback: cmd === "togif" }, { quoted: msg });
    });
}

async function toImg(ctx) {
    const { sock, jid, msg } = ctx;
    const media = findMedia(msg, ["sticker"]);
    if (!media) return reply(sock, jid, msg, "❌ Reply stiker dengan *.toimg*");
    return ctx.run(4, async () => {
        const png = await sharp(await downloadMedia(media)).png().toBuffer();
        await sock.sendMessage(jid, { image: png }, { quoted: msg });
    });
}

async function toAudio(ctx, cmd) {
    const { sock, jid, msg } = ctx;
    const media = findMedia(msg, ["video", "audio"]);
    if (!media) return reply(sock, jid, msg, `❌ Reply video/audio dengan *.${cmd}*`);
    const vn = cmd === "tovn";
    return ctx.run(1, async () => {
        const audio = await toMp3(await downloadMedia(media), vn);
        await sock.sendMessage(jid, {
            audio,
            mimetype: vn ? "audio/ogg; codecs=opus" : "audio/mpeg",
            ...(vn ? { ptt: true } : {})
        }, { quoted: msg });
    });
}

async function burik(ctx, args) {
    const { sock, jid, msg } = ctx;
    const media = findMedia(msg, ["image", "sticker", "video"]);
    if (!media) return reply(sock, jid, msg, "❌ Reply atau kirim gambar, stiker, atau video dengan *.burik [lebar]*\nContoh: *.burik 30* (makin kecil makin burik)");
    if (media.type === "sticker" && media.content.isAnimated) {
        return reply(sock, jid, msg, "❌ Stiker animasi belum didukung. Ubah dulu ke video dengan *.tomp4*.");
    }
    const isVideo = media.type === "video";
    const width = Math.min(isVideo ? 240 : 480, Math.max(8, parseInt(args) || (isVideo ? 96 : 50)));
    return ctx.run(5, async () => {
        const buf = await downloadMedia(media);
        if (isVideo) {
            await sock.sendMessage(jid, { video: await burikVideo(buf, width), mimetype: "video/mp4" }, { quoted: msg });
        } else if (media.type === "sticker") {
            const png = await sharp(buf).png().toBuffer();
            const webp = await imageToSticker(await burikImage(png, width), {
                packname: process.env.STICKER_PACK || "My sticker",
                author: "Ⓒ" + (msg.pushName || "User")
            });
            await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
        } else {
            await sock.sendMessage(jid, { image: await burikImage(buf, width) }, { quoted: msg });
        }
    });
}

async function handle(sock, msg, jid, user, text) {
    const m = /^\.(togif|tovideo|tomp4|toimg|burik|burikkan|tomp3|tovn)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;
    const cmd  = m[1].toLowerCase();
    const args = (m[2] || "").trim();

    const run = async (cost, fn) => {
        if (!useEnergy(user, cost)) return reply(sock, jid, msg, `❌ Energi kamu kurang (butuh ${cost}). Cek dengan .energi`);
        try {
            await fn();
        } catch (e) {
            console.log(`CONVERTER ERROR [${cmd}]:`, e.message);
            addEnergy(user, cost);
            await reply(sock, jid, msg, `❌ Gagal: ${e.message}\n_Energi dikembalikan._`);
        }
    };
    const ctx = { sock, jid, msg, user, run };

    if (["togif", "tovideo", "tomp4"].includes(cmd)) await toVideo(ctx, cmd);
    else if (cmd === "toimg") await toImg(ctx);
    else if (cmd === "tomp3" || cmd === "tovn") await toAudio(ctx, cmd);
    else await burik(ctx, args);
    return true;
}

module.exports = {
    handle,
    toMp3,
    menu: {
        title: "🔄 *CONVERTER*", order: 35,
        items: [".togif (reply stiker animasi/video)", ".tomp4 / .tovideo (reply stiker animasi)", ".toimg (reply stiker)", ".tomp3 (reply video/audio)", ".tovn (reply video/audio → VN)", ".burik [lebar] (reply gambar/stiker/video)"]
    }
};
