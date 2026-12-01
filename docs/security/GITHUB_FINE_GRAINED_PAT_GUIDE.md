# Panduan Fine-Grained PAT GitHub Satu Repo (D3)

Status: **Panduan Owner (L3, dilakukan manual oleh owner)**. Tanggal: 2026-12-01.
Tujuan: Menutup temuan F-21 dengan mengganti Classic PAT (`repo` + `workflow` untuk seluruh repositori akun) menjadi **Fine-Grained Personal Access Token** yang hanya berlaku pada satu repositori target Codi dengan izin minimum.

## Izin Minimum yang Dibutuhkan Kode Luna
- `src/codi/github-dispatch.ts`: memicu `POST /repos/{owner}/{repo}/actions/workflows/codi-worker.yml/dispatches` (membutuhkan **Actions: Read and write**).
- `src/diagnostics/probes.ts` (C2): membaca `GET /repos/{owner}/{repo}/actions/workflows/codi-worker.yml` (tercakup oleh **Actions: Read and write**).
- `scripts/codi-runner.mjs` berjalan di dalam GitHub Actions memakai `GITHUB_TOKEN` bawaan workflow, bukan PAT Vercel.
- Merge PR otomatis **tidak diaktifkan** (keputusan owner D1 = B).

## Langkah Membuat dan Memasang Token (Dilakukan Owner)
1. Masuk ke GitHub -> **Settings** -> **Developer settings** -> **Personal access tokens** -> **Fine-grained tokens** -> **Generate new token**.
2. Isi konfigurasi berikut:
   - **Token name:** `luna-codi-dispatch-single-repo`
   - **Expiration:** 90 hari (jadwalkan rotasi berkala)
   - **Repository access:** pilih **Only select repositories** -> pilih hanya repo target (`Liezira/luna-ai-assistance-voice` atau repo target Codi Anda).
   - **Repository permissions:**
     - **Actions:** `Read and write` (wajib untuk `workflow_dispatch` dan probe diagnostik)
     - **Contents:** `Read-only` (opsional untuk verifikasi metadata branch/file)
     - **Metadata:** `Read-only` (otomatis dipilih GitHub)
     - **Pull requests:** `No access` (tidak diperlukan oleh server Vercel selama D1 = B)
3. Klik **Generate token** dan salin token (`github_pat_...`). Jangan pernah menempel token di chat, repo, atau dokumen.
4. Buka **Vercel Project Settings** -> **Environment Variables** -> perbarui `GITHUB_TOKEN` dengan token baru, lalu lakukan redeploy bila diizinkan.
5. Setelah verifikasi berhasil, hapus (revoke) Classic PAT lama di GitHub Settings.

## Verifikasi Setelah Rotasi
1. Panggil `GET /api/v1/diagnostics` dari sesi owner -> pastikan `githubCodi.ready === true` dan `httpStatus === 200`.
2. Uji satu perintah Codi non-destruktif pada branch `feat/*` untuk memastikan `workflow_dispatch` tetap menerima status `204`.

## Rencana Rollback
Simpan Classic PAT lama tetap aktif selama maksimal 15 menit saat transisi. Jika probe diagnostik mengembalikan `403`, periksa izin **Actions: Read and write** pada token baru sebelum mencabut token lama.
