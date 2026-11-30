/*
 * lib/agent.js — inti "AI beneran": model bisa memanggil tool sendiri.
 *
 * Alur:
 *   user kirim pesan
 *     -> model diberi daftar tool
 *     -> kalau model minta tool, kita jalankan
 *     -> hasil tool dikirim balik ke model
 *     -> model menjawab final (atau minta tool lain, maks beberapa putaran)
 *
 * Tidak perlu command. User cuma ngobrol biasa.
 */

const tools = require("./tools");

const MAX_ROUNDS = 4;

/* Model dipilih otomatis:
 *   chat  -> AI_MODEL_CHAT (model gratis, tanpa potong limit)
 *   kerja -> AI_MODEL (model berbayar yang lebih pintar)
 */
const MODEL_KERJA = (process.env.AI_MODEL || "").trim();
const MODEL_CHAT = (process.env.AI_MODEL_CHAT || "hungerg-free").trim();

const POLA_KERJA = /\b(pdf|dokumen|laporan|catatan|file|hitung|matematika|berapa|kali|tambah|kurang|bagi|persen|akar|edit|foto|gambar|blur|hitam putih|jam|tanggal|hari|rangkum|ringkas|terjemah|translate)\b/i;

function perluKerja(prompt, adaMedia) {
    if (adaMedia) return true;
    return POLA_KERJA.test(String(prompt || ""));
}

function pilihModel(prompt, adaMedia) {
    if (perluKerja(prompt, adaMedia) && MODEL_KERJA) return MODEL_KERJA;
    return MODEL_CHAT || MODEL_KERJA || undefined;
}

/* ---------- definisi tool ---------- */
function definisi(adaMedia) {
    const list = tools.DEFINITIONS.filter(t => {
        // tool yang butuh media hanya muncul kalau memang ada media
        const butuhMedia = ["edit_foto", "jadikan_gambar", "bikin_stiker", "jadikan_vn"];
        if (butuhMedia.includes(t.function.name)) return Boolean(adaMedia);
        return true;
    });
    return list;
}

/* ---------- pesan sistem ---------- */
function sistem(nama) {
    const base = typeof nama === "string" ? nama : "";
    return `${base}

KAMU PUNYA TOOL. Gunakan kalau perlu, jangan cuma bilang "tidak bisa":
- buat_pdf     : kalau user minta dokumen/PDF/catatan/laporan.
- hitung       : WAJIB untuk semua soal matematika. Jangan hitung di kepala.
- edit_foto    : kalau user minta edit foto yang dia kirim (hitam putih, blur, dll).
- jadikan_gambar : kalau user minta stiker/gambarnya dijadikan file gambar ("jadiin gambar", "kirim sebagai foto").
- bikin_stiker   : kalau user minta "jadiin stiker" dari foto/gambar.
- jadikan_vn     : kalau user minta audio dijadikan voice note (VN).
- info_grup      : kalau user tanya jumlah anggota, siapa saja, atau admin grup.
- jam_sekarang : kalau user tanya tanggal/jam/hari.

Aturan:
- Jangan pernah bilang "aku tidak bisa bikin PDF/file" — kamu BISA, pakai tool.
- Setelah tool berhasil, beri tahu user singkat bahwa file sudah dikirim.
- Jangan menyebut nama tool ke user.

Gaya jawab:
- Bahasa Indonesia santai, pakai aku/kamu.
- Tulis TEKS BIASA. Jangan pakai markdown sama sekali: tanpa bintang **, tanpa pagar #, tanpa tabel, tanpa blok kode.
- Singkat dan langsung ke inti. Kalau user minta detail, baru jawab panjang.
- Kalau user mengirim gambar atau stiker, kamu BISA melihatnya. Jelaskan isinya dengan jujur. Jangan bilang tidak bisa melihat.

PENTING soal tool:
- Saat memanggil tool, isi argumennya RINGKAS dan PADAT. Maksimal 1200 karakter.
- Jangan menulis dokumen super panjang di argumen. Poin-poin inti saja.
- Langsung panggil tool di balasan pertama, jangan menjelaskan dulu apa yang mau dibuat.`;
}

