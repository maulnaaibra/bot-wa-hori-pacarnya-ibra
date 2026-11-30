const fs   = require("fs");
const path = require("path");
const os   = require("os");
try { require("dns").setDefaultResultOrder("ipv4first"); } catch {}
const sharp = require("sharp");
const { downloadContentFromMessage } = require("../lib/baileys");
const { getQuoted } = require("../lib/utils");
const { imageToSticker, videoToSticker, runFfmpeg, tmpFile } = require("../lib/sticker");
const ytdlp = require("../lib/ytdlp");

const XTERM_URL = (process.env.XTERM_URL || process.env.TERMAI_URL || "").trim().replace(/\/$/, "");
const XTERM_KEY = (process.env.XTERM_KEY || process.env.TERMAI_KEY || "").trim();

function xtermReady() {
    return XTERM_URL && XTERM_KEY;
}

async function ytSearch(query) {
    const url = `${XTERM_URL}/api/search/youtube?query=${encodeURIComponent(query)}&key=${XTERM_KEY}`;
    const res  = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const json = await res.json();
    if (!json?.data?.items?.length) throw new Error("Hasil pencarian tidak ditemukan");
    return json.data.items[0];
}

async function ytDownload(videoId, type = "mp3") {
    const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const url   = `${XTERM_URL}/api/downloader/youtube?key=${XTERM_KEY}&url=${encodeURIComponent(ytUrl)}&type=${type}`;
    console.log("[PLAY] Download URL:", url);
    const res   = await fetch(url, { signal: AbortSignal.timeout(30000) });
    const raw   = await res.text();
    console.log("[PLAY] Raw response:", raw.slice(0, 500));
    const json  = JSON.parse(raw);

    const data  = json?.data || json?.result || json;
    const dlink = data?.dlink || data?.download || data?.url || data?.link;
    if (!dlink) throw new Error("Link download tidak tersedia");
    return { ...data, dlink };
}

async function getBuffer(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`Gagal download buffer: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

async function ytOembedTitle(ytUrl) {
    try {
        const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(ytUrl)}&format=json`, {
            signal: AbortSignal.timeout(10000)
        });
        if (!res.ok) return null;
        const j = await res.json();
        return j?.title || null;
    } catch {
        return null;
    }
}

async function sendAudioBuffer(sock, jid, msg, buffer, outExt, mimetype, title, isVoiceNote) {
    if (isVoiceNote) {
        try {
            const inF = tmpFile(outExt), outF = tmpFile("ogg");
            fs.writeFileSync(inF, buffer);
            await runFfmpeg(["-y", "-loglevel", "error", "-i", inF, "-c:a", "libopus", "-b:a", "64k", "-vbr", "on", outF], 120000);
            buffer = fs.readFileSync(outF);
            try { fs.unlinkSync(inF); } catch {}
            try { fs.unlinkSync(outF); } catch {}
            mimetype = "audio/ogg; codecs=opus";
            outExt = "ogg";
        } catch (e) { console.log("[PLAY] konversi ogg gagal, kirim audio asli:", e.message); }
    }

    await sock.sendMessage(jid, {
        audio: buffer,
        mimetype,
        fileName: `${(title || "audio").replace(/[<>:"/\\|?*]/g, "").slice(0, 70)}.${outExt}`,
        ...(isVoiceNote ? { ptt: true } : {}),
    }, { quoted: msg });
}

async function playViaTermai(sock, jid, msg, query, isVoiceNote) {
    if (!xtermReady()) {
        return sock.sendMessage(jid, { text: "❌ Gagal: YouTube memblokir IP server & cadangan gagal." }, { quoted: msg });
    }
    await sock.sendMessage(jid, { text: "🔍 Searching (cadangan)..." }, { quoted: msg });
    let item;
    try { item = await ytSearch(query); }
    catch (e) { return sock.sendMessage(jid, { text: `❌ ${e.message}` }, { quoted: msg }); }

    await sock.sendMessage(jid, { text: `🎵 Ditemukan: *${item.title}*\n⏳ Downloading...` }, { quoted: msg });
    let dlData;
    try { dlData = await ytDownload(item.id, "mp3"); }
    catch (e) { return sock.sendMessage(jid, { text: `❌ Gagal download: ${e.message}` }, { quoted: msg }); }

    await sock.sendMessage(jid, { text: "📤 Sending..." }, { quoted: msg });
    try {
        const buffer = await getBuffer(dlData.dlink);
        if (buffer.length < 1000) throw new Error("File audio tidak valid (ukuran terlalu kecil)");
        await sock.sendMessage(jid, {
            audio: buffer,
            mimetype: isVoiceNote ? "audio/ogg; codecs=opus" : "audio/mpeg",
            fileName: `${(item.title || "audio").replace(/[<>:"/\\|?*]/g, "").slice(0, 70)}.${isVoiceNote ? "ogg" : "mp3"}`,
            ...(isVoiceNote ? { ptt: true } : {}),
        }, { quoted: msg });
    } catch (e) {
        console.error("[PLAY] Send error:", e.message);
        await sock.sendMessage(jid, { text: `❌ Gagal mengirim audio.\n\n_Error: ${e.message}_` }, { quoted: msg });
    }
}

