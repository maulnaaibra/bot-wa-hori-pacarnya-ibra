const { isOwner, isGroup, requireGroupAdmin } = require("../lib/utils");
const ai = require("../lib/aiSettings");

const OPTIONS = {
    "on":  { done: "✅ Auto AI *diaktifkan* di chat ini.",  apply: jid => ai.setChat(jid, true) },
    "off": { done: "✅ Auto AI *dimatikan* di chat ini.",   apply: jid => ai.setChat(jid, false) },
    "on-group":  { owner: true, done: "✅ Auto AI diaktifkan di *semua grup*.",  apply: () => ai.setScope("group", true) },
    "off-group": { owner: true, done: "✅ Auto AI dimatikan di *semua grup*.",   apply: () => ai.setScope("group", false) },
    "on-private":  { owner: true, done: "✅ Auto AI diaktifkan di *semua chat pribadi*.", apply: () => ai.setScope("private", true) },
    "off-private": { owner: true, done: "✅ Auto AI dimatikan di *semua chat pribadi*.",  apply: () => ai.setScope("private", false) },
    "on-all":  { owner: true, done: "✅ Auto AI diaktifkan di *semua chat*.", apply: () => ai.setScope("all", true) },
    "off-all": { owner: true, done: "✅ Auto AI dimatikan di *semua chat*.",  apply: () => ai.setScope("all", false) },
    "on-energy":  { owner: true, done: "✅ Chat AI sekarang *memotong energi*.",        apply: () => ai.setEnergy(true) },
    "off-energy": { owner: true, done: "✅ Chat AI sekarang *gratis* (tanpa energi).",  apply: () => ai.setEnergy(false) },
    "on-partresponse":  { owner: true, done: "✅ Jawaban AI *dipecah* jadi beberapa pesan.", apply: () => ai.setPartResponse(true) },
    "off-partresponse": { owner: true, done: "✅ Jawaban AI dikirim *utuh* dalam satu pesan.", apply: () => ai.setPartResponse(false) }
};

const flag = v => (v ? "🟢 Aktif" : "🔴 Mati");

function statusText(jid, user) {
    const s = ai.snapshot(jid);
    let t =
        "🤖 *AUTO AI*\n\n" +
        `• Chat ini     : ${flag(s.chat)}\n` +
        `• Semua grup   : ${flag(s.group)}\n` +
        `• Semua privat : ${flag(s.private)}\n` +
        `• Potong energi: ${s.energy ? "ya" : "tidak"}\n` +
        `• Pecah jawaban: ${s.partResponse ? "ya" : "tidak"}\n\n` +
        "*Chat ini:* .autoai on / .autoai off" +
        (isGroup(jid) ? " (admin)" : "");
    if (isOwner(user)) {
        t += "\n\n*Owner:*\n.autoai on-group / off-group\n.autoai on-private / off-private\n.autoai on-all / off-all\n" +
             ".autoai on-energy / off-energy\n.autoai on-partResponse / off-partResponse";
    }
    return t;
}

async function handle(sock, msg, jid, user, text) {
    const m = /^\.autoai(?:\s+(\S+))?\s*$/i.exec(text.trim());
    if (!m) return false;
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });
    const key = (m[1] || "").toLowerCase();

    if (!key) { await say(statusText(jid, user)); return true; }
    const opt = OPTIONS[key];
    if (!opt) { await say(`❌ Opsi tidak dikenal.\n\n${statusText(jid, user)}`); return true; }

    if (opt.owner && !isOwner(user)) { await say("❌ Opsi ini khusus owner."); return true; }
    // on/off di grup: admin atau owner
    if (!opt.owner && isGroup(jid) && !isOwner(user) && !await requireGroupAdmin(sock, jid, msg, user)) return true;

    opt.apply(jid);
    await say(opt.done);
    return true;
}

module.exports = {
    handle,
    menu: [
        { title: "🤖 *AI*", order: 50, items: [".autoai on/off (AI otomatis di chat ini)"] },
        { title: "👑 *OWNER*", order: 90, items: [".autoai on-all/off-all/on-group/off-private/on-energy/on-partResponse"] }
    ]
};
