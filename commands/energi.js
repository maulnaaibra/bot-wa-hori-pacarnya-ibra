const { data } = require("../lib/data");
const { energyText, addEnergy, MAX_ENERGY } = require("../lib/energy");
const { isOwner, jidNumber, getMentionedJids } = require("../lib/utils");

async function handle(sock, msg, jid, user, text) {
    const lower = text.toLowerCase();

    if (lower === ".energi" || lower === ".energy") {
        await sock.sendMessage(jid, { text: energyText(user) }, { quoted: msg });
        return true;
    }

    if (lower === ".topenergi") {
        const users = Object.entries(data.users).sort((a, b) => b[1].energy - a[1].energy);
        let result = "⚡ *TOP ENERGI*\n\n";
        const mentions = [];

        users.slice(0, 10).forEach(([id, u], i) => {
            result += `${i + 1}. @${jidNumber(id)} — ${u.energy}/${MAX_ENERGY}\n`;
            mentions.push(id);
        });

        await sock.sendMessage(jid, { text: result, mentions }, { quoted: msg });
        return true;
    }

    if (lower.startsWith(".isienergi")) {
        if (!isOwner(user)) {
            await sock.sendMessage(jid, { text: "❌ Khusus owner." }, { quoted: msg });
            return true;
        }

        const mentions = getMentionedJids(msg);
        const parts = text.split(/\s+/);
        const amount = parseInt(parts[2]);

        if (!mentions.length || isNaN(amount)) {
            await sock.sendMessage(jid, { text: "Contoh:\n.isienergi @user 100" }, { quoted: msg });
            return true;
        }

        const target = mentions[0];
        const result = addEnergy(target, amount);

        await sock.sendMessage(jid, {
            text: `⚡ Energi @${jidNumber(target)} sekarang ${result}/${MAX_ENERGY}`,
            mentions: [target]
        }, { quoted: msg });
        return true;
    }

    return false;
}

module.exports = {
    handle,
    priority: 20,
    menu: { title: "⚡ *ENERGI*", order: 10, items: [".energi", ".topenergi", ".isienergi @user 100"] }
};
