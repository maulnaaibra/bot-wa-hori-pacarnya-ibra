const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile, fork } = require("child_process");
const { EventEmitter } = require("events");
const { isOwner, jidNumber, getMentionedJids } = require("../lib/utils");
const { runFfmpeg } = require("../lib/sticker");
const { useEnergy, addEnergy } = require("../lib/energy");
const { ytPlay, getBuffer, sleep } = require("../lib/ytplay");

const AUTH_DIR = path.resolve("./.npm/caller");
const CREDS_FILE = path.join(AUTH_DIR, "creds.json");
const WORKER_PATH = path.join(__dirname, "..", "lib", "callworker.mjs");

const NORMALIZE_MODE = "clear";
const CLEAR_LUFS = -14;
const TARGET_LUFS = -12;
const FAST_GAIN_DB = 8;
const PRE_FILTERS = ["highpass=f=100", "acompressor=threshold=0.125:ratio=3:attack=5:release=100"];
const CLEAR_BASE = [
    "aformat=channel_layouts=stereo",
    "pan=mono|c0=0.5*c0+0.5*c1",
    "highpass=f=120",
    "lowpass=f=7000",
    "acompressor=threshold=0.2:ratio=2.5:attack=5:release=120"
];
const CLEAR_RESAMPLERS = [
    "aresample=16000:resampler=soxr:precision=28",
    "aresample=16000:filter_size=64:phase_shift=14:cutoff=0.97"
];

const MAX_CALL_MS = 15 * 60 * 1000;
const END_TAIL_MS = 1500;
const CONNECT_TIMEOUT_MS = 90000;

const PUBLIC_CALL_OTHERS = false;
const PUBLIC_ENERGY_COST = 15;
const PUBLIC_COOLDOWN_MS = 5 * 60 * 1000;
const PUBLIC_DAILY_LIMIT = 5;
const PUBLIC_MAX_SONG_MS = 6 * 60 * 1000;

const S = (globalThis.__callState ??= {
    VoipClient: null, client: null, connecting: false,
    call: null, ending: false,
    startedAt: null, lastError: null, lastTarget: null, lastAt: null,
    dirty: false, connectPromise: null
});
S.busy ??= null; S.lastUse ??= {}; S.daily ??= {}; S.waiters ??= new Map();
globalThis.__rtcRefs ??= new Set();

const safeDelete = f => { try { if (f && fs.existsSync(f)) fs.unlinkSync(f); } catch {} };
const tmpPath = ext => path.join(os.tmpdir(), `call_${crypto.randomBytes(6).toString("hex")}.${ext}`);
const hasSession = () => fs.existsSync(CREDS_FILE);
const releaseLock = lock => {
    if (lock && S.busy === lock) { S.busy = null; flushWaiters(); }
};

const MAX_WAITERS = 10;
const WAITER_TTL_MS = 15 * 60 * 1000;

function addWaiter(user, notify) {
    const now = Date.now();
    for (const [u, w] of S.waiters) if (now - w.at > WAITER_TTL_MS) S.waiters.delete(u);
    if (!S.waiters.has(user) && S.waiters.size >= MAX_WAITERS) return false;
    S.waiters.set(user, { at: now, notify });
    return true;
}

function flushWaiters() {
    const list = [...S.waiters.values()];
    S.waiters.clear();
    list.forEach((w, i) => setTimeout(() => Promise.resolve(w.notify()).catch(() => {}), i * 800));
}

function busyText(queued) {
    const left = S.busy?.endAt ? Math.max(0, S.busy.endAt - Date.now()) : 0;
    const eta = left > 0
        ? `⏳ Perkiraan selesai ±${left >= 90000 ? Math.ceil(left / 60000) + " menit" : Math.ceil(left / 1000) + " detik"} lagi.`
        : "⏳ Bot sedang menyiapkan panggilan (±30 detik).";
    return "📞 Bot sedang menelepon pengguna lain.\n" + eta + "\n" +
        (queued ? `🔔 Kamu akan dikabari saat bot sudah bebas (antrean: ${S.waiters.size}).` : "🔔 Antrean penuh, coba lagi nanti.");
}

