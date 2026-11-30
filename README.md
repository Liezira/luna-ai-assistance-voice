# Luna + Codi Solo Studio (Vercel-Ready)

Sistem siap deploy ke **Vercel + Neon PostgreSQL + GitHub Actions (Codi Cloud Runner)** untuk dijalankan langsung dari HP (PWA):
- **Owner Auth (`HttpOnly` cookie):** Melindungi dashboard Luna dan pengaturan API key.
- **Encrypted API Key Vault (`AES-256-GCM`):** Ganti API key Google AI Studio langsung dari Drawer HP tanpa redeploy Vercel; hanya 4 karakter terakhir yang tampil di UI.
- **Lazy Skill Loader (2 Lapis):** Memuat `CORE.md` (< 300 token) + `references/*.md` kondisional untuk `Ayling`, `Nia`, `Izumi`, `Akari`, dan `Anti-Slop` dengan batas keras 1.400 token.
- **Deterministic Cost Guard & Model-Tier Router:** Tugas ringan ke `gemini-3.5-flash-lite`, tugas berat ke `gemini-3.8-flash`, dengan hard budget cap harian/bulanan.
- **Codi Cloud Runner (GitHub Actions):** Dipicu dari API Vercel lewat `workflow_dispatch`, bekerja di branch `feat/*`, maksimal 2x retry test, membuka Draft PR, dan mengirim callback bertanda tangan HMAC kembali ke Vercel.

## Langkah Deploy Cepat (10 Menit)

1. **Siapkan Database Neon:**
   - Buat proyek gratis di Neon, lalu jalankan isi `db/schema.sql` di SQL Editor Neon.
   - Salin `DATABASE_URL`.
2. **Deploy ke Vercel:**
   - Push folder ini ke repositori GitHub milikmu, lalu Import ke Vercel.
   - Tambahkan Environment Variables dari `.env.example` di Vercel Project Settings:
     - `DATABASE_URL` (dari Neon)
     - `OWNER_PASSWORD` (password login kamu — atau simpan di tabel Neon DB `app_settings` dengan `key = 'owner_password'`)
     - `SESSION_SECRET` (string acak 32+ karakter)
     - `MASTER_ENCRYPTION_KEY` (hex 64 karakter = 32 byte untuk AES-256-GCM; generate via `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
     - `GOOGLE_DRIVE_FOLDER_ID` (`1dAUas3epBuDb1Je5R9ufRtCaj57QdfsO` atau ID folder memori Drive milikmu)
     - `GOOGLE_SERVICE_ACCOUNT_EMAIL` (email Service Account Google Cloud yang diberi akses Editor ke folder Drive)
     - `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` (private key PEM dari JSON Service Account)
     - `GITHUB_TOKEN` (PAT dengan izin `repo` + `workflow`)
     - `GITHUB_OWNER` dan `GITHUB_REPO` (repo target Codi)
     - `CODI_WEBHOOK_SECRET` (string acak 32+ karakter untuk verifikasi callback)
3. **Pasang Codi Runner di Repo Target:**
   - Salin `.github/workflows/codi-worker.yml` dan `scripts/codi-runner.mjs` ke repo software targetmu.
   - Di GitHub Repo Settings -> Secrets and variables -> Actions, tambahkan:
     - `GEMINI_API_KEY`
     - `LUNA_CALLBACK_URL` (`https://<domain-vercel-kamu>/api/v1/webhooks/codi`)
     - `CODI_WEBHOOK_SECRET` (harus sama dengan yang di Vercel)
4. **Buka dari HP:**
   - Akses URL Vercel dari browser HP, pilih **Add to Home Screen**, login dengan `OWNER_PASSWORD`, buka Pengaturan -> simpan API key Google AI Studio kamu -> langsung mulai ngobrol dengan Luna.

## Menjalankan Lokal
```bash
npm install
cp .env.example .env
npm run dev
```
