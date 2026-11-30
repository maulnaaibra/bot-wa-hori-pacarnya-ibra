const { data, saveData } = require("../lib/data");
const { jidNumber } = require("../lib/utils");

async function handle(sock, msg, jid, user, text) {
    const lower = text.toLowerCase();

    if (lower === ".afkoff") {
        delete data.afk[user];
        saveData();
        await sock.sendMessage(jid, { text: "✅ AFK dimatikan." }, { quoted: msg });
        return true;
    }

    if (lower === ".afk" || lower.startsWith(".afk ")) {
        const reason = text.replace(/^\.afk\s*/i, "").trim() || "Sedang AFK";
        data.afk[user] = { reason, time: Date.now() };
        saveData();
        await sock.sendMessage(jid, {
            text: `💤 @${jidNumber(user)} sekarang AFK.\n📝 ${reason}`,
            mentions: [user]
        }, { quoted: msg });
        return true;
    }

    return false;
}

module.exports = {
    handle,
    menu: { title: "💤 *LAINNYA*", order: 70, items: [".afk", ".afkoff"] }
};
