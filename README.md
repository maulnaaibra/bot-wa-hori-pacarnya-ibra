# BOT WA HORI PACARNYA IBRA

Bot WhatsApp pribadi bernama **Hori** — asisten AI yang jalan langsung di WhatsApp, bisa ngobrol, mengingat percakapan, dan mengerjakan hal nyata lewat tool (bikin PDF, stiker, voice note, cek grup, hitung, lihat gambar, dll).

## Fitur

- **AI dengan tool calling** — model bisa memanggil fungsi sendiri tanpa perintah.
- **Ingatan percakapan** per orang, tahan restart.
- **Kuota token** harian per user; owner bebas.
- **Batas kerja** (model berbayar) per orang per hari; chat biasa tetap gratis.
- **Mode cerdas pilih model** — chat pakai model gratis, kerja pakai model yang lebih kuat.

## Tool yang tersedia untuk AI

| Tool | Kegunaan |
|---|---|
| `buat_pdf` | Membuat dokumen PDF dan mengirimkannya |
| `hitung` | Menghitung ekspresi matematika dengan tepat |
| `edit_foto` | Edit foto: hitam putih, blur, tajam, putar, kecilkan, potong, poster |
| `jadikan_gambar` | Stiker → file gambar (PNG) |
| `bikin_stiker` | Foto/gambar → stiker WhatsApp (WebP) |
| `jadikan_vn` | Audio → voice note (OGG/Opus) |
| `info_grup` | Jumlah anggota, daftar nama, dan admin grup |
| `jam_sekarang` | Tanggal dan jam sekarang (WIB) |

## Plugin

29 plugin di folder `commands/`: `ai`, `menu`, `sticker`, `downloader`, `converter`, `maker`, `whatmusic`, `livephoto`, `game`, `welcome`, `grup`, dan lain-lain.

## Kebutuhan sistem

- Node.js 22+
- Docker (disarankan) dengan image `node:22-bookworm`
- Di dalam container: `ffmpeg`, `ffprobe`, `ImageMagick`, `yt-dlp`, `git`, `python3`, `make`, `g++`

## Cara pasang

1. Clone repo ini.
2. Salin `.env.example` menjadi `.env`, isi API key dan nomor.
3. Install dependency:
   ```bash
   npm install
   ```
4. Jalankan:
   ```bash
   npm start
   ```
5. Login WhatsApp lewat **pairing code** (isi `PAIRING_NUMBER` di `.env`), bukan QR.

## Struktur

```
index.js            entry point
config.js           owner & konfigurasi dasar
lib/
  agent.js          loop AI + tool calling
  tools.js          implementasi tool
  openai.js         client OpenAI-compatible (termasuk fallback model)
  gemini.js         pemilih provider
  memory.js         ingatan percakapan
  quota.js          kuota token harian
  tasks.js          batas kerja harian
  media.js          unduh media WhatsApp
  vision.js         olah gambar/stiker
commands/           plugin bot
```

## Catatan keamanan

- **Jangan commit `.env`** — isinya API key dan nomor.
- **Jangan commit `auth_info_baileys/`** — itu sesi WhatsApp; siapa pun yang memegangnya bisa membajak akun bot.
- File-file itu sudah masuk `.gitignore`.

---

Dibuat untuk Ibra. Hori, pacarnya Ibra.
