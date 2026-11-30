/*
 * lib/openai.js — provider OpenAI-compatible (OpenAI, Groq, OpenRouter, Termai, LM Studio, dsb).
 * Dipanggil dari lib/gemini.js kalau AI_PROVIDER=openai.
 * Kontrak sama: ask({ prompt, images, history, system, temperature }) -> string
 *
 * Env yang dipakai:
 *   AI_BASE_URL        contoh https://api.openai.com/v1  (default: https://api.openai.com/v1)
 *   AI_API_KEY         API key provider
 *   AI_MODEL           nama model utama
 *   AI_FALLBACK_MODELS model cadangan, dipisah koma (dipakai kalau model utama error)
 *   AI_MAX_TOKENS      (opsional, default 900)
 */

const DEFAULT_BASE = "https://api.openai.com/v1";
const DEFAULT_MAX_TOKENS = 900;

function env(name) {
    return String(process.env[name] || "").trim();
}

function baseUrl() {
    return (env("AI_BASE_URL") || DEFAULT_BASE).replace(/\/+$/, "");
}

/* Header tambahan untuk gateway yang butuh ID sesi (contoh: OpenCode Go).
 * Isi AI_SESSION_HEADER di .env kalau provider membutuhkannya. */
function sessionHeader() {
    const sid = env("AI_SESSION_HEADER");
    return sid ? { "x-opencode-session": sid } : {};
}

/* { inlineData: { mimeType, data } } (format Gemini/vision.js) -> data URL OpenAI */
function toDataUrl(img) {
    const inline = img && img.inlineData;
    if (!inline || !inline.data) return null;
    const mime = inline.mimeType || "image/jpeg";
    return `data:${mime};base64,${inline.data}`;
}

function buildUserContent(prompt, images) {
    const parts = [];
    if (prompt) parts.push({ type: "text", text: prompt });
    for (const img of images) {
        const url = toDataUrl(img);
        if (url) parts.push({ type: "image_url", image_url: { url } });
    }
    return parts;
}

function friendly(res, model, json) {
    const e = json && json.error;
    const msg = (e && (e.message || e.msg)) || (json && json.message) || "respon tidak valid";
    if (res.status === 401) return new Error("API key ditolak (cek AI_API_KEY)");
    if (res.status === 403) return new Error("akses ditolak provider (403)");
    if (res.status === 404) return new Error(`endpoint/model tidak ditemukan (${model})`);
    if (res.status === 429) return new Error("kuota/limit AI habis, coba lagi nanti");
    if (res.status === 502 || res.status === 503) return new Error("server AI sedang sibuk, coba lagi");
    return new Error(`${res.status}: ${String(msg).slice(0, 160)}`);
}

/* Ambil objek JSON pertama yang utuh, walau ada sampah setelahnya (mis. "data: [DONE]"). */
function parseJson(raw) {
    try { return JSON.parse(raw); } catch {}
    const start = raw.indexOf("{");
    if (start === -1) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < raw.length; i++) {
        const ch = raw[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === "\\") esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
            depth--;
            if (depth === 0) {
                try { return JSON.parse(raw.slice(start, i + 1)); } catch { return null; }
            }
        }
    }
    return null;
}

function pickText(choice) {
    const m = choice && choice.message;
    if (typeof m === "string") return m;
    if (Array.isArray(m && m.content)) {
        return m.content
            .map(p => (p && (typeof p === "string" ? p : p.text)) || "")
            .filter(Boolean)
            .join("");
    }
    return (m && m.content) || "";
}