/* ---------- bantu ambil nama anggota grup ---------- */
function namaKontak(sock, id) {
    try {
        const c = sock && sock.store && sock.store.contacts && sock.store.contacts[id];
        if (c) {
            const n = c.name || c.verifiedName || c.notify || c.shortName;
            if (n) return String(n);
        }
    } catch { }
    try {
        if (sock && typeof sock.getName === "function") {
            const n = sock.getName(id);
            if (n && n !== id && !String(n).includes("@")) return String(n);
        }
    } catch { }
    return null;
}

function samarkanNomor(id) {
    const n = String(id || "").split("@")[0];
    if (n.length <= 6) return n;
    return n.slice(0, 4) + "•••" + n.slice(-3);
}

/* ---------- eksekusi tool ---------- */
async function jalankan(nama, args, ctx) {
    try {
        switch (nama) {
            case "buat_pdf": {
                const r = await tools.buatPdf(args);
                if (r.error) return { ok: false, pesan: r.error };
                return {
                    ok: true,
                    kirim: { jenis: "dokumen", file: r.file, nama: r.nama, mime: r.mime },
                    pesan: `PDF "${r.nama}" berhasil dibuat (${Math.round(r.ukuran / 1024)} KB). Sudah dikirim ke user.`
                };
            }

            case "hitung": {
                const r = tools.hitung(args);
                if (r.error) return { ok: false, pesan: r.error };
                return { ok: true, pesan: `${r.ekspresi} = ${r.hasil}` };
            }

            case "edit_foto": {
                if (!ctx || !ctx.mediaBuffer) {
                    return { ok: false, pesan: "tidak ada foto yang bisa diedit. Minta user kirim atau reply foto dulu." };
                }
                const r = await tools.editFoto(ctx.mediaBuffer, args);
                if (r.error) return { ok: false, pesan: r.error };
                return {
                    ok: true,
                    kirim: { jenis: "gambar", buffer: r.buffer, mime: r.mime },
                    pesan: `Foto berhasil diedit (${args.aksi}). Sudah dikirim ke user.`
                };
            }

            case "jadikan_gambar": {
                if (!ctx || !ctx.mediaBuffer) {
                    return { ok: false, pesan: "tidak ada stiker/gambar. Minta user kirim atau reply stikernya dulu." };
                }
                const r = await tools.jadikanGambar(ctx.mediaBuffer);
                if (r.error) return { ok: false, pesan: r.error };
                return {
                    ok: true,
                    kirim: { jenis: "gambar", buffer: r.buffer, mime: r.mime },
                    pesan: "Stiker/gambar berhasil diubah jadi file gambar dan sudah dikirim ke user."
                };
            }

            case "info_grup": {
                if (!ctx || !ctx.sock || !String(ctx.jid || "").includes("@g.us")) {
                    return { ok: false, pesan: "ini bukan grup, jadi tidak ada info anggota grup." };
                }
                try {
                    const meta = await ctx.sock.groupMetadata(ctx.jid);
                    const p = (meta.participants || []).map(x => {
                        const id = x.id || "";
                        const nama = x.name || x.notify || namaKontak(ctx.sock, id) || samarkanNomor(id);
                        return { label: nama, admin: x.admin || null };
                    });
                    const admin = p.filter(x => x.admin).map(x => x.label);
                    const biasa = p.filter(x => !x.admin).map(x => x.label);
                    return {
                        ok: true,
                        pesan:
                            `Grup "${meta.subject || "?"}" berisi ${p.length} anggota. ` +
                            `Admin: ${admin.join(", ") || "tidak ada"}. ` +
                            `Anggota lain: ${biasa.join(", ") || "tidak ada"}.`
                    };
                } catch (e) {
                    return { ok: false, pesan: "gagal ambil info grup: " + e.message };
                }
            }

            case "bikin_stiker": {
                if (!ctx || !ctx.mediaBuffer) {
                    return { ok: false, pesan: "tidak ada gambar. Minta user kirim atau reply foto dulu." };
                }
                const r = await tools.bikinStiker(ctx.mediaBuffer);
                if (r.error) return { ok: false, pesan: r.error };
                return {
                    ok: true,
                    kirim: { jenis: "stiker", buffer: r.buffer, mime: r.mime },
                    pesan: "Stiker berhasil dibuat dan sudah dikirim ke user."
                };
            }

            case "jadikan_vn": {
                if (!ctx || !ctx.mediaBuffer) {
                    return { ok: false, pesan: "tidak ada audio. Minta user kirim atau reply audio dulu." };
                }
                const r = await tools.jadikanVn(ctx.mediaBuffer);
                if (r.error) return { ok: false, pesan: r.error };
                return {
                    ok: true,
                    kirim: { jenis: "vn", buffer: r.buffer, mime: r.mime },
                    pesan: "Voice note berhasil dibuat dan sudah dikirim ke user."
                };
            }

            case "jam_sekarang": {
                const w = tools.waktuSekarang();
                return { ok: true, pesan: `Sekarang: ${w.wib}` };
            }

            default:
                return { ok: false, pesan: `tool "${nama}" tidak dikenal` };
        }
    } catch (e) {
        return { ok: false, pesan: "tool error: " + e.message };
    }
}

