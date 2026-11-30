const sharp = require("sharp");
const baileys = require("../lib/baileys");
const { findMedia, downloadMedia } = require("../lib/mediaUtil");
const { getQuoted, isOwner, isGroup, requireGroupAdmin } = require("../lib/utils");

const MAX_TARGETS = 10;
const LINK_RE = /https?:\/\/chat\.whatsapp\.com\/\S+/gi;

const capOf = m => m?.conversation || m?.extendedTextMessage?.text || m?.imageMessage?.caption || m?.videoMessage?.caption || "";

async function handle(sock, msg, jid, user, text) {
    const m = /^\.swgc(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;
    const args = (m[1] || "").trim();
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });
    const react = emoji => sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }).catch(() => {});

    if (typeof baileys.generateWAMessageContent !== "function") {
        await say("❌ Versi Baileys ini belum mendukung status grup (generateWAMessageContent tidak ada).");
        return true;
    }

    const codes = [...args.matchAll(/chat\.whatsapp\.com\/([A-Za-z0-9_-]+)/gi)].map(v => v[1]);
    let targets = [];
    if (codes.length) {
        if (!isOwner(user)) { await say("❌ Kirim ke grup lewat link hanya untuk owner."); return true; }
        for (const code of codes.slice(0, MAX_TARGETS)) {
            try { const g = await sock.groupGetInviteInfo(code); if (g?.id) targets.push(g.id); } catch {}
        }
        if (!targets.length) { await say("❌ Gagal dapat ID dari link."); return true; }
    } else {
        if (!isGroup(jid)) {
            await say("‼️ Dari private harus:\n.swgc https://chat.whatsapp.com/xxxx [caption]");
            return true;
        }
        if (!isOwner(user) && !await requireGroupAdmin(sock, jid, msg, user)) return true;
        targets = [jid];
    }

    const own = args.replace(LINK_RE, "").replace(/,/g, " ").trim();
    const caption = own || capOf(getQuoted(msg)).trim() || null;

    let content = { text: caption || `Haii semua!! yang buat sw ini adalah ${msg.pushName || "seseorang"}` };
    let type = "text";
    const media = findMedia(msg, ["image", "video", "audio", "sticker"]);
    try {
        if (media) {
            let buf = await downloadMedia(media);
            type = media.type;
            if (type === "sticker") { buf = await sharp(buf).png().toBuffer(); type = "image"; }
            content = type === "audio"
                ? { audio: buf, mimetype: media.content.mimetype || "audio/mpeg", ptt: false }
                : { [type]: buf, caption };
        }
    } catch (e) {
        console.log("SWGC media gagal:", e.message);
        await say(`❌ Gagal memproses media: ${e.message}`);
        return true;
    }

    try {
        await react("📤");
        const inside = await baileys.generateWAMessageContent(content, { upload: sock.waUploadToServer });
        delete inside.messageContextInfo;

        const key = Object.keys(inside)[0];
        if (inside[key] && typeof inside[key] === "object") {
            inside[key].contextInfo = {
                ...(inside[key].contextInfo || {}),
                statusAudienceMetadata: { audienceType: 1, listName: "", listEmoji: "" }
            };
        }

        const isMedia = ["image", "video", "audio"].includes(type);
        const message = Object.create(isMedia ? { [type + "Message"]: inside[type + "Message"] } : {});
        message.groupStatusMessageV2 = { message: inside };

        for (const tid of targets) {
            await sock.relayMessage(tid, message, {
                additionalNodes: [{ tag: "meta", attrs: { is_group_status: "true" }, content: [] }]
            });
        }
        await react("✅");
        await say(`✅ Berhasil ke ${targets.length} grup\n${targets.join("\n")}`);
    } catch (e) {
        console.log("SWGC ERROR:", e.message);
        await react("❌");
        await say(`❌ Gagal\n\n*Error:* ${e.message}`);
    }
    return true;
}

module.exports = {
    handle,
    menu: { title: "📢 *GRUP*", order: 40, items: [".swgc [caption] (reply/kirim media = status grup)", ".swgc <link grup> [caption] (owner)"] }
};
