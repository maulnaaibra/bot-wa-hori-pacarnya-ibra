const path = require("path");
const { pathToFileURL } = require("url");
const { data } = require("../lib/data");
const { ensureUser } = require("../lib/energy");
const {
    isOwner, isGroup, isGroupAdmin, isBotAdmin, getGroupMetadata,
    getMentionedJids, getQuoted, getContextInfo, getQuotedParticipant
} = require("../lib/utils");
const { unwrap, downloadMedia, canDownload } = require("../lib/mediaUtil");
const { isPremium } = require("../lib/premium");

const SRC = path.join(__dirname, "..", "plugin_src", "fake-ttcomment.mjs");
const CMDS = ["fakettcomment"];
const KIND = "plugin";
const ESM = true;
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
    menu: { title: "🎨 *MAKER (STIKER)*", order: 100, items: CMDS.map(c => PREFIX + c) }
};