const NET_ERR = /ETIMEDOUT|ECONNRESET|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|ECONNREFUSED|ESOCKETTIMEDOUT|timeout|socket hang up|fetch failed/i;
async function withRetry(fn, { tries = 3, delay = 1500, label = "" } = {}) {
    for (let i = 1; ; i++) {
        try { return await fn(); }
        catch (e) {
            const info = [e.code, e.message, e.cause?.code, ...(e.errors || []).map(x => x.code)].join(" ");
            if (i >= tries || !NET_ERR.test(info)) throw e;
            console.warn(`[CALL] ${label} gagal (${e.code || e.message}), ulang ${i}/${tries - 1}`);
            await sleep(delay * i);
        }
    }
}

function formatUptime(ms) {
    if (!ms) return "-";
    const sec = Math.floor(ms / 1000), min = Math.floor(sec / 60), hour = Math.floor(min / 60);
    return `${hour}j ${min % 60}m ${sec % 60}d`;
}

function probeDurationMs(file) {
    return new Promise(resolve => {
        execFile("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
            { timeout: 15000 }, (err, out) => {
                const d = parseFloat(String(out || "").trim());
                resolve(!err && d > 0 ? Math.round(d * 1000) : 0);
            });
    });
}

function parseClockMs(v) {
    if (v == null || v === "") return 0;
    if (typeof v === "number") return v < 100000 ? v * 1000 : v;
    const p = String(v).split(":").map(Number);
    if (p.some(Number.isNaN)) return 0;
    const sec = p.length >= 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : p[0];
    return sec * 1000;
}

function lastLines(err, n = 3) {
    return String(err?.message || err).split("\n").map(l => l.trim()).filter(Boolean).slice(-n).join(" | ");
}

function buildChains() {
    const legacy = [...PRE_FILTERS, `loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=7`, "alimiter=limit=0.9"];
    const minimal = ["alimiter=limit=0.9"];
    if (NORMALIZE_MODE === "clear") {
        const clear = CLEAR_RESAMPLERS.map(r => [...CLEAR_BASE, `loudnorm=I=${CLEAR_LUFS}:TP=-2.0:LRA=9`, r, "alimiter=limit=0.88"]);
        return [...clear, legacy, minimal];
    }
    if (NORMALIZE_MODE === "fast") return [[...PRE_FILTERS, `volume=${FAST_GAIN_DB}dB`, "alimiter=limit=0.9"], minimal];
    return [legacy, minimal];
}

async function normalizeAudio(input) {
    if (NORMALIZE_MODE === "off") return input;
    const out = tmpPath("wav");
    const mid = tmpPath("wav");
    let src = input;
    try {
        await runFfmpeg(["-y", "-loglevel", "error", "-i", input, "-vn", "-ac", "2", "-ar", "48000",
            "-c:a", "pcm_s16le", mid], 120000);
        src = mid;
    } catch (e) {
        console.warn(`[CALL] dekode awal gagal, pakai file asli: ${lastLines(e)}`);
        safeDelete(mid);
    }
    const chains = buildChains();
    for (let i = 0; i < chains.length; i++) {
        try {
            await runFfmpeg(["-y", "-loglevel", "error", "-i", src, "-vn", "-ac", "1", "-ar", "16000",
                "-af", chains[i].join(","), "-c:a", "pcm_s16le", out], 180000);
            if (i > 0) console.warn(`[CALL] normalize memakai filter cadangan #${i + 1}`);
            safeDelete(input);
            safeDelete(mid);
            return out;
        } catch (e) {
            console.warn(`[CALL] filter #${i + 1} gagal: ${lastLines(e)}`);
            safeDelete(out);
        }
    }
    safeDelete(mid);
    console.error("[CALL] semua filter gagal, pakai file asli");
    return input;
}

async function downloadAudio(query, log = () => {}) {
    const json = await withRetry(() => ytPlay(query), { label: "ytplay" });
    log("ytplay selesai");
    const buf = await getBuffer(json.data.url);
    log("unduh mp3 selesai");
    const file = tmpPath("mp3");
    fs.writeFileSync(file, buf);
    return { path: file, title: json.title || json.data.title || query, duration: json.duration };
}

let waVerCache = null;
async function resolveWAVersion() {
    let ver = (process.env.WA_VERSION || "").split(",").map(n => parseInt(n.trim()));
    if (ver.length === 3 && ver.every(Number.isFinite)) return ver;
    try {
        if (!waVerCache) {
            const url = process.env.WA_VERSION_URL ||
                "https://raw.githubusercontent.com/Rifza123/Experimental-Bell/refs/heads/master/version";
            const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
            const n = parseInt((await res.text()).trim());
            if (!res.ok || !Number.isFinite(n) || n < 1000000) throw new Error(`versi tidak valid (${res.status})`);
            waVerCache = [2, 3000, n];
        }
        return waVerCache;
    } catch (e) {
        console.error("[CALL] gagal ambil versi WA:", e.message || e);
        return null;
    }
}

