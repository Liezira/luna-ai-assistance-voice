# LUNA SERVICE HEALTH REPORT

Tanggal: 2026-11-30 (fakta model dicek ulang 2026-12-01). Laporan ini memisahkan tiga hal yang sering tercampur: **apa yang ditampilkan indikator**, **apa yang benar-benar dicek kode**, dan **apa yang terbukti di lingkungan audit**.

## 1. Ringkasan status per layanan

| Layanan | Indikator di panel | Yang benar-benar dicek kode | Bukti di audit | Status |
|---|---|---|---|---|
| Neon PostgreSQL | READY | `SELECT 1` langsung (`app.ts` diagnostics) | Skema `db/schema.sql` terbukti valid dan 8 tabel terbentuk di Postgres (PGlite); query aplikasi diuji nyata terhadapnya. Neon live tidak dijangkau | PARTIALLY VERIFIED; Neon live BLOCKED |
| Gemini API key | READY | Baris `provider_keys` berstatus `healthy`, atau env `GEMINI_API_KEY` terisi. **Tidak ada panggilan live.** Validasi hanya terjadi saat key disimpan (GET model FAST) | Tidak ada key di lingkungan audit | UNVERIFIED; BLOCKED |
| Google Drive Memory | READY | Listing folder berhasil (hak baca) | Logika memori diuji dengan Drive tiruan; Drive nyata tidak dijangkau. Hak tulis tidak diprobe | PARTIALLY VERIFIED; BLOCKED |
| GitHub Codi Runner | READY | **Hanya** tiga env var terisi (`app.ts:238`). Token, repo, dan keberadaan workflow tidak dicek | Workflow dan runner dibaca, tidak dijalankan | UNVERIFIED; BLOCKED |
| "6 memory files" | 6 | Semua entri folder, termasuk subfolder `AGENTS` | Dari kode: tanpa filter `mimeType` | 5 file + 1 folder (VERIFIED dari kode) |

Setelah patch, `/api/v1/diagnostics` menyertakan field `verifiedBy` per layanan dan memisahkan `files` dari `folders`, sehingga panel tidak lagi menyiratkan lebih dari yang dicek. Field bersifat tambahan; UI yang ada tidak rusak (test UI lolos).

Probe live yang masih perlu ditambahkan saat akses tersedia (dibatasi baca saja): Gemini `GET /models/{id}` untuk FAST **dan** STRONG; GitHub `GET /repos/{o}/{r}/actions/workflows/{file}`; Drive coba baca satu file kecil.

## 2. Model Gemini (diverifikasi ke dokumentasi resmi, dicek 2026-12-01)

Sumber: `ai.google.dev/gemini-api/docs/models/<id>` dan `.../deprecations`.

| Konfigurasi | ID | Hasil cek | Status |
|---|---|---|---|
| FAST (default `router.ts`) | `gemini-3.5-flash-lite` | Ada. **Stable.** Search grounding didukung. Output maks 65.536, input 1.048.576. Tanpa tanggal shutdown | VERIFIED |
| STRONG (default) | `gemini-3.8-flash` | Ada. **Stable.** Search grounding didukung. Output maks 65.536. Tanpa tanggal shutdown | VERIFIED |
| TTS | `gemini-3.8-flash-tts` | Ada. Bahasa Indonesia didukung. Label stable/preview tidak disebut halaman; nama tanpa `-preview`. Tanpa tanggal shutdown | VERIFIED (ada); status rilis UNVERIFIED |

Catatan:
- Dukungan `systemInstruction` tidak disebut di halaman model; itu fitur standar API `generateContent` dan kode memakainya. Dicatat UNVERIFIED sampai ada panggilan nyata.
- Model Gemini 3.x lain punya shutdown dini (mis. `gemini-3.1-flash-tts-preview` 2026-11-17, `gemini-3.1-flash-lite` 2027-05-07). Tiga ID yang dipakai Luna tidak terdampak, tetapi nilai default disebar di `router.ts` dan `gemini-tts.ts`. Rekomendasi: pusatkan ke satu modul konfigurasi (Phase 2, `LUNA_MODEL_GATEWAY`).
- Custom voice: halaman TTS hanya mendokumentasikan `GET /v1beta/voices` dan merujuk "Voice design guide"; `POST /v1beta/voices` dengan payload `voiceDesign`/`voiceReplication` yang dipakai `gemini-tts.ts:204` **tidak terdokumentasi di halaman itu**. Fitur `/voice/custom` UNVERIFIED sampai diuji dengan key nyata atau dicocokkan dengan Voice design guide.
- Estimasi biaya memakai tarif datar 12 IDR per 1.000 token untuk semua model dan arah (`router.ts:131`); bukan hitungan dari tarif resmi. Anggaran Rp50.000/bulan hanya dipantau (F-25).

## 3. Insiden HTTP 503

Ringkasan (analisis lengkap di `LUNA_CURRENT_STATE_AUDIT.md` bagian 6):

