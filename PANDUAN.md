# HORI BOT — PANDUAN LENGKAP

Terakhir diperbarui: 27 November 2026

Dua lokasi bot:

- Panel cloud (anya.papaloid.com) — aktif sekarang, expired 18/12/2026
- Home server (100.76.132.75) — siap pakai, standby

---

## 1. Yang sudah jalan sekarang

Bot di panel cloud, dengan kemampuan:

- Ngobrol tanpa command (auto-reply di private & grup)
- Ingat 50 pasang percakapan terakhir
- Bisa baca foto dan stiker
- Batas token 20.000/hari per orang, owner bebas
- Panggil tool sendiri: bikin PDF, hitung, edit foto, cek jam

Contoh yang bisa langsung dicoba, tanpa command apa pun:

    hori bikinin catatan kanji buat pdf
    harga 250rb naik 20% terus diskon 15%, bayar berapa?
    sekarang tanggal berapa?
    (kirim foto) bikin hitam putih

---

## 2. Tool yang tersedia

buat_pdf — bikin PDF dari teks, dikirim sebagai dokumen
Dibuat pakai kode sendiri, tanpa library. Jadi tidak perlu npm install.

hitung — hitung matematika dengan tepat
AI tidak menghitung di kepala, jadi tidak salah lagi.

edit_foto — hitamputih, blur, tajam, putar, kecilkan, potong, poster
Butuh foto dikirim atau di-reply.

jam_sekarang — tanggal dan jam WIB

---

## 3. Model AI yang dipakai

Di panel cloud:
- Utama: ocg/qwen3.8-max (2-6 detik, paling patuh persona)
- Cadangan: bot-wa (deepseek-v4.1-flash, 2.7 detik)

Di home server:
- Utama: qwen3:4b-instruct-2507 (6-20 detik, jalan di CPU)
- Cadangan: cloud

Kenapa home server lambat: CPU i5-3570 dari 2012, tidak punya AVX2.
GPU GTX 750 tidak didukung CUDA 12+. Semua jalan di CPU.

Hasil ukur home server:

    qwen3:4b q4     6-20 detik    dipakai
    qwen3:4b q8     20-35 detik   tidak dipakai (lebih lambat)
    qwen2.5:7b      11-28 detik   matematika salah
    qwen2.5:3b      4-9 detik     sering salah fakta

---

## 4. Pindah ke home server (kalau panel habis)

Semua sudah disiapkan. Di home server, jalankan:

    bash ~/pindah-bot.sh

Skrip itu akan:
1. Minta konfirmasi bot panel sudah dimatikan
2. Cek sesi WhatsApp lama
3. Nyalakan bot
4. Tampilkan log dan QR kalau perlu scan

Kalau muncul QR, scan lewat WhatsApp:
Perangkat tertaut -> Tautkan perangkat -> Scan QR

Perintah lain di home server:

    sudo systemctl stop hori-bot       matikan
    sudo systemctl restart hori-bot    restart
    sudo systemctl status hori-bot     cek status
    tail -f ~/hori-bot/bot.log         lihat log langsung

Bot otomatis nyala sendiri kalau home server reboot.

---

## 5. Struktur di home server

    ~/hori-bot/               kode bot (52 file, 2.1 MB)
    ~/hori-bot/.env           konfigurasi
    ~/hori-bot/tmp/           hasil PDF sementara
    ~/hori-bot/bot.log        log
    ~/pindah-bot.sh           skrip pindah
    ~/hori-bot-lama-*/        backup versi Oktober

File baru yang belum ada di versi lama:

    lib/pdf.js       pembuat PDF tanpa library
    lib/tools.js     daftar tool
    lib/agent.js     otak tool calling
    lib/media.js     ambil buffer foto mentah
    lib/quota.js     batas token per orang

---

## 6. Ollama di home server

    OLLAMA_URL=http://127.0.0.1:11434     (lokal, cepat)
    OLLAMA_MODEL=qwen3:4b-instruct-2507-q4_K_M

Kalau bot jalan di home server, JANGAN pakai URL funnel.
Funnel itu untuk bot di cloud yang mengakses dari luar.

Perintah berguna:

    ollama list                 model terpasang
    ollama ps                   model yang sedang jalan
    systemctl status ollama     status service
    journalctl -u ollama -f     log realtime

Akses dari internet (untuk bot cloud):

    https://homeserver.tailabb513.ts.net
    Token: xin4t0pjz31g6mobywusrhfk8vqcl97d5ea2

Matikan akses internet sepenuhnya:

    sudo tailscale funnel --https=443 off

---

## 7. Catatan penting

Bot di panel dan home server TIDAK BOLEH jalan bersamaan.
Dua bot satu nomor WhatsApp akan saling tendang (error 440).
Matikan satu sebelum menyalakan yang lain.

Folder tmp harus milik user ibra. Kalau pernah error
"EACCES permission denied" saat bikin PDF:

    sudo chown -R ibra:ibra ~/hori-bot/tmp

Reboot home server belum dilakukan. Driver NVIDIA terpasang
tapi butuh reboot. Setelah reboot, GTX 750 mungkin bisa dipakai
untuk model kecil, tapi tetap tidak untuk model 4B ke atas.

---

## 8. Butuh bantuan

Kalau bot tidak membalas:

1. Cek log: tail -50 ~/hori-bot/bot.log
2. Cek Ollama: systemctl is-active ollama
3. Cek internet: curl -s -o /dev/null -w "%{http_code}" https://google.com
4. Kalau semua normal, restart: sudo systemctl restart hori-bot

Kalau muncul "semua provider AI gagal": home server mati DAN
kuota cloud habis. Cek keduanya.
