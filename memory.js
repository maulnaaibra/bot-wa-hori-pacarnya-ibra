/*
 * lib/memory.js — ingatan percakapan per orang, biar AI nyambung kayak chat beneran.
 *
 * - Simpan beberapa pasang tanya-jawab terakhir per percakapan.
 * - Otomatis dipotong biar token nggak bengkak.
 * - Disimpan ke data/memory.json (tahan restart), tanpa dependency tambahan.
 * - Kalau didiamkan lama, konteks otomatis di-reset (biar nggak nyambung ke obrolan kemarin).
 *
 * Diatur lewat .env (semua opsional):
 *   AI_MEMORY_TURNS=12        jumlah pasang tanya-jawab yang diingat
 *   AI_MEMORY_CHARS=1500      panjang maksimal satu pesan yang disimpan
 *   AI_MEMORY_BUDGET=24000    batas total karakter seluruh riwayat (pengaman token)
 *   AI_MEMORY_IDLE_MIN=180    menit diam sebelum konteks di-reset
 *   AI_MEMORY_DIR=./data      folder tempat memory.json disimpan
 */

const fs = require("fs");
const path = require("path");

const MAX_TURNS = Math.max(1, Number(process.env.AI_MEMORY_TURNS) || 12);
const MAX_CHARS = Math.max(200, Number(process.env.AI_MEMORY_CHARS) || 1500);
/* pengaman: walau TURNS besar, total riwayat tetap dibatasi biar tidak boros token */
const MAX_BUDGET = Math.max(2000, Number(process.env.AI_MEMORY_BUDGET) || 24000);
const IDLE_RESET_MS = Math.max(1, Number(process.env.AI_MEMORY_IDLE_MIN) || 180) * 60 * 1000;

const DATA_DIR = process.env.AI_MEMORY_DIR
    ? path.resolve(process.env.AI_MEMORY_DIR)
    : path.join(__dirname, "..", "data");
const FILE = path.join(DATA_DIR, "memory.json");

/** key -> { turns: [{ role, text, ts }] } */
const store = new Map();
let loaded = false;
let saveTimer = null;

function clip(text) {
    const s = String(text || "").replace(/\s+/g, " ").trim();
    return s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) + "…" : s;
}

function load() {
    if (loaded) return;
    loaded = true;
    try {
        const json = JSON.parse(fs.readFileSync(FILE, "utf8"));
        for (const [key, rec] of Object.entries(json || {})) {
            if (rec && Array.isArray(rec.turns) && rec.turns.length) {
                store.set(key, { turns: trim(rec.turns) });
            }
        }
    } catch (e) {
        // file belum ada / rusak -> mulai dari kosong, jangan bikin bot mati
    }
}

function saveNow() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        const out = {};
        for (const [key, rec] of store) out[key] = { turns: rec.turns };
        fs.writeFileSync(FILE, JSON.stringify(out));
    } catch (e) {
        console.log("[MEMORY] gagal simpan:", e.message);
    }
}

/* simpan agak delay, biar nggak nulis disk tiap pesan */
function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveNow();
    }, 5000);
    if (saveTimer.unref) saveTimer.unref();
}

function keyOf(jid, user) {
    const j = String(jid || "");
    const u = String(user || "");
    if (!u) return j;
    // di grup: ingatan dipisah per orang. di private: satu percakapan.
    return j.endsWith("@g.us") ? `${j}::${u}` : u || j;
}

/*
 * Potong riwayat dari yang paling lama:
 *  - batasi jumlah pasang (MAX_TURNS)
 *  - batasi total karakter (MAX_BUDGET) biar token tidak meledak
 *  - hasil akhir selalu diawali giliran "user" supaya role bergantian rapi
 */
function trim(turns) {
    let list = turns;
    if (list.length > MAX_TURNS * 2) list = list.slice(-MAX_TURNS * 2);

    let total = 0;
    let start = list.length;
    for (let i = list.length - 1; i >= 0; i--) {
        const len = String(list[i].text || "").length;
        if (total + len > MAX_BUDGET && start < list.length) break;
        total += len;
        start = i;
    }
    list = list.slice(start);

    // jangan mulai dari jawaban bot (tanpa pertanyaan)
    if (list.length && list[0].role !== "user") list = list.slice(1);
    return list;
}

/* riwayat siap pakai untuk Gemini: [{ role: "user"|"model", text }] */
function getHistory(key) {
    load();
    const rec = store.get(key);
    if (!rec || !rec.turns.length) return [];

    const last = rec.turns[rec.turns.length - 1].ts || 0;
    if (last && Date.now() - last > IDLE_RESET_MS) {
        store.delete(key);
        scheduleSave();
        return [];
    }
    const list = trim(rec.turns);
    return list.map(t => ({ role: t.role, text: t.text }));
}

function addTurn(key, userText, botText) {
    if (!key) return;
    load();

    let rec = store.get(key);
    if (!rec) {
        rec = { turns: [] };
        store.set(key, rec);
    }

    const now = Date.now();
    const u = clip(userText);
    const b = clip(botText);
    if (u) rec.turns.push({ role: "user", text: u, ts: now });
    if (b) rec.turns.push({ role: "model", text: b, ts: now });

    rec.turns = trim(rec.turns);
    scheduleSave();
}

function reset(key) {
    load();
    const had = store.delete(key);
    if (had) scheduleSave();
    return had;
}

function stats(key) {
    load();
    const rec = store.get(key);
    if (!rec) return { pesan: 0, umurMenit: 0 };
    const first = rec.turns[0] ? rec.turns[0].ts : Date.now();
    return {
        pesan: rec.turns.length,
        umurMenit: Math.max(0, Math.round((Date.now() - first) / 60000))
    };
}

function resetAll() {
    load();
    const n = store.size;
    store.clear();
    saveNow();
    return n;
}

module.exports = { keyOf, getHistory, addTurn, reset, stats, resetAll, MAX_TURNS, MAX_BUDGET };
