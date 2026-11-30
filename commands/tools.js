const sharp = require("sharp");
const { findMedia, downloadMedia } = require("../lib/mediaUtil");
const { termaiCdn } = require("../lib/termaiCdn");
const { useEnergy, addEnergy } = require("../lib/energy");
const { requirePremium } = require("../lib/premium");

const COST = { nano: 25 };
const env = k => (process.env[k] || "").trim().replace(/^["']|["']$/g, "");
const NANO_PREMIUM = !/^(0|false|no|off)$/i.test(env("NANO_PREMIUM"));

async function nano(ctx, prompt) {
    const { sock, jid, msg, say } = ctx;
    if (NANO_PREMIUM && !(await requirePremium(sock, msg, jid, ctx.user))) return;
    if (!prompt) return say("❗ Masukkan prompt edit.\n\nContoh:\n.nano tambahkan pocong di belakang\n\nBisa reply gambar atau stiker.");
    const media = findMedia(msg, ["image", "sticker"]);
    if (!media) return say("❌ Gambar/stiker tidak ditemukan.\nKirim atau reply gambar/stiker dengan *.nano <prompt>*");

    return ctx.run(COST.nano, async () => {
        sock.sendMessage(jid, { react: { text: "⏱️", key: msg.key } }).catch(() => {});
        let input = await downloadMedia(media);
        if (media.type === "sticker") {
            try { input = await sharp(input, { pages: 1 }).png().toBuffer(); }
            catch (e) { console.log("NANO STICKER CONVERT:", e.message); }
        }
        const imgUrl = await termaiCdn(input);
        const api = `https://api.snowping.cfd/api/imageai/nanobanana?url=${encodeURIComponent(imgUrl)}&prompt=${encodeURIComponent(prompt)}`;
        const res = await fetch(api, { signal: AbortSignal.timeout(120000) });
        const json = await res.json().catch(() => null);
        if (json?.status !== 200 || !json?.result?.image) {
            throw new Error(json?.message || json?.msg || "API tidak mengembalikan gambar");
        }
        await sock.sendMessage(jid, {
            image: { url: json.result.image },
            caption: `🍌 *Nano Banana Edit*\n\n📝 Prompt:\n${prompt}`
        }, { quoted: msg });
        sock.sendMessage(jid, { react: { text: "✅", key: msg.key } }).catch(() => {});
    });
}

async function handle(sock, msg, jid, user, text) {
    const m = /^\.nano(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return false;
    const args = (m[1] || "").trim();
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    const run = async (cost, fn) => {
        if (!useEnergy(user, cost)) return say(`❌ Energi kamu kurang (butuh ${cost}). Cek dengan .energi`);
        try {
            await fn();
        } catch (e) {
            console.log("TOOLS NANO ERROR:", e.message);
            addEnergy(user, cost);
            sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }).catch(() => {});
            await say(`❌ Gagal menjalankan Nano Banana\n\n• Error:\n${e.message}\n\n_Energi dikembalikan._`);
        }
    };

    await nano({ sock, jid, msg, user, say, run }, args);
    return true;
}

module.exports = {
    handle,
    menu: { title: "🧰 *TOOLS*", order: 36, items: [".nano <prompt> (reply gambar/stiker, edit AI) 💎"] }
};
