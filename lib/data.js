const fs = require("fs");

const DATA_FILE = "./bot_data.json";

let data = {
    chats: {},
    users: {},
    afk: {},
    bungkamUsers: {},
    scores: {},
    games: {}
};

function loadData() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            data = { ...data, ...JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) };
        }
    } catch (e) {
        console.log("DATA ERROR:", e.message);
    }
}

function saveData() {
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
    } catch (e) {
        console.log("SAVE ERROR:", e.message);
    }
}

loadData();

module.exports = { data, saveData, loadData };
