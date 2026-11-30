const { data, saveData } = require("../lib/data");

const WORD_LIST = [
    "kucing", "komputer", "sekolah", "whatsapp",
    "indonesia", "jepang", "internet", "javascript", "gunung"
];

function startNumberGame(jid) {
    data.games[jid] = {
        type: "number",
        answer: Math.floor(Math.random() * 100) + 1
    };
    saveData();
}

function startWordGame(jid) {
    const answer = WORD_LIST[Math.floor(Math.random() * WORD_LIST.length)];
    data.games[jid] = { type: "word", answer };
    saveData();
    return answer;
}

async function checkGameAnswer(sock, msg, jid, user, text) {
    const game = data.games[jid];
    if (!game || text.startsWith(".")) return false;

    if (game.type === "number") {
        const guess = parseInt(text);
        if (!isNaN(guess)) {
            if (guess === game.answer) {
                data.scores[user] = (data.scores[user] || 0) + 10;
                delete data.games[jid];
                saveData();
                await sock.sendMessage(jid, {
                    text: `🎉 BENAR!\nJawabannya ${guess}\n🏆 +10 score!`
                }, { quoted: msg });
            } else {
                await sock.sendMessage(jid, {
                    text: guess < game.answer ? "🔼 Terlalu kecil!" : "🔽 Terlalu besar!"
                }, { quoted: msg });
            }
            return true;
        }
    }

    if (game.type === "word" && text.toLowerCase() === game.answer) {
        data.scores[user] = (data.scores[user] || 0) + 10;
        delete data.games[jid];
        saveData();
        await sock.sendMessage(jid, { text: "🎉 BENAR!\n🏆 +10 score!" }, { quoted: msg });
        return true;
    }

    return false;
}

async function handle(sock, msg, jid, user, text) {
    const lower = text.toLowerCase();

    if (lower === ".coinflip") {
        await sock.sendMessage(jid, {
            text: Math.random() < 0.5 ? "🪙 HEAD" : "🪙 TAIL"
        }, { quoted: msg });
        return true;
    }

    if (lower === ".dadu") {
        const n = Math.floor(Math.random() * 6) + 1;
        await sock.sendMessage(jid, { text: `🎲 Kamu mendapatkan *${n}*` }, { quoted: msg });
        return true;
    }

    if (lower === ".tebakangka") {
        startNumberGame(jid);
        await sock.sendMessage(jid, {
            text: "🎯 Aku sudah memilih angka 1–100.\nTebak sekarang!"
        }, { quoted: msg });
        return true;
    }

    if (lower === ".tebakkata") {
        const answer = startWordGame(jid);
        await sock.sendMessage(jid, {
            text: `🔤 Tebak kata!\n💡 Huruf pertama: *${answer[0]}*`
        }, { quoted: msg });
        return true;
    }

    if (lower === ".hint") {
        const game = data.games[jid];
        if (!game) {
            await sock.sendMessage(jid, { text: "❌ Tidak ada game aktif." }, { quoted: msg });
            return true;
        }
        const hint = game.type === "number"
            ? (game.answer > 50 ? "🔼 Di atas 50" : "🔽 Di bawah 50")
            : `🔤 Huruf terakhir: ${game.answer.slice(-1)}`;
        await sock.sendMessage(jid, { text: hint }, { quoted: msg });
        return true;
    }

    if (lower === ".score") {
        await sock.sendMessage(jid, {
            text: `🏆 Score kamu: ${data.scores[user] || 0}`
        }, { quoted: msg });
        return true;
    }

    return false;
}

module.exports = {
    handle, checkGameAnswer,
    onMessage: checkGameAnswer,
    menu: { title: "🎮 *GAME*", order: 60, items: [".tebakangka", ".tebakkata", ".hint", ".coinflip", ".dadu", ".score"] }
};
