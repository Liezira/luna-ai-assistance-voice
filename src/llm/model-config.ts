export const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export const DEFAULT_MODELS = {
  fast: "gemini-3.5-flash-lite",
  strong: "gemini-3.8-flash",
  tts: "gemini-3.8-flash-tts"
} as const;

export interface ModelConfig {
  fastModel: string;
  strongModel: string;
  ttsModel: string;
  apiBaseUrl: string;
}

export function getModelConfig(): ModelConfig {
  return {
    fastModel: (process.env.GEMINI_MODEL_FAST || "").trim() || DEFAULT_MODELS.fast,
    strongModel: (process.env.GEMINI_MODEL_STRONG || "").trim() || DEFAULT_MODELS.strong,
    ttsModel: (process.env.GEMINI_TTS_MODEL || "").trim() || DEFAULT_MODELS.tts,
    apiBaseUrl: GEMINI_API_BASE_URL
  };
}
