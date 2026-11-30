/*
 * lib/ollama.js — provider Ollama (model lokal / home server).
 * Dipanggil dari lib/gemini.js kalau AI_PROVIDER=ollama.
 * Kontrak sama: ask({ prompt, images, history, system, temperature, onUsage }) -> string
 *
 * Env yang dipakai:
 *   OLLAMA_URL              http://127.0.0.1:11434  (atau https://xxx.ts.net untuk home server)
 *   OLLAMA_MODEL            contoh qwen3:8b
 *   OLLAMA_FALLBACK_MODELS  cadangan, dipisah koma
 *   OLLAMA_THINK            false (default) — WAJIB false untuk qwen3, kalau tidak
 *                           token habis dipakai "berpikir" dan jawaban jadi kosong
 *   OLLAMA_TIMEOUT          detik, default 180 (model lokal lebih lambat dari cloud)
 *   OLLAMA_NUM_PREDICT      batas token jawaban, default 700
 *   OLLAMA_API_KEY          opsional, kalau di depan Ollama ada reverse proxy ber-auth
 */

const DEFAULT_URL = "http://127.0.0.1:11434";
const DEFAULT_TIMEOUT = 180;
const DEFAULT_PREDICT = 700;

function env(name) {
    return String(process.env[name] || "").trim();
}

function baseUrl() {
    return (env("OLLAMA_URL") || DEFAULT_URL).replace(/\/+$/, "");
}

function timeoutMs() {
    return Math.max(10, Number(env("OLLAMA_TIMEOUT")) || DEFAULT_TIMEOUT) * 1000;
}

function thinkEnabled() {
    return env("OLLAMA_THINK").toLowerCase() === "true";
}

/* { inlineData: { mimeType, data } } -> base64 murni (format Ollama) */
function toBase64(img) {
    const inline = img && img.inlineData;
    return inline && inline.data ? inline.data : null;
}

/* history [{ role, text }] -> messages Ollama */
function buildMessages(system, history, prompt) {
    const messages = [];
    if (system) messages.push({ role: "system", content: system });

    for (const t of (history || [])) {
        const text = String((t && t.text) || "").trim();
        if (!text) continue;
        const role = (t.role === "model" || t.role === "assistant") ? "assistant" : "user";
        const prev = messages[messages.length - 1];
        if (prev && prev.role === role) prev.content += "\n" + text;
        else messages.push({ role, content: text });
    }

    messages.push({ role: "user", content: prompt });
    return messages;
}

function modelsToTry() {
    const list = [];
    const main = env("OLLAMA_MODEL");
    if (main) list.push(main);
    for (const m of env("OLLAMA_FALLBACK_MODELS").split(",")) {
        const n = m.trim();
        if (n && !list.includes(n)) list.push(n);
    }
    return list;
}

/*
 * Batas token jawaban adaptif.
 * Model lokal di CPU bisa ngambang panjang kalau dibiarkan, jadi:
 *  - chat biasa / pertanyaan singkat -> 220 token (~2-3 kalimat)
 *  - user minta detail/panjang    -> pakai OLLAMA_NUM_PREDICT penuh
 * Ini yang bikin jawaban tidak pernah makan 30+ detik.
 */
function predictLimit(prompt) {
    const full = Number(env("OLLAMA_NUM_PREDICT")) || DEFAULT_PREDICT;
    const p = String(prompt || "").toLowerCase();
    const wantsDetail = /(jelas(kan)?|detail|lengkap|rinci|tutorial|langkah|step|contoh|list|daftar|semua|panjang|uraikan|bagaimana cara|gimana cara|kenapa)/.test(p);
    if (wantsDetail) return full;
    return Math.min(full, Number(env("OLLAMA_NUM_PREDICT_SHORT")) || 220);
}

