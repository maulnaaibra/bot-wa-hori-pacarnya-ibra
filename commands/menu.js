const fs = require("fs");
const baileys = require("../lib/baileys");
const { data, saveData } = require("../lib/data");
const { ensureUser, MAX_ENERGY } = require("../lib/energy");
const { isOwner, jidNumber } = require("../lib/utils");
const { OWNER_NUMBERS } = require("../config");
const { premiumInfo, formatRemaining } = require("../lib/premium");

const env = (k, d) => (process.env[k] || "").trim() || d;
const DIVIDER = "┈".repeat(20);

const version = (() => { try { return require("../package.json").version; } catch { return "1.0.0"; } })();

const keyOf = t => String(t).toLowerCase().replace(/[^a-z]/g, "");
const shortKey = t => (String(t).toLowerCase().match(/[a-z]+/) || [""])[0];
const isCommand = line => { const t = String(line).trim(); return t.startsWith(".") || t.startsWith("@"); };

const bar = (value, max, size = 10) => {
    const filled = Math.max(0, Math.min(size, Math.round((value / (max || 1)) * size)));
    return "▰".repeat(filled) + "▱".repeat(size - filled);
};

function renderSection(section) {
    const count = section.items.filter(isCommand).length;
    let out = `${String(section.title).trim()}${count ? `  ·  ${count}` : ""}\n`;
    for (const item of section.items) {
        out += isCommand(item) ? `  ▸ ${item}\n` : `  _${String(item).trim()}_\n`;
    }
    return out.trimEnd();
}

function header(user, sections, msg) {
    const botName  = env("BOT_NAME", "Hori Pacarnya Ibra");
    const owner    = env("OWNER_NAME", "Ibra");
    const totalCmd = sections.reduce((n, s) => n + s.items.filter(isCommand).length, 0);
    const energy   = ensureUser(user)?.energy ?? 0;
    const pr       = premiumInfo(user, msg);
    const status   = pr.owner ? "Owner 👑" : pr.premium ? `Premium 💎${pr.expires ? ` (${formatRemaining(pr.remaining)})` : ""}` : "Free";

    return (
        `✦ *${botName}* ✦\n` +
        `Halo, @${jidNumber(user)}! Mau pakai fitur apa hari ini?\n\n` +
        `${DIVIDER}\n` +
        `👤 *Kamu*\n` +
        `  Status  : ${status}\n` +
        `  Energi  : ${bar(energy, MAX_ENERGY)} ${energy}/${MAX_ENERGY}${energy < 10 ? " 😪" : ""}\n` +
        `🤖 *Bot*\n` +
        `  Fitur   : ${totalCmd} perintah\n` +
        `  Pengguna: ${Object.keys(data.users || {}).length} orang\n` +
        `  Owner   : ${owner}  •  Prefix: .\n` +
        `${DIVIDER}\n`
    );
}

const MODES = ["button", "text", "linkpreview"];
const MODE_ALIAS = { link: "linkpreview", preview: "linkpreview", lp: "linkpreview", tombol: "button", teks: "text" };
const normMode = m => { const x = String(m || "").toLowerCase().replace(/[^a-z]/g, ""); return MODE_ALIAS[x] || x; };
const currentMode = () => {
    const m = normMode(data.menuMode || env("MENU_MODE", "button"));
    return MODES.includes(m) ? m : "button";
};

const pretty = t => {
    const label = String(t).replace(/\*/g, "").trim();
    return label.length > 24 ? label.slice(0, 23) + "…" : label;
};

async function headerImage(sock) {
    const file = env("MENU_IMAGE", "./media/menu.jpg");
    if (!fs.existsSync(file) || typeof baileys.prepareWAMessageMedia !== "function") return null;
    try {
        const media = await baileys.prepareWAMessageMedia({ image: fs.readFileSync(file) }, { upload: sock.waUploadToServer });
        return media.imageMessage || null;
    } catch (e) {
        console.log("MENU: gagal memuat gambar header:", e.message);
        return null;
    }
}

async function sendButtonMenu(sock, jid, msg, user, sections, bodyText) {
    const nick  = env("BOT_NICKNAME", "Hori");
    const owner = env("OWNER_NAME", "Ibra");
    const img   = await headerImage(sock);
    const title = `${nick} • Menu`;

    const quick = (text, id) => ({ name: "quick_reply", buttonParamsJson: JSON.stringify({ display_text: text, id }) });
    const cats  = sections.map(s => quick(pretty(s.title), `.menu ${shortKey(s.title)}`));
    const buttons = [
        { name: "single_select", buttonParamsJson: JSON.stringify({ has_multiple_buttons: true }) },
        quick("📚 Semua Fitur", ".menu all"),
        ...cats
    ];

    const payload = {
        interactiveMessage: {
            header: img
                ? { title, imageMessage: img, hasMediaAttachment: true }
                : { title, hasMediaAttachment: false },
            body: { text: bodyText },
            footer: { text: `Pilih kategori di bawah ↓  •  Owner: ${owner}` },
            nativeFlowMessage: {
                buttons,
                messageParamsJson: JSON.stringify({
                    bottom_sheet: {
                        in_thread_buttons_limit: 4,
                        divider_indices: cats.map((_, i) => i + 2),
                        list_title: "Pilih Kategori",
                        button_title: "📂 Buka Menu"
                    }
                })
            },
            contextInfo: {
                mentionedJid: [user],
                stanzaId: msg.key?.id,
                participant: msg.key?.participant || msg.key?.remoteJid,
                quotedMessage: msg.message
            }
        }
    };
    await sock.relayMessage(jid, payload, {});
}

