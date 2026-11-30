// Satu pintu untuk memuat Baileys. Semua file memakai require("../lib/baileys")
// sehingga ganti fork cukup lewat package.json + BAILEYS_PACKAGE di .env, mis.:
//   BAILEYS_PACKAGE=@rexxhayanasi/elaina-baileys
const CANDIDATES = [
    (process.env.BAILEYS_PACKAGE || "").trim(),
    "@whiskeysockets/baileys",   // nama alias di package.json
    "baileys",
    "@itsliaaa/baileys",
    "@rexxhayanasi/elaina-baileys"
].filter(Boolean);

let lib = null, loadedName = null;
const errors = [];
for (const name of CANDIDATES) {
    try { lib = require(name); loadedName = name; break; }
    catch (e) { errors.push(`${name}: [${e.code || "ERR"}] ${String(e.message).split("\n")[0]}`); }
}
if (!lib) {
    const esmHint = errors.some(x => /ERR_REQUIRE_(ESM|ASYNC_MODULE)/.test(x))
        ? "\nPaket ini ESM murni / memakai top-level await. Butuh Node 20.19+/22.12+ dan tanpa top-level await agar bisa di-require."
        : "";
    throw new Error("Baileys tidak bisa dimuat:\n" + errors.join("\n") + esmHint);
}

// fork berbeda-beda: makeWASocket bisa named export, default export, atau default.default
const d = lib.default;
const makeWASocket =
    (typeof lib.makeWASocket === "function" && lib.makeWASocket) ||
    (typeof d === "function" && d) ||
    (typeof d?.makeWASocket === "function" && d.makeWASocket) ||
    (typeof d?.default === "function" && d.default) ||
    null;

// makeVoipClient (telepon bawaan) ikut terbawa lewat spread jika fork-nya punya
module.exports = { ...(d && typeof d === "object" ? d : {}), ...lib, makeWASocket, __name: loadedName };
