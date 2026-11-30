const DEFAULT_KEY = "AIzaBj7z2z3xBjsk";

function extOf(buf) {
    if (buf.length < 12) return "bin";
    if (buf[0] === 0x89 && buf.toString("latin1", 1, 4) === "PNG") return "png";
    if (buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
    if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
    if (buf.toString("latin1", 0, 3) === "GIF") return "gif";
    if (buf.toString("latin1", 4, 8) === "ftyp") return "mp4";
    if (buf.toString("latin1", 0, 4) === "OggS") return "ogg";
    if (buf.toString("latin1", 0, 3) === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return "mp3";
    return "bin";
}

async function termaiCdn(buffer) {
    const key = (process.env.TERMAI_CDN_KEY || "").trim() || DEFAULT_KEY;
    const ext = extOf(buffer);
    const form = new FormData();
    form.append("file", new Blob([buffer]), `file.${ext}`);

    const res = await fetch(`https://c.termai.cc/api/upload?key=${encodeURIComponent(key)}`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(60000)
    });
    let json;
    try { json = await res.json(); } catch { throw new Error(`Upload CDN gagal (HTTP ${res.status})`); }
    if (!res.ok || typeof json?.path !== "string") {
        throw new Error(`Upload CDN gagal: ${json?.message || json?.msg || "respons tidak valid"}`);
    }
    return json.path;
}

module.exports = { termaiCdn, extOf };
