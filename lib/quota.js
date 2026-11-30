/*
 * lib/quota.js — batas pemakaian token AI per orang per hari.
 *
 * - Setiap user punya jatah token harian (default 20.000).
 * - Owner / admin bot TIDAK dibatasi (bisa dimatikan lewat .env).
 * - Jatah reset otomatis tiap ganti hari (zona WIB / UTC+7).
 * - Disimpan di data/quota.json, tahan restart.
 *
 * Env (opsional):
 *   AI_TOKEN_LIMIT=20000        jatah token per user per hari (0 = tanpa batas)
 *   AI_TOKEN_OWNER_FREE=true    owner bebas tanpa batas (default true)
 *   AI_QUOTA_DIR=./data         folder quota.json
 */

const fs = require("fs");
const path = require("path");

const LIMIT = Math.max(0, Number(process.env.AI_TOKEN_LIMIT) || 20000);
const OWNER_FREE = (process.env.AI_TOKEN_OWNER_FREE || "true").trim().toLowerCase() !== "false";

const DATA_DIR = process.env.AI_QUOTA_DIR
    ? path.resolve(process.env.AI_QUOTA_DIR)
    : path.join(__dirname, "..", "data");
const FILE = path.join(DATA_DIR, "quota.json");

/** user -> { day: "YYYY-MM-DD", used: number, total: number } */
const store = new Map();
let loaded = false;
let saveTimer = null;

/* tanggal WIB (UTC+7), biar reset-nya pas tengah malam Indonesia */
function dayKey(ts = Date.now()) {
    return new Date(ts + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function load() {
    if (loaded) return;
    loaded = true;
    try {
        const json = JSON.parse(fs.readFileSync(FILE, "utf8"));
        for (const [u, rec] of Object.entries(json || {})) {
            if (rec && typeof rec === "object") {
                store.set(u, { day: rec.day || dayKey(), used: Number(rec.used) || 0, total: Number(rec.total) || 0 });
            }
        }
    } catch (e) {
        // belum ada file -> mulai kosong
    }
}

function saveNow() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        const out = {};
        for (const [u, rec] of store) out[u] = rec;
        fs.writeFileSync(FILE, JSON.stringify(out));
    } catch (e) {
        console.log("[QUOTA] gagal simpan:", e.message);
    }
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveNow();
    }, 5000);
    if (saveTimer.unref) saveTimer.unref();
}

function record(user) {
    if (!user) return null;
    load();
    const today = dayKey();
    let rec = store.get(user);
    if (!rec) {
        rec = { day: today, used: 0, total: 0 };
        store.set(user, rec);
    }
    if (rec.day !== today) {
        rec.day = today;
        rec.used = 0;
    }
    return rec;
}

/* perkiraan token dari teks, kalau provider tidak memberi laporan usage */
function estimateTokens(text) {
    return Math.ceil(String(text || "").length / 4);
}

/*
 * check(user, isOwner) -> { ok, used, limit, remaining, unlimited, reason }
 * Dipanggil SEBELUM memanggil AI.
 */
function check(user, isOwner) {
    if (!LIMIT) return { ok: true, unlimited: true, used: 0, limit: 0, remaining: Infinity };
    if (isOwner && OWNER_FREE) return { ok: true, unlimited: true, used: 0, limit: LIMIT, remaining: Infinity, owner: true };

    const rec = record(user);
    if (!rec) return { ok: false, used: 0, limit: LIMIT, remaining: 0, reason: "user tidak dikenal" };

    const remaining = Math.max(0, LIMIT - rec.used);
    return {
        ok: remaining > 0,
        used: rec.used,
        limit: LIMIT,
        remaining,
        reason: remaining > 0 ? "" : "jatah token harian habis"
    };
}

/*
 * add(user, usage) — usage boleh angka token, atau objek { total, prompt, completion }.
 * isOwner=true -> tidak dihitung (biar statistik owner tetap bersih).
 */
function add(user, usage, isOwner = false) {
    if (!LIMIT) return null;
    if (isOwner && OWNER_FREE) return null;

    const tokens = typeof usage === "number"
        ? Math.max(0, Math.round(usage))
        : Math.max(0, Math.round((usage && (usage.total || (usage.prompt || 0) + (usage.completion || 0))) || 0));

    const rec = record(user);
    if (!rec) return null;
    rec.used += tokens;
    rec.total += tokens;
    scheduleSave();
    return rec;
}

/* status lengkap untuk ditampilkan ke user */
function status(user, isOwner) {
    if (!LIMIT) return { unlimited: true, limit: 0, used: 0, remaining: Infinity };
    if (isOwner && OWNER_FREE) return { unlimited: true, limit: LIMIT, used: 0, remaining: Infinity, owner: true };
    const rec = record(user);
    const used = rec ? rec.used : 0;
    return { unlimited: false, limit: LIMIT, used, remaining: Math.max(0, LIMIT - used), total: rec ? rec.total : 0 };
}

module.exports = { check, add, status, estimateTokens, dayKey, LIMIT, OWNER_FREE };
