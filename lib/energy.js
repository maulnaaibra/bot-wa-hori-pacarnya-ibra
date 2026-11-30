const { data, saveData } = require("./data");

const MAX_ENERGY     = 100;
const ENERGY_COST_AI = 5;
const ENERGY_REGEN_MS = 60 * 1000; 

function ensureUser(id) {
    if (!id) return null;
    if (!data.users[id]) {
        data.users[id] = {
            energy: MAX_ENERGY,
            lastEnergyUpdate: Date.now(),
            totalUsed: 0
        };
        saveData();
    }
    regenerateEnergy(id);
    return data.users[id];
}

function regenerateEnergy(id) {
    const user = data.users[id];
    if (!user) return;
    const now = Date.now();
    const last = user.lastEnergyUpdate || now;
    const amount = Math.floor((now - last) / ENERGY_REGEN_MS);
    if (amount > 0) {
        user.energy = Math.min(MAX_ENERGY, (user.energy || 0) + amount);
        user.lastEnergyUpdate = last + amount * ENERGY_REGEN_MS;
        saveData();
    }
}

function useEnergy(id, amount = ENERGY_COST_AI) {
    const user = ensureUser(id);
    if (!user) return false;
    if (user.energy < amount) return false;
    user.energy -= amount;
    user.totalUsed = (user.totalUsed || 0) + amount;
    saveData();
    return true;
}

function addEnergy(id, amount) {
    const user = ensureUser(id);
    if (!user) return 0;
    user.energy = Math.min(MAX_ENERGY, user.energy + amount);
    saveData();
    return user.energy;
}

function energyText(id) {
    const energy = ensureUser(id)?.energy || 0;
    const full = Math.round(energy / 10);
    return (
        `⚡ *ENERGI KAMU*\n\n` +
        `⚡`.repeat(full) +
        `▫️`.repeat(10 - full) +
        `\n\n🔋 ${energy}/${MAX_ENERGY}\n` +
        `♻️ +1 energi setiap 1 menit\n` +
        `🤖 AI memakai ${ENERGY_COST_AI} energi`
    );
}

module.exports = {
    MAX_ENERGY, ENERGY_COST_AI,
    ensureUser, regenerateEnergy, useEnergy, addEnergy, energyText
};