| Pertanyaan | Jawaban | Kelas |
|---|---|---|
| Dari mana 503? | Dari respons Gemini yang diterima backend. Teks `Layanan AI sedang bermasalah (HTTP 503)` hanya dibuat di `router.ts:124` saat respons upstream tidak OK dan bukan 401/403/429 | VERIFIED (jalur kode) |
| Apakah kegagalan orkestrasi agent? | Tidak. Orkestrasi hanya meneruskan hasil panggilan model | VERIFIED |
| Mengapa Google mengembalikan 503? | Tidak diketahui. Log Vercel dan dashboard Google tidak bisa diakses | BLOCKED |
| Apakah model ID salah? | Tidak: kedua ID terverifikasi valid dan stable. ID salah lazimnya menghasilkan 404 | VERIFIED (ID); inferensi (404) |
| Apa yang memicunya? | Teks direktif yang ditempel masuk handler audit (frasa "Agent integration matrix" memenuhi `isReadOnlyAuditRequest`): satu panggilan STRONG dengan prompt 33.225 karakter dan `maxOutputTokens: 3500` | VERIFIED (kecocokan regex, repro `r3`); hubungan sebab-akibat ke 503 UNVERIFIED |
| Apakah bisa dilacak dari database? | Sebelum patch tidak: hanya panggilan sukses yang dicatat (`router.ts:139`). Sesudah patch: tiap kegagalan dicatat sebagai `error_<status>` di `llm_usage` | VERIFIED |

Kebijakan retry setelah patch (sesuai direktif 4.4, tidak mengulang tanpa batas): hanya 5xx (500/502/503/504), timeout, dan error jaringan; maksimal 2 retry dengan backoff eksponensial + jitter (400 ms dasar); anggaran total 55 detik; 400/401/403/404/429 tidak pernah diulang.

## 4. Hasil eksekusi di lingkungan audit

| Pemeriksaan | Perintah | Hasil |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | Lulus (baseline dan branch) |
| Test baseline | `npx tsx --test tests/vercel-invocation.test.ts` | 8/8 lulus |
| Test inti baseline | `npm run test:core` | Lulus (tapi menguji salinan logika, F-30) |
| Test branch | `npm test` | **23/23 lulus** (8 lama + 15 baru: 9 di `p0-hardening`, 6 di `db-logic`) |
| Dependensi | `npm audit --omit=dev` | 1 moderate: `@hono/node-server` GHSA-rmxm-3fg6-px4f (`serveStatic`); hanya dipakai `src/local-dev.ts` |
| Lockfile | `ls package-lock.json` pada arsip | Tidak ada di arsip. Lockfile yang muncul di folder kerja dibuat oleh `npm install` audit dan **tidak** disertakan |
| Probe XSS renderer markdown | `r3` | 4/4 payload dinetralkan |
| Duplikasi UI | `r3` | `frontend.ts` identik dengan `public/index.html` (131.355 karakter) |

Cakupan test: tidak diukur (tanpa alat coverage). Area tanpa test sama sekali: pemilih jalur `/chat`, TTS, skrip `codi-runner.mjs`, handler lampiran di level HTTP, login dengan password di database.

## 5. Batas pengujian

Semua panggilan Gemini, Drive, GitHub, dan Neon di lingkungan audit memakai tiruan atau Postgres in-process. Artinya: logika, urutan, dan penanganan gagal terbukti; **kompatibilitas dengan layanan produksi tidak terbukti**. Ini wajib diuji di staging sebelum branch dideploy.


## 6. Pembaruan Probe L0 Tahap B (2026-12-01)

| Item Tahap B | Status | Bukti Nyata |
|---|---|---|
| Log runtime Vercel (insiden HTTP 503 & `maxDuration`) | BLOCKED | CLI `vercel` tidak terpasang (`command -v vercel` = NOT FOUND); tidak ada akses proyek Vercel live. |
| Skema Neon live vs `db/schema.sql` | BLOCKED | CLI `psql` tidak terpasang dan `DATABASE_URL` live tidak tersedia. Kecocokan 8 tabel `db/schema.sql` terbukti pada Postgres in-process (PGlite, `npm test` 23/23 lulus). |
| Probe baca Google Drive (`Luna-Memory-MCP` + `AGENTS/`) | VERIFIED | Listing & baca langsung via Google Drive API: 5 file memori inti (`INDEX.md` 2.413 byte terbaca penuh, `ACTIVE_PROJECTS.md`, `DECISION_LOG.md`, `BRAND_VOICE.md`, `LEARNING_LOG.md`) + 8 dokumen di subfolder `AGENTS/` (`AGENT_AYLING.md`, `AGENT_NIA.md`, `AGENT_IZUMI.md`, `AGENT_AKARI.md`, `AGENT_KEI.md`, `AGENT_ARIA.md`, `AGENT_RAY.md`, `AGENT_ANTISLOP.md`, 1.791 sampai 1.968 byte). |
| Probe baca Gemini `GET /models/{id}` (FAST & STRONG) | BLOCKED | Tidak ada `GEMINI_API_KEY` lokal dan akses jaringan sandbox nonaktif. |
| Probe baca GitHub workflow `codi-worker.yml` | BLOCKED | CLI `gh` dan `GITHUB_TOKEN` tidak tersedia; file `.github/workflows/codi-worker.yml` ada di repo lokal. |
| Uji satu agent Kei (read-only tanpa `DATABASE_URL`) | BLOCKED | Membutuhkan `GEMINI_API_KEY` live. |
