const { data, saveData } = require("./data");

const cfg = () => {
    const c = (data.autoAi ||= {});
    c.group    ??= true;
    c.private  ??= true;
    c.energy   ??= true;
    c.partResponse ??= null;
    c.chats    ??= {};
    return c;
};

const isGroupJid = jid => String(jid).endsWith("@g.us");

function aiEnabled(jid) {
    const c = cfg();
    if (c.chats[jid] !== undefined) return Boolean(c.chats[jid]);
    return isGroupJid(jid) ? c.group : c.private;
}

function setChat(jid, value) {
    cfg().chats[jid] = Boolean(value);
    saveData();
}

function setScope(scope, value) {
    const c = cfg();
    if (scope === "group" || scope === "all") c.group = Boolean(value);
    if (scope === "private" || scope === "all") c.private = Boolean(value);
    for (const jid of Object.keys(c.chats)) {
        const g = isGroupJid(jid);
        if (scope === "all" || (scope === "group" && g) || (scope === "private" && !g)) delete c.chats[jid];
    }
    saveData();
}

const energyEnabled = () => cfg().energy !== false;
function setEnergy(value) { cfg().energy = Boolean(value); saveData(); }

const envPartDefault = () => (process.env.AI_PART_RESPONSE || "true").trim().toLowerCase() !== "false";
const partResponse = () => (cfg().partResponse === null ? envPartDefault() : Boolean(cfg().partResponse));
function setPartResponse(value) { cfg().partResponse = Boolean(value); saveData(); }

function snapshot(jid) {
    const c = cfg();
    return {
        chat: aiEnabled(jid),
        group: c.group, private: c.private,
        energy: energyEnabled(), partResponse: partResponse(),
        overrides: Object.keys(c.chats).length
    };
}

module.exports = { aiEnabled, setChat, setScope, energyEnabled, setEnergy, partResponse, setPartResponse, snapshot };
