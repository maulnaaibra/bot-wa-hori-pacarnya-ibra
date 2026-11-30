/*
 * lib/tools.js — "tangan" bot: aksi nyata yang bisa dipanggil AI sendiri.
 * Tanpa command, tanpa user harus tahu nama fitur.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const TMP = path.join(__dirname, "..", "tmp");
try { fs.mkdirSync(TMP, { recursive: true }); } catch {}

function safeName(s) {
    return String(s || "dokumen").replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 50) || "dokumen";
}

/* ============ 1. PDF ============ */
async function buatPdf({ judul, isi }) {
    const { buatPdfBuffer } = require("./pdf");

    const file = path.join(TMP, `dok_${Date.now()}.pdf`);
    const buf = buatPdfBuffer({
        judul: String(judul || "Dokumen"),
        isi: String(isi || ""),
        penulis: process.env.BOT_NICKNAME || "Hori"
    });
    fs.writeFileSync(file, buf);

    return {
        file,
        nama: `${safeName(judul)}.pdf`,
        mime: "application/pdf",
        ukuran: buf.length
    };
}

/* ============ 2. HITUNG ============ */
function hitung({ ekspresi }) {
    const bersih = String(ekspresi || "").replace(/[^0-9+\-*/().,%\s]/g, "");
    if (!bersih.trim()) return { error: "ekspresi kosong" };
    try {
        const hasil = Function(`"use strict"; return (${bersih.replace(/,/g, "")})`)();
        if (!Number.isFinite(hasil)) return { error: "hasil tidak valid" };
        return { ekspresi: bersih.trim(), hasil };
    } catch (e) {
        return { error: "tidak bisa menghitung: " + e.message };
    }
}

