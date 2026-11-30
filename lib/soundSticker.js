const fs = require("fs");
const { spawn } = require("child_process");
const { proto } = require("./baileys");
const { runFfmpeg, tmpFile, addExif, buildExif } = require("./sticker");

const varint = n => {
    let v = BigInt(n);
    const out = [];
    while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; }
    out.push(Number(v));
    return Buffer.from(out);
};
const tag   = (f, w) => varint((BigInt(f) << 3n) | BigInt(w));
const bytes = (f, b) => {
    const buf = typeof b === "string" ? Buffer.from(b, "utf-8") : Buffer.from(b);
    return Buffer.concat([tag(f, 2), varint(buf.length), buf]);
};
const int = (f, n) => Buffer.concat([tag(f, 0), varint(n)]);
const num = v => Number(v?.toString ? v.toString() : v) || 0;

const keyInfo = mediaKey => bytes(17, bytes(74, Buffer.concat([int(1, 1), bytes(2, mediaKey)])));

function buildSoundSticker({ sticker: s, audio: a, waveform, seconds, animated = false, width = 512, height = 512 }) {
    const audioMsg = Buffer.concat([
        bytes(1, a.url),
        bytes(2, "audio/ogg; codecs=opus"),
        bytes(3, a.fileSha256),
        int(4, num(a.fileLength)),
        int(5, Math.max(1, Math.round(seconds))),
        bytes(7, a.mediaKey),
        bytes(8, a.fileEncSha256),
        bytes(9, a.directPath),
        int(10, num(a.mediaKeyTimestamp) || Math.floor(Date.now() / 1000)),
        keyInfo(a.mediaKey),
        bytes(19, waveform)
    ]);

    const stickerMsg = Buffer.concat([
        bytes(1, s.url),
        bytes(2, s.fileSha256),
        bytes(3, s.fileEncSha256),
        bytes(4, s.mediaKey),
        bytes(5, "image/webp"),
        int(6, height),
        int(7, width),
        bytes(8, s.directPath),
        int(9, num(s.fileLength)),
        int(10, num(s.mediaKeyTimestamp) || Math.floor(Date.now() / 1000)),
        int(13, animated ? 1 : 0),
        keyInfo(s.mediaKey),
        int(18, Date.now()),
        int(19, 0),
        int(20, 0),
        int(21, 0),
        int(24, 0),
        bytes(26, audioMsg)
    ]);

    return bytes(134, bytes(1, bytes(26, stickerMsg)));
}

const RAW = "__raw";
let installed = false;
let hits = 0;

function installRawEncode() {
    if (installed) return true;
    const M = proto?.Message;
    if (!M || typeof M.encode !== "function") return false;
    const orig = M.encode;

    M.encode = function (m, w) {
        if (w === undefined && m && typeof m === "object") {
            if (Buffer.isBuffer(m[RAW])) {
                hits++;
                const raw = m[RAW];
                return { finish: () => raw };
            }
            const inner = m.deviceSentMessage?.message?.[RAW];
            if (Buffer.isBuffer(inner)) {
                hits++;
                const dsm = m.deviceSentMessage;
                const wrapper = bytes(31, Buffer.concat([
                    ...(dsm.destinationJid ? [bytes(1, dsm.destinationJid)] : []),
                    bytes(2, inner),
                    ...(dsm.phash ? [bytes(3, dsm.phash)] : [])
                ]));
                const parts = [wrapper];
                if (m.messageContextInfo) {
                    parts.push(Buffer.from(orig.call(M, { messageContextInfo: m.messageContextInfo }).finish()));
                }
                const out = Buffer.concat(parts);
                return { finish: () => out };
            }
        }
        return orig.apply(this, arguments);
    };
    installed = true;
    return true;
}

async function sendRaw(sock, jid, raw) {
    if (!installRawEncode()) throw new Error("proto.Message.encode tidak ditemukan di fork Baileys ini");
    const before = hits;
    await sock.relayMessage(jid, { stickerMessage: {}, [RAW]: raw }, {});
    if (hits === before) throw new Error("hook encode tidak terpakai oleh relayMessage (byte mentah tidak ditulis)");
}

function ffmpegPipe(args, input) {
    return new Promise(resolve => {
        const chunks = []; let err = "";
        let p;
        try { p = spawn("ffmpeg", ["-hide_banner", ...args], { stdio: ["pipe", "pipe", "pipe"] }); }
        catch { return resolve({ out: Buffer.alloc(0), err: "" }); }
        p.stdout.on("data", d => chunks.push(d));
        p.stderr.on("data", d => { err += d; });
        p.on("error", () => resolve({ out: Buffer.alloc(0), err }));
        p.on("close", () => resolve({ out: Buffer.concat(chunks), err }));
        p.stdin.on("error", () => {});
        p.stdin.end(input);
    });
}