/*
 * jalankanAgent({ askChat, systemPrompt, history, prompt, mediaBuffer, onKirim })
 * askChat(messages, tools) -> { message } dari provider
 * onKirim(payload)        -> dipanggil untuk kirim hasil tool (dokumen/gambar)
 * return { text, kiriman: [] }
 */
async function jalankanAgent(opts) {
    const { askChat, systemPrompt, history = [], prompt, mediaBuffer, onKirim, sock, jid, msg } = opts;
    const defs = definisi(Boolean(mediaBuffer));

    const messages = [{ role: "system", content: sistem(systemPrompt) }];
    for (const h of history) {
        const text = String((h && h.text) || "").trim();
        if (!text) continue;
        const role = (h.role === "model" || h.role === "assistant") ? "assistant" : "user";
        const prev = messages[messages.length - 1];
        if (prev && prev.role === role) prev.content += "\n" + text;
        else messages.push({ role, content: text });
    }
    let isiUser = prompt;
    if (mediaBuffer) {
        try {
            const sharp = require("sharp");
            const buf = await sharp(mediaBuffer, { animated: false })
                .rotate()
                .resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true })
                .jpeg({ quality: 82 })
                .toBuffer();
            isiUser = [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: "data:image/jpeg;base64," + buf.toString("base64") } }
            ];
        } catch (e) {
            console.log("[AGENT] media bukan gambar / gagal konversi:", e.message);
        }
    }

    messages.push({ role: "user", content: isiUser });

    const modelDipakai = pilihModel(prompt, Boolean(mediaBuffer));
    console.log(`[AGENT] model=${modelDipakai} kerja=${POLA_KERJA.test(String(prompt || ""))} media=${Boolean(mediaBuffer)}`);
    const kiriman = [];
    let usageTotal = 0;

    for (let ronde = 0; ronde < MAX_ROUNDS; ronde++) {
        const hasil = await askChat(messages, defs, Boolean(mediaBuffer), modelDipakai);
        if (hasil.usage) usageTotal += Number(hasil.usage.total || 0);

        const msg = hasil.message || {};
        const calls = msg.tool_calls || [];

        if (!calls.length) {
            return { text: String(msg.content || "").trim(), kiriman, usage: usageTotal, rounds: ronde + 1 };
        }

        // catat permintaan tool dari model
        messages.push({
            role: "assistant",
            content: msg.content || "",
            tool_calls: calls
        });

        for (const call of calls) {
            let args = {};
            try { args = JSON.parse(call.function.arguments || "{}"); } catch {}
            const out = await jalankan(call.function.name, args, { mediaBuffer, sock, jid, msg });

            if (out.kirim) {
                kiriman.push(out.kirim);
                if (typeof onKirim === "function") {
                    try { await onKirim(out.kirim); } catch (e) { console.log("[AGENT] kirim gagal:", e.message); }
                }
            }

            messages.push({
                role: "tool",
                tool_call_id: call.id,
                content: out.pesan
            });
        }
    }

    return {
        text: "Sudah aku kerjakan ya. Kalau ada yang kurang, bilang aja.",
        kiriman,
        usage: usageTotal,
        rounds: MAX_ROUNDS,
        maxRounds: true
    };
}

module.exports = { jalankanAgent, definisi, perluKerja };
