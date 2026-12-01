# LUNA SECURITY AUDIT

Tanggal: 2026-11-30. Cakupan: source dalam `luna-ai-assistance-voice-v4.zip` pada baseline `d39541c` dan perbaikan di branch `audit/p0-hardening`. ID temuan (F-xx) merujuk ke register di `docs/audit/LUNA_CURRENT_STATE_AUDIT.md`; dokumen ini tidak mengulang detailnya, tetapi memetakan tiap area dari direktif bagian 11 ke bukti dan status.

## 1. Batasan

- Kei sebagai pemimpin fase ini **tidak dipanggil** (mekanisme eksekusi agent tidak tersedia di lingkungan audit). Peninjauan dilakukan langsung terhadap kode dan dibuktikan dengan skrip repro serta test otomatis. Tinjauan independen oleh Kei atau manusia lain tetap disarankan sebelum deploy (lihat bagian 5).
- Tidak ada pengujian terhadap sistem produksi. Semua uji dinamis berjalan lokal terhadap kode, dengan `fetch` dan database tiruan. Tidak ada uji destruktif.
- Konfigurasi Vercel, secret live, izin Drive/GitHub, dan isi database tidak bisa diakses (BLOCKED).

## 2. Cakupan per area (direktif bagian 11)

| Area | Hasil | Temuan | Kelas |
|---|---|---|---|
| Autentikasi | Password owner dibandingkan lewat digest SHA-256 dengan `timingSafeEqual`; scrypt didukung untuk password di DB. Kelemahan: `OWNER_PIN` lama bisa pendek; tanpa rate limit | F-03 (patched) | VERIFIED |
| Manajemen sesi | Cookie `HttpOnly`, `SameSite=Strict`, `Secure` di produksi, `Path=/`, 7 hari. Token stateless `owner.<exp>.<hmac>` | F-19: tanpa revokasi, logout hanya hapus cookie | VERIFIED |
| Otorisasi | Model satu peran (owner). Gerbang auth sebelumnya salah urutan dan salah cocok path | F-01, F-02 (patched) | VERIFIED |
| Keamanan API | Semua endpoint selain allowlist eksak butuh sesi (sesudah patch); cek `Origin` untuk method yang mengubah data | F-32: tanpa batas panjang `text`, tanpa rate limit endpoint berbiaya | VERIFIED |
| Secrets management | API key Gemini terenkripsi AES-256-GCM di Neon; master key di env. Key dikirim ke Gemini lewat header setelah patch | F-16 (patched); tanpa rotasi master key | VERIFIED |
| Konfigurasi environment | `.env` di `.gitignore`; `.env.example` tanpa rahasia, tetapi memuat ID folder Drive asli | F-20 (ID folder), tidak berbahaya sendirian | VERIFIED |
| Kontrol akses database | Satu koneksi Neon dengan kredensial penuh; tidak ada role terpisah baca/tulis | Tidak dipatch. Rekomendasi: role Neon khusus aplikasi tanpa hak DDL | UNVERIFIED (konfigurasi Neon) |
| SQL injection | Semua query memakai tagged template terparameter; tidak ada `sql(...)` atau penyusunan string (grep bersih) | Tidak ada | VERIFIED |
| Validasi input | `conversationId`, `id`, `taskId` berupa string bebas; lampiran dibatasi MIME dan ukuran; `text` tanpa batas | F-32 | VERIFIED |
| Validasi output | Respons Gemini kosong/diblokir diperlakukan sebagai sukses (sebelum patch) | F-06 (patched) | VERIFIED |
| XSS | Renderer markdown meng-escape lebih dulu dan hanya mengizinkan tautan http(s); 4 payload uji dinetralkan. Artifact: iframe `sandbox="allow-scripts"` tanpa `allow-same-origin` | Tidak ada pada payload yang diuji | VERIFIED (probe terbatas) |
| CSRF | `SameSite=Strict` + cek `Origin` vs `Host` untuk POST/PUT/PATCH/DELETE. Cek dilewati bila `Origin` tidak ada (klien non-browser), tetapi cookie tetap wajib | Tidak ada | VERIFIED |
| CORS | Tidak ada konfigurasi CORS; default same-origin | Tidak ada | VERIFIED |
| Verifikasi webhook | HMAC-SHA256 atas body mentah, `timingSafeEqual`, ditolak bila secret kosong. Tanpa timestamp/nonce | F-11: idempotensi (patched); jendela timestamp belum ada | VERIFIED |
| Rate limiting | Tidak ada sebelum patch. Login kini dibatasi (8 gagal / 15 menit per IP, best-effort per instance) | F-03 (patched, residual); F-32 | VERIFIED |
| Paparan data sensitif | `/agents/status` publik membocorkan ringkasan output agent; `onError` mengembalikan teks exception | F-01, F-17 (patched) | VERIFIED |
| Izin akses file | Tidak ada endpoint unggah atau unduh file di server; lampiran diproses dalam memori | Tidak ada | VERIFIED |
| Pertahanan prompt injection | Memori dan persona Drive masuk system prompt tanpa penanda tidak tepercaya; pemindai rahasia hanya 5 pola. Model tanpa function calling membatasi dampak ke konten dan peracunan memori | F-15 | PARTIALLY VERIFIED |
| Keamanan integrasi pihak ketiga | Drive memakai scope penuh dan README meminta Editor; PAT GitHub luas. `execFileSync` Codi tanpa shell, input workflow lewat `env:` | F-20, F-21 | VERIFIED (kode); konfigurasi live BLOCKED |
| Audit logging | Tidak ada log login, tidak ada log perubahan pengaturan. Hanya `approvals.decided_at`, `agent_executions`, dan (setelah patch) kegagalan model di `llm_usage` | Belum ada | NOT IMPLEMENTED |
| Header keamanan | Tidak ada CSP, `X-Frame-Options`, HSTS, `nosniff`, `Referrer-Policy` | F-18 | VERIFIED |

