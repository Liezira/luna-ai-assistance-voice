# AGENT INTEGRATION MATRIX

Tanggal: 2026-11-30. Sumber: `src/agents/registry.ts`, `src/agents/orchestrator.ts`, `src/app.ts`, `src/memory/drive-memory.ts`, `src/skills/*`, `scripts/codi-runner.mjs`. Referensi baris menunjuk ke baseline `d39541c`.

## 1. Batasan bukti

- Eksekusi agent nyata membutuhkan Gemini API key dan Google Drive (file `AGENTS/AGENT_*.md`). Keduanya **BLOCKED** di lingkungan audit.
- Uji "Callable" di bawah memakai `fetch` tiruan terhadap kode asli (`tests/p0-hardening.test.ts`). Itu membuktikan jalur kode dan penanganan kegagalan, **bukan** bahwa Gemini atau Drive menjawab dengan benar. Uji non-destruktif dengan satu agent sungguhan **tidak bisa dilakukan** di sini; langkahnya ada di bagian 5.
- Isi prompt agent di Drive **UNVERIFIED**. Yang bisa dibaca hanya 5 file `src/skills/<nama>/CORE.md` (akari, antislop, ayling, izumi, nia) dan metadata registry. Aria, Ray, Kei, dan Codi tidak punya `CORE.md`; definisinya hanya di registry dan (UNVERIFIED) file Drive.

## 2. Definisi level (dari direktif)

| Level | Arti | Syarat bukti yang saya pakai |
|---|---|---|
| 1 Defined | Punya prompt, identitas, peran | Ada file prompt atau entri registry berisi misi |
| 2 Registered | Ada di registry teknis dan bisa dipilih | Entri di `AGENT_REGISTRY` |
| 3 Callable | Sistem bisa memanggilnya lewat mekanisme eksekusi | Ada kode yang benar-benar membangun dan mengirim panggilan khusus agent itu, **dan** ada jalur masuk yang mencapainya |
| 4 Orchestrated | Ikut workflow multi-langkah dengan context passing, hasil terstruktur, tracking, penanganan gagal | Semua lima unsur ada |

Persona di dalam satu panggilan chat biasa (file persona dimasukkan ke system prompt) **tidak dihitung Callable**, sesuai aturan direktif.

## 3. Matriks

Simbol: Ya = VERIFIED di kode, Sebagian = PARTIALLY VERIFIED, Tidak = NOT IMPLEMENTED.

| Agent | Defined | Registered | Callable | Orchestrated | Level | Evidence |
|---|---|---|---|---|---|---|
| Ayling | Ya (`skills/ayling/CORE.md`; Drive UNVERIFIED) | Ya (`registry.ts`) | Ya, via Tahap 2 pipeline (`orchestrator.ts:135`, `invokeSingleSpecialist` agentId `ayling`) | Sebagian: konteks diteruskan sebagai teks, tracking di `agent_executions`, kegagalan ditangani setelah patch; tanpa skema output, tanpa validator, tanpa cancel | **3** | Test `orchestrator: one agent timing out...` |
| Nia | Ya (`skills/nia/CORE.md`) | Ya | **Tidak**: tipe `invokeSingleSpecialist` mengizinkan `nia`, tetapi tidak ada kode yang memanggilnya. Hanya persona di panggilan chat (`AGENT_TRIGGERS`, `drive-memory.ts:468`) | Tidak | **2** | Lima pemanggil `invokeSingleSpecialist` di baseline (baris 104, 112, 119, 135, 145): aria, ray, kei, ayling, izumi |
| Izumi | Ya (`skills/izumi/CORE.md` + `antislop`) | Ya | Ya, Tahap 3 pipeline (`orchestrator.ts:145`) | Sebagian (sama seperti Ayling) | **3** | Sama |
| Akari | Ya (`skills/akari/CORE.md`; Drive UNVERIFIED) | Ya | **Tidak** (sama seperti Nia) | Tidak | **2** | `registry.ts`; lima pemanggil di atas |
| Kei | Sebagian: registry + file Drive `AGENTS/AGENT_KEI.md` (UNVERIFIED); tidak ada `CORE.md` di repo | Ya | Ya, Tahap 1 paralel | Sebagian. **Peran quality gate independen: Tidak.** Kei berjalan paralel sebagai penganalisis teks atas objective user; tidak memblokir PR Codi atau perubahan apa pun | **3** | `orchestrator.ts:119-125` |
| Aria | Sebagian: registry + file Drive (UNVERIFIED); tanpa `CORE.md` | Ya | Ya, Tahap 1 paralel, satu-satunya yang memakai `webSearch: true` (Google Search grounding) | Sebagian | **3** | `orchestrator.ts:104-111` |
| Ray | Sebagian: registry + file Drive (UNVERIFIED); tanpa `CORE.md` | Ya | Ya, Tahap 1 paralel | Sebagian. **Peran penantang keputusan: secara struktural tidak aktif.** Ray berjalan paralel **sebelum** Ayling dan tidak pernah melihat output Ayling, jadi tidak bisa menantang rencananya | **3** | `orchestrator.ts:112-118` |
| Codi | Registry saja (`driveFile: null`, tanpa `CORE.md`; satu-satunya prompt adalah satu kalimat di `codi-runner.mjs:49`) | Ya | Ya di level kode: `dispatchCodiWorkflow` -> GitHub Actions. Eksekusi nyata **BLOCKED**. Pemicu: regex perintah eksplisit (`isExplicitCodiActionCommand`), bukan orchestrator | Sebagian: baris `tasks`, callback HMAC bertanda tangan, baris `approvals`. Bukan bagian pipeline multi-agent. Output hanya rencana Markdown + draft PR; tidak mengubah kode, tidak menjalankan test | **3** (runtime UNVERIFIED) | `github-dispatch.ts`, `codi-runner.mjs:33-92`, `.github/workflows/codi-worker.yml` |

