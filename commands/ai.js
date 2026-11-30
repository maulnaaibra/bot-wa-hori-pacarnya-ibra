/*
 * commands/ai.js — AI utama bot (Google Gemini / OpenAI-compatible), bisa baca foto & stiker.
 * Export replyAI() dipakai index.js untuk auto-reply.
 *
 * Fitur:
 *  - ingat riwayat obrolan per orang (lib/memory.js)
 *  - batas token harian per orang (lib/quota.js) — owner/admin bebas
 *  - .ai reset / .ai ingatan / .ai kuota
 */

const gemini = require("../lib/gemini");
const vision = require("../lib/vision");
const memory = require("../lib/memory");
const quota = require("../lib/quota");
const agent = require("../lib/agent");
const tasks = require("../lib/tasks");
const { useEnergy, addEnergy, ENERGY_COST_AI } = require("../lib/energy");

const REPLY_COST = Number.isFinite(Number(ENERGY_COST_AI)) ? Number(ENERGY_COST_AI) : 2;

function cleanPrompt(text, cmd) {
    return String(text || "").replace(new RegExp("^\\." + cmd + "\\b", "i"), "").trim();
}

/* cek owner tanpa bikin crash kalau utils tidak lengkap */
function amOwner(user) {
    try { return require("../lib/utils").isOwner(user); } catch { return false; }
}

function quotaText(user, isOwner) {
    const s = quota.status(user, isOwner);
    if (s.unlimited) {
        return s.owner
            ? `👑 Kamu owner, jadi pakai AI tanpa batas.\nBatas user biasa: ${s.limit.toLocaleString("id-ID")} token/hari.`
            : `♾️ Kuota AI sedang tanpa batas.`;
    }
    const bar = "█".repeat(Math.round((s.used / s.limit) * 10)) + "░".repeat(10 - Math.round((s.used / s.limit) * 10));
    return (
        `🎫 *KUOTA AI HARI INI*\n\n${bar}\n` +
        `Terpakai: ${s.used.toLocaleString("id-ID")} / ${s.limit.toLocaleString("id-ID")} token\n` +
        `Sisa: ${s.remaining.toLocaleString("id-ID")} token\n\n` +
        `_Reset otomatis tiap tengah malam (WIB)._`
    );
}

async function answer(sock, msg, jid, user, prompt, opts = {}) {
    const mediaBuffer = opts.mediaBuffer !== undefined
        ? opts.mediaBuffer
        : await require("../lib/media").rawBuffer(msg, sock);
    const question = prompt || (mediaBuffer ? "Jelaskan isi gambar/stiker ini." : "");
    if (!question) {
        await sock.sendMessage(jid, {
            text: "❌ Tanya apa?\n\nContoh:\n.ai cara bikin nasi goreng\n.ai (sambil kirim foto) ini apa?"
        }, { quoted: msg });
        return false;
    }

    const owner = amOwner(user);

    // kuota token harian (owner bebas)
    const q = quota.check(user, owner);
    if (!q.ok) {
        await sock.sendMessage(jid, {
            text:
                `❌ Kuota AI kamu hari ini sudah habis.\n\n` +
                `Terpakai: ${q.used.toLocaleString("id-ID")} / ${q.limit.toLocaleString("id-ID")} token\n` +
                `_Reset otomatis tiap tengah malam (WIB)._`
        }, { quoted: msg });
        return true;
    }

    const charge = opts.charge !== false;
    if (charge && !useEnergy(user, REPLY_COST)) {
        await sock.sendMessage(jid, { text: `❌ Energi kamu kurang (butuh ${REPLY_COST}).` }, { quoted: msg });
        return true;
    }

    // batas "kerja" (model berbayar) per orang per hari; owner bebas
    const perluKerja = agent.perluKerja(question, Boolean(mediaBuffer));
    if (perluKerja && !owner) {
        const sisa = tasks.sisa(user);
        if (sisa <= 0) {
            await sock.sendMessage(jid, {
                text:
                    `❌ Batas kerja AI kamu hari ini sudah habis (${tasks.LIMIT}x).\n\n` +
                    `Ngobrol biasa tetap bisa kok. Besok limitnya reset.`
            }, { quoted: msg });
            return true;
        }
        tasks.pakai(user);
    }

    const memKey = memory.keyOf(jid, user);
    const history = opts.useMemory === false ? [] : memory.getHistory(memKey);

    try { await sock.sendPresenceUpdate("composing", jid); } catch {}

    try {
        const hasil = await agent.jalankanAgent({
            systemPrompt: gemini.CHAT_RULES,
            history,
            prompt: question,
            mediaBuffer,
            sock, jid, msg, owner,
            askChat: (messages, toolDefs, adaMedia, model) => require("../lib/openai").chat({ messages, tools: toolDefs, model }),
            onKirim: async (k) => {
                if (k.jenis === "dokumen") {
                    await sock.sendMessage(jid, {
                        document: require("fs").readFileSync(k.file),
                        fileName: k.nama,
                        mimetype: k.mime
                    }, { quoted: msg });
                } else if (k.jenis === "gambar") {
                    await sock.sendMessage(jid, { image: k.buffer, mimetype: k.mime }, { quoted: msg });
                } else if (k.jenis === "stiker") {
                    await sock.sendMessage(jid, { sticker: k.buffer }, { quoted: msg });
                } else if (k.jenis === "vn") {
                    await sock.sendMessage(jid, { audio: k.buffer, mimetype: k.mime || "audio/ogg; codecs=opus", ptt: true }, { quoted: msg });
                }
            }
        });

        const teks = String(hasil.text || "").trim();
        if (teks) await sock.sendMessage(jid, { text: teks }, { quoted: msg });
        if (hasil.usage) quota.add(user, hasil.usage, owner);
        if (opts.useMemory !== false && teks) memory.addTurn(memKey, question, teks);
    } catch (e) {
        if (charge) addEnergy(user, REPLY_COST);
        console.log("AI ERROR:", e.message);
        await sock.sendMessage(jid, { text: `❌ AI gagal: ${e.message}` }, { quoted: msg });
    } finally {
        try { await sock.sendPresenceUpdate("paused", jid); } catch {}
    }
    return true;
}