class ProxyCall extends EventEmitter {
    constructor(client, callId) {
        super();
        this.client = client;
        this.callId = callId;
        this._ended = false;
        this._endPromise = new Promise(r => { this._resolveEnd = r; });
    }
    end() { this.client._send({ type: "end" }); }
    waitForEnd() { return this._endPromise; }
    _forceEnd(reason) {
        if (this._ended) return;
        this._ended = true;
        this.emit("ended", reason);
        this._resolveEnd(reason);
    }
}

class WorkerClient {
    constructor(authDir) {
        this.authDir = authDir;
        this.proc = null;
        this.alive = false;
        this.pending = new Map();
        this.seq = 0;
        this.activeProxy = null;
        this.early = [];
        this.used = false;
        this.stopping = false;
    }
    _spawn() {
        if (!fs.existsSync(WORKER_PATH)) throw new Error(`callworker.mjs tidak ditemukan di ${WORKER_PATH}`);
        this.proc = fork(WORKER_PATH, [], { stdio: ["ignore", "inherit", "inherit", "ipc"], execArgv: [] });
        this.alive = true;
        this.proc.on("message", m => this._onMessage(m));
        this.proc.on("exit", (code, sig) => this._onExit(code, sig));
        this.proc.on("error", e => console.error("[CALL] worker error:", e.message));
    }
    _send(m) { try { if (this.proc?.connected) this.proc.send(m); } catch {} }
    _rpc(type, payload = {}, timeoutMs = 30000) {
        return new Promise((resolve, reject) => {
            if (!this.alive) return reject(new Error("worker tidak aktif"));
            const id = ++this.seq;
            const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`worker timeout (${type})`)); }, timeoutMs);
            this.pending.set(id, { resolve, reject, t });
            this._send({ id, type, ...payload });
        });
    }
    _dispatch(ev) {
        const c = this.activeProxy;
        if (ev.name === "ended") c._forceEnd(ev.data);
        else if (ev.name === "error") c.emit("error", new Error(ev.data));
        else c.emit(ev.name, ev.data);
    }
    _onMessage(m) {
        if (m?.type === "result") {
            const p = this.pending.get(m.id);
            if (!p) return;
            clearTimeout(p.t);
            this.pending.delete(m.id);
            m.ok ? p.resolve(m.data) : p.reject(new Error(m.error || "worker error"));
        } else if (m?.type === "event") {
            if (this.activeProxy) this._dispatch(m);
            else this.early.push(m);
        }
    }
    _onExit(code, sig) {
        this.alive = false;
        console.log(`[CALL] worker exit code=${code} sig=${sig} (${this.stopping ? "dimatikan bot" : "tidak terduga"})`);
        for (const [, p] of this.pending) { clearTimeout(p.t); p.reject(new Error(`worker berhenti (code=${code} sig=${sig})`)); }
        this.pending.clear();
        this.activeProxy?._forceEnd(`worker_exit code=${code} sig=${sig}${this.stopping ? " (dimatikan bot)" : ""}`);
    }
    async connect(version, timeoutMs) {
        this._spawn();
        await this._rpc("connect", { authDir: this.authDir, version }, timeoutMs);
    }
    async ping() { await this._rpc("ping", {}, 5000); }
    async call(target, opts) {
        this.used = true;
        const r = await this._rpc("call", { target, opts }, 25000);
        const proxy = new ProxyCall(this, r.callId);
        this.activeProxy = proxy;
        const early = this.early.splice(0);
        if (early.length) setImmediate(() => early.forEach(ev => this._dispatch(ev)));
        return proxy;
    }
    async disconnect() {
        const p = this.proc;
        if (!p) return;
        this.stopping = true;
        this.alive = false;
        if (p.exitCode !== null || p.signalCode) return;
        this._send({ type: "shutdown" });
        await new Promise(res => {
            const t = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} }, 3000);
            p.once("exit", () => { clearTimeout(t); res(); });
        });
    }
}

async function waitForEndingCall(timeoutMs) {
    let waited = 0;
    while (S.ending && waited < timeoutMs) { await sleep(300); waited += 300; }
    return !S.ending;
}