Ringkasan: 5 agent di Level 3 (Ayling, Izumi, Kei, Aria, Ray) lewat satu pipeline tetap; Codi di Level 3 lewat jalur terpisah; Nia dan Akari di Level 2. **Belum ada agent di Level 4**, karena tidak ada hasil terstruktur dan tidak ada validator hasil.

## 4. Temuan khusus agent

| ID | Temuan | Dampak |
|---|---|---|
| A-1 | Pipeline tetap. Siapa yang berjalan tidak bergantung pada tugas: setiap pesan yang menyebut >= 2 nama agent menjalankan 5 panggilan LLM (3 paralel + 2 berurutan) dengan model STRONG. Direktif meminta "jumlah agent minimum". | Biaya dan latensi tidak proporsional |
| A-2 | Nia, Akari tidak pernah dipanggil sebagai agent. Permintaan UI/UX atau bisnis hanya mengubah persona satu panggilan. | Dua dari delapan agent tidak berfungsi sebagai agent |
| A-3 | Ray tidak bisa menantang keputusan Ayling (urutan eksekusi). Kei bukan gerbang kualitas untuk perubahan Codi. | Dua peran inti direktif (bagian 3.5, 3.7) tidak aktif |
| A-4 | `authorizedTools`, `canParticipateInWorkflow`, `executionMode` di registry tidak pernah dibaca. Saat ini tidak ada agent LLM yang memiliki tool (tanpa function calling), jadi enforcement belum diperlukan, tetapi label "authorized tools" menyesatkan. | Pernyataan izin tidak punya efek |
| A-5 | Output agent adalah teks bebas; `maxOutputTokens: 700` per agent; konteks antar agent berupa gabungan string. Tidak ada validator (bagian 7.4 direktif). | Tidak bisa diverifikasi mesin |
| A-6 | Snapshot audit internal mengklaim "implemented" untuk kemampuan yang sebagian atau belum ada (`orchestrator.ts:203-216`). | Diperbaiki di branch; lihat F-08 |
| A-7 | Prompt Drive dipotong 1.800 karakter (`drive-memory.ts:539`); isi di atas itu diam-diam hilang. | Persona panjang terpotong tanpa peringatan |
| A-8 | Pemicu Codi dan regex audit hidup di `registry.ts`, sedangkan regex pemicu persona hidup di `drive-memory.ts`. Dua tempat, dua gaya. | Utang teknis kecil |

Perubahan yang sudah masuk branch (`audit/p0-hardening`): kegagalan satu agent tidak lagi menjatuhkan seluruh run; semua agent tahap 1 gagal = pipeline berhenti tanpa memanggil Ayling/Izumi; kegagalan sebagian diteruskan eksplisit sebagai `[aria GAGAL: ...]` ke Ayling; hasil membawa `ok`, `degraded`, `skipped`.

## 5. Uji non-destruktif satu agent (siap dijalankan, belum dijalankan)

Prasyarat: `GEMINI_API_KEY` valid, tanpa `DATABASE_URL` agar tidak menulis ke Neon.

1. Pilih **Kei** (Level 3, read-only, tidak menulis apa pun di luar log).
2. Jalankan sekali:
   `npx tsx -e "import('./src/agents/orchestrator.ts').then(async m=>{const r=await m.invokeSingleSpecialist({traceId:'t1',agentId:'kei',stage:'probe',objective:'Sebutkan 3 risiko keamanan umum API Hono. Jawab maksimal 5 baris.',readOnly:true});console.log(r.status,r.latencyMs,r.output.slice(0,300))})"`
   (`invokeSingleSpecialist` perlu di-export; saat ini fungsi itu internal. Mengekspornya adalah perubahan satu kata.)
3. Lulus bila `status=succeeded`, latensi tercatat, output tidak kosong. Hanya jika lulus, uji agent berikutnya.
4. Hasilkan bukti: tempel `executionId` dan keluaran ke `LUNA_ENGINEERING_PROGRESS.md`.

## 6. Rekomendasi penyelarasan (tanpa membuat agent baru)

1. Tambah selector agent berbasis tugas sebelum pipeline: rule-based dulu (tabel kata kunci -> daftar agent), maksimal 3 agent per request kecuali diminta eksplisit. Sasaran: Level 3 stabil untuk 6 agent.
2. Jadikan Ray langkah **setelah** Ayling (menantang rencana), dan Kei langkah **sebelum** Codi membuka PR (gerbang). Dua perubahan urutan ini yang menghidupkan peran yang dijanjikan direktif.
3. Aktifkan Nia dan Akari lewat pemanggilan terarah (permintaan UI/UX dan evaluasi nilai fitur), memakai kontrak di `docs/architecture/AGENT_CONTRACT_STANDARD.md`.
4. Naikkan ke Level 4 hanya setelah ada skema output dan validator. Lihat `AGENT_ARCHITECTURE.md`.