/* dipakai index.js untuk auto-reply chat biasa */
async function replyAI(sock, msg, jid, user, username, prompt) {
    return answer(sock, msg, jid, user, String(prompt || "").trim(), { charge: false });
}

/* dipakai kalau plugin memanggil replyAI dengan history (kompatibilitas) */
async function generate(prompt, images) {
    return gemini.ask({ prompt, images: images || [] });
}

async function handle(sock, msg, jid, user, text) {
    const m = /^\.(ai|ask|tanya)(?:\s+([\s\S]*))?$/i.exec(String(text || "").trim());
    if (!m) return false;

    const args = (m[2] || "").trim();
    const low = args.toLowerCase();

    // kontrol ingatan
    if (["reset", "lupakan", "hapus ingatan", "clear"].includes(low)) {
        const memKey = memory.keyOf(jid, user);
        const had = memory.reset(memKey);
        await sock.sendMessage(jid, {
            text: had
                ? "🧽 Oke, aku lupa semua obrolan kita. Mulai dari awal ya."
                : "🧽 Belum ada obrolan yang perlu dilupakan."
        }, { quoted: msg });
        return true;
    }

    if (["ingatan", "memory", "memori", "history"].includes(low)) {
        const memKey = memory.keyOf(jid, user);
        const s = memory.stats(memKey);
        await sock.sendMessage(jid, {
            text: s.pesan
                ? `🧠 Aku ingat ${s.pesan} pesan terakhir dari kita (sejak ${s.umurMenit} menit lalu).\nBatas ingatan: ${memory.MAX_TURNS} pasang tanya-jawab.\nKetik *.ai reset* buat mulai baru.`
                : "🧠 Belum ada ingatan. Ajak ngobrol dulu ya."
        }, { quoted: msg });
        return true;
    }

    if (["kuota", "limit", "token", "sisa"].includes(low)) {
        await sock.sendMessage(jid, { text: quotaText(user, amOwner(user)) }, { quoted: msg });
        return true;
    }

    if (["on", "off", "enable", "disable"].includes(low)) return false; // biar ditangani plugin setting

    await answer(sock, msg, jid, user, args);
    return true;
}

module.exports = {
    replyAI,
    generate,
    answer,
    handle,
    menu: {
        title: "🤖 *AI*",
        order: 10,
        items: [
            ".ai <pertanyaan> — tanya AI (teks)",
            ".ai (kirim/reply foto atau stiker) — AI baca gambar",
            ".ai kuota — cek sisa kuota token hari ini",
            ".ai ingatan — cek ingatan obrolan",
            ".ai reset — hapus ingatan obrolan",
            ".gpt <pertanyaan> — sama seperti .ai"
        ]
    }
};
