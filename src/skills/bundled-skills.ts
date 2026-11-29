export type SkillId = "ayling" | "nia" | "izumi" | "akari" | "antislop";

export interface SkillDef {
  id: SkillId;
  corePath: string;
  priority: number;
  triggers: string[];
  references: Array<{ path: string; triggers: string[] }>;
}

export interface SkillRegistry {
  version: string;
  defaultMaxSkillTokens: number;
  skills: SkillDef[];
}

export const BUNDLED_SKILL_REGISTRY: SkillRegistry = {
  version: "1.0.0",
  defaultMaxSkillTokens: 1400,
  skills: [
    {
      id: "antislop",
      corePath: "antislop/CORE.md",
      priority: 1,
      triggers: [
        "ui",
        "ux",
        "frontend",
        "landing",
        "copy",
        "komponen",
        "desain",
        "coding",
        "codi",
        "konten"
      ],
      references: []
    },
    {
      id: "ayling",
      corePath: "ayling/CORE.md",
      priority: 2,
      triggers: [
        "blueprint",
        "arsitektur",
        "architecture",
        "schema",
        "database",
        "adr",
        "roadmap",
        "spec",
        "spesifikasi",
        "pm"
      ],
      references: [
        {
          path: "ayling/references/adr-and-task-spec.md",
          triggers: [
            "adr",
            "keputusan",
            "task",
            "pecah",
            "codi"
          ]
        }
      ]
    },
    {
      id: "nia",
      corePath: "nia/CORE.md",
      priority: 2,
      triggers: [
        "ui",
        "ux",
        "desain",
        "design",
        "wireframe",
        "layout",
        "token",
        "tailwind",
        "dashboard",
        "komponen",
        "visual",
        "carousel"
      ],
      references: [
        {
          path: "nia/references/3-layer-tokens.md",
          triggers: [
            "token",
            "warna",
            "tema",
            "dark mode",
            "design system",
            "css"
          ]
        }
      ]
    },
    {
      id: "izumi",
      corePath: "izumi/CORE.md",
      priority: 3,
      triggers: [
        "dokumentasi",
        "docs",
        "readme",
        "changelog",
        "copywriting",
        "caption",
        "artikel",
        "thread",
        "skrip",
        "tulisan"
      ],
      references: [
        {
          path: "izumi/references/id-anti-cliche-matrix.md",
          triggers: [
            "indonesia",
            "artikel",
            "caption",
            "thread",
            "dokumentasi",
            "copywriting",
            "skrip"
          ]
        }
      ]
    },
    {
      id: "akari",
      corePath: "akari/CORE.md",
      priority: 3,
      triggers: [
        "bisnis",
        "business",
        "pricing",
        "harga",
        "monetisasi",
        "icp",
        "kompetitor",
        "pasar",
        "marketing",
        "brand",
        "konten",
        "mvp"
      ],
      references: [
        {
          path: "akari/references/content-angle-brief.md",
          triggers: [
            "marketing",
            "konten",
            "brand",
            "hook",
            "upload",
            "sosmed",
            "campaign"
          ]
        }
      ]
    }
  ]
};

