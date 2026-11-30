const fs   = require("fs");
const path = require("path");

const DIR     = path.join(__dirname, "..", "commands");
const LIB_DIR = __dirname;
const LIB_KEEP = new Set(["data.js", "energy.js", "utils.js", "baileys.js", "loader.js"]);

let plugins = [];
let currentSock = null;

const pluginFiles = () =>
    fs.readdirSync(DIR).filter(f => f.endsWith(".js") && !f.startsWith("_")).sort();

function toPlugin(name, mod) {
    if (!mod || !(typeof mod.handle === "function" || typeof mod.onMessage === "function" || mod.menu)) return null;
    return {
        name,
        handle: mod.handle,
        onMessage: mod.onMessage,
        onConnect: mod.onConnect,
        groupOnly: Boolean(mod.groupOnly),
        priority: Number.isFinite(mod.priority) ? mod.priority : 50,
        menu: mod.menu || null
    };
}

const sortPlugins = list =>
    list.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));

async function callConnect(p, sock) {
    if (typeof p.onConnect !== "function") return;
    try { await p.onConnect(sock); }
    catch (e) { console.log(`CONNECT ERROR [${p.name}]:`, e.message); }
}

async function runConnect(sock) {
    currentSock = sock;
    for (const p of plugins) await callConnect(p, sock);
}

function loadPlugins() {
    const list = [];
    for (const file of pluginFiles()) {
        const name = file.replace(/\.js$/, "");
        try {
            const p = toPlugin(name, require(path.join(DIR, file)));
            if (p) list.push(p);
        } catch (e) {
            console.log(`❌ PLUGIN GAGAL DIMUAT [${file}]:`, e.message);
        }
    }
    plugins = sortPlugins(list);
    console.log(`🔌 Plugin dimuat (${plugins.length}): ${plugins.map(p => p.name).join(", ")}`);
    startWatcher();
    return plugins;
}

function reloadPlugins() {
    const oldByName = new Map(plugins.map(p => [p.name, p]));
    const files = pluginFiles().map(f => path.join(DIR, f));

    const backup = new Map();
    const dropCache = file => { if (require.cache[file]) { backup.set(file, require.cache[file]); delete require.cache[file]; } };
    files.forEach(dropCache);
    for (const f of fs.readdirSync(LIB_DIR).filter(f => f.endsWith(".js") && !LIB_KEEP.has(f))) {
        dropCache(path.join(LIB_DIR, f));
    }

    const next = [], failed = [], added = [];
    for (const file of files) {
        const name = path.basename(file, ".js");
        try {
            const p = toPlugin(name, require(file));
            if (p) { next.push(p); if (!oldByName.has(name)) added.push(name); }
        } catch (e) {
            failed.push({ name, error: e.message.split("\n")[0] });
            if (backup.has(file)) require.cache[file] = backup.get(file);
            if (oldByName.has(name)) next.push(oldByName.get(name));
        }
    }

    const names = new Set(next.map(p => p.name));
    const removed = [...oldByName.keys()].filter(n => !names.has(n));
    plugins = sortPlugins(next);   
    if (currentSock) plugins.forEach(p => callConnect(p, currentSock)); 
    console.log(`🔄 Plugin dimuat ulang (${plugins.length}) | baru: ${added.join(", ") || "-"} | dihapus: ${removed.join(", ") || "-"} | gagal: ${failed.map(f => f.name).join(", ") || "-"}`);
    return { loaded: plugins.length, added, removed, failed };
}

let watcher = null;
function startWatcher() {
    if (watcher || !/^(1|true|yes|on)$/i.test(process.env.AUTO_RELOAD || "")) return;
    let timer = null;
    try {
        watcher = fs.watch(DIR, (event, file) => {
            if (!file || !file.endsWith(".js") || file.startsWith("_")) return;
            clearTimeout(timer);
            timer = setTimeout(() => { try { reloadPlugins(); } catch (e) { console.log("RELOAD ERROR:", e.message); } }, 600);
        });
        console.log("👀 AUTO_RELOAD aktif: perubahan di /commands dimuat otomatis.");
    } catch (e) {
        console.log("⚠️ AUTO_RELOAD gagal aktif:", e.message);
    }
}

async function runHandlers(sock, msg, jid, user, text, isGroup) {
    for (const p of plugins) {
        if (typeof p.handle !== "function") continue;
        if (p.groupOnly && !isGroup) continue;
        try {
            if (await p.handle(sock, msg, jid, user, text)) return true;
        } catch (e) {
            console.log(`PLUGIN ERROR [${p.name}]:`, e.stack || e.message);
            try {
                const { isOwner } = require("./utils");
                const detail = isOwner(user) ? `\n\n🔧 [${p.name}] ${String(e.message).slice(0, 200)}` : "";
                await sock.sendMessage(jid, { text: "❌ Fitur ini sedang error, coba lagi nanti." + detail }, { quoted: msg });
            } catch {}
            return true;
        }
    }
    return false;
}

async function runHooks(sock, msg, jid, user, text) {
    for (const p of plugins) {
        if (typeof p.onMessage !== "function") continue;
        try {
            if (await p.onMessage(sock, msg, jid, user, text)) return true;
        } catch (e) {
            console.log(`HOOK ERROR [${p.name}]:`, e.message);
        }
    }
    return false;
}

function getMenuSections() {
    const sections = new Map();
    const tags = require("./data").data.pluginTags || {};
    for (const p of plugins) {
        let list = p.menu;
        try { if (typeof list === "function") list = list(); } catch { list = null; }
        for (const m of [].concat(list || [])) {
            if (!m?.title) continue;
            const title = tags[p.name] || m.title;
            const s = sections.get(title) || { title, order: m.order ?? 100, items: [] };
            s.order = Math.min(s.order, m.order ?? 100);
            for (const it of m.items || []) {
                const cmd = String(it).trim().split(/\s+/)[0].toLowerCase();
                if (/^[.@]/.test(cmd) && s.items.some(x => String(x).trim().split(/\s+/)[0].toLowerCase() === cmd)) continue;
                s.items.push(it);
            }
            sections.set(title, s);
        }
    }
    return [...sections.values()].sort((a, b) => a.order - b.order);
}

function buildMenu(header = "") {
    const body = getMenuSections().map(s => `${s.title}\n${s.items.join("\n")}`).join("\n\n");
    return `\n${header}\n\n${body}\n`;
}

const listPlugins = () => plugins.map(p => p.name);

function commandsByPlugin() {
    const out = new Map();
    for (const p of plugins) {
        let list = p.menu;
        try { if (typeof list === "function") list = list(); } catch { list = null; }
        const cmds = [];
        for (const m of [].concat(list || [])) {
            for (const it of m?.items || []) {
                const c = String(it).trim().split(/\s+/)[0].toLowerCase();
                if (/^\.[a-z0-9_]+$/.test(c)) cmds.push(c.slice(1));
            }
        }
        out.set(p.name, cmds);
    }
    return out;
}

module.exports = { loadPlugins, reloadPlugins, listPlugins, commandsByPlugin, runConnect, runHandlers, runHooks, buildMenu, getMenuSections };
