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

const OWNER_NUMBERS = [
    "6285178955433",
    ...(process.env.OWNER_NUMBER || "").split(",")
]
    .map(n => n.replace(/\D/g, ""))
    .filter(Boolean);

module.exports = {
    GROQ_API_KEY,
    OWNER_NUMBERS
};