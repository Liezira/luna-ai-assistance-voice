# LUNA ENGINEERING PROGRESS

Terakhir diperbarui: 2026-12-01. Dokumen ini adalah titik lanjut: baca ini dulu, tidak perlu mengulang audit.

## 1. Posisi saat ini

**Fase aktif:** Phase 0 selesai, Phase 1 selesai (audit dan desain kontrak), Phase 6 sebagian (temuan P0/P1 keamanan diperbaiki), Phase 10 sebagian (hanya perbaikan P0 yang disepakati urutan prioritasnya di direktif bagian 15).
**Lingkungan:** salinan kerja dari zip; baseline git lokal `d39541c`; branch `audit/p0-hardening` (commit `47dcb77`). Tidak ada deploy, migrasi database, atau perubahan di Vercel/Neon/Drive/GitHub.
**Catatan:** arsip tidak berisi `.git`, jadi riwayat commit dan working tree asli owner tidak bisa diperiksa (BLOCKED). Perubahan diserahkan sebagai file yang berubah plus patch, agar bisa diterapkan ke repo asli.

## 2. Status per fase direktif

| Fase | Status | Output |
|---|---|---|
| 0 Discovery dan health | **Selesai** | `docs/audit/LUNA_CURRENT_STATE_AUDIT.md`, `LUNA_SYSTEM_DEPENDENCY_MAP.md`, `LUNA_SERVICE_HEALTH_REPORT.md` |
| 1 Audit arsitektur multi-agent | **Selesai** (uji agent nyata BLOCKED) | `docs/audit/AGENT_INTEGRATION_MATRIX.md`, `docs/architecture/AGENT_ARCHITECTURE.md`, `AGENT_CONTRACT_STANDARD.md` |
| 2 Luna Core reengineering | **Sebagian**: gateway dan orchestrator diperkuat. Belum: conversation manager, intent recognition, result validator, konfigurasi model terpusat | Dokumen `LUNA_CORE_ARCHITECTURE`, `LUNA_MODEL_GATEWAY`, `LUNA_ORCHESTRATION_DESIGN` **belum ditulis** |
| 3 Memori dan pengetahuan | **Sebagian**: perbaikan pemotongan log. Belum ada metadata, dedupe, koreksi, hapus | Dokumen memori **belum ditulis** |
| 4 Workflow dan otomasi | **Belum dimulai** (F-24, F-26) | Dokumen **belum ditulis** |
| 5 Produktivitas pribadi | **Belum dimulai** | **Belum ditulis** |
| 6 Keamanan dan privasi | **Sebagian**: audit selesai; F-01, F-02, F-03, F-11, F-16, F-17 diperbaiki, F-10 sebagian | `docs/security/LUNA_SECURITY_AUDIT.md`, `LUNA_PERMISSION_MATRIX.md`. `LUNA_THREAT_MODEL.md` **belum ditulis** |
| 7 Observabilitas | **Sebagian kecil**: kegagalan model kini tercatat. Belum ada trace id lintas permintaan | **Belum ditulis** |
| 8 Frontend dan UX | **Belum dimulai** (Nia belum dilibatkan) | **Belum ditulis** |
| 9 Testing | **Sebagian**: 15 test baru, `npm test` ada. Belum ada CI, coverage, E2E | Strategi dan laporan test **belum ditulis** |
| 10 Implementasi | **Sebagian**: lihat bagian 4 | - |
| 11 Dokumentasi | **Sebagian**: 9 dokumen di atas | 17 dokumen yang diminta, sisanya **belum ada** |

## 3. Keputusan