/* buang tag <think>...</think> dan sisa proses berpikir yang kadang bocor ke content */
function clean(text) {
    let t = String(text || "");
    t = t.replace(/<think[\s\S]*?<\/think>/gi, " ");
    t = t.replace(/<\|?think\|?>[\s\S]*?<\/\|?think\|?>/gi, " ");
    if (/<\/think>/i.test(t)) t = t.split(/<\/think>/i).pop();
    return t.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

/* history [{ role, text }] -> messages OpenAI */
function buildMessages(system, history, prompt, images) {
    const messages = [];
    if (system) messages.push({ role: "system", content: system });

    for (const t of (history || [])) {
        const text = String((t && t.text) || "").trim();
        if (!text) continue;
        const role = (t.role === "model" || t.role === "assistant") ? "assistant" : "user";
        const prev = messages[messages.length - 1];
        // hindari dua role sama beruntun (beberapa provider rewel soal ini)
        if (prev && prev.role === role && typeof prev.content === "string") {
            prev.content += "\n" + text;
        } else {
            messages.push({ role, content: text });
        }
    }

    const parts = buildUserContent(prompt, images);
    const hasImage = parts.some(p => p.type === "image_url");
    messages.push({ role: "user", content: hasImage ? parts : prompt });
    return messages;
}

function modelsToTry() {
    const list = [];
    const main = env("AI_MODEL");
    if (main) list.push(main);
    for (const m of env("AI_FALLBACK_MODELS").split(",")) {
        const n = m.trim();
        if (n && !list.includes(n)) list.push(n);
    }
    return list;
}

async function askOnce(model, opts, system) {
    const key = env("AI_API_KEY");
    if (!key) throw new Error("AI_API_KEY belum diisi di .env");

    const images = opts.images || [];
    const prompt = String(opts.prompt || "").trim() || (images.length ? "Jelaskan isi gambar ini." : "");
    if (!prompt) throw new Error("pertanyaan kosong");

    const body = {
        model,
        messages: buildMessages(system, opts.history, prompt, images),
        temperature: typeof opts.temperature === "number" ? opts.temperature : 0.85,
        top_p: 0.9,
        max_tokens: Number(env("AI_MAX_TOKENS")) || DEFAULT_MAX_TOKENS
    };

    const res = await fetch(`${baseUrl()}/chat/completions`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
            ...sessionHeader()
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90000)
    });

    const raw = await res.text();
    const json = parseJson(raw) || {};
    if (!res.ok || json.error) throw friendly(res, model, json);
    if (!json.choices) throw new Error(`respons tidak valid: ${raw.slice(0, 120)}`);

    const choice = json.choices && json.choices[0];
    const text = clean(pickText(choice));
    if (!text) throw new Error(`jawaban kosong (${(choice && choice.finish_reason) || "kosong"})`);

    // laporkan pemakaian token (kalau provider menyertakannya)
    if (typeof opts.onUsage === "function") {
        const u = json.usage || {};
        const promptTok = Number(u.prompt_tokens) || 0;
        const completionTok = Number(u.completion_tokens) || 0;
        const totalTok = Number(u.total_tokens) || (promptTok + completionTok);
        try {
            opts.onUsage({
                model,
                prompt: promptTok,
                completion: completionTok,
                // kalau provider tidak melaporkan, perkirakan dari panjang teks
                total: totalTok || (Math.ceil(JSON.stringify(body.messages).length / 4) + Math.ceil(text.length / 4)),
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
 * history: array { role: "user"|"model", text }
 * onUsage: function({ prompt, completion, total }) — dipanggil setelah sukses
 */
async function ask(opts = {}, defaultSystem) {
    const key = env("AI_API_KEY");
    if (!key) throw new Error("AI_API_KEY belum diisi di .env");

    const list = modelsToTry();
    if (!list.length) throw new Error("AI_MODEL belum diisi di .env");

    const system = String(opts.system || defaultSystem || "").trim();

    let lastErr;
    for (const model of list) {
        try {
            return await askOnce(model, opts, system);
        } catch (e) {
            lastErr = e;
            console.log(`[AI] ${model} gagal: ${String(e.message).slice(0, 160)}`);
        }
    }
    throw new Error(lastErr ? lastErr.message : "semua model AI gagal");
}

/*
 * chat({ messages, tools, images, temperature })
 * Satu putaran mentah ke provider — dipakai lib/agent.js untuk tool calling.
 * Return { message, usage }
 */
async function chatOnce(model, opts = {}) {
    const key = env("AI_API_KEY");
    if (!key) throw new Error("AI_API_KEY belum diisi di .env");

    // tool calling butuh ruang token lebih besar; chat biasa tetap hemat
    const punyaTool = Boolean(opts.tools && opts.tools.length);
    const maxTok = punyaTool
        ? (Number(env("AI_TOOL_MAX_TOKENS")) || 2600)
        : (Number(env("AI_MAX_TOKENS")) || DEFAULT_MAX_TOKENS);

    const body = {
        model,
        messages: opts.messages || [],
        temperature: typeof opts.temperature === "number" ? opts.temperature : 0.8,
        top_p: 0.9,
        max_tokens: maxTok
    };
    if (punyaTool) {
        body.tools = opts.tools;
        body.tool_choice = "auto";
    }

    const res = await fetch(`${baseUrl()}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...sessionHeader() },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000)
    });

    const raw = await res.text();
    const json = parseJson(raw) || {};
    if (!res.ok || json.error) throw friendly(res, model, json);
    if (!json.choices) throw new Error(`respons tidak valid: ${raw.slice(0, 120)}`);

    return { message: json.choices[0].message || {}, usage: json.usage || null, model };
}

/* chat() dengan fallback otomatis: kalau model utama overload/error, coba model lain */
async function chat(opts = {}) {
    const utama = opts.model || env("AI_MODEL");
    if (!utama) throw new Error("AI_MODEL belum diisi di .env");

    const daftar = [utama];
    for (const m of env("AI_FALLBACK_MODELS").split(",")) {
        const n = m.trim();
        if (n && !daftar.includes(n)) daftar.push(n);
    }

    let lastErr;
    for (const model of daftar) {
        try {
            return await chatOnce(model, opts);
        } catch (e) {
            lastErr = e;
            console.log(`[AI] chat ${model} gagal: ${String(e.message).slice(0, 120)}`);
        }
    }
    throw lastErr || new Error("semua model AI gagal");
}

module.exports = { ask, chat };
