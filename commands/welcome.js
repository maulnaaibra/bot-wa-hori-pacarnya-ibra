/*
 * commands/welcome.js — pesan otomatis Selamat Datang / Keluar untuk grup WhatsApp.
 * Versi 2: gambar + tag member, binding listener otomatis, ada mode debug.
 *
 * Perintah:
 *   .welcome                       -> status + teks + gambar
 *   .welcome on|off
 *   .welcome set <teks>            -> placeholder {nama} {grup} {anggota}
 *   .welcome setimg <url>          -> pakai gambar dari URL
 *   .welcome setimg (reply gambar) -> ambil gambar dari pesan yang di-reply
 *   .welcome delimg
 *   .welcome reset
 *   .welcome test
 *   .welcome debug                 -> cek listener & event terakhir
 *   .goodbye ...                   -> sama, untuk member keluar
 */

const fs = require("fs");
const path = require("path");
const sharp = require("sharp");
const { data, saveData } = require("../lib/data");

const ROOT = path.join(__dirname, "..");
const IMG_DIR = path.join(ROOT, "assets", "welcome");

const KEY_W = "welcome";
const KEY_G = "goodbye";

const DEFAULT_WELCOME =
    "👋 Selamat datang {nama}!\n\n" +
    "Semoga betah di *{grup}* 😊\n" +
    "Anggota sekarang: *{anggota}*";

const DEFAULT_GOODBYE =
    "👋 {nama} telah keluar dari *{grup}*.\n\n" +
    "Sisa anggota: *{anggota}*";

const MAX_SIDE = 1280;
const ADD_ACTIONS = ["add", "invite", "linked_group_join", "join"];
const LEAVE_ACTIONS = ["remove", "leave", "kick", "removed"];

/* ---------- diagnosa ---------- */

const recent = [];
function note(obj) {
    recent.push({ t: new Date().toISOString().slice(11, 19), ...obj });
    if (recent.length > 8) recent.shift();
}

/* ---------- penyimpanan ---------- */

function store(key) {
    if (!data[key] || typeof data[key] !== "object") data[key] = {};
    return data[key];
}

function cfgOf(key, jid) {
    const s = store(key);
    if (!s[jid]) s[jid] = { on: false, text: key === KEY_W ? DEFAULT_WELCOME : DEFAULT_GOODBYE, img: "" };
    if (!s[jid].text) s[jid].text = key === KEY_W ? DEFAULT_WELCOME : DEFAULT_GOODBYE;
    if (typeof s[jid].img !== "string") s[jid].img = "";
    return s[jid];
}

function save() {
    try { saveData(); } catch (e) { console.log("[WELCOME] save gagal:", e.message); }
}

function isGroup(jid) { return typeof jid === "string" && jid.endsWith("@g.us"); }
function jidNumber(jid) { return String(jid || "").split("@")[0].split(":")[0]; }

function fill(template, vars) {
    return String(template)
        .replace(/\{nama\}/gi, vars.nama)
        .replace(/\{grup\}/gi, vars.grup)
        .replace(/\{anggota\}/gi, vars.anggota);
}

async function groupInfo(sock, jid) {
    try {
        const meta = await sock.groupMetadata(jid);
        return { subject: meta?.subject || "grup ini", size: meta?.participants?.length || 0 };
    } catch {
        return { subject: "grup ini", size: 0 };
    }
}

/* ---------- gambar ---------- */

function normalizeJpeg(buf) {
    return sharp(buf).rotate()
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();
}

async function fetchImage(url) {
    const res = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(25000),
        headers: { "User-Agent": "Mozilla/5.0" }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000) throw new Error("gambar tidak valid");
    return buf;
}