| ID | Keputusan | Alasan | Alternatif yang ditolak |
|---|---|---|---|
| D-01 | Kerjakan hanya perbaikan P0/P1 yang kecil, dapat diuji, dan tidak butuh keputusan produk | Direktif 19: jangan membangun semuanya sekaligus | Refactor besar `app.ts` |
| D-02 | Auth dengan allowlist path eksak, middleware didaftarkan pertama | Akar F-01 dan F-02 sama: urutan dan pencocokan substring | Menambah pengecualian per route |
| D-03 | Rate limit login di memori, bukan tabel Neon | Tanpa migrasi, tanpa infrastruktur; keterbatasan dicatat | Tabel `login_attempts` (disiapkan sebagai langkah berikut bila ada serangan nyata) |
| D-04 | Retry model terbatas ke **model yang sama**, tanpa fallback model otomatis | Keputusan baseline owner: fallback gratis saja, tanpa paid fallback otomatis | Fallback ke model lain |
| D-05 | Semantik tombol Approve **tidak diubah** | Menentukan arti Approve (merge otomatis vs peninjauan manual) adalah keputusan owner dan menyentuh L3 | Mengimplementasi merge |
| D-06 | PGlite sebagai devDependency untuk menguji SQL asli | Tanpa ini logika SQL (atomik, idempoten) tidak bisa diuji; gratis, in-process, tidak masuk runtime | Tiruan SQL manual (tidak membuktikan perilaku Postgres) |
| D-07 | Self-report kapabilitas dikoreksi dan dilabeli UNVERIFIED, bukan dihapus | Audit internal Luna tetap berguna, tetapi tidak boleh mengklaim bukti | Menghapus snapshot |
| D-08 | Tidak memanggil agent Luna untuk "peninjauan"; tidak berpura-pura memanggil | Direktif 17: jangan berpura-pura agent dipanggil. Peninjauan kompleksitas di `AGENT_ARCHITECTURE.md` bagian 3 ditandai sebagai tulisan penulis dokumen | - |

## 4. File yang berubah (branch `audit/p0-hardening` vs baseline)

| File | Perubahan |
|---|---|
| `src/app.ts` | Gerbang auth dipindah ke awal + allowlist eksak; rate limit login; webhook idempoten; approval atomik; riwayat chat per percakapan; label snapshot audit; error produksi generik; `verifiedBy` di diagnostics; folder tidak dihitung sebagai file memori |
| `src/llm/router.ts` | Tidak pernah melempar; retry terbatas + backoff + anggaran waktu; key lewat header; respons kosong = gagal; kegagalan dicatat di `llm_usage` |
| `src/agents/orchestrator.ts` | Isolasi kegagalan per agent; pipeline berhenti bila tahap 1 semua gagal atau Ayling gagal; hasil membawa `ok`/`degraded`/`skipped`; `declaredCapabilities` dikoreksi |
| `src/db/client.ts` | `getRecentMessages` per percakapan; 120 pesan terbaru; `decideApproval`, `applyCodiCallback`; budget menghitung respons `empty`; seam `__setSqlForTests` |
| `src/memory/drive-memory.ts` | `takeTail`; `LEARNING_LOG` mempertahankan entri terbaru saat melebihi budget |
| `src/voice/gemini-tts.ts` | Key lewat header |
| `src/security/rate-limit.ts` | **Baru** |
| `tests/p0-hardening.test.ts`, `tests/db-logic.test.ts` | **Baru** (15 test) |
| `package.json` | Skrip `test`; devDependency `@electric-sql/pglite` |
| `docs/**` | **Baru** |

Perilaku baru yang terlihat user: percobaan login berlebih ditolak `429`; chat baru tidak lagi mewarisi riwayat chat lain; percakapan panjang menampilkan pesan terbaru; saat Gemini bermasalah balasan berupa pesan galat yang jelas (bukan teks kosong atau HTTP 500); orkestrasi yang gagal ditandai `[DEGRADED]` dan `errorCode: ORCHESTRATION_FAILED`.

Variabel lingkungan baru (opsional, ada default): `LOGIN_MAX_FAILURES` (8), `LOGIN_WINDOW_SEC` (900), `LLM_MAX_RETRIES` (2), `LLM_RETRY_BASE_MS` (400), `LLM_TOTAL_BUDGET_MS` (55000).

## 5. Test yang dijalankan

| Perintah | Hasil |
|---|---|
| `npx tsc --noEmit` | Lulus |
| `npm test` (`tsx --test tests/*.test.ts`) | **23/23 lulus** |
| `npm run test:core` | Lulus |
| Repro `r1` (permukaan auth), `r2` (orkestrasi) | Dijalankan **sebelum** dan **sesudah** patch; perbandingan ada di state audit dan security audit |
| Repro `r3` (memori, XSS, duplikasi UI, kecocokan regex direktif) | Dijalankan pada kode baseline untuk bukti; perbaikan memori dibuktikan oleh test `memory: over-budget append-only log` |
| `npm audit --omit=dev` | 1 moderate (`@hono/node-server`, hanya `local-dev.ts`) |

