# LUNA CURRENT STATE AUDIT

Tanggal audit: 2026-11-30
Objek: `luna-ai-assistance-voice-v4.zip` (39 file, 7.936 baris; 4.300 baris TypeScript, `public/index.html` 3.625 baris)
Metode: baca seluruh source, jalankan typecheck dan test, jalankan skrip repro terhadap kode asli, cek model ID ke dokumentasi resmi Google.
Referensi baris di dokumen ini menunjuk ke **baseline** (isi zip apa adanya, commit `d39541c`), bukan ke kode setelah patch.

## 1. Akses yang benar-benar tersedia (governance 4.0)

| Kemampuan | Status | Catatan |
|---|---|---|
| Source code | TERSEDIA | Dari zip. Tidak ada folder `.git` di arsip, jadi riwayat commit dan working tree asli owner **BLOCKED**. Saya membuat baseline git lokal (`d39541c`) dan branch `audit/p0-hardening`. |
| Test environment | TERSEDIA | Node + `tsx`, Postgres in-process (PGlite) untuk uji SQL. |
| Vercel project, env vars, runtime logs | BLOCKED | Tidak ada akses. Insiden HTTP 503 tidak bisa dilacak ke log. |
| Neon (schema live, data) | BLOCKED | Schema dibaca dari `db/schema.sql`; kecocokan dengan database live UNVERIFIED. |
| Google Drive (isi file memori dan `AGENTS/`) | BLOCKED | Isi `AGENT_*.md` UNVERIFIED. |
| GitHub repo dan Actions | BLOCKED | Workflow dibaca dari file; eksekusi nyata UNVERIFIED. |
| Gemini API (panggilan nyata) | BLOCKED | Tidak ada API key. Semua uji memakai `fetch` tiruan. |
| Eksekusi agent Luna yang sebenarnya | BLOCKED | Agent hanya bisa dipanggil lewat Gemini + Drive. Lihat `AGENT_INTEGRATION_MATRIX.md`. |

Agent Kei sebagai quality gate independen **tidak dipanggil**, karena mekanisme eksekusinya tidak tersedia di sini. Gantinya, setiap temuan keamanan di bawah dibuktikan dengan skrip yang bisa dijalankan ulang (lihat bagian 6).

## 2. Ringkasan eksekutif

Luna adalah modular monolith kecil yang rapi untuk ukurannya: Hono di Vercel, Neon lewat HTTP driver, Gemini lewat `fetch`, tiga dependency runtime. Fondasi autentikasi (cookie HttpOnly + SameSite=Strict, HMAC, scrypt, AES-256-GCM untuk API key, branch guard Codi) dikerjakan dengan benar.

Masalahnya bukan di fondasi, tetapi di tiga hal:

1. **Endpoint dan jalur gagal yang tidak dijaga.** Satu endpoint publik tanpa login membocorkan ringkasan eksekusi agent; satu timeout jaringan membuat seluruh orkestrasi gagal dengan HTTP 500.
2. **Klaim lebih besar dari implementasi.** Snapshot "VERIFIED RUNTIME AUDIT" berisi string statis yang ditulis developer; indikator READY hanya mengecek keberadaan env var; README menjanjikan hard budget cap dan "maksimal 2x retry test" yang tidak ada; tombol approve menandai task `succeeded` tanpa melakukan merge apa pun.
3. **Memori dan workflow belum menjadi sistem.** Memori adalah dua file Drive yang dipilih dengan regex dan dipotong dari awal; workflow hanya empat transisi status untuk Codi.

Hasil patch di branch `audit/p0-hardening`: 10 file berubah, 15 regression test baru, seluruh suite 23/23 lolos, `tsc --noEmit` bersih. Tidak ada deploy, tidak ada migrasi database, tidak ada perubahan di Vercel, Neon, Drive, atau GitHub.

## 3. Arsitektur nyata (hasil baca kode)

