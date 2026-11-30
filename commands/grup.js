const { getGroupMetadata, jidNumber, requireGroupAdmin, getMentionedJids, getQuotedParticipant, isBotAdmin, isBotJid } = require("../lib/utils");

async function tagAll(sock, jid, msg, customText = "") {
    const metadata = await getGroupMetadata(sock, jid);
    if (!metadata) {
        return sock.sendMessage(jid, { text: "❌ Gagal mengambil daftar member grup." }, { quoted: msg });
    }

    const participants = metadata.participants || [];
    if (!participants.length) {
        return sock.sendMessage(jid, { text: "❌ Member grup tidak ditemukan." }, { quoted: msg });
    }

    const mentions = participants.map(p => p.id);
    let text = customText || "📢 *TAG ALL*\n\n";
    if (!customText) text += participants.map(p => `@${jidNumber(p.id)}`).join("\n");

    await sock.sendMessage(jid, { text, mentions }, { quoted: msg });
}

async function hideTag(sock, jid, msg, customText = "") {
    const metadata = await getGroupMetadata(sock, jid);
    if (!metadata) {
        return sock.sendMessage(jid, { text: "❌ Gagal mengambil daftar member grup." }, { quoted: msg });
    }

    const participants = metadata.participants || [];
    const mentions = participants.map(p => p.id);
    const text = customText || "📢 Perhatian semuanya.";

    await sock.sendMessage(jid, { text, mentions }, { quoted: msg });
}

async function tagUser(sock, jid, msg) {
    const mentioned = getMentionedJids(msg);
    const target = mentioned[0] || getQuotedParticipant(msg);

    if (!target) {
        return sock.sendMessage(jid, {
            text: "❌ Mention user atau reply pesannya.\n\nContoh:\n.tag @user"
        }, { quoted: msg });
    }

    await sock.sendMessage(jid, {
        text: `👋 Halo @${jidNumber(target)}`,
        mentions: [target]
    }, { quoted: msg });
}

async function tagAdmins(sock, jid, msg) {
    const metadata = await getGroupMetadata(sock, jid);
    if (!metadata) {
        return sock.sendMessage(jid, { text: "❌ Gagal mengambil data admin." }, { quoted: msg });
    }

    const admins = metadata.participants.filter(p => p.admin === "admin" || p.admin === "superadmin");
    if (!admins.length) {
        return sock.sendMessage(jid, { text: "❌ Admin tidak ditemukan." }, { quoted: msg });
    }

    const mentions = admins.map(p => p.id);
    const text = `👑 *ADMIN GRUP*\n\n` + admins.map(p => `@${jidNumber(p.id)}`).join("\n");

    await sock.sendMessage(jid, { text, mentions }, { quoted: msg });
}

async function listMembers(sock, jid, msg) {
    const metadata = await getGroupMetadata(sock, jid);
    if (!metadata) {
        return sock.sendMessage(jid, { text: "❌ Gagal mengambil daftar member." }, { quoted: msg });
    }

    const participants = metadata.participants || [];
    let result = `👥 *DAFTAR MEMBER*\n📊 Total: ${participants.length}\n\n`;
    participants.forEach((p, i) => {
        result += `${i + 1}. @${jidNumber(p.id)}${p.admin ? " 👑" : ""}\n`;
    });

    await sock.sendMessage(jid, { text: result, mentions: participants.map(p => p.id) }, { quoted: msg });
}

const STATUS_MSG = {
    403: "tidak bisa ditambahkan karena akunnya private (kirim link undangan saja)",
    408: "baru saja keluar dari grup ini",
    409: "sudah ada di grup",
    401: "memblokir bot",
    500: "grup penuh"
};

const findParticipant = (metadata, jid) => {
    const n = jidNumber(jid);
    return (metadata?.participants || []).find(p => [p.id, p.lid, p.phoneNumber].some(x => x && jidNumber(x) === n));
};

async function toPhoneJid(sock, jid, metadata) {
    if (!String(jid).endsWith("@lid")) return jid;
    const p = findParticipant(metadata, jid);
    if (p?.phoneNumber) return `${jidNumber(p.phoneNumber)}@s.whatsapp.net`;
    try {
        const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(jid);
        if (pn) return `${jidNumber(pn)}@s.whatsapp.net`;
    } catch {}
    return null;
}

