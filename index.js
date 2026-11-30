const broadcast = require('./broadcast');
require("dotenv").config({ override: true });
{   
    const env = require("./lib/env").load();
    console.log(`📄 .env: ${env.path} (${env.exists ? "ada" : "TIDAK ADA"})`);
    if (env.filled.length) console.log(`   ↳ diisi oleh pembaca cadangan: ${env.filled.join(", ")}`);
    for (const [k, v] of Object.entries(env.status)) console.log(`   ${v.startsWith("terisi") ? "✔" : "✘"} ${k}: ${v}`);
    if (env.exists && !env.names.length) console.log("   ⚠️ File .env ada tapi tidak ada baris NAMA=nilai yang terbaca.");
}

const baileys = require("./lib/baileys");
const { makeWASocket, useMultiFileAuthState, Browsers } = baileys;
console.log(`📦 Baileys: ${baileys.__name}${baileys.makeVoipClient ? " (VoIP bawaan tersedia)" : ""}`);
const DR = {
    loggedOut: 401, connectionReplaced: 440, restartRequired: 515,
    badSession: 500, multideviceMismatch: 411, ...(baileys.DisconnectReason || {})
};

	 const fs      = require("fs");
    try { fs.chmodSync("./bin/yt-dlp", 0o755); } catch {}
    const tmpDir = __dirname + "/tmp";
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    process.env.TMPDIR = tmpDir;
    process.env.TEMP = tmpDir;
    process.env.TMP = tmpDir;

    const readline = require("readline");
    const P       = require("pino");
    const qrcode  = require("qrcode-terminal");

const { data, saveData }   = require("./lib/data");
const { ensureUser, useEnergy, addEnergy, energyText, ENERGY_COST_AI } = require("./lib/energy");
const {
    getUserId, getUserName, getText, learnOwner, isOwner,
    setSelf, isSelf, isGroup, jidNumber,
    shouldReplyGroup, cleanBotMention, hasVisualMedia
} = require("./lib/utils");

const { loadPlugins, runConnect, runHandlers, runHooks } = require("./lib/loader");

const BOT_NAME   = process.env.BOT_NAME   || "Hori Pacarnya Ibra";
const BOT_NICK   = process.env.BOT_NICKNAME || "Hori";
const AUTH_FOLDER = "./auth_info_baileys";

const sentByBot = new Set();
function rememberSent(res) {
    const id = res?.key?.id;
    if (!id) return;
    sentByBot.add(id);
    if (sentByBot.size > 2000) sentByBot.delete(sentByBot.values().next().value);
}
function trackSent(s) {
    const send = s.sendMessage.bind(s);
    s.sendMessage = async (...a) => { const r = await send(...a); rememberSent(r); return r; };
    const relay = s.relayMessage?.bind(s);
    if (relay) s.relayMessage = async (jid, content, opts = {}) => {
        if (opts.messageId) sentByBot.add(opts.messageId);
        const r = await relay(jid, content, opts);
        if (typeof r === "string") sentByBot.add(r); else rememberSent(r);
        return r;
    };
}

async function handleMessage(sock, msg) {
    if (!msg.message) return;
    const fromMe = Boolean(msg.key.fromMe);
    if (fromMe) {
        await new Promise(r => setTimeout(r, 400));
        if (sentByBot.has(msg.key.id)) return;
    }

    const jid      = msg.key.remoteJid;
    if (!jid) return;

    const user     = getUserId(msg);
    const username = getUserName(msg);
    const text     = getText(msg).trim();
    if (!text && !hasVisualMedia(msg)) return;

    try { if (await broadcast.handle(sock, msg, '.')) return; } catch (e) { console.log('BROADCAST ERROR:', e.message); }

    learnOwner(msg);
    ensureUser(user);

    data.chats[jid] = { lastSeen: Date.now() };
    saveData();

    if (await runHandlers(sock, msg, jid, user, text, isGroup(jid))) return;

    if (fromMe && !isSelf(jid)) return;

    if (await runHooks(sock, msg, jid, user, text)) return;

    if (isGroup(jid) && !shouldReplyGroup(text, msg, sock)) return;

    if (!require("./lib/aiSettings").aiEnabled(jid)) return;

    
const chargeAI =
    require("./lib/aiSettings").energyEnabled() && !isOwner(user);

if (chargeAI && !useEnergy(user, ENERGY_COST_AI)) {
    await sock.sendMessage(jid, {
        text: "❌ Energi kamu habis.\n\n" + energyText(user)
    }, { quoted: msg });
    return;
}


    try {
        const prompt = cleanBotMention(text, msg, sock);
        await require("./commands/ai").replyAI(sock, msg, jid, user, username, prompt);
    } catch (e) {
        console.log("AI ERROR:", e.message);
        if (chargeAI) addEnergy(user, ENERGY_COST_AI);
        const detail = isOwner(user) ? "\n\n🔧 " + String(e.message).slice(0, 300) : "";
        await sock.sendMessage(jid, {
            text: "❌ AI error. Energi kamu dikembalikan." + detail
        }, { quoted: msg });
    }
}

