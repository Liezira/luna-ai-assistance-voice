# Luna + Codi Solo Studio (Vercel-Ready)

Sistem siap deploy ke **Vercel + Neon PostgreSQL + GitHub Actions (Codi Cloud Runner)** untuk dijalankan langsung dari HP (PWA):

- **Owner Auth (`HttpOnly` cookie, `IMPLEMENTED`):** Melindungi seluruh endpoint owner dengan allowlist publik eksak, proteksi `Origin`, dan rate limit login per instance.
- **Encrypted API Key Vault (`AES-256-GCM`, `IMPLEMENTED`):** Ganti API key Google AI Studio langsung dari Drawer HP tanpa redeploy Vercel; hanya 4 karakter terakhir yang tampil di UI.
- **Lazy Skill Loader 2 Lapis (`IMPLEMENTED`):** Memuat `CORE.md` (< 300 token) + `references/*.md` kondisional untuk `Ayling`, `Nia`, `Izumi`, `Akari`, dan `Anti-Slop` dengan batas 1.400 token.
- **Model-Tier Router & Cost Tracker (`IMPLEMENTED` / Hard Budget Cap `NOT IMPLEMENTED`):** Tugas ringan ke `GEMINI_MODEL_FAST` (`gemini-3.5-flash-lite`), tugas berat ke `GEMINI_MODEL_STRONG` (`gemini-3.8-flash`), dan TTS ke `GEMINI_TTS_MODEL` (`gemini-3.8-flash-tts`) lewat modul terpusat `src/llm/model-config.ts`. Pemakaian token dan estimasi biaya (termasuk TTS dan kegagalan) dicatat di `llm_usage` sebagai pemantau saja; pemblokiran otomatis keras (*hard budget cap*) **NOT IMPLEMENTED**.
- **Codi Cloud Runner (`PARTIALLY IMPLEMENTED`):** Dipicu dari API Vercel lewat `workflow_dispatch`, bekerja di branch `feat/*` dengan branch guard dua sisi, menulis dokumen rencana `.codi/<taskId>.md`, membuka Draft PR, dan mengirim callback bertanda tangan HMAC kembali ke Vercel. Pengubahan kode sumber otomatis, eksekusi test otomatis, dan *retry test* maksimal 2x **NOT IMPLEMENTED**.
- **Human Approval (`PARTIALLY IMPLEMENTED`):** Tombol Approve/Reject bersifat atomik dengan pengecekan `payload_digest`. Merge PR otomatis via GitHub API **NOT IMPLEMENTED** (merge dilakukan manual oleh owner setelah meninjau PR).

## Langkah Deploy Cepat (10 Menit)

1. **Siapkan Database Neon:**
   - Buat proyek gratis di Neon, lalu jalankan isi `db/schema.sql` (8 tabel inti) di SQL Editor Neon.
   - Salin `DATABASE_URL`.
2. **Deploy ke Vercel:**
   - Push folder ini ke repositori GitHub milikmu, lalu Import ke Vercel.
   - Tambahkan Environment Variables dari `.env.example` di Vercel Project Settings:
     - `DATABASE_URL` (dari Neon)
     - `OWNER_PASSWORD` (password login kamu, atau simpan di tabel Neon DB `app_settings` dengan `key = 'owner_password'`)
     - `SESSION_SECRET` (string acak 32+ karakter)
     - `MASTER_ENCRYPTION_KEY` (hex 64 karakter = 32 byte untuk AES-256-GCM; generate via `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
     - `GOOGLE_DRIVE_FOLDER_ID` (ID folder memori Drive milikmu)
     - `GOOGLE_SERVICE_ACCOUNT_EMAIL` (email Service Account Google Cloud)
     - `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` (private key PEM dari JSON Service Account)
     - `GITHUB_TOKEN` (disarankan fine-grained PAT satu repo dengan izin minimum: Actions Read & Write, Contents Read)
     - `GITHUB_OWNER` dan `GITHUB_REPO` (repo target Codi)
     - `CODI_WEBHOOK_SECRET` (string acak 32+ karakter untuk verifikasi callback)
3. **Pasang Codi Runner di Repo Target:**
   - Salin `.github/workflows/codi-worker.yml` dan `scripts/codi-runner.mjs` ke repo software targetmu.
   - Di GitHub Repo Settings -> Secrets and variables -> Actions, tambahkan:
     - `GEMINI_API_KEY`
     - `LUNA_CALLBACK_URL` (`https://<domain-vercel-kamu>/api/v1/webhooks/codi`)
     - `CODI_WEBHOOK_SECRET` (harus sama dengan yang di Vercel)
4. **Buka dari HP:**
   - Akses URL Vercel dari browser HP, pilih **Add to Home Screen**, login dengan `OWNER_PASSWORD`, buka Pengaturan lalu simpan API key Google AI Studio kamu.

## Menjalankan Lokal & Pengujian
```bash
npm install
cp .env.example .env
npx tsc --noEmit
npm test
npm run test:core
npm run dev
```
