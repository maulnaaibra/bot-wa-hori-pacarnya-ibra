const fs = require("fs");
const {
    downloadContentFromMessage,
    prepareWAMessageMedia,
    generateWAMessageFromContent
} = require("../lib/baileys");
const { getQuoted } = require("../lib/utils");
const { runFfmpeg, tmpFile } = require("../lib/sticker");

const canDownload = c => Boolean(c?.mediaKey?.length && (c.directPath || c.url));

async function fotolive(sock, jid, msg) {
    const own = msg.message || {};
    const quoted = getQuoted(msg) || {};
    const content = [own.videoMessage, quoted.videoMessage].find(canDownload);
    if (!content) {
        return sock.sendMessage(jid, { text: "❌ Kirim video dengan caption *.fotolive* atau reply video dengan *.fotolive*." }, { quoted: msg });
    }

    const vid = tmpFile("mp4"), thumb = tmpFile("jpg");
    try {
        const chunks = [];
        for await (const c of await downloadContentFromMessage(content, "video")) chunks.push(c);
        const videoBuffer = Buffer.concat(chunks);
        if (!videoBuffer.length) throw new Error("Video kosong");

        fs.writeFileSync(vid, videoBuffer);
        await runFfmpeg(["-y", "-loglevel", "error", "-i", vid, "-vframes", "1", "-q:v", "2", thumb]);

        const imageMedia = await prepareWAMessageMedia({ image: fs.readFileSync(thumb) }, { upload: sock.waUploadToServer });
        const videoMedia = await prepareWAMessageMedia({ video: videoBuffer }, { upload: sock.waUploadToServer });

        const photoMsg = generateWAMessageFromContent(jid, {
            imageMessage: {
                ...imageMedia.imageMessage,
                contextInfo: { pairedMediaType: 5, statusSourceType: 0 }
            }
        }, { quoted: msg, userJid: sock.user.id });

        await sock.relayMessage(jid, photoMsg.message, { messageId: photoMsg.key.id });

        await sock.relayMessage(jid, {
            videoMessage: {
                ...videoMedia.videoMessage,
                contextInfo: { pairedMediaType: 6, statusSourceType: 0 }
            },
            messageContextInfo: {
                messageAssociation: { associationType: 12, parentMessageKey: photoMsg.key }
            }
        }, {});

        await sock.sendMessage(jid, { react: { text: "✅", key: msg.key } });
    } catch (e) {
        console.log("FOTOLIVE ERROR:", e.message);
        await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } });
        await sock.sendMessage(jid, { text: "❌ Gagal membuat live photo, coba lagi nanti." }, { quoted: msg });
    } finally {
        for (const f of [vid, thumb]) { try { fs.unlinkSync(f); } catch {} }
    }
}

async function handle(sock, msg, jid, user, text) {
    if (/^\.(fotolive|livephoto|livepic)$/i.test(text.trim())) {
        await fotolive(sock, jid, msg);
        return true;
    }
    return false;
}

module.exports = {
    handle,
    menu: { title: "🎨 *MAKER (STIKER)*", order: 30, items: [".fotolive (video → live photo)"] }
};
