/*
 * lib/gemini.js — mesin AI Google (Gemini / Gemma)
 * Tanpa dependency tambahan, pakai fetch bawaan Node.
 * Otomatis fallback model kalau model di .env error (mis. gemma-4-26b-a4b-it -> 500).
 * Kalau AI_PROVIDER=openai, ask() diteruskan ke lib/openai.js (OpenAI-compatible).
 *
 * BARU: mendukung multi-turn (history), jadi bot ingat obrolan sebelumnya.
 */

const RAW_ENDPOINT = (process.env.GOOGLE_AI_ENDPOINT || "https://generativelanguage.googleapis.com/v1beta/")
    .trim().replace(/\/+$/, "");
const API_KEY = (process.env.GOOGLE_AI_KEY || "").trim();
const ENV_MODEL = (process.env.GOOGLE_AI_MODEL || "").trim();

const FALLBACK_MODELS = [
    "gemini-3.5-flash",
    "gemini-3.6-flash",
    "gemini-3.8-flash",
    "gemini-flash-latest"
];

const BOT_NICK = process.env.BOT_NICKNAME || "Hori";
const BOT_NAME = process.env.BOT_NAME || "Hori";
const OWNER_NAME = process.env.OWNER_NAME || "Ibra";

const CHAT_RULES =
`Kamu adalah ${BOT_NICK} (${BOT_NAME}), asisten WhatsApp milik ${OWNER_NAME}.
ATURAN WAJIB:
1. Selalu jawab dalam Bahasa Indonesia, santai dan akrab (pakai "aku/kamu").
2. Langsung beri jawaban final. JANGAN menulis proses berpikir, opsi jawaban, analisis, atau tanda * / # / bullet.
3. Panjang jawaban wajar seperti chat: 1-4 kalimat, kecuali diminta detail.
4. Jangan mengaku sebagai AI Google/Gemini. Kamu ${BOT_NICK}.
5. Kalau ada riwayat obrolan, sambungkan jawabanmu dengan konteks itu. Jangan mengulang pertanyaan user.`;

let cachedModel = null;

function modelsToTry() {
    const list = [];
    if (cachedModel) list.push(cachedModel);
    if (ENV_MODEL && !list.includes(ENV_MODEL)) list.push(ENV_MODEL);
    for (const m of FALLBACK_MODELS) if (!list.includes(m)) list.push(m);
    return list;
}

function friendly(res, model, json) {
    const e = json && json.error;
    const code = e ? (e.status || e.code) : res.status;
    const msg = e ? e.message : "respon tidak valid";
    if (res.status === 404) return new Error(`model ${model} tidak tersedia`);
    if (res.status === 429) return new Error("kuota/limit AI habis, coba lagi nanti");
    if (res.status === 503) return new Error("server AI sedang sibuk, coba lagi");
    if (res.status === 500) return new Error("model AI error internal, coba model lain");
    return new Error(`${code}: ${String(msg).slice(0, 160)}`);
}

/* ubah history [{ role: "user"|"model", text }] jadi contents Gemini */
function buildContents(history, parts) {
    const contents = [];
    for (const t of (history || [])) {
        const text = String((t && t.text) || "").trim();
        if (!text) continue;
        const role = (t.role === "model" || t.role === "assistant") ? "model" : "user";
        const prev = contents[contents.length - 1];
        if (prev && prev.role === role) prev.parts.push({ text });
        else contents.push({ role, parts: [{ text }] });
    }

    const last = contents[contents.length - 1];
    if (last && last.role === "user") {
        // Gemini minta role bergantian: gabung ke giliran user terakhir.
        // Kalau teks pertanyaannya sudah ada di history, jangan dobel.
        const promptText = String((parts[0] && parts[0].text) || "").trim();
        const existing = last.parts.map(p => String(p.text || "").trim());
        if (promptText && existing.includes(promptText)) {
            for (const p of parts.slice(1)) last.parts.push(p);
        } else {
            last.parts.push(...parts);
        }
    } else {
        contents.push({ role: "user", parts });
    }
    return contents;
}

