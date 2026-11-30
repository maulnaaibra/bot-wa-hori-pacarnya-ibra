const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const BIN_DIR = path.join(__dirname, "..", "bin");
const COOKIES_PATH = path.join(__dirname, "..", "cookies.txt");

function binName() {
    if (process.platform === "win32") return "yt-dlp.exe";
    return "yt-dlp";
}

function assetUrl() {
    const base = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
    if (process.platform === "win32") return base + "yt-dlp.exe";
    const arch = process.arch;
    if (arch === "arm64") return base + "yt-dlp_linux_aarch64";
    if (arch === "arm") return base + "yt-dlp_linux_armv7l";
    return base + "yt-dlp_linux";
}

const BIN_PATH = path.join(BIN_DIR, binName());
let readyPromise = null;

async function ensureBinary() {
    if (fs.existsSync(BIN_PATH)) {
        try { fs.chmodSync(BIN_PATH, 0o755); } catch {}
        return BIN_PATH;
    }
    if (!readyPromise) {
        readyPromise = (async () => {
            fs.mkdirSync(BIN_DIR, { recursive: true });
            const url = assetUrl();
            console.log("[YTDLP] mengunduh binary:", url);
            const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(180000) });
            if (!res.ok) throw new Error("Gagal unduh yt-dlp (HTTP " + res.status + ")");
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length < 100000) throw new Error("File binary yt-dlp tidak valid (" + buf.length + " bytes)");
            fs.writeFileSync(BIN_PATH, buf);
            try { fs.chmodSync(BIN_PATH, 0o755); } catch {}
            console.log("[YTDLP] binary siap:", BIN_PATH);
            return BIN_PATH;
        })().catch((e) => { readyPromise = null; throw e; });
    }
    return readyPromise;
}

function run(args, timeoutMs = 180000) {
    return new Promise(async (resolve, reject) => {
        let bin;
        try { bin = await ensureBinary(); } catch (e) { return reject(e); }
        const finalArgs = fs.existsSync(COOKIES_PATH)
            ? ["--cookies", COOKIES_PATH, ...args]
            : ["--extractor-args", "youtube:player_client=android,ios,web", ...args];
        const p = spawn(bin, finalArgs, { stdio: ["ignore", "pipe", "pipe"] });
        let out = "", err = "";
        p.stdout.on("data", (d) => { out += d; });
        p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
        const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} reject(new Error("yt-dlp timeout")); }, timeoutMs);
        p.on("error", (e) => { clearTimeout(timer); reject(new Error(e.code === "ENOENT" ? "yt-dlp belum terpasang" : e.message)); });
        p.on("close", (code) => {
            clearTimeout(timer);
            if (code === 0) return resolve({ stdout: out, stderr: err });
            reject(new Error("yt-dlp gagal (kode " + code + "): " + err.split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 300)));
        });
    });
}

function makeDir() {
    const d = path.join(os.tmpdir(), "ytdlp_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8));
    fs.mkdirSync(d, { recursive: true });
    return d;
}

function biggestFile(dir) {
    let best = null, bestSize = 0;
    for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        try {
            const s = fs.statSync(p);
            if (s.isFile() && s.size > bestSize) { best = p; bestSize = s.size; }
        } catch {}
    }
    if (!best) throw new Error("File hasil download tidak ditemukan");
    return best;
}

function extOf(file, fallback) {
    const e = path.extname(file).slice(1).toLowerCase();
    return e || fallback;
}

function pickEntry(d) {
    if (!d) return null;
    if (Array.isArray(d.entries) && d.entries.length) return d.entries[0];
    if (Array.isArray(d)) return d[0];
    return d;
}

async function getInfo(query) {
    const target = /^https?:\/\//i.test(query) ? query : "ytsearch1:" + query;
    const { stdout } = await run([target, "--dump-single-json", "--no-warnings", "--no-playlist", "--skip-download"], 60000);
    const json = JSON.parse(stdout.trim().split("\n").pop());
    const e = pickEntry(json);
    if (!e || !e.id) throw new Error("Hasil tidak ditemukan");
    const id = e.id;
    return {
        id,
        title: e.title || "audio",
        thumbnail: e.thumbnail || (e.thumbnails && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : undefined),
        duration: e.duration || 0,
        uploader: e.uploader || e.channel || e.uploader_id || "-",
        webpage_url: e.webpage_url || e.url || ("https://www.youtube.com/watch?v=" + id),
        url: "https://www.youtube.com/watch?v=" + id
    };
}

