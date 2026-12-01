# LUNA PERMISSION MATRIX

Tanggal: 2026-11-30. Dua tabel: **kondisi nyata hari ini** (dari kode) dan **target** (PLANNED, mengikuti `AGENT_CONTRACT_STANDARD.md`). Prinsip: least privilege, default deny, aksi L3 selalu lewat persetujuan owner.

Level: L0 baca saja, L1 hasilkan dokumen/rencana, L2 ubah terkendali di lingkungan terisolasi, L3 sensitif atau tak dapat dibalik (direktif 4.2).

## 1. Kondisi nyata hari ini

| Subjek | Kemampuan yang benar-benar ada | Ditegakkan oleh | Catatan |
|---|---|---|---|
| Owner (sesi login) | Semua endpoint | Gerbang auth `api.use("*")` + allowlist eksak (setelah patch) | Satu peran. Sebelum patch `/agents/status` publik |
| Publik tanpa sesi | `GET /health`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /webhooks/codi` (HMAC) | Allowlist eksak | Login dibatasi 8 gagal / 15 menit / IP |
| Agent LLM (Ayling, Izumi, Kei, Ray, Aria) | Hanya menghasilkan teks. Prompt persona dibaca dari Drive (read). Aria memakai Google Search grounding | Tidak ada tool, jadi tidak ada yang perlu ditegakkan; **tidak ada kode yang membaca `authorizedTools`** | Label `authorizedTools` di registry bersifat deskriptif |
| Nia, Akari | Hanya persona di satu panggilan chat | - | Bukan agent yang dipanggil |
| Codi | Memicu `workflow_dispatch` dan menerima callback. Runner: menulis `.codi/<task>.md`, push branch `feat/*`, buka **draft** PR | Branch guard dua sisi (`github-dispatch.ts`, `codi-runner.mjs`); HMAC callback; `GITHUB_TOKEN` workflow dengan `contents: write`, `pull-requests: write` | Tidak bisa merge dari kode Luna. PAT di Vercel (luas, F-21) dipakai untuk dispatch |
| Luna backend -> Drive | Baca folder memori, **tulis** `LEARNING_LOG.md` | Scope OAuth `drive` penuh + service account Editor | Lebih luas dari kebutuhan (F-20) |
| Luna backend -> Neon | Baca/tulis semua tabel | Satu kredensial | Tanpa role terpisah |
| Luna backend -> Gemini | `generateContent`, TTS, Voices | Satu API key (terenkripsi di DB) | Tanpa batas anggaran keras |
| Aksi "Approve" owner | Mengubah baris `approvals` dan `tasks` | Atomik setelah patch | **Tidak memicu aksi apa pun di GitHub**; task ditandai `succeeded` (F-10) |

## 2. Klasifikasi aksi saat ini

| Aksi | Level | Perilaku saat ini | Sesuai kebijakan? |
|---|---|---|---|
| Baca memori Drive, daftar percakapan, diagnostics | L0 | Otomatis, butuh sesi | Ya |
| Hasilkan balasan, dokumen, rencana | L1 | Otomatis | Ya |
| `ingat:` / tombol Ingat (append `LEARNING_LOG.md`) | L2 | Otomatis oleh perintah owner; tanpa pratinjau, tanpa undo, tanpa penghapusan | Sebagian: tidak bisa dibalik dari UI |
| Perintah `codi:` (branch + draft PR) | L2 | Otomatis pada branch `feat/*`; main tak tersentuh | Ya |
| Merge PR | L3 | **Tidak ada fitur**; Approve hanya mencatat | Tidak berlaku sampai ada keputusan owner |
| Ganti API key Gemini | L3 | Dilakukan dari UI oleh owner yang login, tanpa konfirmasi tambahan | Sebagian: pertimbangkan konfirmasi ulang password |
| Hapus percakapan | L3 (data) | `DELETE` langsung tanpa konfirmasi server | Sebagian |
| Kirim pesan eksternal, publikasi, transaksi | L3 | Tidak ada fitur | Tidak berlaku |

## 3. Matriks target (PLANNED)

`R` = baca, `W` = tulis di lingkungan terisolasi, `A` = hanya setelah approval owner, `-` = ditolak. Tool mengacu pada `ToolId` di kontrak.

| Agent | drive_memory_read | drive_memory_append | web_search_grounding | repo_read | github_draft_pr | github_merge | db_read | db_write | notify_owner | Level maks |
|---|---|---|---|---|---|---|---|---|---|---|
| Ayling | R | - | - | R | - | - | R | - | - | L1 |
| Nia | R | - | - | R | - | - | - | - | - | L1 |
| Izumi | R | W (log dokumentasi) | - | R | - | - | R | - | - | L2 |
| Akari | R | - | R | - | - | - | R | - | - | L1 |
| Kei | R | - | - | R | - | - | R | - | - | L1 |
| Aria | R | - | R | - | - | - | - | - | - | L0 |
| Ray | R | - | - | R | - | - | R | - | - | L1 |
| Codi | R | - | - | R | W | **A** | - | - | - | L2 (merge L3) |
| Luna Core (supervisor) | R | W (perintah owner) | via Aria | R | via Codi | via approval | R/W | W (record sendiri) | A | L2 |

Aturan turunan:
1. Agent riset (Aria) tidak boleh menerbitkan, mengirim pesan, atau mengubah data produksi (direktif bagian 11).
2. Codi tidak menerima akses integrasi lain secara otomatis; hanya `repo_read` dan `github_draft_pr`.
3. `github_merge` dan `notify_owner` selalu `A`, tanpa pengecualian per agent.
4. Konten dari repo, issue, dokumen, dan hasil web selalu `untrustedContent`; tidak pernah mengubah izin di tabel ini.
5. Setiap penolakan tool oleh `invokeTool` dicatat (agentId, toolId, traceId).
