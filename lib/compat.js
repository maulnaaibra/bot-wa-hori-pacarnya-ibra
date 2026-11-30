const fs   = require("fs");
const path = require("path");

const { isOwner, isGroup, isBotAdmin, getGroupMetadata, getMentionedJids, getQuotedParticipant, jidNumber } = require("./utils");
const { useEnergy, addEnergy } = require("./energy");
const { findMedia, downloadMedia, unwrap } = require("./mediaUtil");
const { downloadContentFromMessage, areJidsSameUser } = require("./baileys");

const PREFIX = (process.env.PREFIX || ".").trim() || ".";
const SHIM = "hori-shim:";
const BAILEYS_ALIAS = /^(@?[\w.-]*\/)?[\w.-]*baileys[\w.-]*$/i;

function missingModule(name, err) {
    const fail = () => { throw new Error(`Modul "${name}" belum terpasang. Jalankan: npm i ${name}\n(${String(err?.message || err).split("\n")[0]})`); };
    const make = () => new Proxy(function () {}, {
        get: (_, k) => (k === "then" ? undefined : k === Symbol.toPrimitive ? () => `[modul ${name} tidak ada]` : make()),
        apply: fail, construct: fail
    });
    return make();
}

async function catbox(input) {
    const buf = Buffer.isBuffer(input) ? input : fs.readFileSync(String(input));
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append("fileToUpload", new Blob([buf]), "file.bin");
    const res = await fetch("https://catbox.moe/user/api.php", { method: "POST", body: form, signal: AbortSignal.timeout(60000) });
    const out = (await res.text()).trim();
    if (!/^https?:\/\//.test(out)) throw new Error("Upload catbox gagal: " + out.slice(0, 120));
    return out;
}

const SHIM_MODULES = {
    "catbox.js":     () => ({ catbox }),
    "cdn.termai.js": () => { const { termaiCdn } = require("./termaiCdn"); return { TermaiCdn: termaiCdn, termaiCdn }; },
    "nanobanana.js": () => ({ magicEraser: async () => { throw new Error("magicEraser tidak tersedia di Hori"); } })
};

let installed = false;
function installGlobals() {
    if (installed) return;
    installed = true;
    const def = (name, fn) => {
        if (Object.prototype.hasOwnProperty.call(String.prototype, name)) return;
        Object.defineProperty(String.prototype, name, { value: fn, writable: true, configurable: true, enumerable: false });
    };
    def("import", function () {
        const name = String(this);
        if (BAILEYS_ALIAS.test(name)) return require("./baileys");
        try { return require(name); }
        catch (e) {
            if (e.code === "MODULE_NOT_FOUND" || e.code === "ERR_MODULE_NOT_FOUND") return missingModule(name, e);
            throw e;
        }
    });
    def("r", function () {
        const p = String(this);
        if (p.startsWith(SHIM)) {
            const f = SHIM_MODULES[p.slice(SHIM.length)];
            if (f) return Promise.resolve(f());
            return Promise.reject(new Error(`Modul bantu "${p.slice(SHIM.length)}" tidak tersedia di Hori`));
        }
        try { return Promise.resolve(require(path.resolve(p))); }
        catch (e) { return Promise.reject(e); }
    });
    if (!Array.isArray(global.fol)) global.fol = [SHIM, SHIM, SHIM, SHIM];
}

function quotedContent(msg) {
    const m = unwrap(msg.message);
    const ctx = Object.values(m).find(v => v && typeof v === "object" && v.contextInfo)?.contextInfo;
    return ctx || null;
}

const MEDIA_KEYS = { imageMessage: "image", videoMessage: "video", stickerMessage: "sticker", audioMessage: "audio", documentMessage: "document" };

function buildQuoted(msg, jid) {
    const ctx = quotedContent(msg);
    if (!ctx?.quotedMessage) return null;
    const message = unwrap(ctx.quotedMessage);
    const typeKey = Object.keys(message).find(k => MEDIA_KEYS[k]);
    const content = typeKey ? message[typeKey] : null;
    const textNode = message.conversation ? { text: message.conversation } : message.extendedTextMessage;
    const q = {
        stanzaId: ctx.stanzaId,
        sender: ctx.participant || jid,
        key: { remoteJid: jid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
        message,
        msg: content || textNode || {},
        mimetype: content?.mimetype || "",
        text: textNode?.text || content?.caption || "",
        type: typeKey || Object.keys(message)[0]
    };
    q.download = async () => {
        if (!content || !typeKey) throw new Error("Pesan yang di-reply bukan media");
        const chunks = [];
        for await (const c of await downloadContentFromMessage(content, MEDIA_KEYS[typeKey])) chunks.push(c);
        const buf = Buffer.concat(chunks);
        if (!buf.length) throw new Error("Media kosong / gagal diunduh");
        return buf;
    };
    return q;
}

function buildCht(sock, msg, jid, user, text, cmd, q) {
    const quoted = buildQuoted(msg, jid);
    const cht = Object.assign({}, msg, {
        id: jid,
        sender: user,
        key: msg.key,
        message: msg.message,
        pushName: msg.pushName,
        pushname: msg.pushName,
        name: msg.pushName,
        prefix: PREFIX,
        cmd,
        q,
        text,
        isGroup: isGroup(jid),
        quoted,
        mention: getMentionedJids(msg),
        mentions: getMentionedJids(msg)
    });
    cht.reply = async (content, opts = {}) => {
        const body = typeof content === "string" ? { text: content } : content;
        return sock.sendMessage(jid, body, { quoted: msg, ...opts });
    };
    cht.edit = async (content, key) => {
        const body = typeof content === "string" ? { text: content } : content;
        return sock.sendMessage(jid, { ...body, edit: key || msg.key });
    };
    cht.download = async () => {
        const media = findMedia(msg, Object.values(MEDIA_KEYS));
        if (!media) throw new Error("Media tidak ditemukan");
        return downloadMedia(media);
    };
    return cht;
}

function buildExp(sock) {
    const extra = {
        get number() { return sock.user?.id; },
        func: {},
        store: {}
    };
    return new Proxy(sock, {
        get(t, k) { return k in extra ? extra[k] : t[k]; },
        set(t, k, v) { t[k] = v; return true; },
        has(t, k) { return k in extra || k in t; }
    });
}

function dummyCht() {
    const n = async () => {};
    return { id: "", sender: "", key: {}, reply: n, edit: n, q: "", prefix: PREFIX, quoted: null, mention: [] };
}

/* ---------- jalankan satu perintah ---------- */
const arr = v => (v == null ? [] : [].concat(v));

async function runEntry(entry, ctx) {
    const { sock, msg, jid, user, cht, Exp } = ctx;
    const o = entry.opts;
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    if (o.isOwner && !isOwner(user)) { await say("❌ Perintah ini khusus owner."); return; }
    if (o.isGroup && !isGroup(jid)) { await say("❌ Perintah ini hanya bisa dipakai di grup."); return; }
    if (o.isAdmin) {
        const { isGroupAdmin } = require("./utils");
        if (!(await isGroupAdmin(sock, jid, user))) { await say("❌ Fitur ini hanya bisa digunakan oleh admin grup."); return; }
    }
    if (o.isBotAdmin && !(await isBotAdmin(sock, jid))) { await say("❌ Jadikan bot admin grup dulu."); return; }
    if (o.premium) {
        const { requirePremium } = require("./premium");
        if (!(await requirePremium(sock, msg, jid, user))) return;
    }

    let media;
    if (o.media) {
        const types = arr(o.media.type || o.media.types).filter(t => Object.values(MEDIA_KEYS).includes(t));
        const found = findMedia(msg, types.length ? types : Object.values(MEDIA_KEYS));
        if (!found) {
            if (o.media.msg) { await say(o.media.msg); return; }
        } else {
            try { media = await downloadMedia(found); }
            catch (e) { await say(`❌ Gagal mengunduh media: ${e.message}`); return; }
        }
    }

    const cost = Number(o.energy) || 0;
    if (cost > 0 && !isOwner(user) && !useEnergy(user, cost)) {
        await say(`❌ Energi kamu kurang (butuh ${cost}). Cek dengan .energi`);
        return;
    }
    try {
        await entry.fn({ cht, Exp, sock, media, ev: ctx.ev, text: cht.q, args: cht.q });
    } catch (e) {
        console.log(`COMPAT ERROR [.${cht.cmd}]:`, e);
        if (cost > 0 && !isOwner(user)) addEnergy(user, cost);
        const pkg = /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(e?.code || "") && /(?:package|module) ['"]([^'"]+)['"]/i.exec(e.message)?.[1];
        const why = pkg && !pkg.startsWith(".") ? `Modul "${pkg}" belum terpasang.\nJalankan: npm i ${pkg}\nlalu restart bot.` : String(e?.message || e).slice(0, 300);
        await say(`❌ Gagal menjalankan .${cht.cmd}\n\n• Error:\n${why}${cost > 0 && !isOwner(user) ? "\n\n_Energi dikembalikan._" : ""}`).catch(() => {});
    }
}

const SECTIONS = {
    energi:   ["⚡ *ENERGI*", 10],
    media:    ["🎵 *MEDIA*", 20],
    downloader: ["📥 *DOWNLOADER*", 25],
    maker:    ["🎨 *MAKER (STIKER)*", 30],
    converter: ["🔄 *CONVERTER*", 35],
    tools:    ["🧰 *TOOLS*", 36],
    grup:     ["📢 *GRUP*", 40],
    ai:       ["🤖 *AI*", 50],
    game:     ["🎮 *GAME*", 60],
    call:     ["📞 *CALL*", 60],
    lainnya:  ["💤 *LAINNYA*", 70],
    premium:  ["💎 *PREMIUM*", 75],
    owner:    ["👑 *OWNER*", 90]
};
const TAG_ALIAS = {
    energy: "energi", energi: "energi", limit: "energi",
    media: "media", music: "media", musik: "media", audio: "media", search: "media", pencarian: "media",
    downloader: "downloader", download: "downloader", dl: "downloader", unduh: "downloader",
    maker: "maker", sticker: "maker", stiker: "maker", stikers: "maker", stickers: "maker", sticker_maker: "maker", editor: "maker", edit: "maker", image: "maker",
    convert: "converter", converter: "converter", konversi: "converter", konverter: "converter",
    tools: "tools", tool: "tools", utility: "tools", utilities: "tools", util: "tools", utils: "tools", alat: "tools",
    group: "grup", groups: "grup", grup: "grup", admin: "grup", gc: "grup",
    ai: "ai", chatbot: "ai", gpt: "ai", openai: "ai", artificial: "ai",
    game: "game", games: "game", permainan: "game", fun: "game", rpg: "game", tebak: "game",
    call: "call", telepon: "call",
    premium: "premium", vip: "premium",
    owner: "owner", own: "owner", dev: "owner", developer: "owner", private: "owner",
    other: "lainnya", others: "lainnya", misc: "lainnya", main: "lainnya", info: "lainnya", lainnya: "lainnya", umum: "lainnya", general: "lainnya"
};
const normTag = t => String(t || "").toLowerCase().replace(/[^a-z_]/g, "");

function sectionFor(o) {
    const tags = arr(o.tag).map(normTag).filter(Boolean);
    const main = tags.find(t => t !== "premium") || tags[0];
    let key = TAG_ALIAS[main];
    if (!key && o.isOwner) key = "owner";
    if (!key && !main) key = o.premium ? "premium" : "tools";
    if (key) return { title: SECTIONS[key][0], order: SECTIONS[key][1] };
    const label = main.replace(/_/g, " ").toUpperCase(); 
    return { title: `📦 *${label}*`, order: 65 };
}

function formatDuration(ms) {
    let t = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
    const days = Math.floor(t / 86400); t %= 86400;
    const hours = Math.floor(t / 3600); t %= 3600;
    const minutes = Math.floor(t / 60);
    return { days, hours, minutes, seconds: t % 60 };
}

const FAR_FUTURE = 100 * 365 * 86400e3;
const DATA_USERS = () => require("./data").data.users;

function memoryView(jid) {
    const { ensureUser } = require("./energy");
    const { premiumInfo } = require("./premium");
    const real = ensureUser(jid) || {};
    const pr = premiumInfo(jid);
    const role = pr.owner ? "Owner" : pr.premium ? "Premium" : "User";
    return {
        chat: 0, charging: false, chargeRate: 0, maxCharge: 0, chargingSpeed: 1000,
        ...real,
        energy: real.energy || 0,
        role,
        premium: { time: pr.owner || (pr.premium && !pr.expires) ? Date.now() + FAR_FUTURE : pr.premium ? pr.expires : 0 }
    };
}

function dataFacade() {
    const users = new Proxy({}, {
        get: (_, k) => (k === Symbol.iterator ? undefined : DATA_USERS()[k]),
        set: (_, k, v) => { if (String(k).includes("@")) DATA_USERS()[k] = v; return true; },
        has: (_, k) => k in DATA_USERS(),
        ownKeys: () => Reflect.ownKeys(DATA_USERS()),
        getOwnPropertyDescriptor: (_, k) => (k in DATA_USERS() ? { enumerable: true, configurable: true, value: DATA_USERS()[k] } : undefined),
        deleteProperty: (_, k) => delete DATA_USERS()[k]
    });
    return { users, chats: require("./data").data.chats, get raw() { return require("./data").data; } };
}

function scope({ cht, Exp, store, ev, is }) {
    const c = cht || dummyCht();
    return {
        cht: c, Exp, store, ev, is,
        sender: c.sender, id: c.id, reply: c.reply, edit: c.edit,
        args: c.q, q: c.q, text: c.text || c.q, prefix: c.prefix, cmd: c.cmd,
        isGetProfile: c.cmd === "getprofile",
        isGroup: Boolean(c.isGroup), isOwner: isOwner(c.sender),
        memories: { get: async jid => memoryView(jid), set: async () => {}, has: async () => true },
        Data: dataFacade(),
        formatDuration,
        sleep: ms => new Promise(r => setTimeout(r, ms))
    };
}

function wrap(file, init) {
    installGlobals();
    const name = path.basename(file, ".js");
    let factory = null;
    let registry = [];
    let initError = null;

    const makeEv = (sink) => ({
        on(opts, fn) {
            const o = opts && typeof opts === "object" ? opts : {};
            sink.push({ opts: o, cmds: arr(o.cmd).map(c => String(c).toLowerCase()), fn });
        },
        off() {}, my: {}
    });

    const ready = (async () => {
        const r = await init();
        factory = typeof r === "function" ? r : r?.default;
        if (typeof factory !== "function") throw new Error("File tidak mengekspor fungsi default (export default async function ...)");
        const sink = [];
        await factory({ cht: dummyCht(), Exp: buildExp({ user: {}, ev: undefined }), store: {}, ev: makeEv(sink), is: {} });
        registry = sink;
    })().catch(e => { initError = e; console.log(`❌ COMPAT INIT GAGAL [${name}]:`, e.message); });

    async function handle(sock, msg, jid, user, text) {
        await ready;
        if (initError) throw initError;
        const m = new RegExp("^" + PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\S+)(?:\\s+([\\s\\S]*))?$").exec(String(text || "").trim());
        if (!m) return false;
        const cmd = m[1].toLowerCase();
        if (!registry.some(r => r.cmds.includes(cmd))) return false;

        const q = (m[2] || "").trim();
        const Exp = buildExp(sock);
        const cht = buildCht(sock, msg, jid, user, text, cmd, q);
        const sink = [];
        const ev = makeEv(sink);
        const is = { owner: isOwner(user), group: isGroup(jid) };
        await factory({ cht, Exp, store: {}, ev, is });
        const entry = sink.find(r => r.cmds.includes(cmd));
        if (!entry) return false;
        await runEntry(entry, { sock, msg, jid, user, cht, Exp, ev });
        return true;
    }

    async function onConnect(sock) {
        await ready;
        if (initError || !factory) return;
        try { await factory({ cht: dummyCht(), Exp: buildExp(sock), store: {}, ev: makeEv([]), is: {} }); }
        catch (e) { console.log(`COMPAT CONNECT [${name}]:`, e.message); }
    }

    function menu() {
        const sections = new Map();
        for (const r of registry) {
            const sec = sectionFor(r.opts);
            if (!sections.has(sec.title)) sections.set(sec.title, { ...sec, items: [] });
            const names = arr(r.opts.listmenu).length ? arr(r.opts.listmenu) : [r.cmds[0]];
            for (let it of names) {
                it = String(it).replace(/℗/g, "💎").trim().replace(/^[.!#\/]/, "");
                if (!it) continue;
                if (r.opts.premium && !it.includes("💎")) it += " 💎";
                sections.get(sec.title).items.push(`.${it}`);
            }
        }
        return [...sections.values()];
    }

    return { handle, onConnect, menu, ready, error: () => initError, commands: () => registry.flatMap(r => r.cmds), isCompat: true };
}

module.exports = { wrap, installGlobals, scope, SHIM };
