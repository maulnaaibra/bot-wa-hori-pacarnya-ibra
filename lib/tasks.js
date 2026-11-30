/*
 * lib/tasks.js — batas jumlah "kerja" (pakai model berbayar) per orang per hari.
 * Ngobrol biasa tidak dihitung. Owner tidak dibatasi (dicek di pemanggil).
 *
 * Env:
 *   TASK_LIMIT=10   jumlah maksimal kerja per orang per hari
 */

const fs = require("fs");
const path = require("path");

const LIMIT = Math.max(1, Number(process.env.TASK_LIMIT) || 10);
const DATA_DIR = process.env.AI_MEMORY_DIR
    ? path.resolve(process.env.AI_MEMORY_DIR)
    : path.join(__dirname, "..", "data");
const FILE = path.join(DATA_DIR, "tasks.json");

let store = null;

/* tanggal WIB (UTC+7) */
function today() {
    return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function load() {
    if (store) return;
    try { store = JSON.parse(fs.readFileSync(FILE, "utf8")) || {}; } catch { store = {}; }
    const d = today();
    if (!store[d]) store[d] = {};
    for (const k of Object.keys(store)) if (k !== d) delete store[k];
}

function save() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(FILE, JSON.stringify(store));
    } catch { }
}

function terpakai(user) {
    load();
    return store[today()][user] || 0;
}

function sisa(user) {
    return Math.max(0, LIMIT - terpakai(user));
}

function pakai(user) {
    load();
    const d = store[today()];
    d[user] = (d[user] || 0) + 1;
    save();
    return Math.max(0, LIMIT - d[user]);
}

module.exports = { sisa, pakai, terpakai, LIMIT };