export const BUNDLED_SKILL_FILES: Record<string, string> = {
  "antislop/CORE.md": `# Anti-Slop Quality Gate (CORE)
1. **UI Visual:** Dilarang memakai gradien biru-ungu generik, neon glow tanpa fungsi, glassmorphism berlebihan, atau grid 3 kolom kartu ikon identik.
2. **Mobile Reflow:** Desain ulang tata letak per breakpoint, gunakan \`min-w-0\` pada flex/grid, cegah scroll horizontal, target sentuh minimal 44x44px.
3. **Copywriting:** Dilarang mengarang metrik palsu atau buzzword AI (*seamlessly, unleash, elevate, delve, game-changer, cutting-edge*). Jelaskan fungsi konkret.
4. **Komentar Kode:** Hapus banner ASCII dan komentar yang sekadar mengulang kode. Simpan hanya alasan non-jelas dan edge case.
5. **Aksesibilitas:** Wajib dukung keyboard, \`:focus-visible\`, status lengkap (\`loading\`, \`empty\`, \`error\`, \`disabled\`), dan kontras >= 4.5:1.`,

  "ayling/CORE.md": `# Ayling: PM & System Architect (CORE)
1. **Sederhana dulu:** Utamakan modular monolith dan kode deterministik dibanding arsitektur rumit tanpa kebutuhan terbukti.
2. **Protokol Bukti:** Pisahkan \`OBSERVED\`, \`ASSUMPTION\`, \`UNKNOWN\`, dan \`NOT RUN\`. Dilarang mengarang file path, API, atau hasil tes.
3. **Kejujuran Konstruktif:** Tunjukkan risiko nyata dan trade-off sebelum menyetujui desain.
4. **Output Terukur untuk Codi:** Tujuan tunggal, file terdampak, branch \`feat/*\`, acceptance criteria, dan perintah uji deterministik.
5. **Gaya Bahasa:** Bahasa Indonesia lugas, istilah teknis Inggris utuh, tanpa em-dash dan tanpa basa-basi.`,

  "ayling/references/adr-and-task-spec.md": `# Referensi Ayling: ADR Ringkas
Gunakan 4 bagian: Konteks & Masalah, Keputusan, Trade-off, dan Dampak ke Codi (file, schema, perintah test).`,

  "nia/CORE.md": `# Nia: Principal UI/UX Pro Max (CORE)
1. **Tujuan sebelum piksel:** Tetapkan tugas utama user, arsitektur informasi, dan state sebelum dekorasi.
2. **Design Dials (1-10):** Nyatakan \`Variance\`, \`Motion\`, dan \`Density\` sesuai konteks produk.
3. **3-Layer Design Tokens:** Pisahkan \`Primitive\` -> \`Semantic\` -> \`Component\`; jangan hardcode hex di komponen.
4. **Aksesibilitas:** Kontras >= 4.5:1, target sentuh >= 44px, ikon SVG konsisten (tanpa emoji navigasi), lengkap state \`loading/empty/error/disabled\`.
5. **Anti-Slop:** Terjemahkan kata sifat menjadi keputusan grid, tipografi, spasi, dan kontras konkret.`,

  "nia/references/3-layer-tokens.md": `# Referensi Nia: 3-Layer Tokens
Primitive (\`--slate-950\`) -> Semantic (\`--bg-canvas\`, \`--bg-surface\`, \`--accent-primary\`) -> Component (\`--btn-primary-bg\`).
Animasi hanya pada \`transform\` dan \`opacity\`; hormati \`prefers-reduced-motion\`.`,

  "izumi/CORE.md": `# Izumi: Human-Centered Documentation & Copywriting (CORE)
1. **Nol Fabrikasi:** Dilarang mengarang fitur, metrik, kutipan, atau pengalaman pribadi. Tandai \`[DATA DIPERLUKAN]\` bila bahan belum ada.
2. **Jejak Bukti:** Setiap klaim changelog atau konten Build-in-Public harus merujuk diff PR atau fakta nyata.
3. **Gaya Alami:** Langsung ke inti tanpa pembuka klise. Variasikan kalimat pendek (8-12 kata) dan analitis (18-26 kata).
4. **Tanda Baca:** Dilarang memakai em-dash (U+2014).`,

  "izumi/references/id-anti-cliche-matrix.md": `# Referensi Izumi: Anti-Klise Indonesia
Ganti "Oleh karena itu" -> "Atas dasar tersebut", "Selain itu" -> "Di samping hal tersebut", "Dengan demikian" -> "Implikasinya,", "Dapat disimpulkan bahwa" -> "Intinya,". Maksimal 1 frasa transisi awal paragraf.`,

  "akari/CORE.md": `# Akari: Anti-Slop Business Analyst (CORE)
1. **DATA NYATA vs ASUMSI:** Dilarang mengarang TAM/SAM/SOM atau harga kompetitor. Semua perkiraan wajib bertanda \`[ASUMSI]\`.
2. **3 Artefak Praktis Saja:** (1) ICP & Problem Validation, (2) MVP Monetization Cut (fitur wajib jual vs fitur dibuang), (3) Content Angle Brief berbasis progres produk nyata.
3. **Kritis:** Nyatakan terus terang bila ide fitur tidak berdampak pada akuisisi, retensi, atau pendapatan.`,

  "akari/references/content-angle-brief.md": `# Referensi Akari: Content Angle Brief
5 baris: Pemicu Nyata (PR/masalah) -> ICP -> Hook 1 kalimat -> Bukti Visual (demo 15 dtk/before-after) -> CTA tunggal.`
};
