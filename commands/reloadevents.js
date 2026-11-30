const { isOwner } = require("../lib/utils");

async function handle(sock, msg, jid, user, text) {
    if (!/^\.(reloadevents|reload)$/i.test(text.trim())) return false;
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    if (!isOwner(user)) {
        await say("❌ Khusus owner.");
        return true;
    }

    const { reloadPlugins } = require("../lib/loader");
    const r = reloadPlugins();

    let out = `Success✅, All Events have been reloaded!\n\n🔌 Plugin aktif: ${r.loaded}`;
    if (r.added.length)   out += `\n➕ Baru: ${r.added.join(", ")}`;
    if (r.removed.length) out += `\n➖ Dihapus: ${r.removed.join(", ")}`;
    if (r.failed.length) {
        out += `\n\n⚠️ Gagal dimuat (memakai versi lama):`;
        for (const f of r.failed) out += `\n• ${f.name}: ${f.error}`;
    }
    await say(out);
    return true;
}

module.exports = {
    handle,
    menu: { title: "👑 *OWNER*", order: 90, items: [".reloadevents (muat ulang semua plugin)"] }
};