async function kickAdd(sock, jid, msg, user, text) {
    const m = /^\.(kick|add)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;
    const cmd = m[1].toLowerCase();
    const args = (m[2] || "").trim();
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    if (!await requireGroupAdmin(sock, jid, msg, user)) return true;
    if (!await isBotAdmin(sock, jid)) { await say("❌ Jadikan bot admin dulu supaya bisa pakai fitur ini."); return true; }

    const numbers = [...args.replace(/@\d+/g, " ").matchAll(/\+?[\d][\d\s-]{6,18}\d/g)]
        .map(x => x[0].replace(/\D/g, "")).filter(n => n.length >= 8 && n.length <= 15);
    let targets = [
        ...getMentionedJids(msg),
        ...(getMentionedJids(msg).length ? [] : [getQuotedParticipant(msg)].filter(Boolean)),
        ...numbers.map(n => `${n}@s.whatsapp.net`)
    ];
    targets = [...new Set(targets)];

    if (!targets.length) {
        await say(`❌ Tag orangnya, balas pesannya${cmd === "add" ? ", atau tulis nomornya" : ""}.\n\nContoh:\n.${cmd} @user\n${cmd === "add" ? ".add 6281234567890" : ".kick (balas pesan orangnya)"}`);
        return true;
    }

    if (cmd === "kick" && targets.some(t => isBotJid(t, sock))) {
        await say("Saya tidak ingin keluar!");
        return true;
    }

    const metadata = await getGroupMetadata(sock, jid);
    const ids = [];
    for (const t of targets) {
        if (cmd === "kick") {
            ids.push(findParticipant(metadata, t)?.id || t);
        } else {
            const pn = await toPhoneJid(sock, t, metadata);
            if (!pn) { await say(`❌ Nomor asli @${jidNumber(t)} tidak ketahuan. Tulis nomornya langsung: *.add 628xxx*`); continue; }
            ids.push(pn);
        }
    }
    if (!ids.length) return true;

    let res;
    try {
        res = await sock.groupParticipantsUpdate(jid, ids, cmd === "kick" ? "remove" : "add");
    } catch (e) {
        await say(`❌ Gagal ${cmd === "kick" ? "mengeluarkan" : "menambahkan"}: ${String(e.message || e).slice(0, 150)}`);
        return true;
    }

    const failed = (res || []).filter(r => String(r.status) !== "200");
    if (!failed.length) {
        sock.sendMessage(jid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        return true;
    }
    const lines = failed.map(r => `• @${jidNumber(r.jid || r.content?.attrs?.jid)} ${STATUS_MSG[r.status] || `gagal (kode ${r.status})`}`);
    await sock.sendMessage(jid, {
        text: lines.join("\n"),
        mentions: failed.map(r => r.jid).filter(Boolean)
    }, { quoted: msg });
    return true;
}

async function handle(sock, msg, jid, user, text) {
    const lower = text.toLowerCase();

    if (/^\.(kick|add)(\s|$)/i.test(lower)) return kickAdd(sock, jid, msg, user, text);

    if (lower === ".tagall" || lower.startsWith(".tagall ") || lower === "@all" || lower.startsWith("@all ")) {
        if (!await requireGroupAdmin(sock, jid, msg, user)) return true;
        const customText = text.replace(/^(@all|\.tagall)\s*/i, "").trim();
        await tagAll(sock, jid, msg, customText);
        return true;
    }

    if (lower === ".hidetag" || lower === ".hide-tag" || lower.startsWith(".hidetag ") || lower.startsWith(".hide-tag ")) {
        if (!await requireGroupAdmin(sock, jid, msg, user)) return true;
        const customText = text.replace(/^\.hide-?tag\s*/i, "").trim();
        await hideTag(sock, jid, msg, customText);
        return true;
    }

    if (lower === ".tag" || lower.startsWith(".tag ")) {
        if (!await requireGroupAdmin(sock, jid, msg, user)) return true;
        await tagUser(sock, jid, msg);
        return true;
    }

    if (lower === ".admin" || lower === ".tagadmin") {
        if (!await requireGroupAdmin(sock, jid, msg, user)) return true;
        await tagAdmins(sock, jid, msg);
        return true;
    }

    if (lower === ".listmember" || lower === ".member" || lower === ".members") {
        if (!await requireGroupAdmin(sock, jid, msg, user)) return true;
        await listMembers(sock, jid, msg);
        return true;
    }

    return false; 
}

module.exports = {
    handle,
    groupOnly: true,
    priority: 10,
    menu: {
        title: "📢 *GRUP*", order: 40,
        items: [".tagall", ".tagall <pesan>", ".hidetag", ".hidetag <pesan>", ".tag @user", ".admin", ".listmember", "@all", ".kick @user / balas pesan", ".add <nomor> / @user"]
    }
};
