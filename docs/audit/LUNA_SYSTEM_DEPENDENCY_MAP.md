# LUNA SYSTEM DEPENDENCY MAP

Tanggal: 2026-11-30. Sumber: pembacaan kode baseline `d39541c`. Status memakai kelas bukti dari direktif.

## 1. Peta dependensi

```mermaid
flowchart LR
  UI[public/index.html PWA] -->|/api/v1/*| APP[src/app.ts Hono]
  APP --> AUTH[auth/session.ts]
  APP --> ROUTER[llm/router.ts]
  APP --> ORCH[agents/orchestrator.ts]
  APP --> REG[agents/registry.ts]
  APP --> MEM[memory/drive-memory.ts]
  APP --> SKILL[skills/skill-loader.ts]
  APP --> TTS[voice/gemini-tts.ts]
  APP --> DISP[codi/github-dispatch.ts]
  APP --> DB[db/client.ts]
  AUTH --> CRYPTO[security/crypto.ts]
  ROUTER --> DB
  ROUTER --> CRYPTO
  ROUTER --> ATT[chat/attachments.ts]
  ORCH --> ROUTER
  ORCH --> MEM
  ORCH --> DB
  TTS --> ROUTER
  TTS --> DB
  ROUTER -->|HTTPS| GEM[(Gemini API)]
  TTS -->|HTTPS| GEM
  MEM -->|HTTPS JWT RS256| DRV[(Google Drive)]
  DB -->|HTTP driver| NEON[(Neon PostgreSQL)]
  DISP -->|workflow_dispatch| GH[(GitHub Actions)]
  GH --> RUN[scripts/codi-runner.mjs]
  RUN -->|HTTPS| GEM
  RUN -->|PR draft| GHREPO[(GitHub repo)]
  RUN -->|HMAC callback| APP
```

## 2. Inventaris modul

| Modul | Lokasi | Tanggung jawab | Dependensi | Alur data | Status | Risiko utama |
|---|---|---|---|---|---|---|
| HTTP app dan routing | `src/app.ts` | Auth gate, 20+ endpoint, pemilih jalur chat | semua modul | request JSON -> jalur chat -> JSON | VERIFIED (jalan di test) | F-01, F-02, F-10, F-11, F-17 (patched); file 635 baris campur routing+bisnis |
| Sesi dan login | `src/auth/session.ts` | Cek password (env, DB, PIN lama), token HMAC 7 hari | `crypto`, `db` | password -> cookie `luna_session` | VERIFIED | F-03 (patched), F-19 |
| Kripto | `src/security/crypto.ts` | AES-256-GCM untuk API key, HMAC | node `crypto` | API key -> `provider_keys` terenkripsi | VERIFIED (kode + roundtrip test) | Master key hanya di env; tidak ada rotasi |
| Rate limiter | `src/security/rate-limit.ts` (baru) | Batas kegagalan login | - | IP -> hitungan di memori | VERIFIED (`p0-hardening`: login rate limit) | Per instance, reset saat cold start |
| Model gateway | `src/llm/router.ts` | Pilih FAST/STRONG, panggil Gemini, hitung biaya | `db`, `crypto`, `attachments` | prompt -> `generateContent` -> teks + `llm_usage` | VERIFIED dengan mock; panggilan nyata BLOCKED | F-04..F-06, F-16 (patched); satu provider, satu key, tanpa fallback model; biaya flat |
| Registry agent | `src/agents/registry.ts` | Metadata 8 agent + regex Codi/audit/multi-agent | - | teks -> jalur | VERIFIED | F-27 metadata tak ditegakkan; regex longgar |
| Orchestrator | `src/agents/orchestrator.ts` | Pipeline Aria\|Ray\|Kei -> Ayling -> Izumi, trace, snapshot audit | `router`, `memory`, `db`, `registry` | objective -> 5 panggilan -> teks akhir | VERIFIED dengan mock | F-07, F-08 (patched); pipeline tetap, tanpa schema output |
| Memori Drive | `src/memory/drive-memory.ts` | Baca INDEX + 1 file, append `LEARNING_LOG.md`, muat persona `AGENTS/*.md` | Drive API | query -> maks 3.200 karakter di system prompt | VERIFIED dengan mock; Drive nyata BLOCKED | F-14, F-15, F-20 |
| Skill loader | `src/skills/skill-loader.ts` + `bundled-skills.ts` + 5 `CORE.md` | Muat panduan per agent sesuai pemicu, batas 1.400 token | disk atau bundel | teks -> appendix prompt | VERIFIED (`vercel-invocation`: bundled skills) | Bundel TS harus sinkron dengan file `.md` (dijaga test) |
| Lampiran | `src/chat/attachments.ts` | Validasi MIME, ukuran (2,5 MB/file, 3 MB total, 4 file), build part Gemini | - | base64/teks -> `inlineData` | VERIFIED (`vercel-invocation`: attachment validator) | Tidak ada pemindaian isi; teks lampiran masuk prompt |
| TTS dan custom voice | `src/voice/gemini-tts.ts` | Sintesis suara, PCM -> WAV, setup custom voice | `router` (key), `db` (settings) | teks <= 900 karakter -> WAV base64 | PARTIALLY VERIFIED | F-33 endpoint voices; pemakaian tidak dicatat |
| Codi dispatch | `src/codi/github-dispatch.ts` | Cek branch aman, panggil `workflow_dispatch` | GitHub API | task -> run Actions | VERIFIED (kode); eksekusi BLOCKED | F-23 urutan; `ref: "main"` terkunci |
| Codi runner | `scripts/codi-runner.mjs` + workflow | Rencana via Gemini, commit, draft PR, callback HMAC | Gemini, git, GitHub | env -> `.codi/<task>.md` -> PR | VERIFIED (kode); eksekusi BLOCKED | F-22 tidak mengubah kode; tanpa test/retry |
| Data | `src/db/client.ts` + `db/schema.sql` | 8 tabel: conversations, messages, tasks, approvals, llm_usage, provider_keys, app_settings, agent_executions | `@neondatabase/serverless` | SQL tagged template | VERIFIED terhadap Postgres (PGlite); Neon live BLOCKED | F-12, F-13 (patched); tanpa migration runner |
| Frontend | `public/index.html` (+ salinan di `src/static/frontend.ts`) | UI chat, suara PTT, drawer, approvals, artifact | `/api/v1/*` | DOM, `localStorage` hanya preferensi suara | VERIFIED (`vercel-invocation`: UI, probe XSS) | F-18 tanpa CSP; F-29 duplikasi; 3.625 baris tanpa build |
| Deploy | `vercel.json` (`framework: hono`), `package.json` | Preset Hono Vercel | - | - | PARTIALLY VERIFIED | Tanpa `maxDuration`, tanpa cron, tanpa CI; konfigurasi Vercel live BLOCKED |

