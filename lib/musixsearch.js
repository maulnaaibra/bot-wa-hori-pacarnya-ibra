const crypto = require("crypto");

const cfg = () => ({
    host:   (process.env.ACR_HOST || "").trim().replace(/^https?:\/\//, "").replace(/\/$/, ""),
    key:    (process.env.ACR_KEY || "").trim(),
    secret: (process.env.ACR_SECRET || "").trim()
});

const ready = () => { const c = cfg(); return Boolean(c.host && c.key && c.secret); };

function sign(secret, key, timestamp) {
    const str = ["POST", "/v1/identify", key, "audio", "1", timestamp].join("\n");
    return crypto.createHmac("sha1", secret).update(str).digest("base64");
}

async function identify(sample, ext = "mp3") {
    const { host, key, secret } = cfg();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const form = new FormData();
    form.append("access_key", key);
    form.append("data_type", "audio");
    form.append("signature_version", "1");
    form.append("signature", sign(secret, key, timestamp));
    form.append("timestamp", timestamp);
    form.append("sample_bytes", String(sample.length));
    form.append("sample", blobOf(sample, ext), `sample.${ext}`);

    const res = await fetch(`https://${host}/v1/identify`, {
        method: "POST", body: form, signal: AbortSignal.timeout(30000)
    });
    const json = await res.json().catch(() => null);
    if (!json?.status) throw new Error(`Respon ACRCloud tidak valid (HTTP ${res.status})`);
    return json;
}

function fromAcr(json) {
    const code = json.status.code;
    if (code === 1001) return null;
    if (code !== 0) throw new Error(`ACRCloud: ${json.status.msg || "error"} (${code})`);
    const t = json.metadata?.music?.[0];
    if (!t) return null;
    const sp = t.external_metadata?.spotify?.track?.id;
    const yt = t.external_metadata?.youtube?.vid;
    return {
        title: t.title,
        artist: (t.artists || []).map(a => a.name).join(", "),
        album: t.album?.name,
        release_date: t.release_date,
        spotify: sp && `https://open.spotify.com/track/${sp}`,
        youtube: yt && `https://youtu.be/${yt}`
    };
}

function format(t) {
    if (!t) return null;
    const lines = [
        "🎵 *MUSIK DITEMUKAN*",
        "",
        `🎤 *Judul:* ${t.title || "-"}`,
        `👤 *Artis:* ${t.artist || "-"}`,
        `💿 *Album:* ${t.album || "-"}`,
        `📅 *Rilis:* ${t.release_date || "-"}`
    ];
    if (t.genre) lines.push(`🎼 *Genre:* ${t.genre}`);
    if (t.duration) lines.push(`⏱️ *Durasi:* ${t.duration}`);
    if (t.spotify) lines.push(`🟢 ${t.spotify}`);
    if (t.apple_music) lines.push(`🍎 ${t.apple_music}`);
    if (t.youtube) lines.push(`🔴 ${t.youtube}`);
    return lines.join("\n");
}

const xrinaUrl = () => (process.env.XRINA_URL || "https://apiii-xrina.my.id/tools/whatmusic").trim();
const xrinaKey = () => (process.env.XRINA_KEY || "").trim();

const EXT = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/ogg": "ogg",
              "audio/wav": "wav", "audio/x-wav": "wav", "audio/webm": "webm", "video/mp4": "mp4", "video/webm": "webm" };
const MIME_OF = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", wav: "audio/wav",
                  webm: "audio/webm", mp4: "video/mp4" };
const blobOf = (buf, ext) => new Blob([buf], { type: MIME_OF[ext] || "audio/mpeg" });
const extOf = mime => EXT[String(mime || "").split(";")[0].trim().toLowerCase()] || "mp3";

const termaiKey = () => (process.env.TERMAI_CDN_KEY || "AIzaBj7z2z3xBjsk").trim();
const cdnUrl = () => (process.env.TERMAI_CDN_URL || "https://c.termai.cc").trim().replace(/\/$/, "");

