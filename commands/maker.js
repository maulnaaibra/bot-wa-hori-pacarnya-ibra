const sharp = require("sharp");
const { downloadContentFromMessage } = require("../lib/baileys");
const { getQuoted } = require("../lib/utils");
const { useEnergy, addEnergy, energyText } = require("../lib/energy");
const { imageToSticker, videoToSticker, addExif, buildExif } = require("../lib/sticker");
const { findMedia, downloadMedia } = require("../lib/mediaUtil");
const baileysLib = require("../lib/baileys");
const SS = require("../lib/soundSticker");

const BRAT_URL = "https://brat.termai.cc";

const COST = { smeme: 7, brat: 5, brathd: 5, bratvid: 20, meledak: 5, swm: 15, saudio: 15 };

const USAGE = {
    smeme:   "📌 *.smeme teks atas|teks bawah*\nKirim gambar/stiker dengan caption itu, atau reply gambar/stiker.\nContoh: .smeme halo|apa kabar\n(satu teks saja = teks bawah)",
    brat:    "📌 *.brat teks*\nContoh: .brat halo semua\nEmoji: .brat halo --emoji=whatsapp (default: ios)",
    brathd:  "📌 *.brathd teks*\nContoh: .brathd halo semua --emoji=whatsapp",
    bratvid: "📌 *.bratvid teks*\nContoh: .bratvid halo aku bot --emoji=whatsapp",
    meledak: "💥 *Cara Penggunaan:*\nKirim atau reply gambar/stiker dengan *.meledak*",
    swm:     "📌 *.swm teks*\nKirim atau reply gambar/video/stiker dengan teks watermark.\nContoh: .swm Punya Budi\n(video maksimal 10 detik)",
    saudio:  "🔊 *.saudio*\nReply atau kirim video (yang ada suaranya) dengan caption *.saudio* untuk dijadikan stiker bersuara.\n(video maksimal 10 detik)"
};

function bratToken(ts = Date.now()) {
    const b64 = s => Buffer.from(s).toString("base64");
    const codes = s => [...s].map(c => c.charCodeAt(0)).join(" ");
    return Buffer.from(b64(codes(b64(String(ts))))).toString("utf16le");
}

async function fetchBuffer(url, timeout) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    const type = res.headers.get("content-type") || "";
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error("Respons kosong");
    return { buf, type };
}

function canDownload(c) {
    return Boolean(c?.mediaKey?.length && (c.directPath || c.url));
}

async function download(content, type) {
    const stream = await downloadContentFromMessage(content, type);
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
}

async function getImageOrSticker(msg) {
    const own = msg.message || {};
    const q = getQuoted(msg) || {};
    const found = [
        [own.imageMessage, "image"],
        [q.imageMessage, "image"],
        [q.stickerMessage, "sticker"]
    ].find(([c]) => canDownload(c));
    if (!found) return null;
    return download(found[0], found[1]);
}

