const { data, saveData } = require("./data");
const { jidNumber, isOwner, isBotJid, getGroupMetadata } = require("./utils");

const groupStore = () => (data.groupSettings ||= {});
const settingsOf = jid => (groupStore()[jid] ||= {});
const mutedOf = jid => (settingsOf(jid).bungkamUsers ||= []);

function migrateLegacy() {
    const legacy = data.bungkamUsers;
    if (!legacy || !Object.keys(legacy).length) return;
    for (const key of Object.keys(legacy)) {
        const i = key.lastIndexOf(":");
        if (i < 0 || !legacy[key]) continue;
        const list = mutedOf(key.slice(0, i));
        const num = key.slice(i + 1);
        if (!list.includes(num)) list.push(num);
    }
    data.bungkamUsers = {};
    saveData();
}
migrateLegacy();

async function aliasNumbers(sock, jid, target) {
    const nums = new Set([jidNumber(target)]);
    const meta = await getGroupMetadata(sock, jid);
    const p = meta?.participants?.find(p =>
        [p.id, p.lid, p.phoneNumber].filter(Boolean).some(x => jidNumber(x) === jidNumber(target)));
    if (p) [p.id, p.lid, p.phoneNumber].filter(Boolean).forEach(x => nums.add(jidNumber(x)));
    return [...nums];
}

function senderNumbers(msg) {
    const k = msg.key || {};
    return [k.participant, k.participantPn, k.participantAlt, k.senderPn]
        .filter(Boolean).map(jidNumber);
}

function isGroupMuted(jid) {
    return Boolean(groupStore()[jid]?.bungkamgc);
}

function isUserMuted(jid, msg) {
    const list = groupStore()[jid]?.bungkamUsers;
    return Boolean(list?.length) && senderNumbers(msg).some(n => list.includes(n));
}

function setGroupMute(jid, on) {
    settingsOf(jid).bungkamgc = Boolean(on);
    saveData();
}

async function ghostDelete(sock, jid, targetId) {
    const tempId = await sock.relayMessage(jid, {
        groupStatusMessageV2: {
            message: { extendedTextMessage: { text: "", contextInfo: { isGroupStatus: true } } }
        }
    }, {});
    const tempId2 = await sock.relayMessage(jid, {
        protocolMessage: {
            key: { jid, fromMe: true, id: tempId },
            type: 14,
            editedMessage: { extendedTextMessage: { text: "\0", contextInfo: { isGroupStatus: false } } }
        }
    }, { messageId: targetId });
    await new Promise(r => setTimeout(r, 100));
    await Promise.allSettled([
        sock.sendMessage(jid, { delete: { remoteJid: jid, id: tempId, fromMe: true } }),
        sock.sendMessage(jid, { delete: { remoteJid: jid, id: tempId2, fromMe: true } })
    ]);
}

async function removeMessage(sock, jid, msg) {
    try { await ghostDelete(sock, jid, msg.key.id); }
    catch (e) { console.log("BUNGKAM gagal menghapus pesan:", e.message); }
}

async function enforce(sock, msg, jid, user, { skipGroupMute = false } = {}) {
    if (!jid.endsWith("@g.us") || msg.key?.fromMe) return false;
    if (isOwner(user) || senderNumbers(msg).some(isOwner)) return false;
    const muted = isUserMuted(jid, msg) || (!skipGroupMute && isGroupMuted(jid));
    if (!muted) return false;
    await removeMessage(sock, jid, msg);
    return true;
}

async function muteUser(sock, jid, actor, target) {
    const nums = await aliasNumbers(sock, jid, target);
    if (nums.includes(jidNumber(actor)) || isBotJid(target, sock)) return { ok: false, reason: "self" };
    if (nums.some(n => isOwner(n))) return { ok: false, reason: "owner" };
    const list = mutedOf(jid);
    if (nums.some(n => list.includes(n))) return { ok: false, reason: "already" };
    nums.forEach(n => { if (!list.includes(n)) list.push(n); });
    saveData();
    return { ok: true };
}

async function unmuteUser(sock, jid, target) {
    const nums = await aliasNumbers(sock, jid, target);
    const list = mutedOf(jid);
    if (!nums.some(n => list.includes(n))) return { ok: false, reason: "not_muted" };
    settingsOf(jid).bungkamUsers = list.filter(n => !nums.includes(n));
    saveData();
    return { ok: true };
}

module.exports = {
    enforce, muteUser, unmuteUser, setGroupMute, isGroupMuted, isUserMuted
};
