const fs   = require("fs");
const path = require("path");

const IMPORTANT = ["TERMAI_KEY", "TERMAI_URL", "GROQ_API_KEY", "OWNER_NUMBER", "BOT_NAME", "AI_PROVIDER", "AI_BASE_URL", "AI_API_KEY", "AI_MODEL"];

function parseEnv(text) {
    const out = {};
    for (const raw of String(text).replace(/^\uFEFF/, "").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const m = /^(?:export\s+)?([A-Za-z_][\w.-]*)\s*[=:]\s*(.*)$/.exec(line);
        if (!m) continue;
        let v = m[2].trim();
        if (/^["']/.test(v)) {
            const q = v[0], end = v.indexOf(q, 1);
            v = end > 0 ? v.slice(1, end) : v.slice(1);
        } else {
            v = v.replace(/\s+#.*$/, "").trim();
        }
        out[m[1]] = v;
    }
    return out;
}

function load(file = ".env") {
    const full = path.resolve(file);
    const info = { path: full, exists: fs.existsSync(full), filled: [], names: [], status: {} };
    let parsed = {};
    if (info.exists) {
        try { parsed = parseEnv(fs.readFileSync(full, "utf8")); } catch (e) { info.error = e.message; }
        info.names = Object.keys(parsed);
        for (const [k, v] of Object.entries(parsed)) {
            if (v && !process.env[k]) { process.env[k] = v; info.filled.push(k); }
        }
    }
    for (const k of IMPORTANT) {
        const val = process.env[k] || "";
        const similar = info.names.filter(n => n !== k && n.toLowerCase() === k.toLowerCase());
        info.status[k] = val ? `terisi (${val.length} karakter)` : (similar.length ? `KOSONG — ada nama mirip: ${similar.join(", ")} (huruf besar/kecil harus persis)` : "KOSONG");
    }
    return info;
}

module.exports = { load, parseEnv };