function memeText(t) {
    const s = String(t || "").trim();
    if (!s) return "_";
    return s
        .replace(/_/g, "__")
        .replace(/-/g, "--")
        .replace(/ /g, "_")
        .replace(/\?/g, "~q")
        .replace(/&/g, "~a")
        .replace(/%/g, "~p")
        .replace(/#/g, "~h")
        .replace(/\//g, "~s")
        .replace(/\\/g, "~b")
        .replace(/</g, "~l")
        .replace(/>/g, "~g")
        .replace(/"/g, "''")
        .replace(/\n/g, "~n")
        .split(/(~[a-z]|_+|-+|'')/)   
        .map((part, i) => (i % 2 ? part : encodeURIComponent(part)))
        .join("");
}

async function uploadImage(buf) {
    const errors = [];

    try { 
        const form = new FormData();
        form.append("reqtype", "fileupload");
        form.append("fileToUpload", new Blob([buf], { type: "image/jpeg" }), "image.jpg");
        const r = await fetch("https://catbox.moe/user/api.php", { method: "POST", body: form, signal: AbortSignal.timeout(30000) });
        const t = (await r.text()).trim();
        if (r.ok && /^https?:\/\//.test(t)) return t;
        errors.push("catbox: " + t.slice(0, 80));
    } catch (e) { errors.push("catbox: " + e.message); }

    try { 
        const form = new FormData();
        form.append("files[]", new Blob([buf], { type: "image/jpeg" }), "image.jpg");
        const r = await fetch("https://uguu.se/upload", { method: "POST", body: form, signal: AbortSignal.timeout(30000) });
        const j = await r.json();
        const url = j?.files?.[0]?.url;
        if (url) return url;
        errors.push("uguu: respons tanpa url");
    } catch (e) { errors.push("uguu: " + e.message); }

    throw new Error("Gagal mengunggah gambar (" + errors.join("; ") + ")");
}

function parseBratArgs(args) {
    const text  = args.split("--")[0].trim();
    const emoji = (args.split("--emoji=")[1]?.split("--")[0] || "ios").trim().toLowerCase();
    return { text, emoji: /^[a-z0-9_-]{1,20}$/.test(emoji) ? emoji : "ios" };
}

async function smeme(ctx, args) {
    const [a, b] = args.split("|");
    const hasTwo = b !== undefined;
    const top    = hasTwo ? a : "";
    const bottom = hasTwo ? b : a;
    if (!String(bottom || "").trim() && !String(top || "").trim()) return { usage: true };

    const raw = await getImageOrSticker(ctx.msg);
    if (!raw) return { usage: true, extra: "❌ Kirim atau reply gambar/stiker dulu." };

    const jpg = await sharp(raw).rotate().flatten({ background: "#ffffff" })
        .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 85 }).toBuffer();
    const bg = await uploadImage(jpg);

    const url = `https://api.memegen.link/images/custom/${memeText(top)}/${memeText(bottom)}.png?background=${encodeURIComponent(bg)}`;
    const { buf } = await fetchBuffer(url, 30000);
    return { sticker: await imageToSticker(buf, { packname: "My sticker", author: "Ⓒ" + ctx.name }) };
}

const SWM_MAX_SECONDS = 10;

async function swm(ctx, args) {
    const packname = args.trim();
    const media = findMedia(ctx.msg, ["image", "video", "sticker"]);
    if (!media) return { usage: true, extra: "❌ Gambar/video/stiker tidak ditemukan." };
    if (media.type === "video" && (media.content.seconds || 0) > SWM_MAX_SECONDS) {
        return { usage: true, extra: `❌ Durasi video maksimal ${SWM_MAX_SECONDS} detik.` };
    }

    const meta = { packname, author: "Ⓒ" + ctx.name };
    const buf = await downloadMedia(media);
    if (media.type === "sticker") {
        return { sticker: addExif(buf, buildExif(meta)) };
    }
    if (media.type === "video") {
        return { sticker: await videoToSticker(buf, meta, "mp4") };
    }
    return { sticker: await imageToSticker(buf, meta) };
}

const MELEDAK_BG = "https://raw.githubusercontent.com/himanackerman/Image/refs/heads/main/anu/10a1fe0d21270e01da6efa113c26203b.jpg";
let meledakBgCache = null;

async function removeBgNet(buffer) {
    const form = new FormData();
    form.append("image", new Blob([buffer], { type: "image/png" }), "image.png");
    form.append("format", "png");
    form.append("model", "v1");
    const res = await fetch("https://api2.pixelcut.app/image/matte/v1", {
        method: "POST",
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "x-client-version": "web:pixa.com:4a5b0af2" },
        body: form,
        signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

function meledakLayout(w, h, W, H) {
    let scale = h > w ? H / h : (W * 0.75) / w;
    let fw = w * scale, fh = h * scale;
    if (fw > W * 0.85) { scale = (W * 0.85) / w; fw = w * scale; fh = h * scale; }
    if (fh > H) { scale = H / h; fw = w * scale; fh = h * scale; }
    const width = Math.max(1, Math.round(fw)), height = Math.max(1, Math.round(fh));
    return { width, height, left: Math.max(0, W - width), top: Math.max(0, H - height) };
}

async function meledak(ctx) {
    const raw = await getImageOrSticker(ctx.msg);
    if (!raw) return { usage: true };
    ctx.sock.sendMessage(ctx.jid, { react: { text: "🕒", key: ctx.msg.key } }).catch(() => {});

    let fg;
    try { fg = await removeBgNet(raw); }
    catch (e) { console.log("MAKER MELEDAK: hapus latar gagal, pakai gambar asli:", e.message); fg = raw; }

    if (!meledakBgCache) {
        try { meledakBgCache = (await fetchBuffer(MELEDAK_BG, 30000)).buf; }
        catch { throw new Error("Gagal memuat background."); }
    }
    const bg = meledakBgCache;

    const { width: W, height: H } = await sharp(bg).metadata();
    const fgPng = await sharp(fg).rotate().png().toBuffer();
    const fm = await sharp(fgPng).metadata();
    const lay = meledakLayout(fm.width, fm.height, W, H);
    const resized = await sharp(fgPng).resize(lay.width, lay.height).png().toBuffer();
    const image = await sharp(bg).composite([{ input: resized, left: lay.left, top: lay.top }]).png().toBuffer();
    return { image };
}

const BRAT_HEDGE_MS    = parseInt(process.env.BRAT_HEDGE_MS)    || 5000;
const BRATVID_HEDGE_MS = parseInt(process.env.BRATVID_HEDGE_MS) || 12000;
const { nexaUrl } = require("../lib/ytplay");

function sniff(buf) {
    if (buf.length < 12) return "unknown";
    if (buf[0] === 0x89 && buf.toString("latin1", 1, 4) === "PNG") return "png";
    if (buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
    if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
    if (buf.toString("latin1", 0, 3) === "GIF") return "gif";
    if (buf.toString("latin1", 4, 8) === "ftyp") return "mp4";
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "webm";
    return "unknown";
}

function findUrl(obj, depth = 0) {
    if (depth > 4 || obj == null) return null;
    if (typeof obj === "string") return /^https?:\/\//i.test(obj) ? obj : null;
    if (typeof obj !== "object") return null;
    for (const k of ["url", "result", "data", "image", "video", "link", "download"]) {
        const f = findUrl(obj[k], depth + 1);
        if (f) return f;
    }
    for (const v of Object.values(obj)) {
        const f = findUrl(v, depth + 1);
        if (f) return f;
    }
    return null;
}

async function fetchNexa(endpoint, text, timeout) {
    const url = `${nexaUrl()}/api/canvas/${endpoint}?text=${encodeURIComponent(text)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get("content-type") || "";
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error("Respons kosong");
    if (sniff(buf) !== "unknown") return { buf, type };

    let json;
    try { json = JSON.parse(buf.toString("utf8")); } catch { throw new Error("Respons bukan gambar/video/JSON"); }
    if (json?.status === false) throw new Error(json.message || json.msg || json.error || "API gagal");
    const link = findUrl(json);
    if (!link) throw new Error(json?.message || json?.msg || "URL hasil tidak ditemukan");
    return fetchBuffer(link, timeout);
}

function withFallback(label, primary, fallback, hedgeMs) {
    return new Promise((resolve, reject) => {
        let e1, e2, started = false, settled = false, timer;
        const win = v => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
        const lose = () => {
            if (!settled && e1 && e2) { settled = true; reject(new Error(`Termai: ${e1.message} | NexaDev: ${e2.message}`)); }
        };
        const startFallback = reason => {
            if (started) return;
            started = true;
            console.log(`MAKER ${label}: ${reason}, jalankan NexaDev...`);
            fallback().then(win, e => { e2 = e; lose(); });
        };
        timer = setTimeout(() => startFallback(`Termai belum menjawab ${hedgeMs / 1000}s`), hedgeMs);
        primary().then(win, e => { e1 = e; clearTimeout(timer); startFallback(`Termai gagal (${e.message})`); lose(); });
    });
}

async function fetchBrat(text, emoji, hd) {
    return withFallback("BRAT", async () => {
        const url = `${BRAT_URL}/?emojiType=${emoji}&hd=${hd}&text=${encodeURIComponent(text)}&token=${encodeURIComponent(bratToken())}`;
        const { buf, type } = await fetchBuffer(url, 20000);
        if (!/image/i.test(type)) throw new Error("Respons bukan gambar: " + buf.toString("utf8", 0, 120));
        return { buf, type };
    }, async () => {
        const out = await fetchNexa("brat", text, 20000);
        if (!["png", "jpg", "webp", "gif"].includes(sniff(out.buf))) throw new Error("Hasil bukan gambar");
        return out;
    }, BRAT_HEDGE_MS);
}

async function fetchBratvid(text, emoji) {
    return withFallback("BRATVID", async () => {
        const url = `${BRAT_URL}/animate?text=${encodeURIComponent(text)}&hd=false&token=${encodeURIComponent(bratToken())}&emojiType=${emoji}`;
        const { buf, type } = await fetchBuffer(url, 45000);
        if (/json|text\/html/i.test(type)) throw new Error("Respons bukan video: " + buf.toString("utf8", 0, 120));
        return { buf, type };
    }, async () => {
        const out = await fetchNexa("bratvid", text, 45000);
        if (!["mp4", "gif", "webp", "webm"].includes(sniff(out.buf))) throw new Error("Hasil bukan video");
        return out;
    }, BRATVID_HEDGE_MS);
}

async function brat(ctx, args, hd) {
    const { text, emoji } = parseBratArgs(args);
    if (!text) return { usage: true };

    const { buf } = await fetchBrat(text, emoji, hd);
    return { sticker: await imageToSticker(buf, { packname: "My brat sticker", author: "Ⓒ" + ctx.name }) };
}

async function bratvid(ctx, args) {
    const { text, emoji } = parseBratArgs(args);
    if (!text) return { usage: true };

    const { buf, type } = await fetchBratvid(text, emoji);
    const kind = sniff(buf);
    const ext = kind === "gif" || /gif/i.test(type) ? "gif" : kind === "webp" || /webp/i.test(type) ? "webp" : "mp4";
    return { sticker: await videoToSticker(buf, { packname: "My brat sticker", author: "Ⓒ" + ctx.name }, ext) };
}


const SAUDIO_MAX_SECONDS = 10;

async function saudio(ctx) {
    const media = findMedia(ctx.msg, ["video"]);
    if (!media) return { usage: true, extra: "❌ Reply video dengan perintah ini." };

    const buf = await downloadMedia(media);
    const info = await SS.videoInfo(buf);
    if (!info.hasAudio) return { usage: true, extra: "❌ Video ini tidak memiliki audio!" };

    const seconds = Math.min(SAUDIO_MAX_SECONDS, Math.ceil(info.seconds || SAUDIO_MAX_SECONDS));
    const opus = await SS.videoToOpus(buf, SAUDIO_MAX_SECONDS);
    const audioLen = opus ? await SS.audioSeconds(opus) : 0;
    if (!opus || !audioLen) throw new Error("Audio video tidak bisa diproses, coba video lain");
    const waveform = await SS.audioWaveform(opus);

    const { webp, size } = await SS.videoToSoundWebp(buf, { packname: "My sticker", author: "Ⓒ" + ctx.name }, { maxSeconds: SAUDIO_MAX_SECONDS });

    const step = async (name, fn) => {
        try { return await fn(); } catch (e) { throw new Error(`[${name}] ${e?.message || e}`); }
    };
    const upload = { upload: ctx.sock.waUploadToServer };
    const { stickerMessage } = await step("upload stiker", () =>
        baileysLib.prepareWAMessageMedia({ sticker: webp }, upload));
    const { audioMessage } = await step("upload audio", () =>
        baileysLib.prepareWAMessageMedia({ audio: opus, mimetype: "audio/ogg; codecs=opus", seconds: audioLen }, upload));

    const raw = SS.buildSoundSticker({
        sticker: stickerMessage, audio: audioMessage, waveform,
        seconds: Math.min(seconds, audioLen) || audioLen,
        animated: true, width: size, height: size
    });
    await SS.sendRaw(ctx.sock, ctx.jid, raw);
    return { sent: true };
}

const RUN = {
    smeme:   (c, a) => smeme(c, a),
    brat:    (c, a) => brat(c, a, false),
    brathd:  (c, a) => brat(c, a, true),
    bratvid: (c, a) => bratvid(c, a),
    meledak: c => meledak(c),
    swm: (c, a) => swm(c, a),
    saudio:  c => saudio(c)
};

async function handle(sock, msg, jid, user, text) {
    const m = /^\.(smeme|brathd|bratvid|brat|meledak|swm|saudio|stikersuara|ssuara|soundsticker)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;

    let cmd  = m[1].toLowerCase();
    if (["stikersuara", "ssuara", "soundsticker"].includes(cmd)) cmd = "saudio";
    const args = (m[2] || "").trim();
    const ctx  = { sock, msg, jid, user, name: msg.pushName || "User" };
    const reply = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    if (["brat", "brathd", "bratvid"].includes(cmd) && !parseBratArgs(args).text) {
        await reply(USAGE[cmd]);
        return true;
    }
    if (cmd === "smeme" && !args) {
        await reply(USAGE.smeme);
        return true;
    }
    if (cmd === "swm" && !args) {
        await reply(USAGE.swm);
        return true;
    }

    const cost = COST[cmd];
    if (!useEnergy(user, cost)) {
        await reply(`❌ Energi tidak cukup (butuh ${cost}).\n\n` + energyText(user));
        return true;
    }

    try {
        await sock.sendPresenceUpdate("composing", jid);
        const out = await RUN[cmd](ctx, args);

        if (out.usage) {
            addEnergy(user, cost);
            await reply((out.extra ? out.extra + "\n\n" : "") + USAGE[cmd]);
            return true;
        }
        if (out.sent) {
            // sudah terkirim lewat relayMessage
        } else if (out.image) {
            await sock.sendMessage(jid, { image: out.image }, { quoted: msg });
            sock.sendMessage(jid, { react: { text: "💥", key: msg.key } }).catch(() => {});
        } else {
            await sock.sendMessage(jid, { sticker: out.sticker }, { quoted: msg });
        }
    } catch (e) {
        console.log(`MAKER ${cmd.toUpperCase()} ERROR:`, e.message);
        addEnergy(user, cost);
        await reply(`❌ Gagal membuat ${cmd === "meledak" ? "gambar" : "stiker"}.\nEnergi dikembalikan.\n\n_${String(e.message).slice(0, 150)}_`);
    }
    return true;
}

module.exports = {
    handle, bratToken, memeText, fetchBrat, fetchBratvid, sniff, findUrl, withFallback, meledakLayout,
    menu: {
        title: "🎨 *MAKER (STIKER)*", order: 30,
        items: [".smeme teks atas|teks bawah (+gambar/stiker)", ".meledak (gambar/stiker → efek ledakan)", ".swm <teks> (watermark stiker)", ".saudio (reply video → stiker bersuara)", ".brat <teks>", ".brathd <teks>", ".bratvid <teks>", "Tambah --emoji=whatsapp (default ios)"]
    }
};
