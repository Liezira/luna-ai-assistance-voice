# LUNA WORKFLOW ENGINE (PHASE 4 DESIGN)

Status: **PLANNED (Desain Tahap F; belum diimplementasikan)**. Tanggal: 2026-12-01.
Prinsip: Menggunakan **Neon PostgreSQL sebagai antrean job** (`FOR UPDATE SKIP LOCKED`), tanpa Redis, tanpa broker pesan eksternal (RabbitMQ/SQS/Upstash), dan tanpa VPS berbayar sebelum ada bukti kebutuhan teknis yang terukur.

## 1. Masalah Kondisi Saat Ini
1. Tabel `tasks` hanya dipakai untuk Codi; status `running` dan kolom `attempts` tidak pernah digunakan (temuan F-24).
2. Pipeline multi-agent berjalan sinkron di dalam satu HTTP request Vercel serverless sehingga berisiko melebihi batas durasi fungsi (`maxDuration`, temuan F-26).
3. Tidak ada mekanisme retry per tahap, pembatalan (`cancel`), kelanjutan (`resume`), atau kedaluwarsa (`expired`).

## 2. State Machine & Skema Antrean (Neon)

### A. Status Resmi Job
`PENDING` -> `RUNNING` -> (`AWAITING_APPROVAL` -> `APPROVED` -> `RUNNING`) -> `COMPLETED` | `FAILED` | `CANCELLED` | `EXPIRED`

### B. Tabel Aditif (`workflow_jobs` dan `workflow_steps`)
```sql
CREATE TABLE IF NOT EXISTS workflow_jobs (
  id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('PENDING', 'RUNNING', 'AWAITING_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED')
  ),
  payload_json JSONB NOT NULL,
  checkpoint_json JSONB,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_workflow_jobs_claim
  ON workflow_jobs (status, run_after) WHERE status = 'PENDING';
```

### C. Klaim Job Atomik (`FOR UPDATE SKIP LOCKED`)
```sql
WITH next_job AS (
  SELECT id
  FROM workflow_jobs
  WHERE status = 'PENDING'
    AND run_after <= NOW()
    AND expires_at > NOW()
  ORDER BY created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
UPDATE workflow_jobs j
SET status = 'RUNNING',
    attempts = j.attempts + 1,
    locked_at = NOW(),
    locked_by = $1,
    updated_at = NOW()
FROM next_job
WHERE j.id = next_job.id
RETURNING j.*;
```

### D. Mekanisme Retry, Cancel, Resume, dan Expiry
- **Retry:** Jika tahap gagal sementara (5xx/timeout) dan `attempts < max_attempts`, job dikembalikan ke `PENDING` dengan backoff `run_after = NOW() + (attempts * INTERVAL '30 seconds')`. Jika habis, menjadi `FAILED`.
- **Cancel:** Owner memanggil `POST /api/v1/jobs/:id/cancel` yang mengubah `PENDING`/`AWAITING_APPROVAL` menjadi `CANCELLED`; worker mengecek status sebelum menyimpan hasil tahap.
- **Resume (Checkpoint):** Setiap tahap agen yang selesai menyimpan ringkasan ke `checkpoint_json`, sehingga jika worker terkena batas waktu serverless, eksekusi berikutnya melanjutkan dari tahap yang belum selesai (bukan mengulang dari awal).
- **Expired:** Sweeper ringan menandai job `PENDING`/`RUNNING` yang melewati `expires_at` (atau `locked_at` > 10 menit tanpa heartbeat) menjadi `EXPIRED` atau dikembalikan ke `PENDING`.

## 3. Opsi Runner di Stack Rp 0
1. **Trigger saat request / polling UI (Rp 0):** Endpoint `POST /api/v1/jobs/tick` (terproteksi sesi owner atau secret cron) memproses 1 langkah pendek (< 20 detik) per panggilan.
2. **GitHub Actions Scheduled Worker / `workflow_dispatch` (Rp 0 dalam kuota 2.000 menit/bulan):** Untuk tugas panjang (seperti Codi atau multi-agent lengkap > 60 detik) agar tidak terbentur batas durasi Vercel Hobby.

## 4. Pembenaran Kompleksitas dan Biaya
- **Biaya tambahan:** Rp 0 (menggunakan Neon PostgreSQL yang sudah ada).
- **Alasan menolak Redis / Upstash / VPS:** Throughput solo founder berada pada puluhan hingga ratusan job per hari (bukan ribuan per detik). PostgreSQL `FOR UPDATE SKIP LOCKED` bersifat ACID, tahan crash, mendukung checkpoint JSONB dalam satu transaksi, dan menghilangkan 1 komponen infrastruktur tambahan yang harus dipelihara.
- **Prasyarat Phase 5:** Task Manager, Kalender, dan Daily Briefing baru dibangun setelah Phase 3 (`memory_entries`) dan Phase 4 (`workflow_jobs`) aktif dan teruji.