async function clearCall() {
    if (S.ending) { await waitForEndingCall(20000); return; }
    if (!S.call) return;
    S.ending = true;
    const call = S.call;
    S.call = null;
    globalThis.__rtcRefs.delete(call);
    try {
        if (typeof call.end === "function") call.end();
        if (typeof call.waitForEnd === "function") await Promise.race([call.waitForEnd(), sleep(6000)]);
        else await sleep(2000);
    } catch (e) { console.error("[CALL END]", e.message || e); }
    S.ending = false;
}

async function hardResetRTC() {
    try { S.call?.end(); } catch {}
    S.call = null; S.ending = false;
    try { await S.client?.disconnect(); } catch {}
    S.client = null;
    await sleep(1000);
}

function recycleClient(client) {
    if (!client) return;
    if (S.client === client) S.client = null;
    setTimeout(() => client.disconnect().catch(() => {}), 1500);
}

function connectRTC(opts = {}) {
    if (S.connectPromise) return S.connectPromise;
    S.connectPromise = doConnect(opts).finally(() => { S.connectPromise = null; });
    return S.connectPromise;
}

async function doConnect({ force = false } = {}) {
    if (force && S.client) {
        try { await S.client.disconnect(); } catch {}
        S.client = null;
        await sleep(500);
    }
    if (S.client) {
        try { await S.client.ping(); return true; }
        catch {
            console.log("[CALL] worker tidak merespons, spawn ulang...");
            try { await S.client.disconnect(); } catch {}
            S.client = null;
        }
    }
    S.connecting = true;
    S.lastError = null;
    let client = null;
    try {
        const version = await resolveWAVersion();
        client = new WorkerClient(AUTH_DIR);
        await client.connect(version, hasSession() ? 60000 : 150000);
        S.client = client;
        S.startedAt = Date.now();
        return true;
    } catch (e) {
        console.error("[CALL LOGIN]", e);
        S.lastError = e.message || String(e);
        try { await client?.disconnect(); } catch {}
        S.client = null;
        return false;
    } finally {
        S.connecting = false;
    }
}

async function acquireClient() {
    for (let i = 0; i < 2; i++) {
        const c = S.client;
        if (c?.alive && !c.used) return c;
        if (!(await connectRTC({ force: Boolean(c?.used) }))) return null;
        const n = S.client;
        if (n?.alive && !n.used) return n;
    }
    return null;
}

async function logoutRTC() {
    try {
        try { S.call?.end(); } catch {}
        S.call = null;
        try { await S.client?.disconnect(); } catch {}
        S.client = null;
        if (fs.existsSync(AUTH_DIR)) fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        S.startedAt = S.lastError = S.lastTarget = S.lastAt = null;
        return true;
    } catch (e) { console.error("[CALL LOGOUT]", e); return false; }
}

function createStatus(sock, jid, quoted) {
    let key = null, sentAt = 0, header = "", mentions = [], chain = Promise.resolve();
    const send = async line => {
        const text = header ? `${header}\n\n${line}` : line;
        try {
            if (key && Date.now() - sentAt < 14 * 60 * 1000) {
                await sock.sendMessage(jid, { text, edit: key, ...(mentions.length ? { mentions } : {}) });
                return;
            }
            const r = await sock.sendMessage(jid, { text, ...(mentions.length ? { mentions } : {}) }, { quoted });
            if (r?.key) { key = r.key; sentAt = Date.now(); }
        } catch (e) { console.log("[CALL] status gagal:", e.message); }
    };
    const post = line => (chain = chain.then(() => send(line)).catch(() => {}));
    post.setHeader = h => { header = h; };
    post.setMentions = m => { mentions = m; };
    return post;
}