Belum dijalankan (BLOCKED): panggilan Gemini/Drive/GitHub/Neon nyata, deploy staging, E2E 10 jalur dari direktif 14.3, pengujian performa (tidak ada klaim peningkatan performa dibuat).

## 6. Blocker

| Blocker | Dampak | Yang dibutuhkan |
|---|---|---|
| Tidak ada akses Vercel, Neon, Drive, GitHub | Insiden 503 tidak bisa dilacak; indikator READY tidak bisa diverifikasi live; tidak ada uji agent nyata | Akses baca ke log Vercel, atau tempel potongan log; staging dengan key uji |
| Arsip tanpa `.git` | Working tree dan riwayat owner tidak diperiksa | Terapkan perubahan ke repo asli lewat branch baru |
| Batas durasi fungsi Vercel pada paket owner tidak diketahui | Risiko timeout pipeline (F-26) tidak terukur | Konfirmasi paket dan `maxDuration` |

## 7. Keputusan yang menunggu owner

1. Arti Approve (merge otomatis terikat SHA, atau tinjauan manual dengan status `approved`). Rekomendasi: tinjauan manual dulu.
2. Scope dan akses Drive: folder memori read-only + satu file log yang boleh ditulis.
3. Perkecil PAT GitHub (fine-grained, satu repo).
4. Persetujuan deploy branch ke staging, lalu produksi (L3). Gerbang di `LUNA_SECURITY_AUDIT.md` bagian 5.

## 8. Tindakan berikutnya (urut)

1. Terapkan branch ke repo asli, jalankan `npm install && npm test`, buka PR; minta tinjauan independen atas diff.
2. Deploy ke staging; jalankan daftar uji staging (security audit bagian 5); lampirkan log Vercel bila 503 muncul lagi.
3. Aktifkan probe live di diagnostics (Gemini FAST dan STRONG, workflow GitHub, baca satu file Drive).
4. Jalankan uji satu agent (Kei) sesuai `AGENT_INTEGRATION_MATRIX.md` bagian 5; simpan `executionId` sebagai bukti.
5. Phase 2: pusatkan konfigurasi model, tambah trace id ke semua panggilan, tulis `LUNA_MODEL_GATEWAY.md`.
6. Phase 3 dan 4 sebelum fitur produktivitas: metadata memori dan job runner (Neon sebagai antrean) adalah prasyarat Task Manager, Kalender, dan Daily Briefing.
7. Tambah header keamanan yang tidak butuh refactor (nosniff, Referrer-Policy, X-Frame-Options, HSTS).
8. Perbaiki sisa temuan P2/P3 sesuai register.

## 9. Cara memverifikasi pekerjaan ini dari nol

```
unzip luna-ai-assistance-voice-v4.zip -d luna && cd luna
git init && git add -A && git commit -m baseline
git checkout -b audit/p0-hardening
# terapkan file yang berubah dari paket ini
npm install && npx tsc --noEmit && npm test
```


## 10. Log verifikasi Tahap A (2026-12-01, lingkungan sandbox)

- **Lingkungan:** salinan lokal dari baseline `luna-ai-assistance-voice-v4` (`src/app.ts` 635 baris; commit baseline `16ff657`), branch `audit/p0-hardening`. Folder `_luna_upgrade/` ditambahkan ke `.git/info/exclude`.
- **Terbukti (VERIFIED):**
  - `git apply --check _luna_upgrade/p0-hardening.patch` dan `git apply _luna_upgrade/p0-hardening.patch`: bersih tanpa konflik.
  - Salin `docs/` dari `luna-p0-hardening-changed-files.zip`: 9 file dokumen disalin tanpa menimpa file yang ada.
  - `npm run test:core` (`node tests/core-verification.mjs`): lulus (`CORE VERIFICATION PASSED (AES-256-GCM + Branch Guard + Skill Registry)`).