## 3. Variabel lingkungan (inventaris dari kode)

Wajib: `DATABASE_URL`, `OWNER_PASSWORD` (atau `owner_password` di `app_settings`, atau `OWNER_PIN` lama), `SESSION_SECRET` (>= 16 karakter), `MASTER_ENCRYPTION_KEY` (64 hex).
Gemini: `GEMINI_API_KEY` (cadangan), `GEMINI_MODEL_FAST`, `GEMINI_MODEL_STRONG`, `GEMINI_TTS_MODEL`.
Drive: `GOOGLE_DRIVE_FOLDER_ID`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`.
Codi: `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO`, `CODI_WORKFLOW_FILE`, `CODI_WEBHOOK_SECRET`; di GitHub: `GEMINI_API_KEY`, `LUNA_CALLBACK_URL`, `CODI_WEBHOOK_SECRET`.
Anggaran (hanya tampilan): `DAILY_BUDGET_CAP_IDR`, `MONTHLY_BUDGET_CAP_IDR`.
Baru di patch (opsional, ada default): `LOGIN_MAX_FAILURES` (8), `LOGIN_WINDOW_SEC` (900), `LLM_MAX_RETRIES` (2), `LLM_RETRY_BASE_MS` (400), `LLM_TOTAL_BUDGET_MS` (55000).

## 4. Rahasia dan ke mana mengalir

| Rahasia | Disimpan | Dikirim ke | Catatan |
|---|---|---|---|
| Gemini API key | Neon `provider_keys` (AES-GCM) atau env | Gemini (header sejak patch) | 4 karakter terakhir tampil di UI |
| Service account Drive | Env Vercel | `oauth2.googleapis.com` (JWT RS256) | Token di-cache di memori 1 jam |
| `GITHUB_TOKEN` | Env Vercel | `api.github.com` | PAT luas menurut README (F-21) |
| `CODI_WEBHOOK_SECRET` | Env Vercel + Actions secret | Tidak dikirim; dipakai menandatangani | Tanpa timestamp |
| `SESSION_SECRET` | Env Vercel | - | Menandatangani cookie |