loadPlugins();

let sock = null;
let retry = 0;
let reconnectTimer = null;

const VERSION_URL = process.env.WA_VERSION_URL ||
    "https://raw.githubusercontent.com/Rifza123/Experimental-Bell/refs/heads/master/version";
let cachedVersion = null;

 async function waVersion() {
        return {};
    }

let loginMode = null;
let pairingNumber = "";
let pairingDone = false;

let rl = null;
const inputLines = [];
let inputWaiter = null;

function openInput() {
    if (rl) return;
    rl = readline.createInterface({ input: process.stdin });
    rl.on("line", line => {
        if (inputWaiter) { const w = inputWaiter; inputWaiter = null; w(line); }
        else inputLines.push(line);
    });
    rl.on("close", () => {
        rl = null;
        if (inputWaiter) { const w = inputWaiter; inputWaiter = null; w(null); }
    });
}

function closeInput() { try { rl?.close(); } catch {} rl = null; }

function ask(question, timeoutMs = 120000) {
    openInput();
    process.stdout.write(question);
    if (inputLines.length) return Promise.resolve(inputLines.shift());
    return new Promise(resolve => {
        const timer = setTimeout(() => { inputWaiter = null; resolve(null); }, timeoutMs);
        inputWaiter = line => { clearTimeout(timer); resolve(line); };
    });
}

 async function chooseLogin() {
        // pakai pairing code kalau nomor tersedia (lebih mudah daripada QR)
        const nomor = String(process.env.PAIRING_NUMBER || "").replace(/\\D/g, "");
        if (nomor.length >= 8) {
            pairingNumber = nomor;
            loginMode = "pairing";
            console.log("🔑 Mode pairing untuk nomor:", nomor);
        } else {
            loginMode = "qr";
        }
        return;
    }

async function promptLogin() {
    while (!loginMode) {
        const pick = await ask("Ketik 'qr' atau 'pairing': ");
        if (pick === null) {
            console.log("⏱️ Tidak ada jawaban, memakai QR.");
            loginMode = "qr";
            break;
        }
        const choice = pick.trim().toLowerCase();
        if (choice === "qr") {
            loginMode = "qr";
        } else if (choice === "pairing" || choice === "pairing code") {
            while (!pairingNumber) {
                const num = await ask("Nomor WhatsApp bot (contoh 628123456789): ");
                if (num === null) { console.log("⏱️ Tidak ada jawaban, memakai QR."); loginMode = "qr"; break; }
                const digits = num.replace(/\D/g, "");
                if (digits.length >= 8 && digits.length <= 15) pairingNumber = digits;
                else console.log("❌ Nomor tidak valid. Gunakan format internasional tanpa +, contoh: 628123456789");
            }
            if (!loginMode) loginMode = "pairing";
        } else {
            console.log("❌ Pilihan tidak tersedia.");
        }
    }
}

async function requestPairing(me) {
    for (let i = 1; i <= 4 && me === sock && !pairingDone; i++) {
        try {
            await new Promise(r => setTimeout(r, i === 1 ? 2000 : 4000));
            if (me !== sock || me.authState?.creds?.registered) return;
            const raw = await me.requestPairingCode(pairingNumber);
            const code = String(raw).match(/.{1,4}/g)?.join("-") || raw;
            pairingDone = true;
            console.log(
                "\n╭────────────────────────────────╮\n" +
                `│  🔑 PAIRING CODE:  ${code}  │\n` +
                "╰────────────────────────────────╯\n" +
                "WhatsApp → Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon\n"
            );
            return;
        } catch (e) {
            console.log(`⚠️ Pairing code gagal (percobaan ${i}/4): ${e?.message || e}`);
        }
    }
}

