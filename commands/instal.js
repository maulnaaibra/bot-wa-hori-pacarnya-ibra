
const fs = require("fs");
const path = require("path");
const pino = require("pino");
const { downloadMediaMessage } = require("@whiskeysockets/baileys");
const { isOwner } = require("../lib/utils");

const COMMANDS_DIR = __dirname;
const MAX_SIZE = 256 * 1024;

async function handle(sock, msg, jid, user, text) {
    if (!/^\.install(?:\s|$)/i.test(text.trim())) {
        return false;
    }

    if (!isOwner(user)) {
        await sock.sendMessage(
            jid,
            { text: "❌ Perintah ini khusus owner." },
            { quoted: msg }
        );
        return true;
    }

    const context =
        msg.message?.extendedTextMessage?.contextInfo;

    const quotedMessage = context?.quotedMessage;

    if (!quotedMessage?.documentMessage) {
        await sock.sendMessage(jid, {
            text: "📦 Cara pakai:\n\nKirim file .js sebagai dokumen, lalu balas dokumen itu dengan .install"
        }, { quoted: msg });

        return true;
    }

    const doc = quotedMessage.documentMessage;
    const originalName = doc.fileName || "";

    if (!/^[a-zA-Z0-9_-]+\.js$/i.test(originalName)) {
        await sock.sendMessage(jid, {
            text: "❌ Nama file harus berupa nama sederhana dengan ekstensi .js."
        }, { quoted: msg });
        return true;
    }

    if (
        originalName.startsWith("_") ||
        originalName.toLowerCase() === "instal.js"
    ) {
        await sock.sendMessage(jid, {
            text: "❌ Nama file tersebut tidak diizinkan."
        }, { quoted: msg });
        return true;
    }

    if (doc.fileLength && Number(doc.fileLength) > MAX_SIZE) {
        await sock.sendMessage(jid, {
            text: "❌ Ukuran maksimal file adalah 256 KB."
        }, { quoted: msg });
        return true;
    }

    const destination = path.join(COMMANDS_DIR, originalName);

    if (fs.existsSync(destination)) {
        await sock.sendMessage(jid, {
            text: "❌ File dengan nama itu sudah ada. Tidak ada file yang ditimpa."
        }, { quoted: msg });
        return true;
    }

    try {
        const quoted = {
            key: {
                remoteJid: jid,
                id: context.stanzaId,
                participant: context.participant,
                fromMe: false
            },
            message: quotedMessage
        };

        const buffer = await downloadMediaMessage(
            quoted,
            "buffer",
            {},
            {
                logger: pino({ level: "silent" }),
                reuploadRequest: sock.updateMediaMessage
            }
        );

        if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
            throw new Error("File kosong atau gagal diunduh.");
        }

        if (buffer.length > MAX_SIZE) {
            throw new Error("Ukuran file melebihi 256 KB.");
        }

        const source = buffer.toString("utf8");

        if (source.includes("\u0000")) {
            throw new Error("Isi file bukan teks JavaScript yang valid.");
        }

        // Memeriksa sintaks tanpa menjalankan kode plugin.
        const vm = require("vm");

        new vm.Script(source, {
            filename: originalName
        });

        // wx mencegah penimpaan file yang sudah ada.
        fs.writeFileSync(destination, buffer, { flag: "wx" });

        await sock.sendMessage(jid, {
            text:
                `✅ File ${originalName} berhasil dipasang.\n\n` +
                "⚠️ AUTO_RELOAD dapat memuat dan menjalankan kode ini secara otomatis. " +
                "Pasang hanya file yang kamu percaya."
        }, { quoted: msg });

    } catch (error) {
        console.error("[INSTALL]", error);

        await sock.sendMessage(jid, {
            text: "❌ Instalasi gagal. Periksa log server untuk mengetahui penyebabnya."
        }, { quoted: msg });
    }

    return true;
}

module.exports = {
    handle,
    priority: 1,
    menu: {
        title: "👑 OWNER",
        order: 90,
        items: [".install (owner)"]
    }
};
