/*
 * lib/pdf.js — pembuat PDF tanpa library eksternal.
 *
 * Kenapa ditulis sendiri: di panel, `npm install` tidak selalu bisa dijalankan
 * (console panel sering tidak mengeksekusi perintah). PDF untuk teks + judul
 * sebenarnya bisa dibuat langsung, jadi tidak perlu dependency apa pun.
 *
 * Fitur: judul, paragraf dengan word-wrap, multi-halaman, nomor halaman.
 * Batasan: font bawaan Helvetica (WinAnsi) — karakter di luar Latin-1 diganti.
 */

/* Helvetica WinAnsiEncoding: aman untuk Latin-1 */
function aman(teks) {
    return String(teks || "")
        .replace(/\r\n?/g, "\n")
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[\u2013\u2014]/g, "-")
        .replace(/\u2026/g, "...")
        .replace(/\u00A0/g, " ")
        // buang emoji & aksara non-Latin (tidak ada glyph di Helvetica)
        .replace(/[^\x09\x0A\x20-\x7E\u00A1-\u00FF]/g, "");
}

function escapePdf(teks) {
    return teks.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/* perkiraan lebar teks Helvetica (satuan 1/1000 em) */
function lebarHuruf(ch) {
    if ("iljI.,:;'!|".includes(ch)) return 250;
    if ("ftr()[]{}-\"".includes(ch)) return 320;
    if ("mwMW".includes(ch)) return 830;
    if (ch === " ") return 278;
    if (ch >= "A" && ch <= "Z") return 667;
    return 500;
}

function lebarTeks(teks, ukuran) {
    let total = 0;
    for (const ch of teks) total += lebarHuruf(ch);
    return (total / 1000) * ukuran;
}

/* pecah satu paragraf jadi baris-baris sesuai lebar maksimum */
function bungkus(teks, ukuran, maxWidth) {
    const kata = String(teks).split(/\s+/).filter(Boolean);
    if (!kata.length) return [""];
    const baris = [];
    let kini = "";
    for (const w of kata) {
        const coba = kini ? kini + " " + w : w;
        if (lebarTeks(coba, ukuran) <= maxWidth) {
            kini = coba;
        } else {
            if (kini) baris.push(kini);
            // kata tunggal yang terlalu panjang -> potong paksa
            if (lebarTeks(w, ukuran) > maxWidth) {
                let sisa = w;
                while (lebarTeks(sisa, ukuran) > maxWidth) {
                    let potong = sisa.length;
                    while (potong > 1 && lebarTeks(sisa.slice(0, potong), ukuran) > maxWidth) potong--;
                    baris.push(sisa.slice(0, potong));
                    sisa = sisa.slice(potong);
                }
                kini = sisa;
            } else {
                kini = w;
            }
        }
    }
    if (kini) baris.push(kini);
    return baris.length ? baris : [""];
}

/*
 * buatPdfBuffer({ judul, isi, penulis })
 * return Buffer berisi PDF valid
 */
function buatPdfBuffer({ judul = "Dokumen", isi = "", penulis = "Hori" } = {}) {
    const P = {
        lebar: 595.28,     // A4
        tinggi: 841.89,
        margin: 56,
        judulSize: 18,
        isiSize: 11,
        leading: 16.5,
        gapParagraf: 7
    };
    const maxWidth = P.lebar - P.margin * 2;

    /* ---------- susun isi menjadi daftar baris ---------- */
    const baris = [];
    const paragraf = aman(isi).split("\n");
    for (const p of paragraf) {
        if (!p.trim()) { baris.push({ teks: "", jeda: P.gapParagraf }); continue; }
        // baris yang diawali "- " atau "* " dianggap poin
        const poin = /^\s*[-*•]\s+/.test(p);
        const bersih = poin ? p.replace(/^\s*[-*•]\s+/, "") : p;
        const prefix = poin ? "- " : "";
        for (const b of bungkus(prefix + bersih, P.isiSize, maxWidth)) {
            baris.push({ teks: b, jeda: 0 });
        }
    }

    /* ---------- halaman ---------- */
    const halaman = [];
    let kini = [];
    let y = P.tinggi - P.margin;

    /* header judul di halaman pertama */
    kini.push({ teks: aman(judul), size: P.judulSize, bold: true, y, gap: 10 });
    y -= P.judulSize + 10;
    kini.push({ garis: true, y });
    y -= 16;

    for (const b of baris) {
        if (y - P.leading < P.margin + 30) {
            halaman.push(kini);
            kini = [];
            y = P.tinggi - P.margin;
        }
        if (b.teks) kini.push({ teks: b.teks, size: P.isiSize, y });
        y -= P.leading + (b.jeda || 0);
    }
    halaman.push(kini);

    /* ---------- bangun stream PDF ---------- */
    const streamHalaman = halaman.map((isiHal, idx) => {
        let s = "";
        for (const it of isiHal) {
            if (it.garis) {
                s += `0.78 0.78 0.78 RG 0.8 w ${P.margin} ${it.y.toFixed(2)} m ${(P.lebar - P.margin).toFixed(2)} ${it.y.toFixed(2)} l S\n`;
                continue;
            }
            const font = it.bold ? "/F2" : "/F1";
            s += `BT ${font} ${it.size} Tf 1 0 0 1 ${P.margin} ${it.y.toFixed(2)} Tm 0 0 0 rg (${escapePdf(it.teks)}) Tj ET\n`;
        }
        // footer
        const nomor = `${idx + 1} / ${halaman.length}`;
        const lebarNomor = lebarTeks(nomor, 8);
        s += `BT /F1 8 Tf 1 0 0 1 ${(P.lebar - P.margin - lebarNomor).toFixed(2)} ${(P.margin - 18).toFixed(2)} Tm 0.55 0.55 0.55 rg (${escapePdf(nomor)}) Tj ET\n`;
        s += `BT /F1 8 Tf 1 0 0 1 ${P.margin} ${(P.margin - 18).toFixed(2)} Tm 0.55 0.55 0.55 rg (${escapePdf(aman(penulis) + " - " + new Date().toLocaleDateString("id-ID"))}) Tj ET\n`;
        return s;
    });

    /* objek: 1 catalog, 2 pages, 3 font F1, 4 font F2, lalu per halaman: page+content */
    const objek = [];
    const total = streamHalaman.length;
    const pageIds = [];
    for (let i = 0; i < total; i++) pageIds.push(5 + i * 2);

    objek[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
    objek[2] = `<< /Type /Pages /Kids [${pageIds.map(id => id + " 0 R").join(" ")}] /Count ${total} >>`;
    objek[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
    objek[4] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`;

    streamHalaman.forEach((stream, i) => {
        const pageId = 5 + i * 2;
        const contentId = pageId + 1;
        objek[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${P.lebar} ${P.tinggi}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
        objek[contentId] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream`;
    });

    /* ---------- rakit file ---------- */
    const bagian = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
    const offset = [];
    let posisi = bagian[0].length;

    for (let i = 1; i < objek.length; i++) {
        if (!objek[i]) continue;
        offset[i] = posisi;
        const buf = Buffer.from(`${i} 0 obj\n${objek[i]}\nendobj\n`, "latin1");
        bagian.push(buf);
        posisi += buf.length;
    }

    const xrefPos = posisi;
    let xref = `xref\n0 ${objek.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < objek.length; i++) {
        xref += objek[i]
            ? String(offset[i]).padStart(10, "0") + " 00000 n \n"
            : "0000000000 65535 f \n";
    }
    xref += `trailer\n<< /Size ${objek.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

    bagian.push(Buffer.from(xref, "latin1"));
    return Buffer.concat(bagian);
}

module.exports = { buatPdfBuffer };
