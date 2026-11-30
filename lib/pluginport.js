const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { pathToFileURL } = require("url");

const SRC_DIR = path.join(__dirname, "..", "plugin_src");
const SHIM_DIR = path.join(SRC_DIR, "lib");

const TAG_TITLES = {
    downloader: "📥 *DOWNLOADER*",
    download: "📥 *DOWNLOADER*",
    tools: "🧰 *TOOLS*",
    tool: "🧰 *TOOLS*",
    game: "🎮 *GAME*",
    games: "🎮 *GAME*",
    ai: "🤖 *AI*",
    group: "📢 *GRUP*",
    grup: "📢 *GRUP*",
    maker: "🎨 *MAKER (STIKER)*",
    media: "🎵 *MEDIA*",
    converter: "🔄 *CONVERTER*",
    owner: "👑 *OWNER*",
    energi: "⚡ *ENERGI*",
    premium: "💎 *PREMIUM*",
    call: "📞 *CALL*",
    music: "🎶 *MUSIC RECOGNITION*",
    other: "💤 *LAINNYA*",
    lainnya: "💤 *LAINNYA*"
};

const TAG_RE = /^[a-z0-9_]{1,30}$/;
const CMD_RE = /^[a-z0-9_]+$/;

function tagTitle(tag) {
    const t = String(tag || "").toLowerCase();
    return TAG_TITLES[t] || `📦 *${t.toUpperCase()}*`;
}