async function saveUploadedImage(msg, jid) {
    const { downloadContentFromMessage } = require("../lib/baileys");
    const { getQuoted } = require("../lib/utils");

    const own = msg.message || {};
    const quoted = getQuoted(msg) || {};
    const content = own.imageMessage || quoted.imageMessage;
    if (!content) throw new Error("tidak ada gambar. Kirim/reply foto dengan caption .welcome setimg");

    const stream = await downloadContentFromMessage(content, "image");
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    const raw = Buffer.concat(chunks);
    if (!raw.length) throw new Error("gagal mengunduh gambar");

    const jpeg = await normalizeJpeg(raw);
    fs.mkdirSync(IMG_DIR, { recursive: true });
    const name = `w-${jidNumber(jid)}-${Date.now()}.jpg`;
    const full = path.join(IMG_DIR, name);
    fs.writeFileSync(full, jpeg);

    try {
        for (const f of fs.readdirSync(IMG_DIR)) {
            if (f.startsWith(`w-${jidNumber(jid)}-`) && f !== name) {
                try { fs.unlinkSync(path.join(IMG_DIR, f)); } catch { }
            }
        }
    } catch { }

    return path.relative(ROOT, full).split(path.sep).join("/");
}

async function resolveImage(cfg) {
    const src = cfg.img || process.env.WELCOME_IMAGE || "";
    if (!src) return null;
    try {
        if (/^https?:\/\//i.test(src)) return await fetchImage(src);
        const full = path.isAbsolute(src) ? src : path.join(ROOT, src);
        if (fs.existsSync(full)) return await normalizeJpeg(fs.readFileSync(full));
    } catch (e) {
        console.log("[WELCOME] gambar gagal dimuat:", e.message);
    }
    return null;
}

/* ---------- kirim ---------- */

async function sendEntry(sock, jid, key, participant, group) {
    const cfg = cfgOf(key, jid);
    if (!cfg.on) { note({ skip: "off", grup: jid }); return false; }

    const nama = "@" + jidNumber(participant);
    const caption = fill(cfg.text, { nama, grup: group.subject, anggota: String(group.size) });

    const img = await resolveImage(cfg);
    try {
        if (img) {
            await sock.sendMessage(jid, { image: img, caption, mentions: [participant] });
        } else {
            await sock.sendMessage(jid, { text: caption, mentions: [participant] });
        }
        note({ sent: key, grup: jid, peserta: jidNumber(participant), gambar: Boolean(img) });
        return true;
    } catch (e) {
        console.log("[WELCOME] kirim gagal:", e.message);
        note({ error: e.message.slice(0, 80), grup: jid });
        try {
            await sock.sendMessage(jid, { text: caption, mentions: [participant] });
            return true;
        } catch (e2) {
            console.log("[WELCOME] kirim teks juga gagal:", e2.message);
            return false;
        }
    }
}

/* ---------- event listener ---------- */

const bound = new WeakSet();
let lastAction = null;

function bind(sock) {
    if (!sock || !sock.ev || bound.has(sock)) return false;
    bound.add(sock);
    console.log("[WELCOME] listener grup terpasang ✅");

    sock.ev.on("group-participants.update", async (update) => {
        try {
            const { id, participants, action } = update || {};
            lastAction = { action, id, participants: (participants || []).length };
            note({ event: action, grup: id, jumlah: (participants || []).length });
            console.log(`[WELCOME] event grup: action=${action} grup=${id} peserta=${(participants || []).length}`);

            if (!isGroup(id)) return;

            const isAdd = ADD_ACTIONS.includes(String(action).toLowerCase());
            const isLeave = LEAVE_ACTIONS.includes(String(action).toLowerCase());
            if (!isAdd && !isLeave) return;

            const key = isAdd ? KEY_W : KEY_G;
            if (!cfgOf(key, id).on) return;

            const group = await groupInfo(sock, id);
            for (const p of (participants || [])) {
                await sendEntry(sock, id, key, p, group);
            }
        } catch (e) {
            console.log("[WELCOME] event error:", e.message);
            note({ error: e.message.slice(0, 80) });
        }
    });
    return true;
}

/* coba temukan socket dari lib/utils walau loader tidak memanggil connect() */
function findSock() {
    try {
        const u = require("../lib/utils");
        const keys = ["getSock", "getSelf", "getSocket", "currentSock", "self", "sock"];
        for (const k of keys) {
            try {
                const v = typeof u[k] === "function" ? u[k]() : u[k];
                if (v && v.ev && typeof v.sendMessage === "function") return v;
            } catch { }
        }
    } catch { }
    return null;
}

const autoTimer = setInterval(() => {
    const s = findSock();
    if (s) bind(s);
}, 4000);
if (autoTimer.unref) autoTimer.unref();

/* dipanggil loader kalau mendukung connect */
function connect(sock) { bind(sock); }
const onConnect = connect;
const init = connect;
const onReady = connect;
const runConnect = connect;

/* ---------- command handler ---------- */

function parse(text) {
    const m = /^\.(welcome|wel|goodbye|bye|selamatdatang|selamatjalan|setwelcome|setgoodbye)(?:\s+([\s\S]*))?$/i.exec(String(text || "").trim());
    if (!m) return null;
    let cmd = m[1].toLowerCase();
    let args = (m[2] || "").trim();
    if (cmd === "selamatdatang" || cmd === "wel") cmd = "welcome";
    if (cmd === "selamatjalan" || cmd === "bye") cmd = "goodbye";
    if (cmd === "setwelcome") { cmd = "welcome"; args = "set " + args; }
    if (cmd === "setgoodbye") { cmd = "goodbye"; args = "set " + args; }
    return { cmd, args };
}

function label(key) { return key === KEY_W ? "Selamat Datang" : "Keluar (Goodbye)"; }

async function handle(sock, msg, jid, user, text) {
    bind(sock);

    const parsed = parse(text);
    if (!parsed) return false;

    const key = parsed.cmd === "welcome" ? KEY_W : KEY_G;
    const args = parsed.args;
    const [sub, ...rest] = args.split(/\s+/);
    const restText = rest.join(" ").trim();
    const cfg = cfgOf(key, jid);

    if (!isGroup(jid)) {
        await sock.sendMessage(jid, { text: "❌ Fitur ini hanya bisa dipakai di dalam grup." }, { quoted: msg });
        return true;
    }

    if (!args) {
        await sock.sendMessage(jid, {
            text:
`*${label(key)}* — ${cfg.on ? "AKTIF ✅" : "MATI ❌"}
Gambar: ${cfg.img ? "ada 🖼️" : "belum ada (teks saja)"}

*Teks sekarang:*
${cfg.text}

*Atur:*
.${parsed.cmd} on
.${parsed.cmd} off
.${parsed.cmd} set <teks>
.${parsed.cmd} setimg <url>
.${parsed.cmd} setimg (reply/kirim foto)
.${parsed.cmd} delimg
.${parsed.cmd} reset
.${parsed.cmd} test
.${parsed.cmd} debug

_Placeholder: {nama} {grup} {anggota}_`
        }, { quoted: msg });
        return true;
    }

    const low = sub.toLowerCase();

    if (low === "on" || low === "off") {
        cfg.on = low === "on";
        save();
        await sock.sendMessage(jid, {
            text: `${cfg.on ? "✅" : "❌"} *${label(key)}* ${cfg.on ? "diaktifkan" : "dimatikan"} di grup ini.\n\n` +
                (cfg.on ? `Listener: ${bound.has(sock) ? "aktif ✅" : "belum aktif ⚠️"}\nTambah anggota baru untuk tes, atau ketik .${parsed.cmd} test` : "")
        }, { quoted: msg });
        return true;
    }

    if (low === "debug") {
        const lines = recent.length
            ? recent.map(r => JSON.stringify(r)).join("\n")
            : "(belum ada event)";
        await sock.sendMessage(jid, {
            text:
`*DEBUG ${label(key)}*
status: ${cfg.on ? "ON" : "OFF"}
listener: ${bound.has(sock) ? "aktif ✅" : "TIDAK aktif ❌"}
gambar: ${cfg.img || "-"}
action terakhir: ${lastAction ? JSON.stringify(lastAction) : "-"}

*Event terakhir:*
${lines}`
        }, { quoted: msg });
        return true;
    }

    if (low === "set") {
        if (!restText) {
            await sock.sendMessage(jid, { text: `❌ Contoh:\n.${parsed.cmd} set Halo {nama}, selamat datang di {grup}!` }, { quoted: msg });
            return true;
        }
        if (restText.length > 900) {
            await sock.sendMessage(jid, { text: "❌ Teks terlalu panjang (maks 900 karakter)." }, { quoted: msg });
            return true;
        }
        cfg.text = restText;
        save();
        await sock.sendMessage(jid, { text: `✅ Teks *${label(key)}* disimpan:\n\n${cfg.text}` }, { quoted: msg });
        return true;
    }

    if (low === "setimg" || low === "setimage" || low === "setgambar") {
        const url = restText;
        try {
            if (url) {
                if (!/^https?:\/\//i.test(url)) throw new Error("URL harus diawali http/https");
                const buf = await fetchImage(url);
                await normalizeJpeg(buf);
                cfg.img = url;
                save();
                await sock.sendMessage(jid, { text: `✅ Gambar *${label(key)}* disimpan dari URL.` }, { quoted: msg });
            } else {
                const rel = await saveUploadedImage(msg, jid);
                cfg.img = rel;
                save();
                await sock.sendMessage(jid, { text: `✅ Gambar *${label(key)}* disimpan dari foto yang kamu kirim.\n\n_File: ${rel}_` }, { quoted: msg });
            }
        } catch (e) {
            await sock.sendMessage(jid, { text: `❌ Gagal set gambar: ${e.message}` }, { quoted: msg });
        }
        return true;
    }

    if (low === "delimg" || low === "hapusgambar" || low === "noimg") {
        cfg.img = "";
        save();
        await sock.sendMessage(jid, { text: `✅ Gambar *${label(key)}* dihapus. Sekarang teks saja.` }, { quoted: msg });
        return true;
    }

    if (low === "reset") {
        cfg.text = key === KEY_W ? DEFAULT_WELCOME : DEFAULT_GOODBYE;
        save();
        await sock.sendMessage(jid, { text: `✅ Teks *${label(key)}* dikembalikan ke default:\n\n${cfg.text}` }, { quoted: msg });
        return true;
    }

    if (low === "test" || low === "tes" || low === "preview") {
        const group = await groupInfo(sock, jid);
        const sender = msg.key.participant || msg.key.remoteJid;
        const ok = await sendEntry(sock, jid, key, sender, group);
        if (!ok) {
            await sock.sendMessage(jid, { text: `❌ *${label(key)}* masih OFF.\nAktifkan dulu: .${parsed.cmd} on` }, { quoted: msg });
        }
        return true;
    }

    await sock.sendMessage(jid, { text: `❌ Perintah tidak dikenal.\nPakai: .${parsed.cmd} on | off | set <teks> | setimg | delimg | reset | test | debug` }, { quoted: msg });
    return true;
}

module.exports = {
    handle,
    connect,
    onConnect,
    init,
    onReady,
    runConnect,
    menu: {
        title: "🚪 *WELCOME / GOODBYE*",
        order: 40,
        items: [
            ".welcome on|off",
            ".welcome set Halo {nama}, selamat datang di *{grup}*!",
            ".welcome setimg <url> — atau reply foto dengan .welcome setimg",
            ".welcome delimg",
            ".welcome test",
            ".welcome debug",
            ".goodbye on|off",
            ".goodbye set {nama} keluar dari *{grup}*",
            ".goodbye test"
        ]
    }
};