```
Browser (PWA, public/index.html, 1 file, no framework)
   |  fetch /api/v1/*  (cookie luna_session)
   v
Hono app (src/app.ts)  ── Vercel serverless, preset "hono"
   ├─ auth/session.ts        token "owner.<exp>.<hmac>", 7 hari, stateless
   ├─ llm/router.ts          1 model per request (FAST atau STRONG), 1 API key
   ├─ agents/orchestrator.ts pipeline tetap: Aria|Ray|Kei -> Ayling -> Izumi
   ├─ agents/registry.ts     8 agent (metadata + regex pemicu)
   ├─ memory/drive-memory.ts INDEX.md + 1 file sekunder, maks 3.200 karakter
   ├─ skills/*               5 skill CORE.md (dimuat lazy, maks 1.400 token)
   ├─ voice/gemini-tts.ts    TTS + custom voice
   ├─ codi/github-dispatch.ts workflow_dispatch ke GitHub Actions
   └─ db/client.ts           Neon HTTP driver, 8 tabel
GitHub Actions (.github/workflows/codi-worker.yml)
   └─ scripts/codi-runner.mjs  minta Gemini menulis RENCANA, commit .codi/<task>.md, buka draft PR, callback HMAC
```

Alur chat `/api/v1/chat` memilih **satu** dari lima jalur berdasarkan regex pada teks: quick-learn (`ingat:`), Codi, audit read-only, multi-agent, atau chat biasa. Tidak ada classifier intent semantik.

## 4. Klaim vs kenyataan

| Klaim (sumber) | Kenyataan | Status |
|---|---|---|
| "Deterministic Cost Guard ... hard budget cap harian/bulanan" (README:7) | Komentar kode: "Cost & Token Tracker Only (tanpa hard block)" (`router.ts:71`). Cap hanya ditampilkan di UI. | NOT IMPLEMENTED |
| "maksimal 2x retry test" untuk Codi (README:8) | `codi-runner.mjs` tidak menjalankan test dan tidak punya retry. | NOT IMPLEMENTED |
| Codi mengerjakan perubahan kode | Runner hanya meminta Gemini menulis rencana Markdown, commit `.codi/<taskId>.md`, buka draft PR (`codi-runner.mjs:33-92`). Tidak ada perubahan source. | PARTIALLY VERIFIED (alur dan PR ada, kode tidak diubah) |
| "humanApprovalIntegration: implemented" (`orchestrator.ts:215`) | Approve hanya mengubah baris DB; tidak ada panggilan merge di seluruh repo. | PARTIALLY VERIFIED |
| `authorizedTools` per agent (`registry.ts`) | Tidak dibaca oleh kode mana pun. | NOT IMPLEMENTED (metadata saja) |
| "Gemini API Key: READY", "GitHub Codi Runner: READY" | GitHub = env var terisi (`app.ts:238`). Gemini = flag tersimpan atau env var; tidak ada panggilan live. | PARTIALLY VERIFIED |
| "6 memory files" | Daftar berisi `AGENTS`, yaitu **folder**; hitungan tidak memfilter `mimeType`. Jadi 5 file + 1 folder. | VERIFIED (dari kode) |
| Artifacts | Dibuat di sisi klien dari blok kode balasan; iframe sandbox tanpa same-origin; tidak disimpan, tidak ada versi. | PARTIALLY VERIFIED |
| Grounding | `tools: [{google_search: {}}]` + 5 sumber pertama dikembalikan (`router.ts:107,146`). | VERIFIED (kode); eksekusi nyata UNVERIFIED |
| Workflow engine, scheduler, job queue | Tidak ada. `vercel.json` tidak punya `crons`. Status `running` tidak pernah di-set; kolom `attempts` tidak pernah dipakai. | NOT IMPLEMENTED |
| Memory metadata, dedupe, konflik, koreksi, hapus | Tidak ada. Hanya append satu baris ke `LEARNING_LOG.md`. | NOT IMPLEMENTED |

## 5. Register temuan

Severitas memakai kerangka P0 sampai P3 dari direktif. "Status" adalah kondisi di branch `audit/p0-hardening`.

### P0 dan P1

