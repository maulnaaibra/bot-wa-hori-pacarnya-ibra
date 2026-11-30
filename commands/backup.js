const fs   = require("fs");
const os   = require("os");
const path = require("path");
const zlib = require("zlib");
const { execFile } = require("child_process");
const { pipeline } = require("stream/promises");
const { OWNER_NUMBERS } = require("../config");
const { data, saveData } = require("../lib/data");
const { isOwner, isGroup } = require("../lib/utils");
const { sleep } = require("../lib/ytplay");

const AUTH_DIR   = "auth_info_baileys";
const BOT_NICK   = (process.env.BOT_NICKNAME || "bot").replace(/[^\w.-]+/g, "_");
const TIME       = (process.env.AUTO_BACKUP_TIME || "21:00").trim();  
const WINDOW_MIN = 10;             const EXCLUDES   = ["node_modules", ".git", ".npm", ".config", ".pm2", "tmp", "backup*.tar.gz"];
const S = (global.__backupState ||= { timer: null, sock: null, running: false });

const cfg = () => (data.autoBackup ||= { enabled: true, lastDay: null });

function wibNow(d = new Date()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(d).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute, stamp: `${p.year}-${p.month}-${p.day}_${p.hour}-${p.minute}` };
}

function scheduleMinutes() {
    const m = /^(\d{1,2}):(\d{2})$/.exec(TIME);
    return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : 21 * 60;
}

function isDue(now, conf, at = scheduleMinutes()) {
    return Boolean(conf.enabled) && conf.lastDay !== now.date && now.minutes >= at && now.minutes < at + WINDOW_MIN;
}

const sh = (cmd, args) => new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 1 << 24 }, (err, _o, stderr) => err ? reject(new Error((stderr || err.message).trim())) : resolve()));

async function createBackup(sourceDir, outputPath) {
    const src = path.resolve(sourceDir), parent = path.dirname(src), base = path.basename(src);
    const tarPath = outputPath.replace(/\.gz$/, "");
    const excludes = [...EXCLUDES, `${AUTH_DIR}/*`].map(e => `--exclude=${e}`);
    try {
        await sh("tar", [...excludes, "-cf", tarPath, "-C", parent, base]);
        if (fs.existsSync(path.join(src, AUTH_DIR, "creds.json"))) {
            await sh("tar", ["-rf", tarPath, "-C", parent, `${base}/${AUTH_DIR}/creds.json`]);
        }
        await pipeline(fs.createReadStream(tarPath), zlib.createGzip(), fs.createWriteStream(outputPath));
    } finally {
        try { fs.unlinkSync(tarPath); } catch {}
    }
    return fs.statSync(outputPath).size;
}

const prettySize = n => n >= 1048576 ? (n / 1048576).toFixed(2) + " MB" : (n / 1024).toFixed(1) + " KB";

async function makeBackupFile() {
    const out = path.join(os.tmpdir(), `backup_${Date.now()}.tar.gz`);
    const size = await createBackup("./", out);
    return { path: out, size, name: `${BOT_NICK}_backup_${wibNow().stamp}.tar.gz` };
}

const ownerJids = () => [...new Set(OWNER_NUMBERS)].map(n => `${n}@s.whatsapp.net`);

async function runAutoBackup(sock) {
    if (S.running) return;
    S.running = true;
    let file;
    try {
        file = await makeBackupFile();
        const caption = "乂  *A U T O  B A C K U P*\n\n" +
            `• *File name* : ${file.name}\n• *File size* : ${prettySize(file.size)}\n• *Status* : ✅ Sukses`;
        for (const jid of ownerJids()) {
            try {
                await sock.sendMessage(jid, { document: { url: file.path }, mimetype: "application/gzip", fileName: file.name, caption });
                await sleep(5000);
            } catch (e) { console.log(`[AUTO BACKUP] gagal kirim ke ${jid}:`, e.message); }
        }
        console.log(`[ AUTO BACKUP ] sukses mengirim backup (${file.name}, ${prettySize(file.size)})`);
    } catch (e) {
        console.error("[ AUTO BACKUP ] error:", e.message);
        for (const jid of ownerJids()) {
            await sock.sendMessage(jid, { text: `乂  *A U T O  B A C K U P*\n\n*Error*:\n- ${e.message}` }).catch(() => {});
        }
    } finally {
        if (file) try { fs.unlinkSync(file.path); } catch {}
        S.running = false;
    }
}

async function tick() {
    if (!S.sock) return;
    const conf = cfg(), now = wibNow();
    if (!isDue(now, conf)) return;
    conf.lastDay = now.date;  
    saveData();
    await runAutoBackup(S.sock);
}

function onConnect(sock) {
    S.sock = sock;
    if (S.timer) clearInterval(S.timer);
    S.timer = setInterval(() => tick().catch(e => console.log("[AUTO BACKUP] tick:", e.message)), 30000);
    S.timer.unref?.();
}

async function handle(sock, msg, jid, user, text) {
    const m = /^\.(backup|autobackup)(?:\s+(\S+))?\s*$/i.exec(text.trim());
    if (!m) return false;
    const cmd = m[1].toLowerCase(), arg = (m[2] || "").toLowerCase();
    const say = t => sock.sendMessage(jid, { text: t }, { quoted: msg });

    if (!isOwner(user)) { await say("❌ Khusus owner."); return true; }

    if (cmd === "autobackup") {
        const conf = cfg();
        if (arg === "on" || arg === "off") {
            conf.enabled = arg === "on";
            saveData();
            await say(`✅ Auto backup ${conf.enabled ? "diaktifkan" : "dimatikan"}.`);
        } else {
            await say(`📦 *Auto Backup*\n\n• Status : ${conf.enabled ? "🟢 Aktif" : "🔴 Mati"}\n• Jadwal : tiap hari ${TIME} WIB\n• Terakhir : ${conf.lastDay || "-"}\n\nUbah: *.autobackup on* / *.autobackup off*`);
        }
        return true;
    }

    if (S.running) { await say("⏳ Backup lain sedang berjalan, tunggu sebentar."); return true; }
    S.running = true;
    let file;
    try {
        await say("Proses backup dimulai...");
        file = await makeBackupFile();
        await say(`File backup (${prettySize(file.size)}) sedang dikirim${isGroup(jid) ? " melalui private chat..." : "..."}`);
        await sock.sendMessage(user, { document: { url: file.path }, mimetype: "application/gzip", fileName: file.name }, { quoted: msg });
        await say(`*Proses backup selesai✅️*${isGroup(jid) ? "\nFile telah dikirimkan melalui chat pribadi" : ""}`);
    } catch (e) {
        console.error("BACKUP ERROR:", e.message);
        await say(`❌ Backup gagal: ${e.message}`);
    } finally {
        if (file) try { fs.unlinkSync(file.path); } catch {}
        S.running = false;
    }
    return true;
}

module.exports = {
    handle,
    onConnect,
    menu: { title: "👑 *OWNER*", order: 90, items: [".backup (kirim arsip bot ke PM owner)", ".autobackup on/off"] },
    createBackup, isDue, wibNow, tick
};
