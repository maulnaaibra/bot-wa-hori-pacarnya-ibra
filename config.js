require("dotenv").config({
    override: true
});

const GROQ_API_KEY = (process.env.GROQ_API_KEY || "")
    .trim()
    .replace(/^["']|["']$/g, "");

console.log(
    "DEBUG GROQ_API_KEY:",
    GROQ_API_KEY
        ? `TERBACA (${GROQ_API_KEY.slice(0, 4)}...${GROQ_API_KEY.slice(-4)})`
        : "KOSONG"
);

// Nomor owner diambil dari .env (OWNER_NUMBER), dipisah koma kalau lebih dari satu.
const OWNER_NUMBERS = (process.env.OWNER_NUMBER || "")
    .split(",")
    .map(n => n.replace(/\D/g, ""))
    .filter(Boolean);

module.exports = {
    GROQ_API_KEY,
    OWNER_NUMBERS
};