function friendly(res, model, text) {
    if (res.status === 404) {
        return new Error(`model "${model}" belum ada di Ollama (jalankan: ollama pull ${model})`);
    }
    if (res.status === 401 || res.status === 403) return new Error("akses Ollama ditolak (cek OLLAMA_API_KEY)");
    if (res.status === 429) return new Error("Ollama sedang sibuk, coba lagi");
    let detail = text.slice(0, 160);
    try {
        const j = JSON.parse(text);
        if (j.error) detail = String(j.error).slice(0, 160);
    } catch {}
    return new Error(`Ollama ${res.status}: ${detail}`);
}

async function askOnce(model, opts, system) {
    const images = (opts.images || []).map(toBase64).filter(Boolean);
    // model teks murni (mis. qwen3:4b) tidak bisa baca gambar -> lempar error
    // supaya rantai provider pindah ke yang punya vision.
    if (images.length && env("OLLAMA_VISION").toLowerCase() !== "true") {
        throw new Error("model Ollama ini tidak mendukung gambar");
    }
    const prompt = String(opts.prompt || "").trim() || (images.length ? "Jelaskan isi gambar ini." : "");
    if (!prompt) throw new Error("pertanyaan kosong");

    // batasi history untuk model lokal: makin panjang prompt, makin lambat di CPU
    const maxTurns = Math.max(0, Number(env("OLLAMA_HISTORY_TURNS")) || 12);
    const trimmed = opts.history ? opts.history.slice(-maxTurns * 2) : [];

    const body = {
        model,
        messages: buildMessages(system, trimmed, prompt),
        stream: false,
        options: {
            temperature: typeof opts.temperature === "number" ? opts.temperature : 0.85,
            top_p: 0.9,
            num_predict: predictLimit(prompt)
        }
    };

    // qwen3 dan sejenisnya: matikan mode berpikir, kalau tidak jawaban bisa kosong
    body.think = thinkEnabled();

    // Ollama menerima gambar di field "images" pada pesan terakhir
    if (images.length) {
        const last = body.messages[body.messages.length - 1];
        last.images = images;
    }

    const headers = { "Content-Type": "application/json" };
    const apiKey = env("OLLAMA_API_KEY");
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs());

    let res, raw;
    try {
        res = await fetch(`${baseUrl()}/api/chat`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: controller.signal
        });
        raw = await res.text();
    } catch (e) {
        if (e.name === "AbortError") throw new Error(`Ollama timeout (>${Math.round(timeoutMs() / 1000)}s)`);
        throw new Error(`tidak bisa menghubungi Ollama: ${e.message}`);
    } finally {
        clearTimeout(timer);
    }

    let json = {};
    try { json = JSON.parse(raw); } catch {}
    if (!res.ok || json.error) throw friendly(res, model, raw);

    const msg = json.message || {};
    let text = String(msg.content || "").trim();

    // kalau modelnya keras kepala tetap "berpikir" dan content kosong, ambil dari thinking
    if (!text && msg.thinking) {
        text = String(msg.thinking).trim();
    }
    if (!text) {
        const reason = json.done_reason || "kosong";
        throw new Error(`jawaban kosong (${reason}) — coba set OLLAMA_THINK=false`);
    }

    if (typeof opts.onUsage === "function") {
        const pin = Number(json.prompt_eval_count) || 0;
        const pout = Number(json.eval_count) || 0;
        try {
            opts.onUsage({ model, prompt: pin, completion: pout, total: pin + pout, raw: json });
        } catch (e) {
            console.log("[AI] onUsage error:", e.message);
        }
    }

    return text;
}

async function ask(opts = {}, defaultSystem) {
    const list = modelsToTry();
    if (!list.length) throw new Error("OLLAMA_MODEL belum diisi di .env");

    const system = String(opts.system || defaultSystem || "").trim();

    let lastErr;
    for (const model of list) {
        try {
            return await askOnce(model, opts, system);
        } catch (e) {
            lastErr = e;
            console.log(`[AI] ollama/${model} gagal: ${String(e.message).slice(0, 160)}`);
        }
    }
    throw new Error(lastErr ? lastErr.message : "semua model Ollama gagal");
}

module.exports = { ask };