function withTemp(buffer, ext, fn) {
    const input = tmpFile(ext);
    const cleanup = [input];
    fs.writeFileSync(input, buffer);
    return Promise.resolve(fn(input, f => { cleanup.push(f); return f; }))
        .finally(() => { for (const f of cleanup) { try { fs.unlinkSync(f); } catch {} } });
}

function ffmpegInfo(input) {
    return new Promise(resolve => {
        let err = "";
        const p = spawn("ffmpeg", ["-hide_banner", "-i", input]);
        p.stderr.on("data", d => { err += d; });
        p.on("error", () => resolve(err));
        p.on("close", () => resolve(err));
    });
}

function videoInfo(buffer) {
    return withTemp(buffer, "mp4", async input => {
        const err = await ffmpegInfo(input);
        const d = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        return {
            seconds: d ? +d[1] * 3600 + +d[2] * 60 + parseFloat(d[3]) : 0,
            hasAudio: /Stream #\d+:\d+.*Audio:/.test(err)
        };
    });
}

async function audioSeconds(buffer) {
    const { err } = await ffmpegPipe(["-i", "pipe:0", "-vn", "-f", "null", "-"], buffer);
    const all = [...err.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
    const m = all[all.length - 1];
    return m ? Math.ceil(+m[1] * 3600 + +m[2] * 60 + parseFloat(m[3])) : 0;
}

function videoToOpus(buffer, maxSeconds = 0) {
    return withTemp(buffer, "mp4", async (input, track) => {
        const output = track(tmpFile("ogg"));
        await runFfmpeg([
            "-loglevel", "error", "-y", "-i", input,
            ...(maxSeconds ? ["-t", String(maxSeconds)] : []),
            "-map", "0:a:0", "-vn", "-sn", "-map_metadata", "-1",
            "-af", "aresample=async=1:first_pts=0",
            "-c:a", "libopus", "-b:a", "32k", "-vbr", "on", "-ar", "48000", "-ac", "1",
            "-f", "ogg", output
        ]).catch(() => {});
        const out = fs.existsSync(output) ? fs.readFileSync(output) : null;
        return out && out.length ? out : null;
    });
}

function normalizeWaveform(w, size = 64) {
    const src = Buffer.from(w || []);
    if (src.length === size) return src;
    const out = Buffer.alloc(size);
    if (!src.length) return out;
    for (let i = 0; i < size; i++) {
        const a = Math.floor((i * src.length) / size);
        const b = Math.max(a + 1, Math.floor(((i + 1) * src.length) / size));
        let max = 0;
        for (let j = a; j < b && j < src.length; j++) max = Math.max(max, src[j]);
        out[i] = Math.min(100, max);
    }
    return out;
}

async function audioWaveform(buffer, size = 64) {
    const { out: pcm } = await ffmpegPipe(
        ["-loglevel", "error", "-i", "pipe:0", "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"],
        buffer
    );
    const total = Math.floor(pcm.length / 2);
    if (!total) return Buffer.alloc(size);
    const sums = new Array(size).fill(0), counts = new Array(size).fill(0);
    for (let i = 0; i < total; i++) {
        const b = Math.min(size - 1, Math.floor((i * size) / total));
        sums[b] += Math.abs(pcm.readInt16LE(i * 2));
        counts[b]++;
    }
    const avg = sums.map((v, i) => (counts[i] ? v / counts[i] : 0));
    const max = Math.max(...avg);
    return normalizeWaveform(Buffer.from(avg.map(v => (max ? Math.round((v / max) * 100) : 0))), size);
}

const TIERS = [
    { size: 512, fps: 15, q: 50 },
    { size: 384, fps: 12, q: 45 },
    { size: 320, fps: 10, q: 40 },
    { size: 256, fps: 8,  q: 35 },
    { size: 192, fps: 8,  q: 30 }
];

async function videoToSoundWebp(buffer, meta, { maxSeconds = 10, maxBytes = 900000 } = {}) {
    return withTemp(buffer, "mp4", async (input, track) => {
        for (const t of TIERS) {
            const output = track(tmpFile("webp"));
            try {
                await runFfmpeg([
                    "-y", "-loglevel", "error", "-i", input,
                    "-t", String(maxSeconds),
                    "-vf", `fps=${t.fps},scale=${t.size}:${t.size}:force_original_aspect_ratio=decrease,` +
                           `pad=${t.size}:${t.size}:-1:-1:color=black@0.0,format=yuva420p`,
                    "-an", "-vcodec", "libwebp", "-q:v", String(t.q), "-compression_level", "6",
                    "-loop", "0", "-vsync", "0", "-f", "webp", output
                ], 90000);
            } catch { continue; }
            if (!fs.existsSync(output)) continue;
            const webp = addExif(fs.readFileSync(output), buildExif(meta));
            if (webp.length <= maxBytes) return { webp, size: t.size };
        }
        throw new Error("ukuran stiker terlalu besar, coba video yang lebih pendek");
    });
}

module.exports = {
    buildSoundSticker, sendRaw, installRawEncode,
    videoInfo, audioSeconds, videoToOpus, audioWaveform, videoToSoundWebp
};
