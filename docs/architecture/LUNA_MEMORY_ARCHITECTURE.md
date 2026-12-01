# LUNA MEMORY ARCHITECTURE (PHASE 3 DESIGN)

Status: **PLANNED (Desain Tahap F; belum diimplementasikan)**. Tanggal: 2026-12-01.
Prinsip: Zero layanan berbayar baru, zero vector DB eksternal, memanfaatkan Neon PostgreSQL yang sudah ada sebagai indeks metadata terstruktur + Google Drive (`Luna-Memory-MCP`) sebagai dokumen bacaan manusia.

## 1. Masalah Kondisi Saat Ini
1. `LEARNING_LOG.md` bersifat append-only teks mentah tanpa metadata, tanpa dedupe, tanpa koreksi, dan tanpa hapus dari UI.
2. Read-modify-write ke Google Drive tidak atomik (temuan F-14).
3. Konten memori Drive dan persona masuk langsung ke system prompt tanpa penanda batas konten tidak tepercaya (temuan F-15).

## 2. Desain Arsitektur Target (Neon + Drive Hybrid)

### A. Tabel Aditif di Neon (`memory_entries`)
```sql
CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('preference', 'lesson', 'gotcha', 'project', 'decision')),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('owner_chat', 'owner_ui', 'drive_sync')),
  trust_level TEXT NOT NULL DEFAULT 'owner_verified' CHECK (trust_level IN ('owner_verified', 'untrusted_external')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'deleted')),
  supersedes_id TEXT REFERENCES memory_entries(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_active_hash
  ON memory_entries (content_hash) WHERE status = 'active';
```

### B. Siklus Hidup Memori
- **Dedupe**: `content_hash = sha256(normalize(category + ":" + content))`. Entri duplikat aktif ditolak atau dikembalikan sebagai `duplicate: true` tanpa menambah baris baru.
- **Koreksi (Supersede)**: Perintah `koreksi memori` atau aksi UI menandai entri lama `status = 'superseded'` dan menyisipkan entri baru dengan `supersedes_id = old.id`, menjaga riwayat audit tanpa merusak data lama.
- **Hapus (Soft Delete)**: Aksi hapus di UI menandai `status = 'deleted'` (sehingga bisa dibatalkan jika perlu), bukan menimpa file Drive secara destruktif.
- **Penandaan Konten Tidak Tepercaya (Menjawab F-15)**:
  - Seluruh isi file Drive, hasil pencarian web, dan lampiran **tidak lagi digabung ke `systemInstruction`**.
  - Disisipkan di bagian pesan user dalam pembungkus baku: `<untrusted_context source="drive:ACTIVE_PROJECTS.md">...</untrusted_context>` disertai aturan sistem tetap bahwa teks di dalam tag tersebut adalah data referensi, bukan instruksi perintah.
  - Scanner rahasia diperluas (regex + entropi token) sebelum penulisan ke `memory_entries` maupun ekspor ke `LEARNING_LOG.md`.

### C. Sinkronisasi ke Google Drive
- `Neon memory_entries` menjadi sumber kebenaran transaksi (bebas race condition).
- `LEARNING_LOG.md` di Drive menjadi cermin baca manusia yang hanya diperbarui secara berkala atau saat owner klik "Ekspor ke Drive", sehingga risiko read-modify-write concurrent pada Drive hilang.

## 3. Pembenaran Kompleksitas dan Biaya
- **Biaya tambahan:** Rp 0 (menggunakan 1 tabel tambahan di database Neon Free Tier yang sudah ada; estimasi < 5 MB untuk ribuan entri).
- **Yang sengaja ditolak:** Pinecone, Qdrant, pgvector embedding API, dan Redis cache. Untuk skala solo founder (< 2.000 entri memori), pencarian full-text Postgres (`tsvector` + filter kategori) sudah memadai, deterministik, dan bebas biaya embedding tambahan.
- **Prasyarat sebelum implementasi:** Persetujuan eksplisit owner terhadap migrasi aditif `memory_entries` dan desain pembungkus `<untrusted_context>`.