| ID | Temuan | Bukti | Kelas | Status |
|---|---|---|---|---|
| F-01 | `GET /api/v1/agents/status` bisa diakses **tanpa login**. Route didaftarkan sebelum middleware auth (`app.ts:54` vs `:144`); Hono menjalankan handler sesuai urutan daftar. Isinya: daftar file Drive, status DB/GitHub, 15 ringkasan eksekusi agent terakhir (280 karakter pertama output). Tiap request anonim juga memicu ping DB, listing Drive, dan query DB. | Repro `r1`: `200` tanpa cookie | VERIFIED | **FIXED** (`p0-hardening`: auth gate) |
| F-02 | Middleware auth memakai `p.includes("/auth/")` dan `p.endsWith("/health")` (`app.ts:146`). `GET /conversations/auth/messages` dan `DELETE /conversations/health` lolos tanpa sesi. Eksploitasi praktis perlu conversation ber-ID `auth`/`health`, jadi dampak nyata rendah, tetapi polanya salah. | Repro `r1`: `200` | VERIFIED | **FIXED** (allowlist eksak) |
| F-03 | Login tanpa rate limit. 40 password salah berturut-turut diproses semua (7 ms). `OWNER_PIN` lama mengizinkan password pendek. | Repro `r1` | VERIFIED | **FIXED** (best-effort, per instance; lihat residual) |
| F-04 | `callGeminiWithGuards` tidak membungkus `fetch` dengan try/catch. Timeout 45 detik melempar exception: `/chat` jadi HTTP 500, dan di orkestrasi satu `TimeoutError` menolak `Promise.all` sehingga hasil agent lain ikut hilang. | Repro `r2` skenario B, D | VERIFIED | **FIXED** (`p0-hardening`: gateway timeouts, orchestrator one-timeout) |
| F-05 | Tidak ada retry/backoff untuk 5xx. Kegagalan hanya dicatat jika **sukses** (`router.ts:139`), jadi insiden 503 tidak meninggalkan jejak di `llm_usage`. | Kode + `r2` skenario A | VERIFIED | **FIXED** (maks 2 retry dalam budget 55 dtk; kegagalan dicatat `error_<status>`) |
| F-06 | Respons 200 tanpa kandidat (diblokir safety atau kosong) dikembalikan sebagai `ok:true` dengan teks kosong, lalu disimpan ke DB. | Repro `r2` skenario C | VERIFIED | **FIXED** (`EMPTY_RESPONSE`) |
| F-07 | Jika semua agent tahap 1 gagal, Ayling dan Izumi tetap dipanggil dengan teks `ERROR: ...` sebagai konteks, dan `finalOutput` berisi `ERROR: ...` dengan HTTP 200. | Repro `r2` skenario A: 5 panggilan, output `ERROR` | VERIFIED | **FIXED** (pipeline berhenti, `ok:false`) |
| F-08 | **Bukti melingkar.** `buildReadOnlyAuditSnapshot().orchestrationCapabilities` adalah string statis ("implemented") yang dikirim ke LLM dengan label `VERIFIED RUNTIME AUDIT SNAPSHOT` (`orchestrator.ts:203-216`, `app.ts:484`). Audit yang dihasilkan Luna sendiri akan mengulang klaim developer. | Kode | VERIFIED | **FIXED** (diganti `declaredCapabilities`, nilai dikoreksi, label UNVERIFIED) |
| F-09 | Indikator READY menyiratkan lebih dari yang dicek. | Kode `app.ts:229-283` | VERIFIED | PARTIAL (label `verifiedBy` + folder dikecualikan; probe live butuh akses) |
| F-10 | Approval tidak menjalankan apa pun. Approve memberi task `succeeded` (`app.ts:332`) tanpa merge. `payload_digest` adalah SHA-256 teks preview yang dikirim server lalu diulang klien; tidak terikat ke SHA commit PR. Keputusan tidak atomik (SELECT lalu UPDATE). | Kode; grep `merge` kosong | VERIFIED | PARTIAL: atomik **FIXED** (`db-logic`: approval race-safe). Semantik approve **butuh keputusan owner** |
| F-11 | Webhook Codi: HMAC valid tanpa timestamp/nonce. Replay membuat baris approval ganda dan menimpa status; `taskId` tak dikenal memicu FK error 500. | Kode `app.ts:108-141` | VERIFIED | **FIXED** idempotensi (`db-logic`: webhook idempotent). Residual: belum ada jendela timestamp |
| F-12 | Riwayat bocor antar percakapan. `getRecentMessages(6)` mengambil 6 pesan terbaru dari **semua** conversation (`db/client.ts:99`, dipanggil `app.ts:541`). Chat baru pertama kali mewarisi 6 pesan chat sebelumnya. | Kode; `db-logic`: history scoped | VERIFIED | **FIXED** |
| F-14 | Memori belajar berhenti bekerja saat log membesar. `LEARNING_LOG.md` di-append di akhir, loader memotong dari awal dengan budget 3.200 karakter. Pada 60 entri hanya 30 entri **terlama** yang dimuat; entri terbaru tidak pernah sampai ke model. Append juga read-modify-write tanpa kontrol konkurensi (`drive-memory.ts:391`). | Repro `r3` | VERIFIED | PARTIAL: pemotongan **FIXED** (`p0-hardening`: memory tail). Race dan pertumbuhan tak terbatas masih ada |
| F-22 | Codi belum menulis kode (lihat bagian 4). Branch dispatch dikunci `ref: "main"`. | `codi-runner.mjs`, `github-dispatch.ts:38` | VERIFIED (kode); runtime BLOCKED | Belum |
| F-24 | Tidak ada workflow engine: tak ada scheduler, antrean, cancel, resume; `attempts` dan `running` tak dipakai. | `schema.sql`, `vercel.json` | NOT IMPLEMENTED | Roadmap Phase 4 |
| F-25 | Observabilitas: `memoryTraceLog` di memori per instance (`orchestrator.ts:20`) tidak berguna di serverless; chat biasa tanpa trace id; pemakaian TTS tidak dicatat; biaya = flat 12 IDR per 1.000 token untuk semua model (`router.ts:131`). | Kode | VERIFIED | Belum (Phase 7) |
| F-26 | Durasi: pipeline berurutan bisa mencapai 3 tahap x 55 dtk. `vercel.json` tidak mengatur `maxDuration`; batas paket Vercel owner UNVERIFIED. | Kode | PARTIALLY VERIFIED | Belum; solusi: jalankan di background job |
| F-27 | `authorizedTools`, `canParticipateInWorkflow`, `executionMode` tidak pernah dibaca. | grep di luar `registry.ts`: kosong | VERIFIED | Dokumentasi diperbaiki; kontrak baru di `AGENT_CONTRACT_STANDARD.md` |

