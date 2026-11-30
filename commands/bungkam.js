const {
    jidNumber, requireGroupAdmin, getMentionedJids, getQuotedParticipant
} = require("../lib/utils");
const {
    enforce, muteUser, unmuteUser, setGroupMute, isGroupMuted
} = require("../lib/bungkam");

async function handle(sock, msg, jid, user, text) {
    const clean = text.trim();
    const m = /^\.(bungkamgc|unbungkam|bungkam)(?:\s|$)/i.exec(clean);
    const isGroupToggle = Boolean(m) && m[1].toLowerCase() === "bungkamgc";

    if (await enforce(sock, msg, jid, user, { skipGroupMute: isGroupToggle })) return true;
    if (!m) return false;

    const cmd = m[1].toLowerCase();
    const say = (t, mentions) => sock.sendMessage(jid, { text: t, ...(mentions ? { mentions } : {}) }, { quoted: msg });

    if (!await requireGroupAdmin(sock, jid, msg, user)) return true;

    if (cmd === "bungkamgc") {
        const arg = clean.split(/\s+/)[1]?.toLowerCase();
        if (arg !== "on" && arg !== "off") {
            await say(
                `Status bungkam grup: *${isGroupMuted(jid) ? "AKTIF" : "NONAKTIF"}*\n\n` +
                `• .bungkamgc on\n• .bungkamgc off\n\n` +
                `Jika aktif, semua pesan member (kecuali owner) akan otomatis dihapus.`
            );
            return true;
        }
        setGroupMute(jid, arg === "on");
        await say(arg === "on"
            ? "🔇 Bungkam grup *AKTIF*. Semua pesan member (kecuali owner) akan otomatis dihapus."
            : "🔊 Bungkam grup *NONAKTIF*.");
        return true;
    }

    const target =
        getMentionedJids(msg).find(j => jidNumber(j) !== jidNumber(user)) ||
        getQuotedParticipant(msg) || null;

    if (!target) {
        await say(
            `Cara penggunaan:\n\n• .${cmd} @tag\n• Reply pesan member lalu .${cmd}` +
            (cmd === "bungkam" ? "\n\nMember yang dibungkam akan otomatis dihapus semua pesannya." : "")
        );
        return true;
    }

    const tag = `@${jidNumber(target)}`;

    if (cmd === "bungkam") {
        const res = await muteUser(sock, jid, user, target);
        if (!res.ok && res.reason === "self") await say("Tidak bisa membungkam diri sendiri / bot.");
        else if (!res.ok && res.reason === "owner") await say("❌ Owner tidak bisa dibungkam.");
        else if (!res.ok) await say(`⚠️ ${tag} sudah dibungkam di grup ini.`, [target]);
        else await say(`🔇 ${tag} sekarang dibungkam. Semua pesannya akan otomatis dihapus.`, [target]);
        return true;
    }

    const res = await unmuteUser(sock, jid, target);
    if (!res.ok) await say(`ℹ️ ${tag} tidak sedang dibungkam.`, [target]);
    else await say(`🔊 ${tag} sudah tidak dibungkam.`, [target]);
    return true;
}

module.exports = {
    handle,
    groupOnly: true,
    priority: -10,
    menu: {
        title: "📢 *GRUP*",
        order: 40,
        items: [".bungkam @user / reply", ".unbungkam @user / reply", ".bungkamgc on/off"]
    }
};
