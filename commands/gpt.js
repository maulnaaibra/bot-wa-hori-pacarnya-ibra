/*
 * commands/gpt.js — pengganti .gpt lama (yang pakai Termai, sekarang rusak).
 * Pakai Google AI: bisa teks, foto, dan stiker.
 */

const gemini = require("../lib/gemini");
const vision = require("../lib/vision");
const memory = require("../lib/memory");
const { useEnergy, addEnergy, ENERGY_COST_AI } = require("../lib/energy");

const COST = Number.isFinite(Number(ENERGY_COST_AI)) ? Number(ENERGY_COST_AI) : 2;
const DEFAULT_Q = "Jelaskan isi gambar ini secara singkat.";

function parse(text) {
    const m = /^\.(gpt|gpt4|vision|imgai)(?:\s+([\s\S]*))?$/i.exec(String(text || "").trim());
    if (!m) return null;
    return { cmd: m[1].toLowerCase(), prompt: (m[2] || "").trim() };
}

async function handle(sock, msg, jid, user, text) {
    const parsed = parse(text);
    if (!parsed) return false;

    const { prompt } = parsed;
    let media = [];
    try {
        media = await vision.mediaToParts(msg);
    } catch (e) {
        console.log("[GPT] media error:", e.message);
    }

    const question = prompt || (media.length ? DEFAULT_Q : "");
    if (!question) {
        await sock.sendMessage(jid, {
            text: "❌ Contoh:\n.gpt apa itu black hole?\n.gpt (kirim/reply foto) ini gambar apa?\n.gpt (reply stiker) ini stiker apa?"
        }, { quoted: msg });
        return true;
    }

    if (!useEnergy(user, COST)) {
        await sock.sendMessage(jid, { text: `❌ Energi kamu kurang (butuh ${COST}). Cek .energi` }, { quoted: msg });
        return true;
    }

    const memKey = memory.keyOf(jid, user);
    const history = memory.getHistory(memKey);

    try { await sock.sendPresenceUpdate("composing", jid); } catch {}

    try {
        if (media.length) await sock.sendMessage(jid, { text: "👀 Membaca gambar..." }, { quoted: msg });
        const answer = await gemini.ask({ prompt: question, images: media, history });
        await sock.sendMessage(jid, { text: answer }, { quoted: msg });
        memory.addTurn(memKey, question, answer);
    } catch (e) {
        addEnergy(user, COST);
        console.log("[GPT] error:", e.message);
        await sock.sendMessage(jid, { text: `❌ Gagal: ${e.message}\n_Energi dikembalikan._` }, { quoted: msg });
    } finally {
        try { await sock.sendPresenceUpdate("paused", jid); } catch {}
    }
    return true;
}

module.exports = {
    handle,
    menu: {
        title: "🧠 *GPT / AI*",
        order: 11,
        items: [
            ".gpt <pertanyaan>",
            ".gpt (kirim/reply foto) — AI baca gambar",
            ".gpt (reply stiker) — AI baca stiker",
            ".vision <pertanyaan> — alias"
        ]
    }
};