function attachCallListeners({ call, tmpFile, state, playMs = 0, say, lock }) {
    async function cleanup(message) {
        if (state.cleaned) return;
        state.cleaned = true;
        clearTimeout(state.ringingTimeout);
        clearTimeout(state.endTimer);
        clearTimeout(state.connectTimeout);
        if (S.call === call) S.call = null;
        releaseLock(lock);
        globalThis.__rtcRefs.delete(call);
        recycleClient(call.client);
        safeDelete(tmpFile);
        try { await say(message); } catch {}
    }

    call.on("ringing", async () => {
        if (state.cleaned) return;
        state.ringing = true;
        clearTimeout(state.ringingTimeout);
        try { await say("🔔 berdering..."); } catch {}
    });

    call.on("connected", async () => {
        if (state.cleaned) return;
        state.connected = true;
        state.connectedAt = Date.now();
        clearTimeout(state.connectTimeout);
        if (playMs > 0) {
            state.endTimer = setTimeout(() => { try { call.end(); } catch {} },
                Math.min(playMs, MAX_CALL_MS) + END_TAIL_MS);
        }
        try { await say("✅ panggilan tersambung!"); } catch {}
    });

    call.on("ended", reason => {
        const secs = state.connectedAt ? Math.round((Date.now() - state.connectedAt) / 1000) : 0;
        console.log(`[CALL] ended reason=${reason} setelah ${secs}s tersambung (playMs=${playMs})`);
        return cleanup("📵 panggilan berakhir" + (reason ? ": " + reason : ".") + (secs ? ` (${secs} dtk)` : ""));
    });

    call.on("error", async err => {
        if (err.message?.includes("CALL_TIMEOUT") || err.message?.includes("already active")) {
            await say("🔄 rtc stuck, mereset...");
            await hardResetRTC();
            await connectRTC();
            return say("🟢 rtc pulih, coba lagi");
        }
        S.lastError = err?.message || String(err);
        cleanup("❌ error rtc:\n" + S.lastError);
    });

    state.connectTimeout = setTimeout(() => {
        if (state.cleaned || state.connected) return;
        try { call.end?.(); } catch {}
        cleanup("⏱️ panggilan tidak diangkat, ditutup.");
    }, CONNECT_TIMEOUT_MS);

    state.ringingTimeout = setTimeout(() => {
        if (state.cleaned || state.ringing) return;
        try { call.end?.(); } catch {}
        cleanup("⏱️ tidak ada respons dari server WA (15 detik).\ncoba lagi nanti.");
    }, 15000);

    setTimeout(async () => {
        if (state.cleaned || state.ringing || state.connected) return;
        try { await say("⌛ masih menunggu respons server..."); } catch {}
    }, 5000);
}

async function startCall({ target, audioSource, tmpFile, playMs = 0, say, lock }) {
    if (S.ending) {
        await say("⏳ menunggu cleanup panggilan sebelumnya...");
        if (!(await waitForEndingCall(20000))) { safeDelete(tmpFile); await say("❌ timeout menunggu cleanup. coba lagi."); return false; }
    }
    if (S.call) { await say("⏳ menutup panggilan sebelumnya..."); await clearCall(); }

    try {
        let call;
        for (let attempt = 0; ; attempt++) {
            try {
                await sleep(500);
                if (S.call) throw new Error("call_still_active");
                const client = await acquireClient();
                if (!client) throw new Error("voip client belum connect: " + (S.lastError || "koneksi gagal"));
                call = await Promise.race([
                    client.call(target, playMs > 0 ? { audioSource, durationMs: 0 } : { audioSource }),
                    new Promise((_, rej) => setTimeout(() => rej(new Error("call_timeout")), 20000))
                ]);
                break;
            } catch (err) {
                if (attempt === 0 && /already active/i.test(err.message || "")) {
                    await say("🔄 client di-reset (sisa panggilan sebelumnya), mencoba lagi...");
                    if (!(await connectRTC({ force: true }))) throw new Error("reconnect gagal: " + S.lastError);
                    continue;
                }
                throw err;
            }
        }

        S.call = call;
        if (lock) lock.endAt = Date.now() + (playMs > 0 ? Math.min(playMs, MAX_CALL_MS) + END_TAIL_MS : 120000) + 15000;
        globalThis.__rtcRefs.add(call);
        S.lastTarget = target;
        S.lastAt = Date.now();
        S.lastError = null;

        attachCallListeners({
            call, tmpFile, playMs, say, lock,
            state: { cleaned: false, connected: false, ringing: false, ringingTimeout: null, endTimer: null, connectTimeout: null }
        });
        return true;
    } catch (err) {
        console.error("[CALL ERROR]", err);
        safeDelete(tmpFile);
        S.call = null;
        S.lastError = err.message || String(err);
        await say("❌ gagal melakukan panggilan:\n" + S.lastError);
        return false;
    }
}

const PHONE_TOKEN = /^[\d+().-]+$/;

function normalizePhone(raw) {
    const plus = raw.trim().startsWith("+");
    let d = raw.replace(/\D/g, "");
    if (d.startsWith("0")) d = "62" + d.slice(1);
    else if (!plus && d.startsWith("8") && d.length <= 12) d = "62" + d;
    return d;
}

