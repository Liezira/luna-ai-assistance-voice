# Panduan Pemisahan Hak Akses Google Drive Memory (D2)

Status: **Panduan Owner (L3, dilakukan manual oleh owner)**. Tanggal: 2026-12-01.
Tujuan: Memperkecil dampak temuan F-20 dengan memisahkan folder memori yang bersifat **read-only** dari satu file log (`LEARNING_LOG.md`) yang boleh ditulis oleh Service Account `luna-memory-bot`.

## Prinsip Keamanan
- Saat ini Service Account diberi peran **Editor** pada seluruh folder `Luna-Memory-MCP` (`1dAUas3epBuDb1Je5R9ufRtCaj57QdfsO`). Artinya bila kredensial bocor, seluruh file inti (`INDEX.md`, `DECISION_LOG.md`, `BRAND_VOICE.md`, `ACTIVE_PROJECTS.md`, dan 8 file `AGENTS/AGENT_*.md`) bisa diubah atau dihapus.
- Kode Luna (`src/memory/drive-memory.ts`) hanya membutuhkan izin tulis untuk satu file saja: `LEARNING_LOG.md`.

## Langkah Konfigurasi (Dilakukan Owner di Google Drive UI)
1. Buka Google Drive dan pilih folder `Luna-Memory-MCP` (`1dAUas3epBuDb1Je5R9ufRtCaj57QdfsO`).
2. Klik kanan folder -> **Share** -> cari email Service Account (`GOOGLE_SERVICE_ACCOUNT_EMAIL`, misalnya `luna-memory-bot@...iam.gserviceaccount.com`).
3. Ubah peran Service Account pada folder induk `Luna-Memory-MCP` dari **Editor** menjadi **Viewer** (Read-Only). Klik **Save**.
   - Secara otomatis, seluruh file inti (`INDEX.md`, `ACTIVE_PROJECTS.md`, `DECISION_LOG.md`, `BRAND_VOICE.md`) dan subfolder `AGENTS/` beserta 8 file `AGENT_*.md` ikut menjadi **Viewer (Read-Only)**.
4. Buka folder `Luna-Memory-MCP`, klik kanan khusus pada file **`LEARNING_LOG.md`** -> **Share**.
5. Ubah peran Service Account **hanya untuk file `LEARNING_LOG.md`** menjadi **Editor**. Klik **Save**.

## Verifikasi Setelah Perubahan
1. Buka Luna -> tab **Setup & Key** -> cek bagian **Drive Memory** (harus tetap `READY` karena baca `INDEX.md` memakai hak Viewer).
2. Kirim satu pesan `ingat: uji izin tulis setelah pemisahan akses Drive` di Luna -> harus berhasil menambahkan satu baris ke `LEARNING_LOG.md`.
3. Pastikan file lain (`INDEX.md`, `DECISION_LOG.md`, `AGENTS/AGENT_AYLING.md`) menunjukkan peran Service Account sebagai **Viewer** di panel Share Google Drive.

## Rencana Rollback
Jika terjadi galat izin tulis `403` pada `LEARNING_LOG.md`, kembalikan izin file `LEARNING_LOG.md` menjadi **Editor** (atau sementara pada folder induk jika diperlukan untuk debugging).
