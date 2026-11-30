const fs = require('fs');
const path = require('path');
const { delay } = require('@whiskeysockets/baileys');

const DATA_FILE = path.join(__dirname, 'broadcast_groups.json');

function loadGroups() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        }
    } catch (e) {}
    return [];
}

function saveGroups(groups) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(groups, null, 2));
}

function isGroup(jid) {
    return jid && jid.endsWith('@g.us');
}

module.exports = function (sock, prefix = '!') {
    return {
        async handle(msg) {
            const m = msg.messages[0];
            if (!m.message || m.key.fromMe) return;

            const teks = (m.message.conversation || m.message.extendedTextMessage?.text || '').trim();
            const pengirim = m.key.remoteJid;

            if (!teks.startsWith(prefix)) return;
            const args = teks.slice(prefix.length).trim().split(/\s+/);
            const cmd = args[0].toLowerCase();

            // !addgroup - tambah grup sekarang ke daftar broadcast
            if (cmd === 'addgroup' && isGroup(pengirim)) {
                const groups = loadGroups();
                if (!groups.includes(pengirim)) {
                    groups.push(pengirim);
                    saveGroups(groups);
                    await sock.sendMessage(pengirim, { text: 'Grup ditambahkan ke broadcast.' });
                } else {
                    await sock.sendMessage(pengirim, { text: 'Grup sudah ada di daftar.' });
                }
                return;
            }

            // !delgroup - hapus grup sekarang dari daftar broadcast
            if (cmd === 'delgroup' && isGroup(pengirim)) {
                const groups = loadGroups().filter(g => g !== pengirim);
                saveGroups(groups);
                await sock.sendMessage(pengirim, { text: 'Grup dihapus dari daftar broadcast.' });
                return;
            }

            // !listgroup - lihat daftar grup broadcast
            if (cmd === 'listgroup') {
                const groups = loadGroups();
                const teksBalas = groups.length ? groups.join('\n') : 'Belum ada grup.';
                await sock.sendMessage(pengirim, { text: 'Daftar grup broadcast:\n' + teksBalas });
                return;
            }

            // !bc <pesan> - broadcast ke semua grup yang tersimpan
            if (cmd === 'bc') {
                const groups = loadGroups();
                if (groups.length === 0) {
                    await sock.sendMessage(pengirim, { text: 'Belum ada grup target broadcast.' });
                    return;
                }
                const isi = teks.slice(teks.indexOf(' ') + 1).trim();
                if (!isi) {
                    await sock.sendMessage(pengirim, { text: 'Contoh: !bc halo semuanya' });
                    return;
                }
                let sukses = 0, gagal = 0;
                for (const jid of groups) {
                    try {
                        await sock.sendMessage(jid, { text: isi });
                        sukses++;
                        await delay(2000);
                    } catch (e) {
                        gagal++;
                    }
                }
                await sock.sendMessage(pengirim, { text: `Broadcast selesai.\nSukses: ${sukses}\nGagal: ${gagal}` });
                return;
            }
        }
    };
};