let thumbCache; 

async function loadThumb() {
    if (thumbCache) return thumbCache;
    const t = { raw: null, jpeg: null };
    try {
        const url = env("MENU_THUMB", "");
        if (url) {
            const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            t.raw = Buffer.from(await res.arrayBuffer());
        } else {
            const file = env("MENU_IMAGE", "./media/menu.jpg");
            if (fs.existsSync(file)) t.raw = fs.readFileSync(file);
        }
        if (t.raw) t.jpeg = await require("sharp")(t.raw).resize(300).jpeg({ quality: 60 }).toBuffer();
        thumbCache = t;
    } catch (e) {
        console.log("MENU: gagal memuat thumbnail linkpreview:", e.message);
    }
    return t;
}

async function sendPreviewMenu(sock, jid, msg, user, fullText) {
    const botName = env("BOT_NAME", "Hori Pacarnya Ibra");
    const owner   = env("OWNER_NAME", "Ibra");
    const link    = env("MENU_LINK", `https://wa.me/${OWNER_NUMBERS[0] || ""}`);
    const thumb   = await loadThumb();

    let hq;
    if (thumb.raw && typeof baileys.prepareWAMessageMedia === "function") {
        try {
            const { imageMessage } = await baileys.prepareWAMessageMedia(
                { image: thumb.raw },
                { upload: sock.waUploadToServer, mediaTypeOverride: "thumbnail-link" }
            );
            if (imageMessage) hq = { ...imageMessage, width: 1280, height: 720 };
        } catch (e) { console.log("MENU: thumbnail kualitas tinggi gagal:", e.message); }
    }

    await sock.sendMessage(jid, {
        text: `${link}\n${fullText}`,
        mentions: [user],
        linkPreview: {
            "matched-text": link,
            title: botName,
            description: `Menu fitur • Owner: ${owner}`,
            ...(thumb.jpeg ? { jpegThumbnail: thumb.jpeg } : {}),
            ...(hq ? { highQualityThumbnail: hq } : {})
        }
    }, { quoted: msg });
}

async function handle(sock, msg, jid, user, text) {
    const mm = /^\.menumode(?:\s+(\S+))?\s*$/i.exec(text.trim());
    if (mm) {
        const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });
        const want = normMode(mm[1]);
        if (!want) { await say(`🖼️ Mode menu: *${currentMode()}*\n\nPilihan: *button* • *text* • *linkpreview*\nGanti: *.menumode <mode>*`); return true; }
        if (!isOwner(user)) { await say("❌ Khusus owner."); return true; }
        if (!MODES.includes(want)) { await say("❌ Mode tidak dikenal. Pilih: *button*, *text*, atau *linkpreview*."); return true; }
        data.menuMode = want;
        saveData();
        await say(`✅ Mode menu diganti ke *${want}*.`);
        return true;
    }

    const m = /^\.(menu|help)(?:\s+(.+))?$/i.exec(text.trim());
    if (!m) return false;
    const query = (m[2] || "").replace(/--\w+/g, "").trim().toLowerCase();

    const { getMenuSections } = require("../lib/loader"); 
    let sections = getMenuSections().filter(s => isOwner(user) || !/owner/i.test(s.title));
    const all = sections;

    if (query && query !== "all") {
        const q = query.replace(/[^a-z]/g, "");
        sections = sections.filter(s => keyOf(s.title).includes(q));
        if (!sections.length) {
            const list = all.map(s => `▸ ${shortKey(s.title)}`).join("\n");
            await sock.sendMessage(jid, { text: `❌ Kategori "${query}" tidak ada.\n\nKategori tersedia:\n${list}\n\nContoh: *.menu ${shortKey(all[0]?.title || "menu")}*` }, { quoted: msg });
            return true;
        }
    }

    const isAll = !query || query === "all";
    const filtered = !isAll;
    const botName = env("BOT_NAME", "Hori Pacarnya Ibra");

    const body = sections.map(renderSection).join("\n\n");
    const hint = filtered
        ? "💡 Ketik *.menu* untuk semua kategori."
        : "💡 Ketik *.menu <kategori>* untuk satu kategori, mis. *.menu downloader*";
    const fullText = `${header(user, all, msg)}\n${body}\n\n${DIVIDER}\n${hint}\n© ${botName}`;
    const sendText = () => sock.sendMessage(jid, { text: fullText, mentions: [user] }, { quoted: msg });

    const mode = currentMode();
    if (mode === "linkpreview") {
        try { await sendPreviewMenu(sock, jid, msg, user, fullText); }
        catch (e) { console.log("MENU LINKPREVIEW GAGAL, kirim teks:", e.message); await sendText(); }
        return true;
    }
    if (mode === "text" || query === "all") {
        await sendText();
        return true;
    }

    const bodyText = filtered ? `${body}\n\n${DIVIDER}\nPilih kategori lain di bawah ↓` : `${header(user, all, msg)}\nKetuk tombol di bawah untuk memilih kategori.`;
    if (bodyText.length > 1000) { await sendText(); return true; }  
    try {
        await sendButtonMenu(sock, jid, msg, user, all, bodyText);
    } catch (e) {
        console.log("MENU TOMBOL GAGAL, kirim teks:", e.message);
        await sendText();
    }
    return true;
}

module.exports = {
    handle, priority: 0, renderSection, keyOf, shortKey,
    menu: { title: "💤 *LAINNYA*", order: 70, items: [".menu [kategori]", ".menumode button/text/linkpreview (owner)"] }
};
