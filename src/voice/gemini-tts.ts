import crypto from "node:crypto";
import { getAppSetting, recordLlmUsage, setAppSetting } from "../db/client.js";
import { getModelConfig } from "../llm/model-config.js";
import { geminiHeaders, resolveActiveGeminiKey } from "../llm/router.js";

export interface VoicePreset {
  id: string;
  label: string;
  description: string;
  voiceName: string;
  stylePrompt: string;
}

export const LUNA_VOICE_PRESETS: VoicePreset[] = [
  {
    id: "luna_warm",
    label: "Luna Warm (Default)",
    description: "Perempuan muda, hangat, lembut, dan natural untuk obrolan harian.",
    voiceName: "Kore",
    stylePrompt:
      "Speak in a warm, young Indonesian female voice. Sound gentle, calm, natural, and comforting like a thoughtful peer."
  },
  {
    id: "luna_bright",
    label: "Luna Cerah",
    description: "Perempuan muda, segar, ramah, dan sedikit lebih energik.",
    voiceName: "Aoede",
    stylePrompt:
      "Speak in a bright, young Indonesian female voice. Sound friendly, clear, upbeat, and pleasant to listen to."
  },
  {
    id: "luna_calm",
    label: "Luna Tenang",
    description: "Perempuan muda, tenang, pelan, dan fokus untuk diskusi mendalam.",
    voiceName: "Leda",
    stylePrompt:
      "Speak in a soothing, composed young Indonesian female voice. Sound unhurried, clear, and reassuring."
  }
];

export function stripTextForSpeech(rawText: string): string {
  // Hapus blok kode besar agar Luna tidak membacakan sintaks kode keras-keras
  let text = rawText.replace(/```[\s\S]*?```/g, " Aku sudah membuka detail file atau kodenya di panel samping ya. ");
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/\*([^*]+)\*/g, "$1");
  text = text.replace(/#{1,6}\s*/g, "");
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  text = text.replace(/\s+/g, " ").trim();
  return text.slice(0, 900);
}

function pcm16ToWavBase64(pcmBuf: Buffer, sampleRate = 24000, channels = 1): string {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]).toString("base64");
}

export async function getVoiceConfigState() {
  const [customId, customLabel] = await Promise.all([
    getAppSetting("luna_custom_voice_id").catch(() => null),
    getAppSetting("luna_custom_voice_label").catch(() => null)
  ]);
  return {
    ttsModel: getModelConfig().ttsModel,
    presets: LUNA_VOICE_PRESETS.map(({ id, label, description }) => ({ id, label, description })),
    customVoice: customId
      ? { configured: true, voiceId: customId, label: customLabel || "Custom Voice Luna" }
      : { configured: false, voiceId: null, label: null }
  };
}

export async function synthesizeLunaSpeech(params: {
  text: string;
  presetId?: string;
  traceId?: string;
}): Promise<{ ok: true; audioBase64: string; mimeType: string; voiceUsed: string } | { ok: false; fallbackBrowser: true; error: string }> {
  const start = Date.now();
  const requestId = params.traceId?.trim() || `tts_${crypto.randomUUID().slice(0, 8)}`;
  const { ttsModel, apiBaseUrl } = getModelConfig();
  const logTtsUsage = async (status: string, inputTokens = 0, outputTokens = 0) => {
    const estimatedCostIdr = Number((((inputTokens + outputTokens) / 1000) * 12).toFixed(2));
    await recordLlmUsage({
      id: `use_${crypto.randomUUID().slice(0, 8)}`,
      requestId,
      modelId: ttsModel,
      purpose: "tts",
      status,
      inputTokens,
      outputTokens,
      estimatedCostIdr,
      latencyMs: Date.now() - start
    }).catch(() => {});
  };

  const spokenText = stripTextForSpeech(params.text);
  if (!spokenText) {
    return { ok: false, fallbackBrowser: true, error: "Teks kosong untuk dibacakan." };
  }

  let apiKey: string;
  try {
    apiKey = await resolveActiveGeminiKey();
  } catch (err: any) {
    await logTtsUsage("error_key_unavailable");
    return { ok: false, fallbackBrowser: true, error: err?.message || "API key belum tersedia." };
  }
  let voiceName = "Kore";
  let stylePrompt = LUNA_VOICE_PRESETS[0].stylePrompt;

  if (params.presetId === "custom") {
    const customId = await getAppSetting("luna_custom_voice_id").catch(() => null);
    if (customId) {
      voiceName = customId;
      stylePrompt = "Speak naturally in warm, comfortable Indonesian.";
    }
  } else {
    const found = LUNA_VOICE_PRESETS.find((p) => p.id === params.presetId) || LUNA_VOICE_PRESETS[0];
    voiceName = found.voiceName;
    stylePrompt = found.stylePrompt;
  }

  const url = `${apiBaseUrl}/models/${encodeURIComponent(ttsModel)}:generateContent`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: geminiHeaders(apiKey),
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: `${stylePrompt}\n\nSay this naturally in Indonesian:\n${spokenText}` }]
          }
        ],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName }
            }
          }
        }
      }),
      signal: AbortSignal.timeout(25_000)
    });

    if (!res.ok) {
      await logTtsUsage(`error_${res.status}`);
      return {
        ok: false,
        fallbackBrowser: true,
        error: res.status === 429 ? "Kuota Gemini TTS penuh (429), turun ke suara browser." : `Gemini TTS HTTP ${res.status}`
      };
    }

    const data = (await res.json()) as any;
    const inputTokens = Number(data?.usageMetadata?.promptTokenCount || 0);
    const outputTokens = Number(data?.usageMetadata?.candidatesTokenCount || 0);
    const inline = data?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData?.data)?.inlineData;
    if (!inline?.data) {
      await logTtsUsage("error_empty", inputTokens, outputTokens);
      return { ok: false, fallbackBrowser: true, error: "Respon audio kosong dari Gemini TTS." };
    }

    await logTtsUsage("success", inputTokens, outputTokens);
    const rawMime = String(inline.mimeType || "audio/L16;rate=24000");
    if (rawMime.toLowerCase().includes("l16") || rawMime.toLowerCase().includes("pcm")) {
      const rateMatch = rawMime.match(/rate=(\d+)/i);
      const rate = rateMatch ? Number(rateMatch[1]) : 24000;
      const wavBase64 = pcm16ToWavBase64(Buffer.from(inline.data, "base64"), rate, 1);
      return { ok: true, audioBase64: wavBase64, mimeType: "audio/wav", voiceUsed: voiceName };
    }

    return { ok: true, audioBase64: inline.data, mimeType: rawMime, voiceUsed: voiceName };
  } catch (err: any) {
    await logTtsUsage(err?.name === "TimeoutError" ? "error_timeout" : "error_network");
    return { ok: false, fallbackBrowser: true, error: err?.message || "Gagal menghubungi Gemini TTS." };
  }
}