## 3. Temuan keamanan yang diperbaiki di branch, dengan bukti

| Temuan | Sebelum | Sesudah | Bukti |
|---|---|---|---|
| F-01 `/agents/status` | `200` tanpa cookie | `401` | Repro `r1`; test `auth gate` |
| F-02 path substring | `/conversations/auth/messages` dan `DELETE /conversations/health` `200` tanpa cookie | `401` | Repro `r1`; test `auth gate` |
| F-03 brute force | 40 percobaan salah semua diproses | 8 diproses, sisanya `429` + `Retry-After`; password benar pun ditolak saat terkunci; klien lain tidak terdampak; login sukses mereset hitungan | Repro `r1`: `{"401":8,"429":32}`; test `login rate limit` |
| F-11 replay webhook | Approval ganda, status tertimpa, `taskId` asing = 500 | Replay diakui tanpa efek; `taskId` asing = 404 | Test `Codi webhook is idempotent` (SQL nyata di Postgres in-process) |
| F-10 (sebagian) keputusan ganda | SELECT lalu UPDATE tanpa kondisi | UPDATE bersyarat `status='pending'`; dua keputusan bersamaan, satu menang | Test `approval decision is race-safe` |
| F-16 key di URL | `?key=` | Header `x-goog-api-key`; URL diuji tanpa `key=` | Test `model gateway: bounded retry` |
| F-17 bocor exception | `err.message` ke klien | Pesan generik + `errorId` di produksi (`VERCEL=1` atau `NODE_ENV=production`) | Test `production errors do not leak` |

## 4. Risiko tersisa, urut prioritas

| # | Risiko | Mengapa belum diperbaiki | Langkah |
|---|---|---|---|
| 1 | **Approve tidak memiliki arti operasional (F-10)** dan digest tidak terikat ke SHA PR | Butuh keputusan owner; menyentuh operasi L3 (merge) | Keputusan A atau B di state audit bagian 8; bila merge otomatis, ikat approval ke `head_sha` dan verifikasi ulang sebelum merge |
| 2 | Scope Drive penuh + akses Editor (F-20) | Perubahan konfigurasi di luar kode | Folder memori read-only; satu file log terpisah yang boleh ditulis; scope tetap `drive` hanya bila tidak ada alternatif |
| 3 | PAT GitHub luas (F-21) | Perubahan konfigurasi | Fine-grained PAT satu repo, hanya Actions: write dan Contents: read |
| 4 | Rate limit login hanya per instance | Penyimpanan bersama butuh tabel baru | Bila ada tanda serangan: tabel `login_attempts` di Neon |
| 5 | Tanpa CSP dan header lain (F-18) | UI satu file memakai inline script/style; CSP ketat butuh nonce atau pemisahan aset | `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`, HSTS bisa langsung; CSP setelah refactor UI |
| 6 | Prompt injection via memori/lampiran (F-15) | Butuh desain memori (Phase 3) | Bungkus konten tak tepercaya, jangan taruh di system prompt, tambah verifikasi sebelum menyimpan memori |
| 7 | Sesi tanpa revokasi (F-19) | Butuh penyimpanan sesi | Tabel sesi kecil atau `session_version` di `app_settings` yang ikut ditandatangani |
| 8 | Tanpa audit log | Fitur baru | Tabel `audit_events` aditif (login, ubah key, approval, dispatch) |
| 9 | Webhook tanpa timestamp | Butuh perubahan runner dan GitHub secret | Tambah `x-codi-timestamp` ikut ditandatangani, tolak > 5 menit |
| 10 | Sebagian handler masih mengembalikan `err.message` mentah (`app.ts` baris 128, 222, 332, 342, 399, 496). Semuanya di balik sesi owner kecuali baris 128 di jalur login (publik), yang hanya mengungkap bahwa `SESSION_SECRET` belum dikonfigurasi | Disengaja sebagai diagnostik untuk satu owner; dampak rendah | Ganti dengan pesan generik + `errorId` bila aplikasi pernah dipakai lebih dari satu orang |

## 5. Syarat sebelum deploy branch (gerbang L3)

1. Tinjauan independen atas diff (`git diff main..audit/p0-hardening`), idealnya Kei atau manusia lain, fokus: urutan middleware, jalur retry, SQL di `db/client.ts`.
2. Uji di staging (bukan produksi): login benar dan salah, `/agents/status` tanpa cookie, satu chat biasa, satu chat dengan pencarian web, satu run Codi sampai callback, satu keputusan approval.
3. Pastikan `x-forwarded-for`/`x-vercel-forwarded-for` terisi di Vercel (dasar kunci rate limit); bila kosong, semua klien berbagi kunci `unknown`.
4. Rencana rollback: deploy ulang commit `d39541c` (baseline). Tidak ada migrasi database dalam branch ini, jadi rollback kode tidak membutuhkan perubahan data.
5. Persetujuan eksplisit owner. Tidak ada deploy yang dilakukan dalam audit ini.
