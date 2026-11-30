const { isOwner } = require("../lib/utils");

async function handle(sock, msg, jid, user, text) {
    if (text.toLowerCase() !== ".myid") return false;
    await sock.sendMessage(jid, {
        text: `🆔 ID kamu: ${user}\n📌 Owner? ${isOwner(user) ? "ya" : "tidak"}`
    }, { quoted: msg });
    return true;
}

module.exports = {
    handle,
    menu: { title: "💤 *LAINNYA*", order: 70, items: [".myid"] }
};
