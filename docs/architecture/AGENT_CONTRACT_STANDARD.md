# AGENT CONTRACT STANDARD

Status: **PLANNED** (desain; belum ada kode). Tanggal: 2026-11-30.
Tujuan: satu kontrak untuk kedelapan agent yang memungkinkan model, prompt, tool, dan konfigurasi berbeda per agent tanpa mengubah orchestrator, dan yang bisa **ditegakkan oleh kode**, bukan hanya dibaca manusia. Alasan: `authorizedTools`, `executionMode`, dan `canParticipateInWorkflow` di `registry.ts` saat ini tidak dibaca kode mana pun (temuan F-27).

Prinsip: perluas `AGENT_REGISTRY` yang ada, jangan buat registry kedua. Tidak ada agent baru.

## 1. Definisi kontrak

```ts
export type PermissionLevel = "L0_READ" | "L1_GENERATE" | "L2_MODIFY" | "L3_SENSITIVE";
export type EvidenceClass = "VERIFIED" | "PARTIALLY_VERIFIED" | "UNVERIFIED" | "NOT_IMPLEMENTED" | "BLOCKED";

export interface AgentContract {
  agentId: "ayling" | "nia" | "izumi" | "akari" | "kei" | "aria" | "ray" | "codi";
  name: string;
  version: string;                 // semver; naik saat prompt, model, tool, atau skema berubah
  mission: string;                 // satu kalimat
  responsibilities: string[];
  capabilities: string[];          // tag yang dipakai selector, mis. "security_review", "web_research"

  model: { tier: "FAST" | "STRONG"; modelEnvKey?: string; temperature: number; maxOutputTokens: number };
  prompt: { source: "drive" | "repo"; ref: string; maxChars: number; sha256?: string };

  tools: { allowed: ToolId[]; disallowed: ToolId[] };   // default deny: yang tak tercantum di allowed ditolak
  permissionLevel: PermissionLevel;                     // level tertinggi yang boleh dicapai agent ini
  requiresApprovalFor: ToolId[];                        // selalu L3 atau aksi eksternal

  context: { required: ContextKey[]; optional: ContextKey[]; maxInputTokens: number };
  input: JsonSchema;                                    // lihat bagian 2
  output: JsonSchema;                                   // lihat bagian 3

  execution: { timeoutMs: number; maxRetries: number; retryOn: Array<"5xx" | "timeout" | "schema_violation"> };
  onError: "fail_step" | "skip_step" | "degrade_with_note";  // perilaku orchestrator saat agent gagal
  runsAfter?: AgentId[];                                // dependensi urutan (mis. ray setelah ayling)
}
```

`ToolId` adalah daftar tertutup: `drive_memory_read`, `drive_memory_append`, `web_search_grounding`, `repo_read`, `github_draft_pr`, `github_merge`, `notify_owner`, `db_read`, `db_write`. Tool yang tidak ada di daftar tidak bisa dideklarasikan.

## 2. Skema input (amplop tugas)

```json
{
  "type": "object",
  "required": ["traceId", "taskId", "objective", "requestedBy"],
  "properties": {
    "traceId": {"type": "string"},
    "taskId": {"type": "string"},
    "objective": {"type": "string", "maxLength": 4000},
    "constraints": {"type": "array", "items": {"type": "string"}},
    "context": {"type": "object", "description": "Hanya kunci yang dideklarasikan di contract.context"},
    "upstream": {
      "type": "array",
      "items": {"type": "object", "required": ["agentId", "executionId", "status"],
        "properties": {"agentId": {}, "executionId": {}, "status": {"enum": ["succeeded", "failed"]}, "summary": {"type": "string"}}}
    },
    "untrustedContent": {"type": "array", "description": "Dokumen, isi repo, hasil web. Selalu dibungkus penanda tidak tepercaya.", "items": {"type": "object", "required": ["source", "text"]}}
  }
}
```

Aturan: `untrustedContent` tidak pernah digabung ke system prompt. Ia masuk sebagai bagian pesan user dengan pembungkus tetap: `<untrusted source="...">...</untrusted>` dan instruksi sistem bahwa isi di dalamnya adalah data, bukan perintah (menjawab F-15).

## 3. Skema output (amplop hasil)

```json
{
  "type": "object",
  "required": ["agentId", "executionId", "traceId", "status", "summary", "findings", "confidence"],
  "properties": {
    "status": {"enum": ["succeeded", "failed", "needs_clarification"]},
    "summary": {"type": "string", "maxLength": 1200},
    "findings": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "claim", "evidenceClass"],
        "properties": {
          "id": {"type": "string"},
          "claim": {"type": "string"},
          "evidenceClass": {"enum": ["VERIFIED", "PARTIALLY_VERIFIED", "UNVERIFIED", "NOT_IMPLEMENTED", "BLOCKED"]},
          "evidenceRefs": {"type": "array", "items": {"type": "string"}},
          "severity": {"enum": ["P0", "P1", "P2", "P3"]}
        }
      }
    },
    "proposedActions": {"type": "array", "items": {"type": "object", "required": ["tool", "args", "permissionLevel"]}},
    "confidence": {"type": "number", "minimum": 0, "maximum": 1},
    "usage": {"type": "object", "properties": {"inputTokens": {}, "outputTokens": {}, "latencyMs": {}, "modelId": {}}}
  }
}
```

