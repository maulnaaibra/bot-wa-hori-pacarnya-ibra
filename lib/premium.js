const { data, saveData } = require("./data");
const { jidNumber, isOwner, getGroupMetadata } = require("./utils");

const list = () => (data.premium ||= []);
const FOREVER = /^(permanen|permanent|selamanya|forever|lifetime|unlimited)$/i;

const UNITS = [
    [/^(d|detik|s|sec|second|seconds)$/i, 1000],
    [/^(mnt|menit|min|minute|minutes)$/i, 60e3],
    [/^(j|jam|h|hr|hour|hours)$/i, 3600e3],
    [/^(hari|day|days)$/i, 86400e3],
    [/^(w|mg|minggu|week|weeks)$/i, 7 * 86400e3],
    [/^(bln|bulan|mo|month|months)$/i, 30 * 86400e3],
    [/^(th|thn|tahun|y|yr|year|years)$/i, 365 * 86400e3]
];

function parseDuration(str) {
    const s = String(str || "").trim();
    if (!s) return null;
    if (FOREVER.test(s)) return 0;
    const re = /(\d+)\s*([a-z]+)/gi;
    let total = 0, found = false, m;
    while ((m = re.exec(s))) {
        const unit = m[2].toLowerCase() === "d" ? "hari" : m[2];
        const rule = UNITS.find(([r]) => r.test(unit));
        if (!rule) return null;
        total += parseInt(m[1]) * rule[1];
        found = true;
    }
    return found && total > 0 ? total : null;
}

function formatRemaining(ms) {
    if (ms <= 0) return "habis";
    const d = Math.floor(ms / 86400e3), h = Math.floor(ms % 86400e3 / 3600e3), m = Math.floor(ms % 3600e3 / 60e3);
    const parts = [];
    if (d) parts.push(`${d} hari`);
    if (h) parts.push(`${h} jam`);
    if (!d && m) parts.push(`${m} menit`);
    return parts.join(" ") || "kurang dari 1 menit";
}

const expired = r => r.expires && r.expires <= Date.now();

function purgeExpired() {
    const before = list().length;
    data.premium = list().filter(r => !expired(r));
    if (data.premium.length !== before) saveData();
}

function idsFrom(user, msg) {
    const k = msg?.key || {};
    return [...new Set([user, k.participant, k.participantPn, k.senderPn, k.participantAlt, k.remoteJidAlt]
        .filter(Boolean).map(jidNumber).filter(Boolean))];
}

const findRecord = ids => list().find(r => !expired(r) && r.ids.some(i => ids.includes(i)));

function isPremium(user, msg) {
    if (isOwner(user)) return true;
    const ids = idsFrom(user, msg);
    const rec = findRecord(ids);
    if (!rec) return false;
    const fresh = ids.filter(i => !rec.ids.includes(i));
    if (fresh.length) { rec.ids.push(...fresh); saveData(); }
    return true;
}

function premiumInfo(user, msg) {
    if (isOwner(user)) return { premium: true, owner: true, expires: 0, remaining: Infinity };
    const rec = findRecord(idsFrom(user, msg));
    if (!rec) return { premium: false };
    return { premium: true, expires: rec.expires, remaining: rec.expires ? rec.expires - Date.now() : Infinity };
}

async function resolveIds(sock, groupJid, target) {
    const ids = new Set([jidNumber(target)]);
    const meta = groupJid ? await getGroupMetadata(sock, groupJid) : null;
    const p = meta?.participants?.find(p =>
        [p.id, p.lid, p.phoneNumber].filter(Boolean).some(x => jidNumber(x) === jidNumber(target)));
    if (p) [p.id, p.lid, p.phoneNumber].filter(Boolean).forEach(x => ids.add(jidNumber(x)));
    return [...ids].filter(Boolean);
}

function grant(ids, ms, by) {
    purgeExpired();
    const rec = list().find(r => r.ids.some(i => ids.includes(i)));
    const now = Date.now();
    if (rec) {
        rec.ids = [...new Set([...rec.ids, ...ids])];
        rec.expires = ms === 0 || rec.expires === 0 ? 0 : Math.max(rec.expires, now) + ms;
        rec.by = by;
        saveData();
        return { record: rec, extended: true };
    }
    const record = { ids: [...new Set(ids)], expires: ms === 0 ? 0 : now + ms, addedAt: now, by };
    list().push(record);
    saveData();
    return { record, extended: false };
}

function revoke(ids) {
    const before = list().length;
    data.premium = list().filter(r => !r.ids.some(i => ids.includes(i)));
    if (data.premium.length !== before) saveData();
    return before - data.premium.length;
}

async function requirePremium(sock, msg, jid, user) {
    if (isPremium(user, msg)) return true;
    await sock.sendMessage(jid, {
        text: "💎 Fitur ini khusus *premium*.\n\nHubungi owner untuk upgrade. Cek status kamu dengan *.cekprem*"
    }, { quoted: msg });
    return false;
}

module.exports = {
    parseDuration, formatRemaining, isPremium, premiumInfo, requirePremium,
    resolveIds, grant, revoke, purgeExpired, list
};