- **Diblokir (BLOCKED) di lingkungan sandbox saat ini:**
  - `npm install`, `npx tsc --noEmit`, `npm test` (23 test dengan `tsx` + `@electric-sql/pglite`), dan `npm audit --omit=dev` tidak dapat dijalankan karena akses internet dan instalasi paket pada remote computer sedang nonaktif (`tsc`, `tsx`, `hono`, `@electric-sql/pglite` tidak terpasang).
  - Verifikasi keamanan independen Langkah 7 (`scripts/verify-stage-a-security.ts` sudah disiapkan) membutuhkan `tsx` dan `hono` dari `npm install`.
  - Riwayat git dan working tree asli repo `Liezira/luna-ai-assistance-voice` tidak tersedia di sandbox.
- **Status Tahap A:** **DIBLOKIR** pada langkah 6 dan 7. Eksekusi dihentikan di Tahap A sesuai gerbang berhenti; Tahap B sampai F belum dijalankan.


## 11. Penutupan Tahap A dan Hasil Tahap B (2026-12-01)

### Tahap A: VERIFIED (selesai pada 2026-12-01)
Hasil verifikasi nyata dijalankan owner pada repo penuh hasil patch `audit/p0-hardening` (Node.js v24.13.0):
- `npm install`: 21 paket terpasang; 1 moderate (`@hono/node-server` `GHSA-rmxm-3fg6-px4f`, cocok F-31).
- `npx tsc --noEmit`: lulus bersih tanpa galat.
- `npm test` (`tsx --test tests/*.test.ts`): **23/23 lulus** (`pass 23`, `fail 0`, durasi 33.6 dtk), persis 8 test lama + 15 test baru.
- `npm run test:core`: lulus (`CORE VERIFICATION PASSED (AES-256-GCM + Branch Guard + Skill Registry)`).
- `npx tsx scripts/verify-stage-a-security.ts` (Langkah 7 independen): **5/5 lulus** (`GET /api/v1/agents/status` 401, `GET /api/v1/conversations/auth/messages` 401, `DELETE /api/v1/conversations/health` 401, 12x login salah menghasilkan `8x 401` lalu `4x 429`, `POST /api/v1/webhooks/codi` tanpa signature 401).

### Tahap B (L0 baca saja): PARTIALLY VERIFIED / BLOCKED
- **Google Drive Memory & AGENTS/ (`VERIFIED`)**: probe baca langsung ke folder `Luna-Memory-MCP` (`1dAUas3epBuDb1Je5R9ufRtCaj57QdfsO`) mengonfirmasi 5 dokumen inti (`INDEX.md`, `ACTIVE_PROJECTS.md`, `DECISION_LOG.md`, `BRAND_VOICE.md`, `LEARNING_LOG.md`) serta pembacaan penuh `INDEX.md` (2.413 byte). Subfolder `AGENTS` (`14xRPPFGpTD1ur4fdjrtXrfwsFDXUE5gT`) memuat lengkap 8 dokumen (`AGENT_AYLING.md`, `AGENT_NIA.md`, `AGENT_IZUMI.md`, `AGENT_AKARI.md`, `AGENT_KEI.md`, `AGENT_ARIA.md`, `AGENT_RAY.md`, `AGENT_ANTISLOP.md`, ukuran 1.791 sampai 1.968 byte; mengonfirmasi temuan A-7 terkait pemotongan 1.800 karakter).
- **Vercel runtime logs (insiden 503) (`BLOCKED`)**: CLI `vercel` dan token akun tidak tersedia.
- **Skema Neon live vs `db/schema.sql` (`BLOCKED`)**: CLI `psql` dan `DATABASE_URL` live tidak tersedia.
- **Gemini live `GET /models/{id}` dan GitHub live `codi-worker.yml` (`BLOCKED`)**: CLI `gh`, `GEMINI_API_KEY`, dan `GITHUB_TOKEN` tidak tersedia.
- **Uji satu agent Kei secara live (`BLOCKED`)**: membutuhkan `GEMINI_API_KEY` aktif; eksekusi dengan `fetch` tiruan sudah lulus pada suite test.