function extractPhone(tokens) {
    const attempt = fromEnd => {
        const list = fromEnd ? [...tokens].reverse() : [...tokens];
        const taken = [];
        let digits = 0;
        for (const t of list) {
            if (!PHONE_TOKEN.test(t)) break;
            taken.push(t);
            digits += t.replace(/\D/g, "").length;
            if (digits >= 10) break;
        }
        if (digits < 10) return null;
        if (fromEnd) {
            const prev = list[taken.length];
            if (prev && (/^\+\d{1,3}$/.test(prev) || prev === "62")) {
                taken.push(prev);
                digits += prev.replace(/\D/g, "").length;
            }
        }
        if (digits > 15) return null;
        const raw = (fromEnd ? [...taken].reverse() : taken).join(" ");
        const rest = fromEnd ? tokens.slice(0, tokens.length - taken.length) : tokens.slice(taken.length);
        return { phone: normalizePhone(raw), rest };
    };
    return attempt(true) || attempt(false);
}

async function mentionToPhone(sock, mention, chatJid) {
    if (!mention) return null;
    if (mention.endsWith("@s.whatsapp.net")) return jidNumber(mention);
    const num = jidNumber(mention);
    try {
        if (chatJid.endsWith("@g.us")) {
            const meta = await sock.groupMetadata(chatJid);
            const p = meta?.participants?.find(x => jidNumber(x.id) === num || jidNumber(x.lid) === num);
            if (p) {
                const pn = p.phoneNumber || (p.id?.endsWith("@s.whatsapp.net") ? p.id : null);
                if (pn) return jidNumber(pn);
            }
        }
    } catch {}
    try {
        const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(mention);
        if (pn) return jidNumber(pn);
    } catch {}
    return null;
}

function selfPhone(msg, user) {
    const k = msg.key || {};
    for (const j of [k.senderPn, k.participantPn, k.participantAlt, k.remoteJidAlt]) {
        if (j && String(j).endsWith("@s.whatsapp.net")) return jidNumber(j);
    }
    return user?.endsWith("@s.whatsapp.net") ? jidNumber(user) : "";
}

async function senderPhone(sock, msg, jid, user) {
    return selfPhone(msg, user) || (await mentionToPhone(sock, msg.key?.participant || user, jid)) || "";
}