async function callModel(model, parts, system, temperature, history, onUsage) {
    const url = `${RAW_ENDPOINT}/models/${model}:generateContent?key=${encodeURIComponent(API_KEY)}`;
    const body = {
        systemInstruction: { parts: [{ text: system || CHAT_RULES }] },
        contents: buildContents(history, parts),
        generationConfig: {
            temperature: typeof temperature === "number" ? temperature : 0.8,
            topP: 0.9,
            maxOutputTokens: 900
        }
    };
    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000)
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.error) throw friendly(res, model, json);

    const cand = json && json.candidates && json.candidates[0];
    const text = ((cand && cand.content && cand.content.parts) || [])
        .map(p => p.text).filter(Boolean).join("").trim();

    if (!text) {
        const reason = (cand && cand.finishReason) || "kosong";
        throw new Error(`jawaban kosong (${reason})`);
    }

    if (typeof onUsage === "function") {
        const u = (json && json.usageMetadata) || {};
        try {
            onUsage({
                model,
                prompt: Number(u.promptTokenCount) || 0,
                completion: Number(u.candidatesTokenCount) || 0,
                total: Number(u.totalTokenCount) || 0,
                raw: u
            });
        } catch (e) {
            console.log("[AI] onUsage error:", e.message);
        }
    }

    return text;
}

/*
 * ask({ prompt, images, history, system, temperature, onUsage })
 * images:  array { inlineData: { mimeType, data } }
 * history: array { role: "user"|"model", text }  (opsional)
 * onUsage: function({ prompt, completion, total }) — dipanggil setelah sukses
 */
async function ask(opts = {}) {
    // Urutan provider: AI_PROVIDER=ollama,b-ai (boleh lebih dari satu, dipisah koma).
    // Kalau provider pertama gagal, otomatis coba berikutnya. Ini yang bikin bot
    // tetap jawab walau home server mati / tunnel putus.
    const chain = String(process.env.AI_PROVIDER || "gemini")
        .split(",").map(s => s.trim().toLowerCase()).filter(Boolean);

    if (chain.length > 1) {
        let lastErr;
        for (const p of chain) {
            try {
                return await runProvider(p, opts);
            } catch (e) {
                lastErr = e;
                console.log(`[AI] provider "${p}" gagal: ${String(e.message).slice(0, 140)}`);
            }
        }
        throw new Error(lastErr ? lastErr.message : "semua provider AI gagal");
    }

    return runProvider(chain[0] || "gemini", opts);
}

async function runProvider(provider, opts) {
    if (provider === "openai" || provider === "openai-compatible" || provider === "compatible") {
        return require("./openai").ask(opts, CHAT_RULES);
    }
    if (provider === "ollama" || provider === "local") {
        return require("./ollama").ask(opts, CHAT_RULES);
    }

    const prompt = String(opts.prompt || "").trim() || (opts.images && opts.images.length ? "Jelaskan isi gambar ini." : "");
    if (!API_KEY) throw new Error("GOOGLE_AI_KEY belum diisi di .env");
    if (!prompt && !(opts.images && opts.images.length)) throw new Error("pertanyaan kosong");

    const parts = [{ text: prompt }];
    for (const img of (opts.images || [])) if (img) parts.push(img);

    const history = Array.isArray(opts.history) ? opts.history : [];

    // perkiraan token kalau provider tidak melaporkan usage
    let reported = false;
    const onUsage = (u) => {
        reported = true;
        if (typeof opts.onUsage === "function") opts.onUsage(u);
    };
    const fallbackUsage = (outText) => {
        if (reported) return;
        if (typeof opts.onUsage !== "function") return;
        const inText = prompt + history.map(h => h.text).join(" ");
        const pin = Math.ceil(new TextEncoder().encode(inText).length / 4);
        const pout = Math.ceil(new TextEncoder().encode(String(outText || "")).length / 4);
        opts.onUsage({ prompt: pin, completion: pout, total: pin + pout });
    };

    let lastErr;
    for (const model of modelsToTry()) {
        try {
            const text = await callModel(model, parts, opts.system, opts.temperature, history, onUsage);
            if (cachedModel !== model) {
                cachedModel = model;
                console.log(`[AI] model aktif: ${model}`);
            }
            fallbackUsage(text);
            return text;
        } catch (e) {
            lastErr = e;
            console.log(`[AI] ${model} gagal: ${e.message.slice(0, 160)}`);
            if (cachedModel === model) cachedModel = null;
        }
    }
    throw new Error(lastErr ? lastErr.message : "semua model AI gagal");
}

module.exports = { ask, CHAT_RULES, BOT_NICK, BOT_NAME };