### Tahap C (P1 Hardening C1 sampai C7): KODE & TEST SELESAI (menunggu `tsc` + `npm test` lokal)
- **C1**: Header keamanan dasar (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, HSTS khusus produksi) ditambahkan di `src/app.ts`; CSP ditunda karena UI satu file `public/index.html` memakai inline `<script>` dan `<style>`. Test: `tests/stage-c.test.ts`.
- **C2**: Probe live ter-cache 60 detik (`src/diagnostics/probes.ts`) untuk Gemini FAST & STRONG, workflow GitHub `codi-worker.yml`, dan baca file sampel Drive (`INDEX.md`), dengan timeout 4 dtk dan tanpa rahasia di respons. Test: `tests/stage-c.test.ts`.
- **C3**: Modul konfigurasi model terpusat `src/llm/model-config.ts` dipakai oleh `router.ts`, `gemini-tts.ts`, dan `diagnostics/probes.ts` (`grep -rn "gemini-3." src/` hanya menunjuk `src/llm/model-config.ts`). Test: `tests/stage-c.test.ts`.
- **C4**: `traceId` dibuat di awal `/chat`, diteruskan ke `llm_usage.request_id`, `agent_executions.trace_id`, respons JSON, dan log terstruktur `luna_chat` (tanpa isi pesan dan tanpa rahasia). Test PGlite: `tests/stage-c-db.test.ts`.
- **C5**: Batas panjang input `CHAT_MAX_TEXT_CHARS` (default `60000`), `TTS_MAX_TEXT_CHARS` (default `4000`), serta batas prompt/base64 pada `/voice/custom` mengembalikan HTTP `413`. Test: `tests/stage-c.test.ts`.
- **C6**: Pemakaian TTS (sukses dan gagal) dicatat ke `llm_usage` (`purpose = 'tts'`). Test PGlite: `tests/stage-c-db.test.ts`.
- **C7**: `README.md` dikoreksi agar membedakan tegas status `IMPLEMENTED` vs `NOT IMPLEMENTED` (menghapus klaim hard budget cap dan 2x retry test).

### Tahap D (Branch `feat/agent-contract`, S1 sampai S3): KODE & TEST SELESAI (menunggu `tsc` + `npm test` lokal)
- **S1**: Field kontrak (`version`, `mission`, `capabilities`, `model`, `permissionLevel`, `requiresApprovalFor`, `execution`, `onError`, `runsAfter`, `validateEnvelope`) ditambahkan ke `AGENT_REGISTRY` tanpa membuat registry kedua.
- **S2**: `runContractOrchestration` membaca `runsAfter` (gelombang topologis sehingga Ray berjalan setelah Ayling dan menerima rencananya), `onError`, `timeoutMs`, serta pemilih berbasis kapabilitas `selectAgentsForObjective` maks 3 agen (Nia dan Akari dapat dipilih).
- **S3**: Validator amplop output `src/agents/validator.ts` diaktifkan untuk Kei saja (1 retry bila skema salah, lalu `failed`; `VERIFIED` tanpa `evidenceRefs` ditolak). Kei belum diaktifkan sebagai gerbang PR Codi.
- Test: `tests/stage-d-contract.test.ts`.

### Tahap E (D1=B, D2, D3): SELESAI (migrasi belum dijalankan di Neon live, menunggu persetujuan L3)
- **D1 = B**: Migrasi aditif `db/migrations/0001_task_status_approved.sql` (+ rollback `.down.sql`), pembaruan `db/schema.sql`, `decideApproval` menetapkan status `'approved'` (bukan `'succeeded'`), tombol UI diperjelas menjadi `Setujui (Merge Manual)`. Test PGlite + rollback: `tests/stage-e-migration.test.ts`.
- **D2 & D3**: Panduan langkah demi langkah ditulis di `docs/security/DRIVE_SCOPE_HARDENING_GUIDE.md` dan `docs/security/GITHUB_FINE_GRAINED_PAT_GUIDE.md`.

### Tahap F (Dokumen Desain Phase 3 & Phase 4): SELESAI (tanpa implementasi kode)
- `docs/architecture/LUNA_MEMORY_ARCHITECTURE.md` (desain memori terstruktur Neon + `<untrusted_context>`, Rp 0).
- `docs/architecture/LUNA_WORKFLOW_ENGINE.md` (desain antrean job Neon `FOR UPDATE SKIP LOCKED`, Rp 0).
