const { jidNumber, isOwner, getMentionedJids, getQuotedParticipant } = require("../lib/utils");
const {
    parseDuration, formatRemaining, premiumInfo, resolveIds, grant, revoke, purgeExpired, list
} = require("../lib/premium");

const USAGE_ADD =
    "💎 *Tambah premium*\n\n" +
    ".addprem @tag 30d\n.addprem 6281234567890 1 bulan\n(atau reply pesan orangnya) .addprem 7 hari\n\n" +
    "Durasi: 12 jam, 7d, 2 minggu, 1 bulan, 1 tahun, *permanen*";

function parseTarget(msg, args) {
    const mention = getMentionedJids(msg)[0];
    if (mention) return { jid: mention, rest: args.replace(/@\d+/g, "").trim() };
    const quoted = getQuotedParticipant(msg);
    const num = args.match(/(?:^|\s)\+?(\d{8,15})(?=\s|$)/);
    if (num) return { jid: `${num[1]}@s.whatsapp.net`, rest: args.replace(num[0], " ").trim() };
    if (quoted) return { jid: quoted, rest: args.trim() };
    return { jid: null, rest: args.trim() };
}

async function handle(sock, msg, jid, user, text) {
    const m = /^\.(addprem|addpremium|delprem|delpremium|listprem|listpremium|cekprem|premium)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;
    const cmd = m[1].toLowerCase().replace("premium", "prem").replace("cekprem", "cekprem");
    const args = (m[2] || "").trim();
    const say = (t, mentions) => sock.sendMessage(jid, { text: t, ...(mentions ? { mentions } : {}) }, { quoted: msg });

    if (cmd === "cekprem" || cmd === "prem") {
        let who = user, ownerLookup = false;
        if (args && isOwner(user)) {
            const t = parseTarget(msg, args);
            if (t.jid) { who = t.jid; ownerLookup = true; }
        }
        const info = premiumInfo(who, ownerLookup ? null : msg);
        const label = ownerLookup ? `@${jidNumber(who)}` : "kamu";
        let out;
        if (info.owner) out = `👑 ${label} adalah *owner* (akses premium selamanya).`;
        else if (!info.premium) out = `🆓 Status ${label}: *Free*\n\nUpgrade ke premium lewat owner untuk membuka fitur premium.`;
        else out = `💎 Status ${label}: *Premium*\n⏳ Sisa: ${info.expires ? formatRemaining(info.remaining) : "permanen"}` +
                   (info.expires ? `\n📅 Berakhir: ${new Date(info.expires).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB` : "");
        await say(out, ownerLookup ? [who] : undefined);
        return true;
    }

    if (!isOwner(user)) { await say("❌ Khusus owner."); return true; }

    if (cmd === "listprem") {
        purgeExpired();
        const rows = list();
        if (!rows.length) { await say("💎 Belum ada pengguna premium."); return true; }
        const lines = rows.map((r, i) =>
            `${i + 1}. +${r.ids.find(x => x.length >= 8 && x.length <= 13) || r.ids[0]} — ${r.expires ? formatRemaining(r.expires - Date.now()) : "permanen"}`);
        await say(`💎 *Daftar Premium* (${rows.length})\n\n${lines.join("\n")}`);
        return true;
    }

    const { jid: target, rest } = parseTarget(msg, args);
    if (!target) { await say(cmd === "addprem" ? USAGE_ADD : "Cara pakai: *.delprem @tag* / *.delprem 6281234567890* / reply pesan orangnya"); return true; }

    const ids = await resolveIds(sock, jid.endsWith("@g.us") ? jid : null, target);
    const tag = `@${jidNumber(target)}`;

    if (cmd === "addprem") {
        const ms = parseDuration(rest);
        if (ms === null) { await say(`❌ Durasi tidak valid atau kosong.\n\n${USAGE_ADD}`); return true; }
        if (isOwner(target)) { await say("ℹ️ Owner sudah otomatis premium."); return true; }
        const { record, extended } = grant(ids, ms, jidNumber(user));
        await say(
            `✅ ${tag} ${extended ? "diperpanjang" : "sekarang"} *premium*.\n⏳ ${record.expires ? "Sisa: " + formatRemaining(record.expires - Date.now()) : "Permanen"}`,
            [target]
        );
        return true;
    }

    const removed = revoke(ids);
    await say(removed ? `✅ Premium ${tag} dicabut.` : `ℹ️ ${tag} bukan pengguna premium.`, [target]);
    return true;
}

module.exports = {
    handle,
    menu: [
        { title: "💎 *PREMIUM*", order: 75, items: [".cekprem (status premium kamu)"] },
        { title: "👑 *OWNER*", order: 90, items: [".addprem <@tag/nomor> <durasi>", ".delprem <@tag/nomor>", ".listprem"] }
    ]
};