/**
 * Setup Custom Voice:
 * 1) Mode 'voice_id': langsung simpan voiceId hasil Google AI Studio (voice_... / voicekey_...)
 * 2) Mode 'design': buat custom voice via Gemini Voices API (POST /v1beta/voices) dari deskripsi prompt
 * 3) Mode 'upload': buat custom voice via Voice Replication dari file audio sampel + consent audio
 */
export async function setupCustomLunaVoice(params: {
  mode: "voice_id" | "design" | "upload";
  label?: string;
  voiceId?: string;
  designPrompt?: string;
  sampleAudioBase64?: string;
  sampleMimeType?: string;
  consentAudioBase64?: string;
  consentMimeType?: string;
}): Promise<{ ok: true; voiceId: string; label: string } | { ok: false; error: string }> {
  const label = (params.label || "Custom Voice Luna").trim().slice(0, 60);

  if (params.mode === "voice_id") {
    const cleanId = (params.voiceId || "").trim();
    if (!cleanId || cleanId.length < 4) {
      return { ok: false, error: "Masukkan Voice ID yang valid." };
    }
    await setAppSetting("luna_custom_voice_id", cleanId);
    await setAppSetting("luna_custom_voice_label", label);
    return { ok: true, voiceId: cleanId, label };
  }

  let apiKey: string;
  try {
    apiKey = await resolveActiveGeminiKey();
  } catch (err: any) {
    return { ok: false, error: err?.message || "API key belum tersedia." };
  }

  const endpoint = `${getModelConfig().apiBaseUrl}/voices`;
  let payload: Record<string, unknown>;

  if (params.mode === "design") {
    const prompt = (params.designPrompt || "").trim();
    if (prompt.length < 10) return { ok: false, error: "Deskripsi suara minimal 10 karakter." };
    payload = {
      displayName: label,
      voiceDesign: {
        prompt,
        sampleText: "Halo, aku Luna. Aku siap menemani dan membantu proyekmu hari ini dengan tenang."
      }
    };
  } else {
    if (!params.sampleAudioBase64) {
      return { ok: false, error: "Upload file audio sampel suara dulu ya (WAV/MP3/WebM)." };
    }
    payload = {
      displayName: label,
      voiceReplication: {
        referenceAudio: {
          mimeType: params.sampleMimeType || "audio/wav",
          data: params.sampleAudioBase64
        },
        ...(params.consentAudioBase64
          ? {
              consentAudio: {
                mimeType: params.consentMimeType || "audio/wav",
                data: params.consentAudioBase64
              }
            }
          : {})
      }
    };
  }

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: geminiHeaders(apiKey),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000)
    });
    const raw = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        error: `Gemini Voices API menolak (HTTP ${res.status}). Pastikan proyekmu mendukung Voices API atau tempel Voice ID manual dari Google AI Studio. Detail: ${raw.slice(0, 180)}`
      };
    }
    const json = JSON.parse(raw) as any;
    const createdId = json.name || json.voiceId || json.id;
    if (!createdId) {
      return { ok: false, error: "Voices API tidak mengembalikan voiceId." };
    }
    await setAppSetting("luna_custom_voice_id", String(createdId));
    await setAppSetting("luna_custom_voice_label", label);
    return { ok: true, voiceId: String(createdId), label };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Gagal membuat custom voice." };
  }
}