/*
 * Audio: coba mp3 (butuh ffmpeg). Kalau postprocessing gagal, ambil audio asli (m4a/webm)
 * tanpa transcode. Jadi tidak pernah buntu gara-gara ffmpeg.
 * Return: { file, ext, dir }
 */
async function downloadAudio(url, preferred = "mp3") {
    const dir = makeDir();
    const base = path.join(dir, "audio.%(ext)s");
    try {
        await run([url, "-f", "ba/b", "-x", "--audio-format", preferred, "--audio-quality", "0",
            "--no-playlist", "--no-warnings", "--no-progress", "--force-overwrites", "-o", base], 240000);
        const file = biggestFile(dir);
        return { file, ext: extOf(file, preferred), dir };
    } catch (e) {
        console.log("[YTDLP] transcode gagal (" + e.message.slice(0, 120) + "), ambil audio asli");
        for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
        await run([url, "-f", "ba[ext=m4a]/ba/b", "--no-playlist", "--no-warnings", "--no-progress",
            "--force-overwrites", "-o", base], 240000);
        const file = biggestFile(dir);
        return { file, ext: extOf(file, "m4a"), dir };
    }
}

let ffmpegOk = null;
function hasFfmpeg() {
    if (ffmpegOk !== null) return Promise.resolve(ffmpegOk);
    return new Promise((resolve) => {
        const bin = process.env.FFMPEG_PATH || "ffmpeg";
        const p = spawn(bin, ["-version"], { stdio: ["ignore", "ignore", "ignore"] });
        p.on("error", () => { ffmpegOk = false; resolve(false); });
        p.on("close", (c) => { ffmpegOk = c === 0; resolve(ffmpegOk); });
    });
}

function cleanDir(dir) {
    for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch { } }
}

/*
 * Video: coba beberapa strategi.
 * 1. Ada ffmpeg  -> video+audio digabung (720p mp4)
 * 2. Tanpa ffmpeg -> format progresif (bila tersedia)
 * Return: { file, ext, dir }
 */
async function downloadVideo(url) {
    const merge = await hasFfmpeg();

    const attempts = merge
        ? [
            "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]/b",
            "bv*+ba/b",
            "b[ext=mp4]/b"
        ]
        : [
            "b[ext=mp4]/b",
            "b"
        ];

    let lastErr;
    for (const fmt of attempts) {
        const dir = makeDir();
        const base = path.join(dir, "video.%(ext)s");
        const args = [url, "-f", fmt,
            "--no-playlist", "--no-warnings", "--no-progress", "--force-overwrites",
            "--retries", "3", "--socket-timeout", "20",
            "-o", base];
        if (merge) {
            args.push("--merge-output-format", "mp4");
            if (process.env.FFMPEG_PATH) args.push("--ffmpeg-location", process.env.FFMPEG_PATH);
        }
        try {
            await run(args, 420000);
            const file = biggestFile(dir);
            return { file, ext: extOf(file, "mp4"), dir };
        } catch (e) {
            lastErr = e;
            console.log("[YTDLP] video gagal (" + fmt.slice(0, 40) + "):", e.message.slice(0, 140));
            cleanDir(dir);
        }
    }

    if (!merge) {
        throw new Error("video ini hanya tersedia sebagai video+audio terpisah dan server belum punya ffmpeg. " +
            (lastErr ? "(" + lastErr.message + ")" : ""));
    }
    throw new Error(lastErr ? lastErr.message : "gagal unduh video");
}

function cleanup(res) {
    if (!res) return;
    try {
        if (res.dir) fs.rmSync(res.dir, { recursive: true, force: true });
        else if (res.file) fs.unlinkSync(res.file);
    } catch {}
}

/* baca isi file lalu hapus, biar command tidak perlu urus path */
function readAndClean(res) {
    const buf = fs.readFileSync(res.file);
    cleanup(res);
    return buf;
}

function mimeFor(ext, kind = "audio") {
    const e = String(ext || "").toLowerCase();
    if (kind === "video" || e === "mp4") return "video/mp4";
    if (e === "m4a" || e === "aac") return "audio/mp4";
    if (e === "mp3") return "audio/mpeg";
    if (e === "webm") return "audio/webm";
    if (e === "opus" || e === "ogg") return "audio/ogg";
    return "audio/mpeg";
}

module.exports = {
    ensureBinary, getInfo, downloadAudio, downloadVideo,
    cleanup, readAndClean, mimeFor, hasFfmpeg, BIN_PATH
};
