const nexaUrl = () => ((process.env.NEXA_URL || "").trim().replace(/^["']|["']$/g, "") || "https://api.nexadev.my.id").replace(/\/$/, "");

async function ytPlay(query) {
    const url = `${nexaUrl()}/api/ytplay?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
    const raw = await res.text();
    console.log("[PLAY] Response:", raw.slice(0, 400));
    let json;
    try { json = JSON.parse(raw); } catch { throw new Error(`Respon API tidak valid (HTTP ${res.status})`); }
    if (!json?.status || !json?.data?.url) {
        throw new Error(json?.message || json?.msg || json?.error || "Lagu tidak ditemukan");
    }
    return json;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getBuffer(url, tries = 3) {
    const headers = {
        "User-Agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36",
        "Accept": "*/*",
        "Referer": nexaUrl() + "/"
    };
    let last;
    for (let i = 1; i <= tries; i++) {
        try {
            const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(90000) });
            if (!res.ok) {
                const snippet = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 150);
                console.log(`[PLAY] HTTP ${res.status} (percobaan ${i}/${tries}) ${snippet}`);
                const err = new Error(`HTTP ${res.status}`);
                err.status = res.status;
                throw err;
            }
            return Buffer.from(await res.arrayBuffer());
        } catch (e) {
            last = e;
            if (e.status && e.status < 500) break;
            if (i < tries) await sleep(1000 * i);
        }
    }
    throw new Error(`Gagal download buffer: ${last.message}`);
}

module.exports = { nexaUrl, ytPlay, getBuffer, sleep };