Aturan validator (bagian 7.4 direktif): (1) skema valid; (2) setiap `VERIFIED` wajib punya minimal satu `evidenceRefs`; (3) `proposedActions` dengan level L2/L3 tidak dieksekusi langsung, hanya dicatat ke tabel approval atau task; (4) satu percobaan ulang bila skema salah, lalu `failed`.

## 4. Pemetaan tingkat izin

| Level | Arti | Contoh tool | Perilaku |
|---|---|---|---|
| L0_READ | Baca saja | `drive_memory_read`, `repo_read`, `db_read`, `web_search_grounding` | Otomatis |
| L1_GENERATE | Hasilkan dokumen/rencana, tanpa efek samping | (keluaran teks) | Otomatis |
| L2_MODIFY | Ubah di lingkungan terisolasi | `github_draft_pr`, `drive_memory_append` | Otomatis hanya pada branch/folder terisolasi; dicatat |
| L3_SENSITIVE | Tak bisa dibalik atau keluar sistem | `github_merge`, `notify_owner` (pesan eksternal), `db_write` destruktif | **Selalu** lewat approval owner |

Penegakan: satu fungsi `invokeTool(agentId, toolId, args)` memeriksa `contract.tools` dan `permissionLevel` sebelum menjalankan apa pun. Agent LLM saat ini tidak punya function calling, jadi penegakan pertama kali dibutuhkan untuk `proposedActions` dan untuk Codi.

## 5. Kontrak contoh

Kei (gerbang kualitas, read-only):
```ts
{ agentId: "kei", version: "1.0.0",
  mission: "Menilai risiko keamanan dan kualitas sebuah perubahan sebelum diterima.",
  capabilities: ["security_review", "regression_review"],
  model: { tier: "STRONG", temperature: 0.15, maxOutputTokens: 900 },
  tools: { allowed: ["repo_read", "drive_memory_read"], disallowed: ["github_merge", "db_write", "notify_owner"] },
  permissionLevel: "L1_GENERATE", requiresApprovalFor: [],
  execution: { timeoutMs: 40000, maxRetries: 2, retryOn: ["5xx", "timeout", "schema_violation"] },
  onError: "fail_step", runsAfter: ["codi"] }
```

Aria (riset, read-only, satu-satunya dengan grounding):
```ts
{ agentId: "aria", version: "1.0.0", capabilities: ["web_research", "tech_evaluation"],
  tools: { allowed: ["web_search_grounding", "drive_memory_read"], disallowed: ["github_draft_pr", "github_merge", "notify_owner", "db_write"] },
  permissionLevel: "L0_READ", onError: "degrade_with_note" }
```

Codi (satu-satunya dengan efek samping):
```ts
{ agentId: "codi", version: "1.0.0", capabilities: ["implement_change"],
  tools: { allowed: ["repo_read", "github_draft_pr"], disallowed: ["github_merge", "db_write", "notify_owner"] },
  permissionLevel: "L2_MODIFY", requiresApprovalFor: ["github_merge"],
  execution: { timeoutMs: 600000, maxRetries: 1, retryOn: ["timeout"] },
  onError: "fail_step", runsAfter: ["ayling"] }
```
Catatan: Codi tidak boleh mendefinisikan ulang keputusan arsitektur. Kontraknya hanya menerima `objective` + spesifikasi yang sudah disetujui dari Ayling lewat `upstream`; bila spesifikasi tidak ada, status `needs_clarification`.

## 6. Jalur migrasi (kecil dan berurutan)

| Langkah | Perubahan | Risiko | Bukti selesai |
|---|---|---|---|
| S1 | Tambah field kontrak ke `AgentDefinition` dengan nilai default yang meniru perilaku hari ini | Rendah | Test: pipeline lama menghasilkan keluaran sama |
| S2 | Orchestrator membaca `runsAfter`, `onError`, `timeoutMs` dari kontrak (bukan hardcode) | Sedang | Test urutan dan penanganan gagal |
| S3 | Amplop output + validator; satu agent dulu (Kei), lalu lainnya | Sedang | Test skema valid/invalid, retry |
| S4 | `invokeTool` + penegakan izin; `proposedActions` masuk tabel approval | Sedang | Test: agent mencoba tool terlarang -> ditolak dan tercatat |
| S5 | Selector agent berbasis `capabilities` menggantikan regex | Sedang | Test: tugas UI memanggil Nia; tugas keamanan memanggil Kei |

Tidak ada migrasi database wajib untuk S1 sampai S3. S4 memakai tabel `approvals` dan `tasks` yang sudah ada (kolom `action_type` sudah teks bebas).

## 7. Yang sengaja tidak dilakukan

Tidak ada bus pesan antar agent, tidak ada agent memanggil agent langsung, tidak ada registry kedua, tidak ada framework agent pihak ketiga. Alasan: dengan 8 agent dan satu pemilik, hub-and-spoke lewat orchestrator sudah cukup, dan setiap lapisan tambahan harus dibuktikan kebutuhannya dulu.
