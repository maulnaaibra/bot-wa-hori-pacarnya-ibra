const { data, saveData } = require("../lib/data");
const { isOwner } = require("../lib/utils");

async function handle(sock, msg, jid, user, text) {
    const lower = text.toLowerCase();

    if (lower.startsWith(".bc ")) {
        if (!isOwner(user)) {
            await sock.sendMessage(jid, { text: "❌ Khusus owner." }, { quoted: msg });
            return true;
        }
        const content = text.replace(/^\.bc\s+/i, "");
        for (const target of Object.keys(data.chats)) {
            try { await sock.sendMessage(target, { text: content }); } catch {}
        }
        await sock.sendMessage(jid, { text: "✅ Broadcast selesai." }, { quoted: msg });
        return true;
    }

    if (lower === ".listchat") {
        if (!isOwner(user)) {
            await sock.sendMessage(jid, { text: "❌ Khusus owner." }, { quoted: msg });
            return true;
        }
        const list = Object.keys(data.chats);
        await sock.sendMessage(jid, {
            text: `📋 Total chat: ${list.length}\n\n` + list.join("\n")
        }, { quoted: msg });
        return true;
    }

    return false;
}

module.exports = {
    handle,
    menu: [
        { title: "👑 *OWNER*", order: 90, items: [".bc <pesan>", ".listchat"] }
    ]
};