function cleanupSocket() {
    if (!sock) return;
    try { sock.ev.removeAllListeners(); } catch {}
    try { sock.end?.(undefined); } catch {}
    try { sock.ws?.close?.(); } catch {}
    sock = null;
}

function scheduleReconnect(delay) {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => startBot().catch(e => {
        console.log("START ERROR:", e?.message || e);
        scheduleReconnect(5000);
    }), delay);
}

async function startBot() {
    cleanupSocket();

    if (typeof makeWASocket !== "function") {
        console.log("❌ makeWASocket tidak ditemukan di package baileys. Cek export fork-nya.");
        return;
    }

    if (fs.existsSync(AUTH_FOLDER) && !fs.existsSync(`${AUTH_FOLDER}/creds.json`)) {
        fs.rmSync(AUTH_FOLDER, { recursive: true, force: true });
        console.log("🧹 Sesi tidak lengkap dihapus.");
    }

    const hasCreds = fs.existsSync(`${AUTH_FOLDER}/creds.json`);
    if (!hasCreds && !loginMode) await chooseLogin();
    if (hasCreds) pairingDone = false;

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);

    sock = makeWASocket({
        auth: state,
        logger: P({ level: "silent" }),
        browser: Browsers.ubuntu("Chrome"),
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        retryRequestDelayMs: 5000,
        maxMsgRetryCount: 2,
        getMessage: async () => undefined,
        ...(await waVersion())
    });
    const me = sock;
    trackSent(me);
    setSelf(me);

    me.ev.on("creds.update", saveCreds);

    if (!hasCreds && loginMode === "pairing" && !me.authState?.creds?.registered) {
        requestPairing(me);
    }

    me.ev.on("connection.update", async update => {
        if (me !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr && loginMode !== "pairing") {
            console.log("\n📱 SCAN QR WHATSAPP:\n");
            qrcode.generate(qr, { small: true });
        }

        if (connection === "open") {
            retry = 0;
            setSelf(me);
            runConnect(me).catch(e => console.log("RUN CONNECT ERROR:", e.message));
            console.log(`\n================================`);
            console.log(`🤖 ${BOT_NAME}`);
            console.log(`✅ BOT ONLINE`);
            console.log(`================================\n`);
        }

        if (connection === "close") {
            const err  = lastDisconnect?.error;
            const code = err?.output?.statusCode;
            console.log(`🔌 Koneksi terputus | kode: ${code ?? "-"} | ${err?.message || "tanpa pesan"}`);

            if (code === DR.loggedOut) {
                console.log("❌ Logout / sesi tidak valid. Hapus folder auth_info_baileys lalu scan ulang.");
                return cleanupSocket();
            }
            if (code === DR.connectionReplaced) {
                console.log("❌ Sesi dipakai di tempat lain (kode 440). Pastikan hanya ADA SATU proses bot yang jalan, lalu restart.");
                return cleanupSocket();
            }
            if (code === DR.restartRequired) {   
                console.log("🔄 Restart diminta WhatsApp, menyambung ulang...");
                return scheduleReconnect(500);
            }

            retry++;
            const delay = Math.min(30000, 2000 * 2 ** Math.min(retry - 1, 4));
            console.log(`🔄 Reconnect #${retry} dalam ${Math.round(delay / 1000)} detik...`);
            if (retry === 5) {
                console.log("⚠️ Gagal terus sebelum sempat online. Kemungkinan: fork baileys tidak cocok dengan versi WA " +
                            "(isi WA_VERSION=2,3000,<angka> di .env atau cek WA_VERSION_URL), koneksi/IP diblokir, atau ada proses bot lain. Kirim log kode di atas untuk dicek.");
            }
            scheduleReconnect(delay);
        }
    });

    me.ev.on("messages.upsert", async ({ type, messages }) => {
        if (type !== "notify") return;   
        for (const msg of messages) {
            const ts = msg.messageTimestamp;
            if (ts && typeof ts === "object" && ts.unsigned) continue; 
            try {
                await handleMessage(me, msg);
            } catch (e) {
                console.log("MESSAGE ERROR:", e.message);
            }
        }
    });
}

process.on("unhandledRejection", e => console.log("UNHANDLED REJECTION:", e?.message || e));
process.on("uncaughtException",  e => console.log("UNCAUGHT EXCEPTION:", e?.message || e));

startBot().catch(e => {
    console.log("START ERROR:", e?.message || e);
    scheduleReconnect(5000);
});
