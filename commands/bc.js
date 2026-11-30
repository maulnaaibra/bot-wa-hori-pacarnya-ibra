const { isOwner, getQuoted } = require("../lib/utils");
const { findMedia, downloadMedia } = require("../lib/mediaUtil");

const DELAY_MS = Number(process.env.BROADCAST_DELAY) || 1500;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// caption/teks dari pesan yang dibalas
const textOf = m => m?.conversation || m?.extendedTextMessage?.text || m?.imageMessage?.caption || m?.videoMessage?.caption || "";

let running = false;

async function handle(sock, msg, jid, user, text) {
    const m = /^\.(?:broadcast|bc)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    if (!isOwner(user)) { await say("❌ Khusus owner."); return true; }

    const content = (m[1] || "").trim() || textOf(getQuoted(msg)).trim();
    const media = findMedia(msg, ["image", "video"]);
    if (!content && !media) {
        await say("❗ Masukkan teks, balas pesan teks/gambar/video, atau kirim gambar/video dengan caption *.bc*.\n\nContoh:\n.broadcast Halo semuanya!\n.bc Halo semuanya!");
        return true;
    }
    let buffer = null;
    if (media) {
        try { buffer = await downloadMedia(media); }
        catch (e) { await say(`❌ Gagal mengunduh ${media.type}: ${String(e.message || e).slice(0, 120)}`); return true; }
    }
    if (running) { await say("⏳ Broadcast sebelumnya masih berjalan, tunggu selesai dulu."); return true; }

    running = true;
    try {
        const groups = Object.keys(await sock.groupFetchAllParticipating());
        await say(`📨 Mengirim ${media ? media.type : "pesan"} ke *${groups.length} grup*...\nHarap tunggu sebentar...`);

        const who = msg.pushName ? ` ${msg.pushName}` : "";
        const body = `📢 *PESAN DARI OWNER${who}*` + (content ? `\n\n*Informasi:*\n- ${content}` : "");
        const payload = !media ? { text: body } : {
            [media.type]: buffer,
            caption: body,
            ...(media.type === "video" ? { mimetype: media.content.mimetype || "video/mp4", gifPlayback: Boolean(media.content.gifPlayback) } : {})
        };
        let sent = 0;
        for (const gid of groups) {
            try { await sock.sendMessage(gid, payload); sent++; }
            catch (e) { console.log(`BROADCAST gagal kirim ke ${gid}:`, e?.message || e); }
            await sleep(DELAY_MS);
        }
        await say(`✅ Selesai!\nPesan berhasil dikirim ke *${sent} grup* dari *${groups.length} grup* total.`);
    } finally {
        running = false;
    }
    return true;
}

module.exports = {
    handle,
    priority: 0,
    menu: [
        { title: "👑 *OWNER*", order: 90, items: [".broadcast <pesan> / .bc <pesan> (teks/gambar/video, kirim ke semua grup)"] }
    ]
};