/* ============ 3. EDIT FOTO ============ */
/* Terima buffer gambar, kembalikan buffer hasil edit. */
async function editFoto(buffer, { aksi, nilai }) {
    const sharp = require("sharp");

    switch (String(aksi || "").toLowerCase()) {
        case "hitamputih":
        case "grayscale":
            return { buffer: await sharp(buffer).grayscale().jpeg({ quality: 90 }).toBuffer(), mime: "image/jpeg" };

        case "blur":
            return { buffer: await sharp(buffer).blur(Number(nilai) || 8).jpeg({ quality: 90 }).toBuffer(), mime: "image/jpeg" };

        case "tajam":
        case "sharp":
            return { buffer: await sharp(buffer).sharpen().jpeg({ quality: 92 }).toBuffer(), mime: "image/jpeg" };

        case "putar":
            return { buffer: await sharp(buffer).rotate(Number(nilai) || 90).jpeg({ quality: 92 }).toBuffer(), mime: "image/jpeg" };

        case "kecilkan":
        case "resize": {
            const w = Number(nilai) || 720;
            return {
                buffer: await sharp(buffer).resize({ width: w, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer(),
                mime: "image/jpeg"
            };
        }

        case "potong":
        case "crop": {
            const m = await sharp(buffer).metadata();
            const sisi = Math.min(m.width || 0, m.height || 0);
            const left = Math.floor(((m.width || sisi) - sisi) / 2);
            const top = Math.floor(((m.height || sisi) - sisi) / 2);
            return {
                buffer: await sharp(buffer).extract({ left, top, width: sisi, height: sisi }).jpeg({ quality: 92 }).toBuffer(),
                mime: "image/jpeg"
            };
        }

        case "poster":
        case "kartun": {
            // efek "poster": kurangi warna + naikkan kontras (pseudo-cartoon)
            return {
                buffer: await sharp(buffer)
                    .modulate({ saturation: 1.35 })
                    .linear(1.25, -30)
                    .sharpen()
                    .jpeg({ quality: 90 })
                    .toBuffer(),
                mime: "image/jpeg"
            };
        }

        default:
            return { error: `aksi "${aksi}" belum didukung (pilihan: hitamputih, blur, tajam, putar, kecilkan, potong, poster)` };
    }
}

/* ============ 3b. JADIKAN GAMBAR (stiker -> PNG) ============ */
async function jadikanGambar(buffer) {
    const sharp = require("sharp");
    try {
        const buf = await sharp(buffer, { animated: false }).png().toBuffer();
        if (!buf || !buf.length) return { error: "hasil kosong" };
        return { buffer: buf, mime: "image/png" };
    } catch (e) {
        return { error: "gagal mengubah jadi gambar: " + e.message };
    }
}

/* ============ 3c. BIKIN STIKER (gambar -> webp) ============ */
async function bikinStiker(buffer) {
    const sharp = require("sharp");
    try {
        const webp = await sharp(buffer, { animated: true })
            .resize({ width: 512, height: 512, fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .webp({ quality: 80, loop: 0 })
            .toBuffer();
        if (!webp || !webp.length) return { error: "hasil stiker kosong" };
        if (webp.length > 990 * 1024) return { error: "stiker terlalu besar (maks 1 MB)" };
        return { buffer: webp, mime: "image/webp" };
    } catch (e) {
        return { error: "gagal bikin stiker: " + e.message };
    }
}

/* ============ 3d. AUDIO -> VOICE NOTE (ogg/opus) ============ */
function jadikanVn(buffer) {
    const { execFile } = require("child_process");
    const inp = path.join(TMP, `vn-in-${Date.now()}`);
    const out = path.join(TMP, `vn-out-${Date.now()}.ogg`);

    return new Promise((resolve) => {
        try {
            fs.writeFileSync(inp, buffer);
        } catch (e) {
            return resolve({ error: "gagal simpan audio: " + e.message });
        }

        execFile("ffmpeg", [
            "-y", "-i", inp, "-vn", "-c:a", "libopus", "-b:a", "64k",
            "-ar", "48000", "-ac", "1", out
        ], { timeout: 60000 }, (err) => {
            try {
                if (err) return resolve({ error: "ffmpeg gagal: " + err.message });
                const buf = fs.readFileSync(out);
                resolve({ buffer: buf, mime: "audio/ogg; codecs=opus" });
            } catch (e) {
                resolve({ error: "gagal baca hasil: " + e.message });
            } finally {
                try { fs.unlinkSync(inp); } catch { }
                try { fs.unlinkSync(out); } catch { }
            }
        });
    });
}

/* ============ 4. BACA FILE (teks/PDF) ============ */
async function bacaFile(buffer, mime) {
    const m = String(mime || "").toLowerCase();

    if (m.includes("pdf")) {
        let pdfParse;
        try { pdfParse = require("pdf-parse"); } catch { return { error: "library pdf-parse belum terpasang" }; }
        const out = await pdfParse(buffer);
        return { teks: String(out.text || "").slice(0, 20000), halaman: out.numpages || 0 };
    }

    if (m.includes("text") || m.includes("csv") || m.includes("json") || m.includes("xml")) {
        return { teks: buffer.toString("utf8").slice(0, 20000) };
    }

    return { error: "jenis file belum didukung (baru: pdf, txt, csv, json)" };
}

/* ============ 5. INFO CUACA/WAKTU (tanpa API) ============ */
function waktuSekarang() {
    const now = new Date();
    return {
        wib: now.toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "full", timeStyle: "short" }),
        iso: now.toISOString()
    };
}

/* ============ DEFINISI TOOL UNTUK AI ============ */
const DEFINITIONS = [
    {
        type: "function",
        function: {
            name: "buat_pdf",
            description: "Membuat file PDF dan mengirimkannya ke user. Pakai kalau user minta dokumen, catatan, laporan, atau file PDF.",
            parameters: {
                type: "object",
                properties: {
                    judul: { type: "string", description: "Judul dokumen, singkat" },
                    isi: { type: "string", description: "Isi lengkap dokumen, boleh multi-baris" }
                },
                required: ["judul", "isi"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "hitung",
            description: "Menghitung ekspresi matematika dengan tepat. SELALU pakai ini untuk soal hitung-hitungan supaya tidak salah.",
            parameters: {
                type: "object",
                properties: {
                    ekspresi: { type: "string", description: "Ekspresi matematika, contoh: (250000*1.2)*0.85" }
                },
                required: ["ekspresi"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "edit_foto",
            description: "Mengedit foto yang sedang dikirim/di-reply user. Hasilnya dikirim balik sebagai gambar.",
            parameters: {
                type: "object",
                properties: {
                    aksi: {
                        type: "string",
                        enum: ["hitamputih", "blur", "tajam", "putar", "kecilkan", "potong", "poster"],
                        description: "Jenis editan"
                    },
                    nilai: { type: "string", description: "Angka pendukung, misal derajat putar atau lebar. Opsional." }
                },
                required: ["aksi"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "jadikan_gambar",
            description: "Mengubah stiker atau gambar yang dikirim/di-reply user menjadi file gambar biasa (PNG), lalu mengirimkannya kembali. Pakai kalau user bilang 'jadiin gambar', 'kirim sebagai foto', 'ubah stiker jadi gambar'.",
            parameters: { type: "object", properties: {} }
        }
    },
    {
        type: "function",
        function: {
            name: "info_grup",
            description: "Mengambil info grup ini: jumlah anggota, daftar anggota, dan admin. Pakai kalau user tanya berapa orang di grup, siapa saja, atau siapa admin.",
            parameters: { type: "object", properties: {} }
        }
    },
    {
        type: "function",
        function: {
            name: "bikin_stiker",
            description: "Membuat stiker WhatsApp dari gambar/foto yang dikirim atau di-reply user. Pakai kalau user minta 'jadiin stiker'.",
            parameters: { type: "object", properties: {} }
        }
    },
    {
        type: "function",
        function: {
            name: "jadikan_vn",
            description: "Mengubah audio yang dikirim/di-reply user menjadi voice note (pesan suara). Pakai kalau user minta audionya dijadikan VN.",
            parameters: { type: "object", properties: {} }
        }
    },
    {
        type: "function",
        function: {
            name: "daftar_grup",
            description: "Menampilkan semua grup WhatsApp yang diikuti bot: nama grup dan jumlah anggota. Pakai kalau user tanya 'grup apa saja', 'bot ikut grup apa aja'.",
            parameters: { type: "object", properties: {} }
        }
    },
    {
        type: "function",
        function: {
            name: "info_kontak",
            description: "Menampilkan info kontak: nama, nomor, status, dan apakah punya foto profil. Pakai kalau user tanya tentang seseorang.",
            parameters: {
                type: "object",
                properties: {
                    target: { type: "string", description: "Nomor HP atau nama kontak" }
                },
                required: ["target"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "kirim_pesan",
            description: "Mengirim pesan WhatsApp ke chat/grup lain atas nama bot. HANYA untuk owner.",
            parameters: {
                type: "object",
                properties: {
                    tujuan: { type: "string", description: "Nomor HP atau nama grup/kontak" },
                    pesan: { type: "string", description: "Isi pesan" }
                },
                required: ["tujuan", "pesan"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "aksi_grup",
            description: "Menambah, mengeluarkan, menaikkan, atau menurunkan admin anggota grup. HANYA untuk owner.",
            parameters: {
                type: "object",
                properties: {
                    aksi: { type: "string", enum: ["tambah", "keluarkan", "naikkan", "turunkan"], description: "Jenis aksi" },
                    nomor: { type: "string", description: "Nomor HP target" },
                    grup: { type: "string", description: "Nama atau JID grup. Kosongkan untuk grup ini." }
                },
                required: ["aksi", "nomor"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "jam_sekarang",
            description: "Mengambil tanggal dan jam sekarang (WIB). Pakai kalau user tanya hari/tanggal/jam.",
            parameters: { type: "object", properties: {} }
        }
    }
];

module.exports = { DEFINITIONS, buatPdf, hitung, editFoto, jadikanGambar, bikinStiker, jadikanVn, bacaFile, waktuSekarang, TMP };