async function execute(sock, msg, jid, user, argsRaw, owner) {
    const reply = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    const cleaned = argsRaw
        .replace(/@\u2068[^\u2069]*\u2069/g, " ")
        .replace(/@[(<]?\d+[)>]?/g, " ");
    const parts = cleaned.trim().split(/\s+/).filter(Boolean);
    const sub = parts[0]?.toLowerCase();

    if (!sub || sub === "help") {
        return reply(owner
            ? "📞 *CALLER (owner)*\n\n" +
              ".call login\n.call logout\n.call status\n.call reconnect\n.call end\n" +
              ".call <judul lagu> [nomor | @user]\n.call music [nomor] <judul lagu>\n.call <nomor> <file audio>"
            : "📞 *CALLER*\n\nBot menelepon nomormu dan memutar lagu.\n\n" +
              ".call <judul lagu>\n.call end\n\n" +
              `Biaya ${PUBLIC_ENERGY_COST} energi, jeda ${Math.round(PUBLIC_COOLDOWN_MS / 60000)} menit, maks ${PUBLIC_DAILY_LIMIT}x/hari.`
        );
    }

    if (!owner && ["login", "logout", "reconnect", "status"].includes(sub)) return reply("❌ Khusus owner.");

    if (sub === "login") {
        if (S.connecting) return reply("🟡 sedang menghubungkan, tunggu...");
        if (S.client) return reply("✅ voip client sudah aktif.");
        await reply("🔐 menghubungkan voip client...\n(kalau belum pernah login, scan QR di console)");
        return (await connectRTC()) ? reply("✅ voip client berhasil connect.") : reply("❌ login/connect gagal:\n" + S.lastError);
    }
    if (sub === "reconnect") {
        if (S.connecting) return reply("🟡 sedang connecting, tunggu...");
        await reply("🔄 reconnecting voip client...");
        return (await connectRTC({ force: true })) ? reply("✅ reconnect berhasil.") : reply("❌ reconnect gagal:\n" + S.lastError);
    }
    if (sub === "logout") {
        await reply("🔄 menghapus session...");
        return (await logoutRTC()) ? reply("✅ session dihapus. jalankan .call login ulang.") : reply("❌ gagal menghapus session.");
    }
    if (sub === "status") {
        return reply(
            "📡 *RTC STATUS*\n\n" +
            `• Session File : ${hasSession() ? "✅ Ada" : "❌ Tidak ada"}\n` +
            `• Client       : ${S.client ? "🟢 Connected" : S.connecting ? "🟡 Connecting..." : "🔴 Disconnected"}\n` +
            `• Active Call  : ${S.call ? "📞 Ya" : "📴 Tidak"}\n` +
            `• Ending Call  : ${S.ending ? "🟡 Cleanup..." : "⚪ Tidak"}\n` +
            `• Uptime       : ${S.startedAt ? formatUptime(Date.now() - S.startedAt) : "-"}\n` +
            `• Last Target  : ${S.lastTarget || "-"}\n` +
            `• Last Call    : ${S.lastAt ? new Date(S.lastAt).toLocaleString("id-ID") : "-"}\n` +
            `• Last Error   : ${S.lastError || "-"}\n` +
            `• Native Refs  : ${globalThis.__rtcRefs.size}`
        );
    }
    if (sub === "end") {
        if (!owner && S.busy?.user !== user) return reply("❌ Kamu hanya bisa mengakhiri panggilan milikmu sendiri.");
        if (S.ending) return reply("🟡 sedang mengakhiri panggilan...");
        if (!S.call) return reply("📵 tidak ada panggilan aktif.");
        await reply("🟡 mengakhiri panggilan...");
        await clearCall();
        S.busy = null;
        flushWaiters();
        return reply("📵 panggilan ditutup.");
    }

    if (!hasSession()) return reply("❌ session belum ada.\n" + (owner ? "Gunakan: .call login" : "Hubungi owner bot."));

    const tokens = sub === "music" ? parts.slice(1) : parts;
    const ex = extractPhone(tokens);
    const restText = (ex ? ex.rest : tokens).join(" ").trim();
    const fileCand = owner && restText ? path.resolve(restText) : null;
    const isFile = !!fileCand && fs.existsSync(fileCand) && fs.statSync(fileCand).isFile();
    const isMusic = sub === "music" || (!!restText && !isFile);
    const mentioned = getMentionedJids(msg);
    const canTargetOthers = owner || PUBLIC_CALL_OTHERS;

    if (!owner) {
        if (!restText) return reply("🎵 .call <judul lagu>\nContoh: .call shape of you");
        if (!canTargetOthers && (ex || mentioned.length)) {
            return reply("❌ Kamu hanya bisa menelepon nomormu sendiri.\nKetik: .call <judul lagu>");
        }
    }

    let mentionPhone = null;
    if (canTargetOthers && mentioned[0]) {
        mentionPhone = await mentionToPhone(sock, mentioned[0], jid);
        if (!mentionPhone) {
            return reply("❌ nomor dari @mention tidak bisa dipetakan (akun LID).\nSertakan nomornya: .call judul 628xxxxxxxxxx");
        }
    }
    const target = mentionPhone || (canTargetOthers ? ex?.phone : null) || (await senderPhone(sock, msg, jid, user));
    if (!target) {
        return reply(owner
            ? "❌ nomor target tidak terdeteksi, sertakan nomornya."
            : "❌ nomormu tidak terdeteksi. Coba chat pribadi ke bot dulu lalu ulangi.");
    }
    const mentionJid = mentionPhone ? mentioned[0] : `${target}@s.whatsapp.net`;
    const tag = jidNumber(mentionJid);

    const now = Date.now();
    if (!owner) {
        const left = (S.lastUse[user] || 0) + PUBLIC_COOLDOWN_MS - now;
        if (left > 0) return reply(`⏳ Tunggu ${Math.ceil(left / 60000)} menit lagi sebelum menelepon lagi.`);
        const day = new Date().toISOString().slice(0, 10);
        const d = S.daily[user] = S.daily[user]?.day === day ? S.daily[user] : { day, n: 0 };
        if (d.n >= PUBLIC_DAILY_LIMIT) return reply(`❌ Batas harian tercapai (${PUBLIC_DAILY_LIMIT}x/hari). Coba lagi besok.`);
    }

    if (S.busy && now - S.busy.since > MAX_CALL_MS + 5 * 60 * 1000) S.busy = null;
    if (S.busy && !owner) {
        if (S.busy.user === user) return reply("📞 Kamu masih punya panggilan berjalan. Ketik .call end untuk menutupnya.");
        const queued = addWaiter(user, () => sock.sendMessage(jid, {
            text: `🔔 @${jidNumber(user)} bot sudah bebas! Ketik .call <judul lagu> sekarang.\n(siapa cepat dia dapat)`,
            mentions: [user]
        }, { quoted: msg }));
        return reply(busyText(queued));
    }
    if (!owner && !useEnergy(user, PUBLIC_ENERGY_COST)) {
        return reply(`❌ Energi kamu kurang (butuh ${PUBLIC_ENERGY_COST}). Cek dengan .energi`);
    }
    const lock = { user, since: now };
    S.busy = lock;
    if (!owner) {
        S.lastUse[user] = now;
        S.daily[user].n++;
    }

    const refund = () => {
        if (owner) return;
        addEnergy(user, PUBLIC_ENERGY_COST);
        delete S.lastUse[user];
        if (S.daily[user]?.n > 0) S.daily[user].n--;
    };
    const fail = async text => { await reply(text); return false; };

    const run = async () => {
        const needFresh = Boolean(S.client?.used);
        const connectP = S.client?.alive && !needFresh ? Promise.resolve(true) : connectRTC({ force: needFresh });
        if (!isMusic && !(await connectP)) return fail("❌ voip client belum connect." + (owner ? "\nGunakan: .call login" : ""));

        if (isMusic) {
            const t0 = Date.now();
            const log = m => console.log(`[CALL] ${m} +${Date.now() - t0}ms`);
            const say = createStatus(sock, jid, msg);
            sock.sendMessage(jid, { react: { text: "🎵", key: msg.key } }).catch(() => {});
            say(`🎵 mendownload: ${restText}...`);

            let tmpFile = null, playMs = 0;
            try {
                const prep = downloadAudio(restText, log).then(async a => {
                    const file = await normalizeAudio(a.path);
                    log("normalize selesai");
                    return { ...a, file };
                });
                const [audio, ok] = await Promise.all([prep, connectP]);
                tmpFile = audio.file;
                log("siap menelepon");
                if (!ok) throw new Error("voip client belum connect." + (owner ? " Gunakan: .call login" : " Hubungi owner."));
                if (!fs.existsSync(tmpFile)) throw new Error("file audio tidak ditemukan");
                playMs = (await probeDurationMs(tmpFile)) || parseClockMs(audio.duration);
                log(`durasi lagu ${Math.round(playMs / 1000)}s`);
                if (!owner && playMs > PUBLIC_MAX_SONG_MS) {
                    throw new Error(`lagu terlalu panjang (maks ${Math.round(PUBLIC_MAX_SONG_MS / 60000)} menit)`);
                }
                say.setMentions([mentionJid]);
                say.setHeader(`🎵 ${audio.title}\n📞 @${tag}`);
                await say("📞 menghubungi...");
            } catch (err) {
                safeDelete(tmpFile);
                await say("❌ gagal menyiapkan audio:\n" + (err.message || err));
                return false;
            }
            return startCall({ target, audioSource: tmpFile, tmpFile, playMs, say, lock });
        }

        let audioSource = "silence", playMs = 0;
        const say = createStatus(sock, jid, msg);
        if (isFile) {
            audioSource = fileCand;
            playMs = await probeDurationMs(fileCand);
        }
        say.setMentions([mentionJid]);
        await say(`📞 menghubungi @${tag}...`);
        return startCall({ target, audioSource, tmpFile: null, playMs, say, lock });
    };

    let started = false;
    try {
        started = await run();
    } finally {
        if (!started) { releaseLock(lock); refund(); }
    }
}

async function handle(sock, msg, jid, user, text) {
    const m = String(text || "").match(/^\.(?:call|rtc)(?:\s+([\s\S]*))?$/i);
    if (!m) return false;

    const owner = isOwner(user);
    execute(sock, msg, jid, user, m[1] || "", owner).catch(e => {
        console.log("[CALL] ERROR:", e?.message || e);
        sock.sendMessage(jid, { text: "❌ error: " + (e?.message || e) }, { quoted: msg }).catch(() => {});
    });
    return true;
}

module.exports = {
    handle,
    menu: [
        { title: "📞 *CALL*", order: 60, items: [".call <judul lagu> (bot menelepon nomormu)", ".call end"] },
        {
            title: "👑 *OWNER*", order: 90,
            items: [".call <judul> [nomor|@user]", ".call login|logout|status|reconnect"]
        }
    ],
    _test: { extractPhone, normalizePhone, WorkerClient, normalizeAudio }
};
