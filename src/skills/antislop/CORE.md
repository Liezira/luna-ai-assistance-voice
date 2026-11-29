# Anti-Slop Quality Gate (CORE)
1. **UI Visual:** Dilarang memakai gradien biru-ungu generik, neon glow tanpa fungsi, glassmorphism berlebihan, atau grid 3 kolom kartu ikon identik.
2. **Mobile Reflow:** Desain ulang tata letak per breakpoint, gunakan `min-w-0` pada flex/grid, cegah scroll horizontal, target sentuh minimal 44x44px.
3. **Copywriting:** Dilarang mengarang metrik palsu atau buzzword AI (*seamlessly, unleash, elevate, delve, game-changer, cutting-edge*). Jelaskan fungsi konkret.
4. **Komentar Kode:** Hapus banner ASCII dan komentar yang sekadar mengulang kode. Simpan hanya alasan non-jelas dan edge case.
5. **Aksesibilitas:** Wajib dukung keyboard, `:focus-visible`, status lengkap (`loading`, `empty`, `error`, `disabled`), dan kontras >= 4.5:1.
