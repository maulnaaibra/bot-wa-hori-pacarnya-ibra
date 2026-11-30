const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'broadcast_groups.json');

function loadGroups() {
    try {
        if (fs.existsSync(DATA_FILE)) return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch (e) {}
    return [];
}

function saveGroups(groups) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(groups, null, 2));
}

function getText(msg) {
    const m = msg && msg.message ? msg.message : {};
    return m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || '';
}

async function handle(sock, msg, prefix) {
    prefix = prefix || '.';
    const jid = msg && msg.key ? msg.key.remoteJid : null;
    if (!jid) return false;
    const raw = getText(msg).trim();
    if (!raw || raw[0] !== prefix) return false;

    const body = raw.slice(prefix.length).trim();
    const cmd = body.split(/\s+/)[0].toLowerCase();
    const isG = jid.endsWith('@g.us');

    if (cmd === 'addgroup') {
        if (!isG) { await sock.sendMessage(jid, { text: '❌ Command ini hanya untuk grup.' }, { quoted: msg }); return true; }
        const groups = loadGroups();
        if (!groups.includes(jid)) { groups.push(jid); saveGroups(groups); await sock.sendMessage(jid, { text: '✅ Grup ditambahkan ke broadcast.' }, { quoted: msg }); }
        else await sock.sendMessage(jid, { text: '⚠️ Grup sudah ada di daftar.' }, { quoted: msg });
        return true;
    }

    if (cmd === 'delgroup') {
        if (!isG) { await sock.sendMessage(jid, { text: '❌ Command ini hanya untuk grup.' }, { quoted: msg }); return true; }
        const groups = loadGroups().filter(g => g !== jid);
        saveGroups(groups);
        await sock.sendMessage(jid, { text: '✅ Grup dihapus dari daftar broadcast.' }, { quoted: msg });
        return true;
    }

    if (cmd === 'listgroup') {
        const groups = loadGroups();
        if (!groups.length) { await sock.sendMessage(jid, { text: '📋 Daftar grup broadcast:\nBelum ada grup.' }, { quoted: msg }); return true; }
        const lines = [];
        for (let i = 0; i < groups.length; i++) {
            let name = groups[i];
            try {
                const meta = await sock.groupMetadata(groups[i]);
                if (meta && meta.subject) name = meta.subject;
            } catch (e) {}
            lines.push((i + 1) + '. ' + name);
        }
        await sock.sendMessage(jid, { text: '📋 Daftar grup broadcast:\n' + lines.join('\n') }, { quoted: msg });
        return true;
    }

    if (cmd === 'broadcast') {
        const groups = loadGroups();
        if (groups.length === 0) { await sock.sendMessage(jid, { text: '❌ Belum ada grup target broadcast.' }, { quoted: msg }); return true; }
        const isi = body.slice(body.indexOf(' ') + 1).trim();
        if (!isi) { await sock.sendMessage(jid, { text: 'Contoh: .broadcast halo semuanya' }, { quoted: msg }); return true; }
        let sukses = 0, gagal = 0;
        for (const g of groups) {
            try { await sock.sendMessage(g, { text: isi }); sukses++; await new Promise(r => setTimeout(r, 2000)); }
            catch (e) { gagal++; }
        }
        await sock.sendMessage(jid, { text: '📢 Broadcast selesai.\n✅ Sukses: ' + sukses + '\n❌ Gagal: ' + gagal }, { quoted: msg });
        return true;
    }

    if (cmd === 'send') {
        const groups = loadGroups();
        if (!groups.length) { await sock.sendMessage(jid, { text: '❌ Belum ada grup target broadcast.' }, { quoted: msg }); return true; }
        const mt = body.match(/^send\s+(\d+)\s+([\s\S]+)$/i);
        if (!mt) { await sock.sendMessage(jid, { text: 'Format: .send <nomor> <pesan>\nContoh: .send 1 Halo semua' }, { quoted: msg }); return true; }
        const num = parseInt(mt[1]);
        if (!Number.isFinite(num) || num < 1 || num > groups.length) { await sock.sendMessage(jid, { text: '❌ Nomor grup tidak valid. Cek .listgroup dulu.' }, { quoted: msg }); return true; }
        const target = groups[num - 1];
        const isi = mt[2].trim();
        try {
            await sock.sendMessage(target, { text: isi });
            await sock.sendMessage(jid, { text: '✅ Pesan terkirim ke grup nomor ' + num + '.' }, { quoted: msg });
        } catch (e) {
            await sock.sendMessage(jid, { text: '❌ Gagal kirim ke grup nomor ' + num + ': ' + e.message }, { quoted: msg });
        }
        return true;
    }

    return false;
}

module.exports = { handle };
