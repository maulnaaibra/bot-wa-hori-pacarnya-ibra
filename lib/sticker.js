const fs   = require("fs");
const os   = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const sharp = require("sharp");

const PACK_ID = "ibra-bot";

function buildExif({ packname = "", author = "", emojis = [""] } = {}) {
    const json = {
        "sticker-pack-id": PACK_ID,
        "sticker-pack-name": packname,
        "sticker-pack-publisher": author,
        emojis
    };
    const head = Buffer.from([
        0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
        0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00
    ]);
    const body = Buffer.from(JSON.stringify(json), "utf-8");
    const exif = Buffer.concat([head, body]);
    exif.writeUIntLE(body.length, 14, 4);
    return exif;
}

function addExif(webp, exif) {
    if (webp.length < 20 || webp.toString("ascii", 0, 4) !== "RIFF" || webp.toString("ascii", 8, 12) !== "WEBP") {
        throw new Error("Bukan file WebP");
    }

    const chunks = [];
    let off = 12;
    while (off + 8 <= webp.length) {
        const id   = webp.toString("ascii", off, off + 4);
        const size = webp.readUInt32LE(off + 4);
        chunks.push({ id, data: Buffer.from(webp.subarray(off + 8, off + 8 + size)) });
        off += 8 + size + (size & 1);
    }

    const list = chunks.filter(c => c.id !== "EXIF");
    const vp8x = list.find(c => c.id === "VP8X");

    if (vp8x) {
        vp8x.data[0] |= 0x08; 
    } else {
        const img = list[0];
        let w, h, alpha = false;
        if (img.id === "VP8L") {
            const bits = img.data.readUInt32LE(1);
            w = (bits & 0x3fff) + 1;
            h = ((bits >> 14) & 0x3fff) + 1;
            alpha = ((bits >> 28) & 1) === 1;
        } else if (img.id === "VP8 ") {
            w = img.data.readUInt16LE(6) & 0x3fff;
            h = img.data.readUInt16LE(8) & 0x3fff;
        } else {
            throw new Error("Format WebP tidak dikenali: " + img.id);
        }
        const d = Buffer.alloc(10);
        d[0] = 0x08 | (alpha ? 0x10 : 0);
        d.writeUIntLE(w - 1, 4, 3);
        d.writeUIntLE(h - 1, 7, 3);
        list.unshift({ id: "VP8X", data: d });
    }
    list.push({ id: "EXIF", data: exif });

    const parts = [];
    for (const c of list) {
        const hdr = Buffer.alloc(8);
        hdr.write(c.id, 0, "ascii");
        hdr.writeUInt32LE(c.data.length, 4);
        parts.push(hdr, c.data);
        if (c.data.length & 1) parts.push(Buffer.alloc(1));
    }
    const body = Buffer.concat(parts);
    const riff = Buffer.alloc(12);
    riff.write("RIFF", 0, "ascii");
    riff.writeUInt32LE(body.length + 4, 4);
    riff.write("WEBP", 8, "ascii");
    return Buffer.concat([riff, body]);
}

async function imageToSticker(buf, meta = {}) {
    const webp = await sharp(buf, { animated: false })
        .rotate()
        .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .ensureAlpha()
        .webp({ quality: 80 })
        .toBuffer();
    return addExif(webp, buildExif(meta));
}

const VIDEO_FILTER =
    "scale=320:320:force_original_aspect_ratio=decrease,fps=15," +
    "pad=320:320:-1:-1:color=white@0.0,split[a][b];" +
    "[a]palettegen=reserve_transparent=on:transparency_color=ffffff[p];[b][p]paletteuse";

function tmpFile(ext) {
    return path.join(os.tmpdir(), `stk_${crypto.randomBytes(6).toString("hex")}.${ext}`);
}

function runFfmpeg(args, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
        const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
        let err = "";
        p.stderr.on("data", d => { err = (err + d).slice(-2000); });
        const timer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("ffmpeg timeout")); }, timeoutMs);
        p.on("error", e => {
            clearTimeout(timer);
            reject(new Error(e.code === "ENOENT" ? "ffmpeg belum terpasang di server" : e.message));
        });
        p.on("close", code => {
            clearTimeout(timer);
            code === 0 ? resolve() : reject(new Error(`ffmpeg gagal (kode ${code}): ${err.split("\n").slice(-3).join(" ").trim()}`));
        });
    });
}

async function videoToSticker(buf, meta = {}, inputExt = "mp4") {
    const input = tmpFile(inputExt.replace(/[^a-z0-9]/gi, "") || "mp4");
    const output = tmpFile("webp");
    try {
        fs.writeFileSync(input, buf);
        await runFfmpeg([
            "-y", "-loglevel", "error",
            "-i", input,
            "-vcodec", "libwebp",
            "-vf", VIDEO_FILTER,
            "-loop", "0",
            "-ss", "00:00:00", "-t", "00:00:05",
            "-preset", "default",
            "-an", "-vsync", "0",
            "-f", "webp",
            output
        ]);
        return addExif(fs.readFileSync(output), buildExif(meta));
    } finally {
        for (const f of [input, output]) { try { fs.unlinkSync(f); } catch {} }
    }
}

module.exports = { imageToSticker, videoToSticker, addExif, buildExif, runFfmpeg, tmpFile };
