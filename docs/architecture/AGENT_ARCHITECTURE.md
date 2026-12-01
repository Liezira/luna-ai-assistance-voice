# AGENT ARCHITECTURE

Tanggal: 2026-11-30. Dokumen ini membedakan **IMPLEMENTED**, **PARTIAL**, dan **PLANNED**. Bukti agent per agent ada di `docs/audit/AGENT_INTEGRATION_MATRIX.md`; format kontrak di `AGENT_CONTRACT_STANDARD.md`.

## 1. Kondisi saat ini (IMPLEMENTED / PARTIAL)

Pola: **hub-and-spoke** dengan Luna Core sebagai supervisor tunggal. Agent tidak saling memanggil.

```mermaid
flowchart TD
  U[Owner] --> CHAT["/api/v1/chat"]
  CHAT -->|regex| R{Pemilih jalur}
  R -->|"ingat:"| LEARN[Quick learn -> LEARNING_LOG.md]
  R -->|perintah codi| CODI[Codi: workflow_dispatch]
  R -->|frasa audit| AUDIT[1 panggilan LLM + snapshot]
  R -->|>= 2 nama agent| PIPE[Pipeline tetap]
  R -->|lainnya| SINGLE[1 panggilan LLM + persona opsional]
  PIPE --> S1["Tahap 1 paralel: Aria, Ray, Kei"]
  S1 --> S2[Tahap 2: Ayling]
  S2 --> S3[Tahap 3: Izumi]
  CODI --> GHA[GitHub Actions -> draft PR]
  GHA -->|callback HMAC| APPR[Approval row]
  APPR -->|owner Approve| DONE["task = succeeded (tanpa merge)"]
```

| Aspek | Status |
|---|---|
| Satu supervisor (Luna Core) | IMPLEMENTED |
| Pemilihan jalur | PARTIAL: regex, bukan klasifikasi intent |
| Eksekusi paralel (3 agent) dan berurutan (2 agent) | IMPLEMENTED |
| Teruskan konteks antar agent | PARTIAL: gabungan string tanpa skema |
| Jejak eksekusi per langkah (`agent_executions`) | PARTIAL: per langkah, tanpa korelasi ke chat biasa |
| Penanganan kegagalan | PARTIAL setelah patch: gagal terisolasi, pipeline berhenti bila perlu; belum ada cancel atau resume |
| Validator hasil | NOT IMPLEMENTED |
| Penegakan izin tool | NOT IMPLEMENTED |
| Agent memanggil tool | NOT IMPLEMENTED (tidak ada function calling) |
| Gerbang Kei sebelum perubahan Codi | NOT IMPLEMENTED |
| Ray menantang rencana Ayling | NOT IMPLEMENTED (Ray berjalan sebelum Ayling) |
| Nia, Akari sebagai agent | NOT IMPLEMENTED (hanya persona) |

## 2. Arsitektur target (PLANNED)

Tetap hub-and-spoke dan tetap modular monolith. Tiga perubahan struktural, tanpa infrastruktur baru:

```mermaid
flowchart TD
  IN[Permintaan owner] --> INTENT["Intent + risiko (rule-based dulu)"]
  INTENT --> PLAN[Selector: agent minimum dari capabilities]
  PLAN --> RUN[Run record di Neon: tasks + agent_executions]
  RUN --> A1[Agent dgn kontrak]
  A1 --> VAL[Validator skema + bukti]
  VAL -->|gagal| RETRY[Retry terbatas atau degrade]
  VAL -->|lolos| NEXT{Langkah berikut?}
  NEXT -->|ya| A1
  NEXT -->|aksi L2/L3| GATE[Kei review + approval owner]
  GATE --> TOOL[invokeTool: cek kontrak]
  NEXT -->|selesai| OUT[Hasil + trace ke owner]
```

Urutan referensi untuk tugas rekayasa: **Aria** (fakta) dan **Ayling** (rencana) lebih dulu, **Ray** menantang rencana, **Codi** mengimplementasikan hanya spesifikasi yang disetujui, **Kei** menjadi gerbang sebelum PR dibuka, **Izumi** menulis dokumentasi dari hasil nyata. Nia dan Akari masuk hanya jika permintaan menyentuh UI/UX atau nilai bisnis. Aturan jumlah: maksimal 3 agent per permintaan kecuali owner meminta lebih.

Run yang bisa melewati batas durasi serverless dijalankan sebagai **job** (lihat `LUNA_WORKFLOW_ENGINE`, Phase 4), bukan di dalam satu request HTTP. Saat ini pipeline 5 panggilan berurutan berpotensi sampai 3 x 55 detik di worst case (F-26).

## 3. Tinjauan kompleksitas

Catatan: bagian ini ditulis oleh penulis dokumen sebagai tantangan atas rancangan sendiri. Agent Ray **tidak** dipanggil (mekanisme eksekusinya tidak tersedia di lingkungan audit).

| Usulan | Tantangan | Keputusan |
|---|---|---|
| Kontrak penuh dengan JSON Schema untuk 8 agent | Untuk satu pemilik, 8 skema bisa berlebihan | Mulai satu amplop output bersama + validator; skema khusus per agent hanya jika dibutuhkan (S3) |
| Selector berbasis `capabilities` | Regex longgar hari ini sudah "bekerja" | Tetap dipilih: biaya salah pilih (STRONG + 5 panggilan) lebih mahal daripada tabel kata kunci yang lebih ketat |
| Message bus / antrean agent-ke-agent | Tidak ada kebutuhan terbukti | **Ditolak.** Orchestrator tetap satu-satunya penghubung |
| Redis / broker / VPS untuk job | Belum ada beban yang membutuhkan | **Ditolak untuk saat ini.** Cek dulu: Neon sebagai antrean (`SELECT ... FOR UPDATE SKIP LOCKED`) + GitHub Actions/Vercel Cron sebagai pemicu |
| Fallback model otomatis berbayar | Bertentangan dengan keputusan baseline owner (fallback gratis saja) | Tidak diusulkan; retry terbatas ke model yang sama sudah masuk patch |
| Mengganti Hono/Neon/Vercel | Tidak ada masalah yang diselesaikan | Tidak diusulkan |

## 4. Risiko arsitektur yang tersisa

1. Tanpa function calling, "agent" hanyalah prompt berbeda pada model yang sama. Nilai tambah multi-agent bergantung pada urutan dan validasi, bukan jumlah panggilan.
2. Prompt persona hidup di Drive dan dipotong 1.800 karakter; versi persona tidak tercatat per eksekusi. Kontrak menambah `prompt.sha256` agar hasil bisa dikaitkan ke versi prompt.
3. Biaya: model STRONG dipakai untuk semua panggilan agent; anggaran owner Rp50.000/bulan hanya dipantau, tidak ditegakkan (F-25).
