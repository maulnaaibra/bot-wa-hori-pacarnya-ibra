const {
    getContextInfo, requireGroupAdmin, isBotJid, isBotAdmin
} = require("../lib/utils");

const ALLOWED = [
    { sec: 86400,   label: "24 jam" },
    { sec: 604800,  label: "7 hari" },
    { sec: 2592000, label: "30 hari" }
];

const UNIT = [
    [/^(d|detik|s|sec)$/, 1],
    [/^(m|mnt|menit|min)$/, 60],
    [/^(j|jam|h|hr|hour|hours)$/, 3600],
    [/^(hari|day|days)$/, 86400],
    [/^(w|mg|minggu|week|weeks)$/, 604800],
    [/^(bln|bulan|month|months)$/, 2592000]
];
function parseDuration(str) {
    const re = /(\d+)\s*([a-z]+)/gi;
    let total = 0, found = false, m;
    while ((m = re.exec(String(str || "").toLowerCase()))) {
        const n = parseInt(m[1]);
        const u = m[2] === "d" ? "hari" : m[2];   
        const rule = UNIT.find(([r]) => r.test(u));
        if (!rule) return null;
        total += n * rule[1];
        found = true;
    }
    return found && total > 0 ? total : null;
}

async function handle(sock, msg, jid, user, text) {
    const m = /^\.pinchat(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;
    const args = (m[1] || "").trim();
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    if (!await requireGroupAdmin(sock, jid, msg, user)) return true;

    const ctx = getContextInfo(msg);
    if (!ctx?.stanzaId) {
        await say("❌ Reply pesan yang mau di-pin.\nContoh: reply pesan lalu ketik *.pinchat 1d*");
        return true;
    }
    if (!args) {
        await say("❓ Mau di-pin berapa lama?\nContoh: *.pinchat 24 jam*, *.pinchat 7d*, *.pinchat 1 bulan*");
        return true;
    }

    const wanted = parseDuration(args);
    if (!wanted) {
        await say("❌ Durasi tidak valid.\nContoh: *24 jam*, *7d*, *1 minggu*, *30 hari*");
        return true;
    }
    if (!await isBotAdmin(sock, jid)) {
        await say("❌ Bot harus jadi admin grup dulu untuk mem-pin pesan.");
        return true;
    }

    const pick = ALLOWED.find(a => a.sec >= wanted) || ALLOWED[ALLOWED.length - 1];

    try {
        await sock.sendMessage(jid, {
            pin: {
                remoteJid: jid,
                fromMe: isBotJid(ctx.participant, sock),
                id: ctx.stanzaId,
                participant: ctx.participant
            },
            type: 1,  
            time: pick.sec
        });
        if (pick.sec !== wanted) {
            await say(`📌 Dipin selama *${pick.label}* (WhatsApp hanya mendukung 24 jam, 7 hari, atau 30 hari).`);
        }
    } catch (e) {
        console.log("PINCHAT ERROR:", e.message);
        await say(`❌ Enggak bisa nge-pin.\n_${e.message}_`);
    }
    return true;
}

module.exports = {
    handle,
    groupOnly: true,
    menu: { title: "📢 *GRUP*", order: 40, items: [".pinchat <durasi> (reply pesan)"] },
    parseDuration
};