### P2 dan P3

| ID | Temuan | Kelas | Status |
|---|---|---|---|
| F-13 | `GET /conversations/:id/messages` mengembalikan 120 pesan **tertua** (`db/client.ts:182`) sehingga percakapan panjang tidak menampilkan pesan terbaru. | VERIFIED | **FIXED** (`db-logic`: newest 120) |
| F-15 | Memori Drive dan file persona masuk ke **system prompt** tanpa penanda "tidak tepercaya" (`app.ts:548-560`). Tombol "Ingat" dan `ingat:` bisa menyimpan teks yang dipengaruhi lampiran. Scanner rahasia hanya 5 pola. Faktor peringan: model tidak punya function calling, jadi injeksi tidak bisa memicu aksi langsung, hanya meracuni konten dan memori. | PARTIALLY VERIFIED | Belum (desain di Phase 3) |
| F-16 | API key dikirim lewat query string `?key=` (`router.ts:49,100`, TTS). | VERIFIED | **FIXED** (header `x-goog-api-key`) |
| F-17 | `app.onError` mengembalikan `err.message` mentah (`app.ts:630`). | VERIFIED | **FIXED** (produksi: pesan generik + `errorId`) |
| F-18 | Tidak ada security header (CSP, X-Frame-Options, HSTS, nosniff, Referrer-Policy). | VERIFIED | Belum; CSP butuh refactor karena UI satu file memakai inline script/style |
| F-19 | Sesi stateless 7 hari tanpa revokasi; logout hanya menghapus cookie. | VERIFIED | Belum |
| F-20 | Scope Drive `.../auth/drive` penuh (`drive-memory.ts:174`) dan README meminta Editor pada folder, padahal kode hanya menulis `LEARNING_LOG.md`. ID folder asli tertulis di `.env.example` dan README. | VERIFIED | Belum, perlu keputusan owner |
| F-21 | README meminta PAT dengan izin `repo` + `workflow`. Least privilege: fine-grained PAT satu repo, hanya Actions write. | VERIFIED (dokumen) | Belum, perubahan konfigurasi |
| F-23 | Dispatch GitHub dilakukan **sebelum** `INSERT INTO tasks` (`app.ts:455-465`); tanpa idempotency key; slug branch dari 26 karakter pertama teks sehingga bisa bentrok. | VERIFIED | Belum |
| F-28 | `AGENT_TRIGGERS` sangat longgar ("test", "ui", "review", "konten", "database"): obrolan biasa memicu model STRONG dan 3 panggilan Drive tambahan. | VERIFIED | Belum |
| F-29 | `src/static/frontend.ts` menyimpan salinan 131.355 karakter dari `public/index.html` (identik hari ini, diverifikasi). Dua sumber kebenaran. | VERIFIED | Belum |
| F-30 | `core-verification.mjs` mengimplementasikan ulang logika di dalam test, bukan mengimpor `src/`, jadi tidak bisa gagal saat kode berubah. Tidak ada CI yang menjalankan test. `vercel-invocation.test.ts` tidak terhubung ke skrip npm. | VERIFIED | PARTIAL (`npm test` ditambahkan) |
| F-31 | `npm audit`: 1 moderate di `@hono/node-server` (GHSA-rmxm-3fg6-px4f, `serveStatic`). Hanya dipakai `src/local-dev.ts`, bukan runtime Vercel. Lockfile tidak ada di arsip. | VERIFIED | Belum (`npm audit fix` + commit lockfile) |
| F-32 | `/chat` tanpa batas panjang `text`; endpoint TTS dan Voices berbiaya tanpa rate limit. | VERIFIED | Belum |
| F-33 | Custom voice memanggil `POST /v1beta/voices` dengan payload `voiceDesign`/`voiceReplication`. Halaman model TTS resmi hanya menyebut `GET` Extended Voice Library; endpoint buat dan bentuk payload **tidak terdokumentasi di sana** (dicek 2026-11-30). | UNVERIFIED | Belum; uji dengan key nyata |

