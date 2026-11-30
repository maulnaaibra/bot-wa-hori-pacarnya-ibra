const { areJidsSameUser } = require("./baileys");

const { OWNER_NUMBERS } = require("../config");

let SELF_IDS = [];
function setSelf(sock) {
    SELF_IDS = [sock?.user?.id, sock?.user?.lid].filter(Boolean);
}
function selfJid() {
    return SELF_IDS[0] || "";
}
function isSelf(jid) {
    const n = jidNumber(jid);
    return Boolean(n) && SELF_IDS.some(s => jidNumber(s) === n);
}

function getUserId(msg) {
    if (msg.key.fromMe) return selfJid() || msg.key.participant || msg.key.remoteJid || "";
    return msg.key.participant || msg.key.remoteJid || "";
}

function getUserName(msg) {
    return msg.pushName || "User";
}

function jidNumber(jid) {
    return String(jid || "").split("@")[0].split(":")[0];
}

const OWNER_IDS = new Set(
    [...OWNER_NUMBERS, ...(process.env.OWNER_LID || "").split(",")]
        .map(x => jidNumber(x.trim())).filter(Boolean)
);

function isOwner(id) {
    return OWNER_IDS.has(jidNumber(id)) || isSelf(id);
}

function learnOwner(msg) {
    const k = msg.key || {};
    const pn = [k.senderPn, k.participantPn, k.participantAlt, k.remoteJidAlt]
        .filter(Boolean).map(jidNumber);
    if (!pn.some(n => OWNER_NUMBERS.includes(n))) return;
    for (const j of [k.participant, k.remoteJid]) {
        if (j && j.endsWith("@lid") && !OWNER_IDS.has(jidNumber(j))) {
            OWNER_IDS.add(jidNumber(j));
            console.log("OWNER LID dipelajari:", j);
        }
    }
}

function isGroup(jid) {
    return typeof jid === "string" && jid.endsWith("@g.us");
}

function buttonReplyId(m) {
    const nf = m.interactiveResponseMessage?.nativeFlowResponseMessage;
    if (nf?.paramsJson) {
        try { const id = JSON.parse(nf.paramsJson)?.id; if (id) return String(id); } catch {}
    }
    return (
        m.buttonsResponseMessage?.selectedButtonId ||
        m.listResponseMessage?.singleSelectReply?.selectedRowId ||
        m.templateButtonReplyMessage?.selectedId ||
        ""
    );
}

function getText(msg) {
    const m = msg.message;
    if (!m) return "";
    return (
        m.conversation ||
        m.extendedTextMessage?.text ||
        m.imageMessage?.caption ||
        m.videoMessage?.caption ||
        buttonReplyId(m) ||
        ""
    );
}

function getContextInfo(msg) {
    const m = msg.message || {};
    return (
        m.extendedTextMessage?.contextInfo ||
        m.imageMessage?.contextInfo ||
        m.videoMessage?.contextInfo ||
        m.stickerMessage?.contextInfo ||
        null
    );
}

function getQuoted(msg) {
    return getContextInfo(msg)?.quotedMessage || null;
}

function getQuotedParticipant(msg) {
    return getContextInfo(msg)?.participant || null;
}

function getMentionedJids(msg) {
    return getContextInfo(msg)?.mentionedJid || [];
}

function hasVisualMedia(msg) {
    const m = msg.message || {};
    return Boolean(m.imageMessage || m.videoMessage || m.stickerMessage);
}

function botJids(sock) {
    return [sock?.user?.id, sock?.user?.lid].filter(Boolean);
}

function isBotJid(jid, sock) {
    if (!jid) return false;
    return botJids(sock).some(b => areJidsSameUser(jid, b));
}

async function isBotAdmin(sock, jid) {
    const metadata = await getGroupMetadata(sock, jid);
    if (!metadata) return false;
    const p = metadata.participants.find(p => isBotJid(p.id, sock) || isBotJid(p.lid, sock) || isBotJid(p.phoneNumber, sock));
    return p?.admin === "admin" || p?.admin === "superadmin";
}

function isBotMentioned(msg, sock) {
    return getMentionedJids(msg).some(x => isBotJid(x, sock));
}

function isReplyToBot(msg, sock) {
    return isBotJid(getQuotedParticipant(msg), sock);
}

async function getGroupMetadata(sock, jid) {
    if (!isGroup(jid)) return null;
    try {
        return await sock.groupMetadata(jid);
    } catch (e) {
        console.log("GROUP METADATA ERROR:", e.message);
        return null;
    }
}

async function isGroupAdmin(sock, jid, user) {
    if (!isGroup(jid)) return false;
    if (isOwner(user)) return true;
    const metadata = await getGroupMetadata(sock, jid);
    if (!metadata) return false;
    const p = metadata.participants.find(p => areJidsSameUser(p.id, user));
    return p?.admin === "admin" || p?.admin === "superadmin";
}

async function requireGroupAdmin(sock, jid, msg, user) {
    if (!isGroup(jid)) {
        await sock.sendMessage(jid, { text: "❌ Fitur ini hanya bisa digunakan di grup." }, { quoted: msg });
        return false;
    }
    const admin = await isGroupAdmin(sock, jid, user);
    if (!admin) {
        await sock.sendMessage(jid, { text: "❌ Fitur ini hanya bisa digunakan oleh admin grup." }, { quoted: msg });
        return false;
    }
    return true;
}

const BOT_NICK = (process.env.BOT_NICKNAME || "Hori").toLowerCase().trim();
const BOT_NAMES = [BOT_NICK, ...(process.env.BOT_ALIASES || "").toLowerCase().split(",")]
    .map(x => x.trim()).filter(Boolean);

const escapeRe = x => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NAME_CALL = new RegExp(
    `^(?:(?:hai|halo|hallo|hello|hi|hey|woy|woi|oi|oy|eh|yo|ayo|cuy|p)[\\s,]+)?(?:${BOT_NAMES.map(escapeRe).join("|")})(?![\\p{L}\\p{N}_])`,
    "iu"
);

function isNameCalled(text) {
    return NAME_CALL.test(String(text || "").trim());
}

function cleanBotMention(text, msg, sock) {
    if (!isBotMentioned(msg, sock)) return text;
    return text
        .replace(/@\u2068\u202e\d+~\u2069/g, BOT_NICK)
        .replace(/@\(\d+\)/g, BOT_NICK)
        .replace(/@<\d+>/g, BOT_NICK)
        .replace(/@\d+/g, BOT_NICK);
}

function shouldReplyGroup(text, msg, sock) {
    return isReplyToBot(msg, sock) || isBotMentioned(msg, sock) || isNameCalled(text);
}

function safeDelete(file) {
    const fs = require("fs");
    try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {}
}

module.exports = {
    getUserId, getUserName, jidNumber, isOwner, setSelf, isSelf, selfJid, learnOwner, isGroup,
    getText, getQuoted, getContextInfo, hasVisualMedia, getQuotedParticipant, getMentionedJids,
    isBotJid, isBotAdmin, isBotMentioned, isReplyToBot, isNameCalled,
    getGroupMetadata, isGroupAdmin, requireGroupAdmin,
    shouldReplyGroup, cleanBotMention, safeDelete
};
