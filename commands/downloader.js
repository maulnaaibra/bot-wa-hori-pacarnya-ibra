const fs   = require("fs");
const path = require("path");
const os   = require("os");
try { require("dns").setDefaultResultOrder("ipv4first"); } catch {}
try { require("net").setDefaultAutoSelectFamilyAttemptTimeout?.(2000); } catch {}
const { downloadContentFromMessage } = require("../lib/baileys");
const { getQuoted } = require("../lib/utils");
const { useEnergy, addEnergy } = require("../lib/energy");
const { runFfmpeg, tmpFile } = require("../lib/sticker");
const ytdlp = require("../lib/ytdlp");

const env = k => (process.env[k] || "").trim().replace(/^["']|["']$/g, "");
const xtermUrl = () => (env("XTERM_URL") || env("TERMAI_URL")).replace(/\/$/, "");
const xtermKey = () => env("XTERM_KEY") || env("TERMAI_KEY");

const reply = (sock, jid, msg, text) => sock.sendMessage(jid, { text }, { quoted: msg });
const clean = s => String(s || "media").replace(/[<>:"/\\|?*]/g, "").slice(0, 70);
const pad   = n => String(n).padStart(2, "0");

async function api(path, params = {}, timeout = 30000) {
    const qs = new URLSearchParams({ ...params, key: xtermKey() }).toString();
    const res = await fetch(`${xtermUrl()}${path}?${qs}`, { signal: AbortSignal.timeout(timeout) });
    const json = await res.json();
    if (!json?.data) throw new Error(json?.message || "Respon API tidak valid");
    return json.data;
}

async function getBuffer(url, timeout = 90000) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const head = buf.subarray(0, 20).toString("utf8");
    if (buf.length < 1000 || head.includes("<!DOCTYPE") || head.includes("<html") || head.includes('{"error')) {
        throw new Error("Server mengembalikan file tidak valid");
    }
    return buf;
}

function findUrl(text, msg, hint) {
    const re = /https?:\/\/[^\s]+/gi;
    const q = getQuoted(msg) || {};
    const qText = q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || q.videoMessage?.caption || "";
    const all = [...(text.match(re) || []), ...(qText.match(re) || [])];
    return all.find(u => !hint || hint.test(u)) || null;
}

async function paid(sock, jid, msg, user, cost, fn, needKey = false) {
    const miss = needKey ? [!xtermUrl() && "TERMAI_URL", !xtermKey() && "TERMAI_KEY"].filter(Boolean) : [];
    if (miss.length) return reply(sock, jid, msg, `❌ ${miss.join(" & ")} belum terbaca dari .env (restart bot setelah edit).`);
    if (!useEnergy(user, cost)) return reply(sock, jid, msg, `❌ Energi kamu kurang (butuh ${cost}). Cek dengan .energi`);
    try {
        await fn();
    } catch (e) {
        console.log("DOWNLOADER ERROR:", e.message);
        addEnergy(user, cost);
        await reply(sock, jid, msg, `❌ Gagal: ${e.message}\n_Energi dikembalikan._`);
    }
}

/* ambil 1 URL apa saja (tanpa filter domain) */
function anyUrl(text, msg) {
    return findUrl(text, msg, null);
}

/* kirim hasil yt-dlp (video/audio) dari link apa pun */
async function sendYt(sock, jid, msg, url, mode = "video") {
    const name = clean(decodeURIComponent((url.split("/").filter(Boolean).pop() || "media")).split("?")[0]);
    if (mode === "audio") {
        const res = await ytdlp.downloadAudio(url);
        const buf = ytdlp.readAndClean(res);
        if (!buf || !buf.length) throw new Error("File kosong");
        const ext = res.ext || "m4a";
        await sock.sendMessage(jid, {
            audio: buf, mimetype: ytdlp.mimeFor(ext, "audio"), fileName: `${name}.${ext}`
        }, { quoted: msg });
        return;
    }
    const res = await ytdlp.downloadVideo(url);
    const buf = ytdlp.readAndClean(res);
    if (!buf || !buf.length) throw new Error("File kosong");
    const ext = res.ext || "mp4";
    await sock.sendMessage(jid, {
        video: buf, mimetype: "video/mp4", fileName: `${name}.${ext}`,
        caption: "> Video tidak bisa diputar? Reply video ini dengan *.fixvideo*"
    }, { quoted: msg });
}

/* ambil gambar utama (og:image) dari sebuah halaman */
async function ogImage(url) {
    const res = await fetch(url, {
        redirect: "follow",
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36" },
        signal: AbortSignal.timeout(25000)
    });
    const html = await res.text();
    const m = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html)
        || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html);
    if (!m) throw new Error("gambar tidak ditemukan di halaman");
    return m[1].replace(/&amp;/g, "&");
}

function adCard(title, body, thumb, large = true) {
    return {
        externalAdReply: {
            title, body,
            thumbnailUrl: thumb,
            sourceUrl: "https://github.com/Rifza123",
            renderLargerThumbnail: large,
            mediaType: 1
        }
    };
}

/* ================= YouTube via yt-dlp ================= */

async function ytFind(query) {
    const items = [];
    if (/^https?:\/\//i.test(query)) {
        const info = await ytdlp.getInfo(query);
        items.push(info);
        return items;
    }
    const info = await ytdlp.getInfo(query);
    items.push(info);
    return items;
}

async function ytsearch(sock, jid, msg, user, query) {
    if (!query) return reply(sock, jid, msg, "❌ Masukkan judul/kata kunci.\nContoh: .ytsearch lagu favorit");
    await paid(sock, jid, msg, user, 2, async () => {
        const item = (await ytFind(query))[0];
        const dur = Math.floor((item.duration || 0) / 60) + ":" + pad((item.duration || 0) % 60);
        const t = `*🔍 YOUTUBE SEARCH*\n\n*1. ${item.title}*\n• Durasi: ${dur}\n• Channel: ${item.uploader}\n• Link: ${item.url}\n\n_Download: .ytmp3 / .ytmp4 / .play <judul>_`;
        await reply(sock, jid, msg, t.trim());
    }, false);
}

async function ytdl(sock, jid, msg, user, cmd, query) {
    if (!query) return reply(sock, jid, msg, `❌ Sertakan url/judul videonya!\nContoh: .${cmd} https://youtu.be/...`);
    await paid(sock, jid, msg, user, 2, async () => {
        await reply(sock, jid, msg, "🔍 Searching...");
        const item = (await ytFind(query))[0];

        const isVideo = cmd === "ytmp4";
        await reply(sock, jid, msg, `⏳ Downloading *${item.title}* (yt-dlp)...`);
        const res = isVideo ? await ytdlp.downloadVideo(item.url) : await ytdlp.downloadAudio(item.url);
        const buf = ytdlp.readAndClean(res);
        if (!buf || !buf.length) throw new Error("File kosong");

        const name = clean(item.title);
        const ext = res.ext || (isVideo ? "mp4" : "m4a");
        const mime = ytdlp.mimeFor(ext, isVideo ? "video" : "audio");
        if (isVideo) {
            if (buf.length > 55 * 1024 * 1024) {
                await sock.sendMessage(jid, {
                    document: buf, mimetype: "video/mp4", fileName: `${name}.${ext}`,
                    caption: `🎬 ${item.title}\n\n_File besar, dikirim sebagai dokumen._`
                }, { quoted: msg });
            } else {
                await sock.sendMessage(jid, {
                    video: buf,
                    mimetype: "video/mp4",
                    fileName: `${name}.${ext}`,
                    caption: `${item.title}\n\n> Video tidak bisa diputar? Reply video ini dengan *.fixvideo*`,
                    contextInfo: adCard("Title: " + item.title, "Channel: " + (item.uploader || "YouTube"), item.thumbnail, false)
                }, { quoted: msg });
            }
        } else if (cmd === "ytmp3") {
            await sock.sendMessage(jid, { document: buf, mimetype: mime, fileName: `${name}.${ext}`, caption: `🎵 ${item.title}` }, { quoted: msg });
        } else {
            await sock.sendMessage(jid, { audio: buf, mimetype: mime, fileName: `${name}.${ext}` }, { quoted: msg });
        }
    }, false);
}

/* generic downloader — link apa pun */
async function genericDl(sock, jid, msg, user, text, cmd, mode) {
    const url = anyUrl(text, msg);
    if (!url) return reply(sock, jid, msg, `❌ Sertakan link apa saja.\nContoh: .${cmd} https://...`);
    await paid(sock, jid, msg, user, 2, async () => {
        await reply(sock, jid, msg, "⏳ Downloading via yt-dlp...");
        await sendYt(sock, jid, msg, url, mode);
    }, false);
}

async function fixvideo(sock, jid, msg, user) {
    const q = getQuoted(msg)?.videoMessage;
    if (!q?.mediaKey) return reply(sock, jid, msg, "❌ Reply video yang tidak bisa diputar dengan *.fixvideo*");
    if ((q.seconds || 0) > 300) return reply(sock, jid, msg, "❌ Video terlalu panjang (maks 5 menit).");
    if (!useEnergy(user, 5)) return reply(sock, jid, msg, "❌ Energi kamu kurang (butuh 5).");
    const input = tmpFile("mp4"), output = tmpFile("mp4");
    try {
        const chunks = [];
        for await (const c of await downloadContentFromMessage(q, "video")) chunks.push(c);
        fs.writeFileSync(input, Buffer.concat(chunks));
        await runFfmpeg(["-y", "-loglevel", "error", "-i", input,
            "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-movflags", "+faststart", output], 180000);
        await sock.sendMessage(jid, { video: fs.readFileSync(output), mimetype: "video/mp4" }, { quoted: msg });
    } catch (e) {
        addEnergy(user, 5);
        await reply(sock, jid, msg, `❌ Gagal memperbaiki video: ${e.message}`);
    } finally {
        for (const f of [input, output]) { try { fs.unlinkSync(f); } catch {} }
    }
}

async function instagram(sock, jid, msg, user, text) {
    const url = anyUrl(text, msg);
    if (!url) return reply(sock, jid, msg, "❌ Sertakan link (atau reply pesan berisi link).");
    await paid(sock, jid, msg, user, 3, async () => {
        await reply(sock, jid, msg, "⏳ Downloading via yt-dlp...");
        let lastErr;
        try { await sendYt(sock, jid, msg, url, "video"); return; }
        catch (e) { lastErr = e; console.log("[IG] yt-dlp gagal:", e.message); }

        if (xtermUrl() && xtermKey()) {
            try {
                const f = await api("/api/downloader/instagram", { url });
                const info = `*!-======[ Instagram ]======-!*\n\nTitle: ${f.title}\nAccount: ${f.accountName}\nLikes: ${f.likes}\nComments: ${f.comments}\nPostTime: ${f.postingTime}\nPostUrl: ${f.postUrl}`;
                await sock.sendMessage(jid, { text: info, contextInfo: adCard(msg.pushName || "User", "Instagram Downloader", f.imageUrl) }, { quoted: msg });
                for (const c of (f.content || []).slice(0, 10)) {
                    try { await sock.sendMessage(jid, { [c.type]: { url: c.url } }, { quoted: msg }); }
                    catch (e) { console.log("IG send:", e.message); }
                }
                return;
            } catch (e) { console.log("[IG] API gagal:", e.message); }
        }
        throw lastErr || new Error("gagal mengunduh");
    }, false);
}

async function fetchJsonSafe(url, opts = {}) {
    const res = await fetch(url, {
        ...opts,
        headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept": "application/json, text/plain, */*",
            ...(opts.headers || {})
        },
        signal: AbortSignal.timeout(20000)
    });
    const text = await res.text();
    if (!text.trim().startsWith("{")) throw new Error(`Respon bukan JSON (HTTP ${res.status})`);
    return JSON.parse(text);
}

async function fetchTikTokData(url) {
    try {
        const j = await fetchJsonSafe("https://www.tikwm.com/api/", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ url, hd: "1" }).toString()
        });
        if (j?.code === 0 && j?.data) {
            const d = j.data;
            return {
                title: d.title,
                author: d.author?.nickname,
                likes: d.digg_count,
                comments: d.comment_count,
                video: d.hdplay || d.play,
                music: d.music,
                images: Array.isArray(d.images) ? d.images : []
            };
        }
    } catch (e) { console.log("[TT] tikwm gagal:", e.message); }

    try {
        const j = await fetchJsonSafe(`https://api.tiklydown.eu.org/api/download?url=${encodeURIComponent(url)}`);
        if (j?.video?.noWatermark || j?.images?.length) {
            return {
                title: j.title,
                author: j.author?.name,
                likes: j.stats?.likeCount,
                comments: j.stats?.commentCount,
                video: j.video?.noWatermark,
                music: j.music?.play_url,
                images: Array.isArray(j.images) ? j.images.map(x => x.url).filter(Boolean) : []
            };
        }
    } catch (e) { console.log("[TT] tiklydown gagal:", e.message); }

    return null;
}

async function tiktok(sock, jid, msg, user, text, cmd) {
    const url = anyUrl(text, msg);
    if (!url) return reply(sock, jid, msg, "❌ Sertakan link (atau reply pesan berisi link).");
    const audioOnly = /^(tiktokaudio|ttaudio|ttvn)$/.test(cmd);

    await paid(sock, jid, msg, user, 3, async () => {
        await reply(sock, jid, msg, audioOnly ? "🎵 Mengambil audio TikTok..." : "⏳ Mengambil data TikTok...");
        const d = await fetchTikTokData(url);

        if (!d) {
            return await sendYt(sock, jid, msg, url, audioOnly ? "audio" : "video");
        }

        if (audioOnly) {
            if (!d.music) return await sendYt(sock, jid, msg, url, "audio");
            let buf = await getBuffer(d.music);
            if (cmd === "ttvn") {
                try {
                    const inF = tmpFile("mp3"), outF = tmpFile("ogg");
                    fs.writeFileSync(inF, buf);
                    await runFfmpeg(["-y", "-loglevel", "error", "-i", inF, "-c:a", "libopus", "-b:a", "64k", "-vbr", "on", outF], 120000);
                    buf = fs.readFileSync(outF);
                    fs.unlinkSync(inF); fs.unlinkSync(outF);
                    await sock.sendMessage(jid, { audio: buf, mimetype: "audio/ogg; codecs=opus", ptt: true }, { quoted: msg });
                    return;
                } catch (e) {
                    console.log("[TT] voice note gagal, kirim audio biasa:", e.message);
                }
            }
            await sock.sendMessage(jid, { audio: buf, mimetype: "audio/mpeg", fileName: `${clean(d.title)}.mp3` }, { quoted: msg });
            return;
        }

        const caption = `*!-======[ TIKTOK ]======-!*\n\nTitle: ${d.title || "-"}\nAccount: ${d.author || "-"}\nLikes: ${d.likes || 0}\nComments: ${d.comments || 0}`;

        if (d.images.length) {
            await reply(sock, jid, msg, caption);
            for (const img of d.images.slice(0, 10)) {
                const buf = await getBuffer(img);
                await sock.sendMessage(jid, { image: buf }, { quoted: msg });
            }
            return;
        }

        if (!d.video) throw new Error("Video tidak ditemukan");
        const videoBuf = await getBuffer(d.video);
        await sock.sendMessage(jid, { video: videoBuf, mimetype: "video/mp4", caption }, { quoted: msg });
    }, false);
}

/* info track Spotify tanpa API key (pakai oEmbed publik) */
async function spotifyInfo(url) {
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`Spotify oEmbed HTTP ${res.status}`);
    const j = await res.json();
    return {
        title: j.title || "audio",
        author: j.author_name || "",
        thumb: j.thumbnail_url || ""
    };
}

async function spotify(sock, jid, msg, user, text) {
    const url = anyUrl(text, msg);
    const query = text.replace(/^\.[a-z]+\s*/i, "").trim();
    if (!url && !query) return reply(sock, jid, msg, "❌ Sertakan link Spotify atau judul lagu.\nContoh: .spotify https://open.spotify.com/track/...\n.spotify let down radiohead");

    await paid(sock, jid, msg, user, 3, async () => {
        let title = query, artist = "", thumb = "";

        if (url) {
            try {
                const info = await spotifyInfo(url);
                title = info.title;
                artist = info.author;
                thumb = info.thumb;
                await sock.sendMessage(jid, {
                    image: { url: thumb },
                    caption: `*!-======[ Spotify🎵 ]======-!*\n\nTrack: ${title}\nArtist: ${artist}\nLink: ${url}`
                }, { quoted: msg });
            } catch (e) {
                console.log("[SPOTIFY] oEmbed gagal:", e.message);
            }
        }

        await reply(sock, jid, msg, "🎵 Mencari audio & download...");
        const search = `${artist} ${title}`.trim();
        const found = await ytdlp.getInfo(search);
        await reply(sock, jid, msg, `⏳ Downloading *${found.title}*...`);
        const res = await ytdlp.downloadAudio(found.url);
        const buf = ytdlp.readAndClean(res);
        if (!buf || !buf.length) throw new Error("File kosong");
        const ext = res.ext || "m4a";
        await sock.sendMessage(jid, {
            audio: buf, mimetype: ytdlp.mimeFor(ext, "audio"), fileName: clean(title) + "." + ext
        }, { quoted: msg });
    }, false);
}

const why = e => {
    const c = e?.cause;
    const code = c?.code || c?.errno || c?.name;
    return [e?.message, code && `(${code}${c?.hostname ? " " + c.hostname : ""})`].filter(Boolean).join(" ");
};

async function fbApi(url) {
    const headers = {
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
        "Accept": "application/json, text/plain, */*"
    };
    const target = `https://api.nexadev.my.id/api/fb/?url=${encodeURIComponent(url)}`;
    let lastErr;
    for (let i = 0; i < 2; i++) {
        try {
            const res = await fetch(target, { headers, redirect: "follow", signal: AbortSignal.timeout(60000) });
            const body = await res.text();
            try { return JSON.parse(body); }
            catch {
                console.log("FB API non-JSON:", res.status, body.slice(0, 200).replace(/\s+/g, " "));
                lastErr = new Error(`API Facebook mengembalikan HTML (HTTP ${res.status}). Server sedang bermasalah/memblokir, coba lagi nanti.`);
            }
        } catch (e) {
            console.log("FB API fetch error:", e, e?.cause);
            lastErr = new Error(`Tidak bisa terhubung ke API Facebook: ${why(e)}`);
        }
        await new Promise(r => setTimeout(r, 1500));
    }
    throw lastErr;
}

async function facebook(sock, jid, msg, user, text) {
    const url = anyUrl(text, msg);
    if (!url) return reply(sock, jid, msg, "❌ Sertakan link Facebook (atau reply pesan berisi link).\nContoh: .fb https://www.facebook.com/share/r/xxxx");
    await paid(sock, jid, msg, user, 3, async () => {
        await reply(sock, jid, msg, "⏳ Downloading via yt-dlp...");
        try { await sendYt(sock, jid, msg, url, "video"); return; }
        catch (e) { console.log("[FB] yt-dlp gagal:", e.message); }

        await reply(sock, jid, msg, "🔁 Coba cara lain...");
        const json = await fbApi(url);
        if (!json?.status || !Array.isArray(json.data) || !json.data.length) {
            throw new Error(json?.message || "Video tidak ditemukan / link tidak valid");
        }
        const list = json.data.filter(v => v?.url);
        if (!list.length) throw new Error("Link download tidak tersedia");
        list.sort((x, y) => (/hd/i.test(y.quality) ? 1 : 0) - (/hd/i.test(x.quality) ? 1 : 0));

        let video, picked, lastErr;
        for (const v of list) {
            try {
                video = await getBuffer(v.url, 120000);
                picked = v;
                break;
            } catch (e) {
                console.log(`FB download ${v.quality} error:`, e, e?.cause);
                lastErr = e;
            }
        }
        if (!video) {
            throw new Error(`Gagal mengunduh video dari server Facebook: ${why(lastErr)}\n_Server bot sepertinya tidak bisa menjangkau fbcdn.net (coba ganti DNS/matikan IPv6)._`);
        }

        const caption = `*!-======[ FACEBOOK ]======-!*\n\nQuality: ${picked.quality}\n\n> Video tidak bisa diputar? Reply video ini dengan *.fixvideo*`;
        try {
            await sock.sendMessage(jid, { video, mimetype: "video/mp4", caption }, { quoted: msg });
        } catch (e) {
            console.log("FB send error:", e, e?.cause);
            throw new Error(`Gagal mengirim video: ${why(e)}`);
        }
    }, false);
}

async function pinterest(sock, jid, msg, user, text) {
    const raw = text.replace(/^\.(pin|pinterest)\s*/i, "");
    if (!raw.trim()) return reply(sock, jid, msg, "❌ Cari apa?\nContoh: .pin kucing lucu\n.pin kucing lucu --geser 5\n.pin https://id.pinterest.com/pin/xxxx");

    const link = anyUrl(text, msg);

    if (link) {
        await paid(sock, jid, msg, user, 2, async () => {
            await reply(sock, jid, msg, "⏳ Downloading dari link...");
            try { await sendYt(sock, jid, msg, link, "video"); return; }
            catch (e) { console.log("[PIN] yt-dlp gagal:", e.message); }
            const img = await ogImage(link);
            await sock.sendMessage(jid, { image: { url: img }, caption: "🔍 Pinterest" }, { quoted: msg });
        }, false);
        return;
    }

    if (!(xtermUrl() && xtermKey())) {
        return reply(sock, jid, msg, "❌ Pencarian Pinterest butuh API key.\nKirim link pin langsung, contoh:\n.pin https://id.pinterest.com/pin/123456");
    }

    const [qPart, geser] = raw.split(/--geser/i);
    const query = qPart.trim();
    const amount = Math.min(15, Math.max(1, parseInt(geser?.trim()) || 5));
    await paid(sock, jid, msg, user, 3, async () => {
        const data = await api("/api/search/pinterest-image", { query });
        if (!Array.isArray(data) || !data.length) throw new Error("Tidak ditemukan!");
        if (geser !== undefined) {
            for (const url of data.slice(0, amount)) {
                try { await sock.sendMessage(jid, { image: { url } }, { quoted: msg }); } catch { }
            }
        } else {
            const url = data[Math.floor(Math.random() * Math.min(10, data.length))];
            await sock.sendMessage(jid, { image: { url }, caption: `🔍 Pinterest: ${query}` }, { quoted: msg });
        }
    }, false);
}

async function handle(sock, msg, jid, user, text) {
    const m = /^\.([a-z0-9]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;
    const cmd = m[1].toLowerCase();
    const args = (m[2] || "").trim();

    switch (cmd) {
        case "ytmp3": case "ytm4a": case "ytmp4":
            await ytdl(sock, jid, msg, user, cmd, args); return true;
        case "ytsearch": case "yts": case "youtube": case "yt":
            await ytsearch(sock, jid, msg, user, args); return true;
        case "dl": case "dlvideo": case "dlv":
            await genericDl(sock, jid, msg, user, text, cmd, "video"); return true;
        case "dlmp3": case "dla": case "dlaudio":
            await genericDl(sock, jid, msg, user, text, cmd, "audio"); return true;
        case "twitter": case "x":
        case "threads": case "soundcloud": case "sc":
        case "reddit": case "twitch": case "vimeo": case "dailymotion": case "bilibili": case "douyin":
            await genericDl(sock, jid, msg, user, text, cmd, "video"); return true;
        case "fixvideo":
            await fixvideo(sock, jid, msg, user); return true;
        case "ig": case "instagram": case "instagramdl":
            await instagram(sock, jid, msg, user, text); return true;
        case "tt": case "tiktok": case "tiktokaudio": case "ttaudio": case "ttvn":
            await tiktok(sock, jid, msg, user, text, cmd); return true;
        case "fb": case "facebook": case "fbdl":
            await facebook(sock, jid, msg, user, text); return true;
        case "spotify":
            await spotify(sock, jid, msg, user, text); return true;
        case "pin": case "pinterest":
            await pinterest(sock, jid, msg, user, text); return true;
    }
    return false;
}

module.exports = {
    handle,
    menu: {
        title: "📥 *DOWNLOADER*", order: 25,
        items: [
            ".play / .playvn <judul atau link>",
            ".ytmp3/.ytm4a/.ytmp4 <judul atau link>",
            ".ytsearch <judul>",
            ".dl <link apa saja> — video",
            ".dlmp3 <link apa saja> — audio",
            ".ig / .tt / .fb / .twitter / .threads / .soundcloud <link>",
            ".spotify <link atau judul lagu>",
            ".pin <link pin> atau .pin <kata kunci>",
            ".fixvideo (reply video)"
        ]
    }
};