Risiko lama yang sudah dicek dan **aman**: XSS di renderer markdown (payload `<img onerror>`, `javascript:` link, atribut injection semuanya dinetralkan, repro `r3`); iframe artifact memakai `sandbox="allow-scripts"` tanpa `allow-same-origin` (`index.html:3267`); `execFileSync` Codi memakai array argumen tanpa shell dan input workflow lewat `env:` bukan `run:` (tidak ada command injection); branch guard Codi bekerja di dua sisi.

## 6. Insiden HTTP 503

- Teks `Layanan AI sedang bermasalah (HTTP 503)` hanya dibuat di `router.ts:124`, yaitu saat respons dari `generativelanguage.googleapis.com` tidak OK dan bukan 401/403/429. Jadi backend **menerima** 503 dari Gemini: sumbernya upstream, bukan orkestrasi agent. **VERIFIED** dari jalur kode.
- Penyebab di sisi Google (kelebihan kapasitas atau lainnya) **UNVERIFIED**; log Vercel dan dashboard Google tidak bisa diakses (**BLOCKED**). Model ID tidak salah (lihat Service Health Report), dan ID yang salah biasanya menghasilkan 404, bukan 503.
- Pemicu yang masuk akal: teks direktif ini (33.225 karakter) memuat frasa "Agent integration matrix" sehingga `isReadOnlyAuditRequest` bernilai **true** (repro `r3`). Pesan itu masuk ke handler audit: satu panggilan STRONG dengan `maxOutputTokens: 3500` dan prompt sangat besar. Itu bukan eksekusi multi-agent.
- Konsekuensi penting: **menempelkan direktif ini ke Luna tidak akan menjalankannya.** Luna hanya menghasilkan satu jawaban LLM dari snapshot statis. Direktif ini harus dijalankan di lingkungan engineering dengan akses repo, seperti sesi ini.
- Sebelum patch: tanpa retry, kegagalan tidak tercatat. Sesudah patch: retry terbatas dengan backoff dan baris `error_503` di `llm_usage`, jadi insiden berikutnya bisa dilacak.

## 7. Technical debt (ringkas)

Urut dampak: (1) tidak ada workflow engine dan job runner; (2) memori tanpa metadata/versi; (3) `app.ts` memuat routing, bisnis, dan SQL dalam satu file 635 baris (SQL sudah mulai dipindah ke `db/client.ts`); (4) UI satu file 3.625 baris tanpa build step dan dengan salinan duplikat; (5) tidak ada migration runner, hanya `schema.sql` dengan `CREATE IF NOT EXISTS`; (6) tidak ada indeks selain primary key (`messages.conversation_id`, `llm_usage.created_at`), tidak masalah di skala personal tetapi dicatat; (7) komentar schema "6 Tabel Inti" padahal ada 8 tabel.

## 8. Keputusan yang dibutuhkan dari owner (tidak saya ambil sendiri)

1. **Arti tombol Approve (F-10).** Pilihan A: implementasi merge via GitHub API terikat SHA commit (operasi L3, perlu persetujuan eksplisit dan PAT yang lebih sempit). Pilihan B: Approve berarti "sudah ditinjau, saya merge manual", dengan status baru `approved` (perlu migrasi constraint `tasks.status`). Rekomendasi saya: B dulu, A setelah Codi benar-benar mengubah kode.
2. **Scope Drive (F-20).** Pisahkan folder memori read-only dari satu file log yang boleh ditulis.
3. **Deploy branch ke produksi.** L3. Belum dilakukan. Ringkasan perubahan ada di `LUNA_ENGINEERING_PROGRESS.md`.