async function play(sock, jid, msg, query, isVoiceNote = false) {
    if (!query) {
        return sock.sendMessage(jid, {
            text: "❌ Masukkan judul atau link YouTube.\n\nContoh:\n.play Judul Lagu\n.play https://youtu.be/..."
        }, { quoted: msg });
    }

    await sock.sendMessage(jid, { text: "🔍 Searching..." }, { quoted: msg });

    // 1) coba yt-dlp YouTube
    try {
        const item = await ytdlp.getInfo(query);
        await sock.sendMessage(jid, { text: `🎵 Ditemukan: *${item.title}*\n⏳ Downloading (yt-dlp)...` }, { quoted: msg });
        const res = await ytdlp.downloadAudio(item.url);
        const buffer = ytdlp.readAndClean(res);
        if (!buffer || buffer.length < 1000) throw new Error("File audio tidak valid");
        await sendAudioBuffer(sock, jid, msg, buffer, res.ext || "m4a", ytdlp.mimeFor(res.ext, "audio"), item.title, isVoiceNote);
        return;
    } catch (e) {
        console.log("[PLAY] yt-dlp YouTube gagal:", e.message, "-> coba SoundCloud");
    }

    // 2) cadangan SoundCloud via yt-dlp (tidak diblokir IP server & tidak butuh cookies)
    try {
        let searchTitle = query;
        if (/^https?:\/\//i.test(query)) {
            searchTitle = (await ytOembedTitle(query)) || "";
            if (!searchTitle) throw new Error("Judul dari link YouTube tidak terbaca");
        }
        await sock.sendMessage(jid, { text: `🎵 Mencari di SoundCloud: *${searchTitle}*...` }, { quoted: msg });
        const res = await ytdlp.downloadAudio(`scsearch1:${searchTitle}`);
        const buffer = ytdlp.readAndClean(res);
        if (!buffer || buffer.length < 1000) throw new Error("File audio tidak valid");
        await sendAudioBuffer(sock, jid, msg, buffer, res.ext || "mp3", ytdlp.mimeFor(res.ext, "audio"), searchTitle, isVoiceNote);
        return;
    } catch (e) {
        console.log("[PLAY] SoundCloud gagal:", e.message, "-> fallback termai");
    }

    // 3) fallback terakhir: API termai (kalau diisi di .env)
    await playViaTermai(sock, jid, msg, query, isVoiceNote);
}

const STICKER_USAGE = "❌ Kirim gambar/video dengan caption *.s*, atau reply gambar/video dengan *.s*.";
const MAX_STICKER_VIDEO_SEC = 30;

function canDownload(c) {
    return Boolean(c?.mediaKey?.length && (c.directPath || c.url));
}

async function sticker(sock, jid, msg) {
    try {
        const own    = msg.message || {};
        const quoted = getQuoted(msg) || {};

        const found = [
            [own.imageMessage,    "image"],
            [own.videoMessage,    "video"],
            [quoted.imageMessage, "image"],
            [quoted.videoMessage, "video"]
        ].find(([c]) => canDownload(c));

        if (!found) {
            return sock.sendMessage(jid, { text: STICKER_USAGE }, { quoted: msg });
        }

        const [content, type] = found;
        if (type === "video" && (content.seconds || 0) > MAX_STICKER_VIDEO_SEC) {
            return sock.sendMessage(jid, {
                text: `❌ Video terlalu panjang (maks ${MAX_STICKER_VIDEO_SEC} detik).`
            }, { quoted: msg });
        }

        await sock.sendPresenceUpdate("composing", jid);

        const stream = await downloadContentFromMessage(content, type);
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const media = Buffer.concat(chunks);

        const meta = {
            packname: process.env.STICKER_PACK || "My sticker",
            author: "Ⓒ" + (msg.pushName || "User")
        };
        const webp = type === "video"
            ? await videoToSticker(media, meta, content.gifPlayback ? "gif" : "mp4")
            : await imageToSticker(media, meta);

        await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
    } catch (e) {
        console.log("STICKER ERROR:", e.message);
        await sock.sendMessage(jid, { text: "❌ Gagal membuat stiker." }, { quoted: msg });
    }
}

async function meme(sock, jid, msg) {
    try {
        const res  = await fetch("https://meme-api.com/gimme/wholesomememes", { signal: AbortSignal.timeout(10000) });
        const json = await res.json();
        if (!json.url) throw new Error("Tidak ada meme");
        await sock.sendMessage(jid, {
            image: { url: json.url },
            caption: `😂 ${json.title || "Meme"}`
        }, { quoted: msg });
    } catch {
        await sock.sendMessage(jid, { text: "❌ Gagal mengambil meme." }, { quoted: msg });
    }
}

async function handle(sock, msg, jid, user, text) {
    const lower = text.toLowerCase();

    if (lower === ".stiker" || lower === ".sticker" || lower === ".s") {
        await sticker(sock, jid, msg);
        return true;
    }

    if (lower === ".meme") {
        await meme(sock, jid, msg);
        return true;
    }

    if (lower === ".play" || lower.startsWith(".play ")) {
        const query = text.replace(/^\.play\s*/i, "").trim();
        await play(sock, jid, msg, query, false);
        return true;
    }

    if (lower === ".playvn" || lower.startsWith(".playvn ")) {
        const query = text.replace(/^\.playvn\s*/i, "").trim();
        await play(sock, jid, msg, query, true);
        return true;
    }

    return false;
}

module.exports = {
    handle,
    menu: { title: "🎵 *MEDIA*", order: 20, items: [".play <judul/link>", ".playvn <judul/link>", ".stiker", ".meme"] }
};