async function uploadTermai(buf, ext) {
    const key = termaiKey();
    const form = new FormData();
    form.append("file", blobOf(buf, ext), `audio.${ext}`);
    const res = await fetch(`${cdnUrl()}/api/upload?key=${encodeURIComponent(key)}`, {
        method: "POST", body: form, signal: AbortSignal.timeout(120000)
    });
    const raw = await res.text();
    let json; try { json = JSON.parse(raw); } catch {}
    const link = json?.path;
    if (typeof link !== "string" || !/^https?:\/\//.test(link)) throw new Error(`Termai CDN: ${raw.slice(0, 100)} (HTTP ${res.status})`);
    return link;
}

async function uploadCatbox(buf, ext) {
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append("fileToUpload", blobOf(buf, ext), `audio.${ext}`);
    const res = await fetch("https://catbox.moe/user/api.php", { method: "POST", body: form, signal: AbortSignal.timeout(120000) });
    const link = (await res.text()).trim();
    if (!/^https?:\/\//.test(link)) throw new Error("catbox: " + link.slice(0, 80));
    return link;
}

async function uploadUguu(buf, ext) {
    const form = new FormData();
    form.append("files[]", blobOf(buf, ext), `audio.${ext}`);
    const res = await fetch("https://uguu.se/upload", { method: "POST", body: form, signal: AbortSignal.timeout(120000) });
    const raw = await res.text();
    let json; try { json = JSON.parse(raw); } catch {}
    const link = json?.files?.[0]?.url;
    if (typeof link !== "string" || !/^https?:\/\//.test(link)) throw new Error(`uguu: ${raw.slice(0, 80)} (HTTP ${res.status})`);
    return link;
}

async function logHeaders(link) {
    try {
        const r = await fetch(link, { method: "HEAD", signal: AbortSignal.timeout(15000) });
        console.log("[WHATMUSIC] HEAD", link, "->", r.status,
            "| type:", r.headers.get("content-type"),
            "| disp:", r.headers.get("content-disposition"),
            "| len:", r.headers.get("content-length"));
    } catch (e) {
        console.log("[WHATMUSIC] HEAD gagal:", e.message);
    }
}

async function askXrina(link) {
    const u = new URL(xrinaUrl());
    u.searchParams.set("url", link);
    if (xrinaKey()) u.searchParams.set("apikey", xrinaKey());

    const res = await fetch(u, { signal: AbortSignal.timeout(60000) });
    const raw = await res.text();
    console.log("[WHATMUSIC] Xrina:", link, "->", raw.slice(0, 300));
    let json;
    try { json = JSON.parse(raw); } catch { throw new Error(`Respon Xrina tidak valid (HTTP ${res.status})`); }
    if (!json?.status) throw new Error(json?.message || `Xrina error (HTTP ${res.status})`);
    const d = json.data;
    if (!d?.title) return null;
    return { title: d.title, artist: d.artist, album: d.album, release_date: d.release_date, spotify: d.spotify, apple_music: d.apple_music };
}

const botcahxUrl = () => (process.env.BOTCAHX_URL || "https://api.botcahx.eu.org/api/tools/whatmusic").trim();
const botcahxKey = () => (process.env.BOTCAHX_KEY || "").trim();

const str = v => (v == null ? undefined : typeof v === "string" ? v : v.url || v.name || undefined);

function parseText(txt) {
    const f = {};
    for (const line of txt.split("\n")) {
        const m = /^\s*([A-Za-z ]+?)\s*:\s*(.+?)\s*$/.exec(line);
        if (m) f[m[1].toLowerCase()] = m[2];
    }
    if (!f.title) return null;
    const src = f.source || "";
    return {
        title: f.title,
        artist: f.artists || f.artist,
        album: f.album,
        release_date: f.release || f["release date"],
        genre: f.genre,
        duration: f.duration,
        spotify: /spotify\.com/i.test(src) ? src : undefined,
        youtube: /youtu\.?be/i.test(src) ? src : undefined
    };
}

function pickTrack(d) {
    if (typeof d === "string") return parseText(d);
    if (Array.isArray(d)) d = d[0];
    const t = d?.metadata?.music?.[0] || d;
    const title = str(t?.title || t?.judul || t?.name);
    if (!title) return null;
    const artist = Array.isArray(t.artists) ? t.artists.map(str).filter(Boolean).join(", ") : str(t.artist || t.artists || t.artis);
    return {
        title, artist,
        album: str(t.album),
        release_date: str(t.release_date || t.releaseDate || t.rilis),
        spotify: str(t.spotify), apple_music: str(t.apple_music || t.appleMusic), youtube: str(t.youtube)
    };
}

async function askBotcahx(link) {
    const u = new URL(botcahxUrl());
    u.searchParams.set("url", link);
    u.searchParams.set("apikey", botcahxKey());
    const res = await fetch(u, { signal: AbortSignal.timeout(60000) });
    const raw = await res.text();
    console.log("[WHATMUSIC] Botcahx:", link, "->", raw.slice(0, 400));
    let json;
    try { json = JSON.parse(raw); } catch { throw new Error(`Respon Botcahx tidak valid (HTTP ${res.status})`); }
    if (json?.status === false || json?.error) throw new Error(json.message || json.msg || String(json.error) || `Botcahx error (HTTP ${res.status})`);
    return pickTrack(json?.result ?? json?.data ?? json);
}

const NOT_FOUND = /tidak ditemukan|tidak terdeteksi|not found|no result|tidak ada hasil/i;

async function viaProviders(buf, ext) {
    const providers = [];
    if (botcahxKey()) providers.push(["Botcahx", askBotcahx]);
    else console.log("[WHATMUSIC] BOTCAHX_KEY belum diisi, Botcahx dilewati");
    providers.push(["Xrina", askXrina]);

    const errs = [];
    console.log("[WHATMUSIC] upload:", ext, buf.length, "bytes");
    for (const up of [uploadTermai, uploadUguu, uploadCatbox]) {
        const host = up.name.replace("upload", "");
        let link;
        try {
            link = await up(buf, ext);
            await logHeaders(link);
        } catch (e) {
            errs.push(`${host}: ${e.message}`);
            console.log(`[WHATMUSIC] jalur ${up.name} gagal:`, e.message);
            continue;
        }
        let answered = 0;
        for (const [name, ask] of providers) {
            try {
                const r = await ask(link);
                if (r) return r;
                answered++;
            } catch (e) {
                if (NOT_FOUND.test(e.message)) answered++;
                errs.push(`${host}/${name}: ${e.message}`);
                console.log(`[WHATMUSIC] ${name} via ${host} gagal:`, e.message);
            }
        }
        if (answered === providers.length) return null; 
    }
    throw new Error(errs.join(" | "));
}

async function musixSearch(buf, mimetype) {
    let err = null;
    try {
        const r = await viaProviders(buf, extOf(mimetype));
        if (r) return format(r);
    } catch (e) {
        err = e;
        console.log("WHATMUSIC penyedia gagal:", e.message);
    }
    if (ready()) {
        return format(fromAcr(await identify(buf, extOf(mimetype))));
    }
    if (err) throw err;
    return null;
}

module.exports = { musixSearch, ready, sign, format, fromAcr };