function categoryTag(code) {
    const c = /\bcategory\s*:\s*['"`]([a-z0-9_ ]+)['"`]/i.exec(code)?.[1]?.toLowerCase().trim();
    return c && TAG_TITLES[c] ? c : "tools";
}

function parseInstallArgs(raw) {
    const out = { lib: false, name: "", cmds: [], tag: "" };
    let rest = String(raw || "");
    rest = rest.replace(/--cmd(?:=|\s+)(\S+)/i, (_, v) => {
        out.cmds = v.split(",").map(c => c.trim().replace(/^[.!#/]/, "").toLowerCase()).filter(c => CMD_RE.test(c));
        return "";
    });
    rest = rest.replace(/--tag(?:=|\s+)(\S+)/i, (_, v) => {
        out.tag = v.trim().toLowerCase();
        return "";
    });
    const tokens = rest.trim().split(/\s+/).filter(Boolean);
    if (tokens[0] && tokens[0].toLowerCase() === "lib") { out.lib = true; tokens.shift(); }
    out.name = tokens[0] || "";
    return out;
}

function detectForeign(code) {
    if (/\bev\.on\s*\(/.test(code)) return null;
    if (/module\.exports\s*=/.test(code) && /\b(handle|onMessage)\b/.test(code) && !/export\s+default/.test(code)) return null;
    if (/(export\s+default|module\.exports\s*=)\s*\{[\s\S]*?\bcommand\s*:[\s\S]*?\brun\b/.test(code)) return "plugin";
    if (/\bhandler\.(command|help|tags)\b/.test(code) && /(export\s+default\s+handler|module\.exports\s*=\s*handler)/.test(code)) return "handler";
    return null;
}

const LIT = "(\\[[\\s\\S]*?\\]|'[^'\\n]*'|\"[^\"\\n]*\"|`[^`\\n]*`|\\/(?:\\\\.|[^\\/\\n])+\\/[a-z]*)";

function parseCmdLiteral(raw) {
    const out = new Set();
    if (raw.startsWith("/")) {
        const src = raw.replace(/^\/|\/[a-z]*$/g, "").replace(/^\^|\$$/g, "").replace(/\(\?:/g, "(");
        src.replace(/[()]/g, "").split("|").forEach(c => /^[a-z0-9_]+$/i.test(c) && out.add(c.toLowerCase()));
    } else {
        for (const s of raw.matchAll(/(['"`])([^'"`\n]+)\1/g)) out.add(s[2].trim().toLowerCase());
        if (!raw.startsWith("[") && !out.size) out.add(raw.replace(/['"`]/g, "").toLowerCase());
    }
    return [...out].filter(c => CMD_RE.test(c));
}

function foreignCommands(kind, code) {
    if (kind === "handler") {
        const m = new RegExp("handler\\.command\\s*=\\s*" + LIT).exec(code);
        return m ? parseCmdLiteral(m[1]) : [];
    }
    const out = new Set();
    for (const key of ["command", "hidden", "alias", "aliases"]) {
        const m = new RegExp("\\b" + key + "\\s*:\\s*" + LIT).exec(code);
        if (m) parseCmdLiteral(m[1]).forEach(c => out.add(c));
    }
    return [...out];
}

const SHIMS = {
    "Request.mjs": `const TIMEOUT = Number(process.env.REQUEST_TIMEOUT) || 60000;

export async function request(url, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(res.statusText || 'HTTP ' + res.status);
    }
    const type = res.headers.get('content-type') || '';
    if (/^(audio|image|video)/.test(type) || type.includes('octet')) return Buffer.from(await res.arrayBuffer());
    if (type.startsWith('text')) return await res.text();
    return await res.json();
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error('Request timeout after ' + TIMEOUT + 'ms');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const api = (base) => (path = '', params = {}, options) =>
  request(base + path + '?' + new URLSearchParams(params), options);

export const nexray = api(process.env.NEXRAY_BASE ? process.env.NEXRAY_BASE.replace(/[/]*$/, '/') : 'https://api.nexray.web.id/');
export const deline = api('https://api.deline.web.id/');
export const faa = api('https://api-faa.my.id/faa/');
export const nekolabs = api('https://rynekoo-api.hf.space/');
export const zenzxz = api('https://api.zenzxz.my.id/');
export const fetchJson = (url, options) => request(url, options);
`,
    "Scraper.mjs": `const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36';

const sniffType = (b) => {
  const h = b.subarray(0, 16);
  const s = (o, t) => h.toString('latin1', o, o + t.length) === t;
  if (h[0] === 0x89 && s(1, 'PNG')) return { ext: 'png', mime: 'image/png' };
  if (h[0] === 0xff && h[1] === 0xd8) return { ext: 'jpg', mime: 'image/jpeg' };
  if (s(0, 'GIF8')) return { ext: 'gif', mime: 'image/gif' };
  if (s(0, 'RIFF') && s(8, 'WEBP')) return { ext: 'webp', mime: 'image/webp' };
  if (s(4, 'ftyp')) return { ext: 'mp4', mime: 'video/mp4' };
  if (h[0] === 0x1a && h[1] === 0x45) return { ext: 'webm', mime: 'video/webm' };
  if (s(0, 'OggS')) return { ext: 'ogg', mime: 'audio/ogg' };
  if (s(0, 'ID3') || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0)) return { ext: 'mp3', mime: 'audio/mpeg' };
  return { ext: 'bin', mime: 'application/octet-stream' };
};

const needBuffer = (b) => {
  if (!Buffer.isBuffer(b)) throw new TypeError('Invalid input type, expects buffer');
};

const send = async (url, init) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000), ...init });
  if (!res.ok) throw new Error(res.statusText || 'HTTP ' + res.status);
  return res;
};

const formOf = (buf, field, extra = {}) => {
  const { ext, mime } = sniffType(buf);
  const f = new FormData();
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  f.append(field, new Blob([buf], { type: mime }), Date.now() + '.' + ext);
  return f;
};

const textUpload = async (url, buf, extra) => {
  needBuffer(buf);
  const res = await send(url, { method: 'POST', headers: { 'User-Agent': UA }, body: formOf(buf, 'fileToUpload', extra) });
  const out = (await res.text()).trim();
  if (!/^https?:/.test(out)) throw new Error('Invalid response');
  return out;
};

const jsonUpload = async (url, buf) => {
  needBuffer(buf);
  const res = await send(url, { method: 'POST', headers: { 'User-Agent': UA }, body: formOf(buf, 'files[]') });
  const out = (await res.json())?.files?.[0]?.url;
  if (!out) throw new Error('Invalid response');
  return String(out).trim();
};

export const catbox = (buf) => textUpload('https://catbox.moe/user/api.php', buf, { reqtype: 'fileupload' });
export const litterbox = (buf) => textUpload('https://litterbox.catbox.moe/resources/internals/api.php', buf, { reqtype: 'fileupload', time: '72h' });
export const uguu = (buf) => jsonUpload('https://uguu.se/upload.php', buf);
export const quax = (buf) => jsonUpload('https://qu.ax/upload.php', buf);
export const puticu = async (buf) => {
  needBuffer(buf);
  const res = await send('https://put.icu/upload/', { method: 'PUT', headers: { Accept: 'application/json', 'Content-Type': sniffType(buf).mime }, body: buf });
  const json = await res.json();
  const out = json?.direct_url || json?.url;
  if (!out) throw new Error('Invalid response');
  return String(out).trim();
};
`,
    "Utilities.mjs": `export const isURL = (s) => {
  try {
    const u = new URL(String(s ?? '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const isMimeImage = (m) => typeof m === 'string' && m.startsWith('image');
export const isMimeVideo = (m) => typeof m === 'string' && m.startsWith('video');
export const isMimeAudio = (m) => typeof m === 'string' && m.startsWith('audio');
export const isMimeGif = (m) => typeof m === 'string' && m.endsWith('gif');
export const isMimeWebP = (m) => typeof m === 'string' && m.endsWith('webp');
export const toArray = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v : []);
export const randomValue = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const shuffleArray = (arr) => {
  if (!Array.isArray(arr)) return [arr];
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};
export const toTitleCase = (s = '') => String(s).replace(/\\b\\w/g, (c) => c.toUpperCase());
export const formatNumber = (n) => Number(n).toLocaleString('en-US');
export const formatSize = (bytes) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = Number(bytes) || 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i ? v.toFixed(1) : v) + ' ' + units[i];
};
export const fetchAsBuffer = async (src) => {
  if (Buffer.isBuffer(src)) return src;
  if (typeof src !== 'string') return null;
  if (isURL(src)) {
    const res = await fetch(src);
    if (!res.ok) throw new Error(res.statusText || 'HTTP ' + res.status);
    return Buffer.from(await res.arrayBuffer());
  }
  return (await import('fs/promises')).readFile(src);
};
`
};

function rewriteLibImports(code) {
    const needed = new Set();
    const out = code.replace(/(['"`])(?:\.\.?\/)+lib\/([A-Za-z0-9_.-]+?)(?:\.m?js)?\1/g, (_, q, n) => {
        needed.add(n);
        return `${q}./lib/${n}.mjs${q}`;
    });
    return { code: out, needed: [...needed] };
}

function writeShims(needed) {
    const written = [];
    for (const n of needed) {
        const file = `${n}.mjs`;
        const target = path.join(SHIM_DIR, file);
        if (SHIMS[file] && !fs.existsSync(target)) {
            fs.mkdirSync(SHIM_DIR, { recursive: true });
            fs.writeFileSync(target, SHIMS[file]);
            written.push(target);
        }
    }
    return written;
}

function checkSyntax(code, ext) {
    return new Promise(resolve => {
        const tmp = path.join(os.tmpdir(), `hori_check_${process.pid}_${Date.now()}.${ext}`);
        fs.writeFileSync(tmp, code);
        execFile(process.execPath, ["--check", tmp], { timeout: 15000 }, (err, _o, stderr) => {
            try { fs.rmSync(tmp, { force: true }); } catch {}
            if (!err) return resolve(null);
            const lines = String(stderr || err.message).split("\n").map(l => l.trim()).filter(Boolean);
            const where = lines.find(l => /:\d+$/.test(l))?.match(/:(\d+)$/)?.[1];
            const msg = lines.find(l => /Error:/.test(l)) || lines[0] || "Syntax error";
            resolve(`${msg}${where ? ` (baris ${where})` : ""}`);
        });
    });
}

async function probeSource(kind, file, ext) {
    let obj;
    if (ext === "mjs") {
        const mod = await import(pathToFileURL(file).href + "?probe=" + Date.now());
        obj = mod.default ?? mod;
    } else {
        delete require.cache[file];
        const mod = require(file);
        obj = typeof mod === "function" ? mod : (mod?.default ?? mod);
    }
    const ok = kind === "handler" ? typeof obj === "function" : typeof obj?.run === "function";
    if (!ok) throw new Error(kind === "handler" ? "export handler bukan fungsi" : "plugin tidak punya fungsi run");
}

const WRAPPER = String.raw`const path = require("path");
const { pathToFileURL } = require("url");
const { data } = require("../lib/data");
const { ensureUser } = require("../lib/energy");
const {
    isOwner, isGroup, isGroupAdmin, isBotAdmin, getGroupMetadata,
    getMentionedJids, getQuoted, getContextInfo, getQuotedParticipant
} = require("../lib/utils");
const { unwrap, downloadMedia, canDownload } = require("../lib/mediaUtil");
const { isPremium } = require("../lib/premium");

const SRC = path.join(__dirname, "..", "plugin_src", "__SRC_FILE__");
const CMDS = __CMDS__;
const KIND = "__KIND__";
const ESM = __ESM__;
const PREFIX = (process.env.PREFIX || ".").trim() || ".";
const TYPES = { imageMessage: "image", videoMessage: "video", audioMessage: "audio", stickerMessage: "sticker", documentMessage: "document" };
const MEDIA_TYPES = [
    [/\.(mp4|mov|webm|mkv)(\?|$)/i, "video"],
    [/\.(jpe?g|png|webp|gif)(\?|$)/i, "image"],
    [/\.(mp3|m4a|ogg|opus|wav)(\?|$)/i, "audio"]
];

const sniff = (b) => {
  const h = b.subarray(0, 16);
  const s = (o, t) => h.toString("latin1", o, o + t.length) === t;
  if (h[0] === 0x89 && s(1, "PNG")) return ["image", "image/png"];
  if (h[0] === 0xff && h[1] === 0xd8) return ["image", "image/jpeg"];
  if (s(0, "GIF8")) return ["image", "image/gif"];
  if (s(0, "RIFF") && s(8, "WEBP")) return ["image", "image/webp"];
  if (s(4, "ftyp")) return ["video", "video/mp4"];
  if (h[0] === 0x1a && h[1] === 0x45) return ["video", "video/webm"];
  if (s(0, "OggS")) return ["audio", "audio/ogg"];
  if (s(0, "ID3") || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0)) return ["audio", "audio/mpeg"];
  return ["document", "application/octet-stream"];
};

async function load() {
    let obj;
    if (ESM) {
        const mod = await import(pathToFileURL(SRC).href + "?v=" + Date.now());
        obj = mod.default ?? mod;
    } else {
        delete require.cache[SRC];
        const mod = require(SRC);
        obj = typeof mod === "function" ? mod : (mod.default ?? mod);
    }
    if (KIND === "plugin") return { meta: obj, fn: typeof obj?.run === "function" ? (...a) => obj.run(...a) : null };
    return { meta: obj, fn: typeof obj === "function" ? obj : null };
}

function ownMedia(msg) {
    const m = unwrap(msg.message);
    for (const key of Object.keys(TYPES)) {
        if (canDownload(m[key])) return { type: TYPES[key], content: m[key] };
    }
    return null;
}

function quotedInfo(msg, jid) {
    const raw = getQuoted(msg);
    if (!raw) return null;
    const inner = unwrap(raw);
    const key = Object.keys(inner)[0] || "";
    const content = inner[key];
    const body = typeof content === "string" ? content : (content?.text || content?.caption || inner.conversation || "");
    const id = getContextInfo(msg)?.stanzaId || "";
    const sender = getQuotedParticipant(msg) || "";
    return {
        key: { remoteJid: jid, fromMe: false, id, participant: sender },
        message: raw,
        id,
        chat: jid,
        sender,
        type: key,
        msg: typeof content === "object" && content ? content : {},
        body,
        text: body,
        mentionedJid: content?.contextInfo?.mentionedJid || [],
        download: TYPES[key] && canDownload(content) ? () => downloadMedia({ type: TYPES[key], content }) : null
    };
}

async function handle(sock, msg, jid, user, text) {
    const raw = String(text || "").trim();
    if (!raw.startsWith(PREFIX)) return false;
    const mm = /^([A-Za-z0-9_]+)(?:\s+([\s\S]*))?$/.exec(raw.slice(PREFIX.length));
    if (!mm) return false;
    const command = mm[1].toLowerCase();
    if (!CMDS.includes(command)) return false;
    const q = (mm[2] || "").trim();

    const { meta, fn } = await load();
    if (!fn) throw new Error("fungsi run/handler tidak ditemukan di file sumber");

    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });
    const owner = isOwner(user);
    const inGroup = isGroup(jid);
    if ((meta.owner || meta.rowner) && !owner) { await say("❌ Khusus owner."); return true; }
    if ((meta.group || meta.isGroup) && !inGroup) { await say("❌ Fitur ini hanya bisa digunakan di grup."); return true; }
    if (meta.private && inGroup) { await say("❌ Fitur ini hanya bisa digunakan di chat pribadi."); return true; }
    if (meta.premium && !isPremium(user, msg)) { await say("❌ Fitur ini khusus premium."); return true; }
    const isAdmin = inGroup ? await isGroupAdmin(sock, jid, user) : false;
    const botAdmin = inGroup && meta.botAdmin ? await isBotAdmin(sock, jid) : false;
    if (meta.admin && !isAdmin) { await say("❌ Fitur ini hanya bisa digunakan oleh admin grup."); return true; }
    if (meta.botAdmin && !botAdmin) { await say("❌ Jadikan bot admin grup dulu."); return true; }

    const quotedOpt = quoted => ({ quoted: quoted || msg });
    const conn = Object.create(sock);
    conn.reply = (j, t, quoted, opts = {}) => sock.sendMessage(j, { text: t, ...opts }, quotedOpt(quoted));
    conn.sendMessage = async (j, content, opts) => {
        if (!Array.isArray(content?.album)) return sock.sendMessage(j, content, opts);
        const items = content.album.filter(Boolean).map(it => (it.video && !it.mimetype ? { ...it, mimetype: "video/mp4" } : it));
        console.log("[plugin-port] album " + command + ": " + items.map(i => Object.keys(i)[0]).join(", "));
        if (items.length === 1) return sock.sendMessage(j, items[0], opts);
        try {
            return await sock.sendMessage(j, { ...content, album: items }, opts);
        } catch (e) {
            console.log("[plugin-port] album bawaan gagal (" + (e?.message || e) + "), kirim satu per satu");
        }
        let last;
        const failed = [];
        for (const [i, item] of items.entries()) {
            try { last = await sock.sendMessage(j, item, opts); }
            catch (e) { failed.push("#" + (i + 1) + " " + Object.keys(item)[0] + ": " + (e?.message || e)); }
        }
        if (failed.length) await say("⚠️ Sebagian media gagal dikirim:\n" + failed.join("\n"));
        return last;
    };
    conn.profilePicture = async j => {
        try { return await sock.profilePictureUrl(j, "image"); }
        catch { return "https://ui-avatars.com/api/?size=256&name=User"; }
    };
    conn.sendMedia = async (j, url, caption = "", quoted, opts = {}) => {
        if (Buffer.isBuffer(url)) {
            const [kind, mimetype] = sniff(url);
            const content = kind === "document" ? { document: url, mimetype, fileName: "file", caption } : { [kind]: url, mimetype, caption };
            return sock.sendMessage(j, content, quotedOpt(quoted));
        }
        const hit = MEDIA_TYPES.find(([re]) => re.test(String(url)));
        let type = hit?.[1];
        if (!type) {
            const ct = (await fetch(url, { method: "HEAD" }).then(r => r.headers.get("content-type")).catch(() => "")) || "";
            type = ct.startsWith("video") ? "video" : ct.startsWith("image") ? "image" : ct.startsWith("audio") ? "audio" : "document";
        }
        const body = type === "document"
            ? { document: { url }, mimetype: "application/octet-stream", fileName: "file", caption }
            : { [type]: { url }, caption, ...(type === "video" ? { mimetype: "video/mp4" } : {}) };
        return sock.sendMessage(j, body, quotedOpt(quoted));
    };
    conn.sendFile = (j, file, name, caption = "", quoted) =>
        sock.sendMessage(j, { document: Buffer.isBuffer(file) ? file : { url: file }, fileName: name, mimetype: "application/octet-stream", caption }, quotedOpt(quoted));

    const own = ownMedia(msg);
    const quoted = quotedInfo(msg, jid);
    const args = q.split(/\s+/).filter(Boolean);
    const m = {
        key: msg.key,
        message: msg.message,
        id: msg.key?.id,
        chat: jid,
        sender: user,
        fromMe: Boolean(msg.key?.fromMe),
        isGroup: inGroup,
        isPrivate: !inGroup,
        pushName: msg.pushName || "User",
        body: raw,
        prefix: PREFIX,
        command,
        text: q,
        args,
        msg: unwrap(msg.message),
        type: Object.keys(unwrap(msg.message))[0] || "",
        mentionedJid: getMentionedJids(msg),
        quoted,
        reply: (t, opts = {}) => sock.sendMessage(jid, { text: typeof t === "string" ? t : JSON.stringify(t, null, 2), ...opts }, { quoted: msg }),
        react: emoji => sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }),
        download: own ? () => downloadMedia(own) : quoted?.download || null
    };

    const groupMetadata = inGroup && (meta.admin || meta.botAdmin) ? await getGroupMetadata(sock, jid) : null;
    await fn(m, {
        sock: conn,
        conn,
        user: ensureUser(user) || {},
        group: {},
        setting: { prefixes: [PREFIX] },
        db: undefined,
        store: undefined,
        body: raw,
        groupMetadata,
        isOwner: owner,
        isPartner: owner,
        isPremium: isPremium(user, msg),
        isBanned: false,
        isAdmin,
        isBotAdmin: botAdmin,
        isPrefix: PREFIX,
        usedPrefix: PREFIX,
        command,
        text: q,
        args
    });
    return true;
}

module.exports = {
    handle,
    menu: { title: __TITLE__, order: 100, items: CMDS.map(c => PREFIX + c) }
};
`;

function buildWrapper({ srcFile, cmds, kind, ext, tag }) {
    return WRAPPER
        .replace("__SRC_FILE__", srcFile)
        .replace("__CMDS__", JSON.stringify(cmds))
        .replace("__KIND__", kind)
        .replace("__ESM__", String(ext === "mjs"))
        .replace("__TITLE__", JSON.stringify(tagTitle(tag)));
}

module.exports = {
    SRC_DIR, SHIM_DIR, TAG_RE, CMD_RE,
    tagTitle, categoryTag, parseInstallArgs, detectForeign, foreignCommands,
    rewriteLibImports, writeShims, checkSyntax, probeSource, buildWrapper
};
