/**
 * The production voice path runs Whisper in a local Worker after the learner
 * explicitly chooses voice. Raw microphone audio stays in the browser; only
 * the learner-editable transcript can cross the Orion boundary.
 */
export const DEFAULT_BROWSER_SPEECH_MODEL = "browser-speech-recognition";
export const WHISPER_TINY_MODEL = "onnx-community/whisper-tiny.en";
export const WHISPER_BASE_MODEL = "onnx-community/whisper-base.en";
export const DEFAULT_WHISPER_MODEL = "onnx-community/whisper-small.en";
export const WHISPER_MEDIUM_MODEL = "onnx-community/whisper-medium-ONNX";

export interface WhisperModelOption {
  modelId: string;
  label: string;
  qualityLabel: string;
  description: string;
  downloadLabel: string;
  experimental?: boolean;
  requiresConfirmation?: boolean;
}

/**
 * The catalog is intentionally explicit. The model itself is still fetched
 * lazily by the client Worker only after the learner chooses voice or a model.
 * Runtime byte progress is authoritative; these labels avoid pretending that
 * a repository size is the exact browser download size.
 */
export const WHISPER_MODEL_OPTIONS: readonly WhisperModelOption[] = [
  {
    modelId: WHISPER_TINY_MODEL,
    label: "Whisper Tiny",
    qualityLabel: "Fastest",
    description: "Smallest option for quick drafts on modest devices.",
    downloadLabel: "Smaller download",
  },
  {
    modelId: WHISPER_BASE_MODEL,
    label: "Whisper Base",
    qualityLabel: "Light",
    description: "A practical step up from Tiny without a large setup.",
    downloadLabel: "Moderate download",
  },
  {
    modelId: DEFAULT_WHISPER_MODEL,
    label: "Whisper Small",
    qualityLabel: "Balanced",
    description: "The default balance of transcript quality and browser cost.",
    downloadLabel: "Larger download",
  },
  {
    modelId: WHISPER_MEDIUM_MODEL,
    label: "Whisper Medium",
    qualityLabel: "Highest quality",
    description: "A much larger multilingual model for capable devices.",
    downloadLabel: "≈20.8 GB repository · actual browser files reported live",
    experimental: true,
    requiresConfirmation: true,
  },
] as const;

export function getWhisperModelOption(modelId: string): WhisperModelOption {
  return WHISPER_MODEL_OPTIONS.find((option) => option.modelId === modelId) ?? {
    modelId,
    label: "Custom Whisper model",
    qualityLabel: "Custom",
    description: "A custom local Whisper checkpoint.",
    downloadLabel: "Size reported during download",
  };
}

export type SpeechExecutionDevice = "webgpu" | "wasm";
export type SpeechDevicePreference = "auto" | SpeechExecutionDevice;

export type SpeechPermissionState = "unknown" | "requesting" | "granted" | "denied" | "unsupported";
export type SpeechRecordingState = "idle" | "recording" | "stopping" | "cancelled";
export type SpeechModelState = "not-loaded" | "loading" | "ready" | "unavailable";
export type SpeechTranscriptionState = "idle" | "transcribing" | "partial" | "final" | "cancelled" | "error";

export type SpeechSessionStatus =
  | "idle"
  | "requesting-permission"
  | "ready-to-record"
  | "recording"
  | "stopping"
  | "loading-model"
  | "transcribing"
  | "partial-transcript"
  | "final-transcript"
  | "cancelled"
  | "unsupported"
  | "error";

export type SpeechErrorCode =
  | "UNSUPPORTED_BROWSER"
  | "PERMISSION_DENIED"
  | "NO_MICROPHONE"
  | "MEDIA_RECORDER_FAILED"
  | "NO_AUDIO"
  | "AUDIO_DECODE_FAILED"
  | "WORKER_UNAVAILABLE"
  | "MISSING_DEPENDENCY"
  | "MODEL_LOAD_FAILED"
  | "TRANSCRIPTION_FAILED"
  | "EMPTY_TRANSCRIPT";

export interface SpeechError {
  code: SpeechErrorCode;
  message: string;
  recoverable: boolean;
}

export type SpeechDraftSource = "empty" | "typed" | "voice";

/**
 * The only output that can leave the speech boundary. It is deliberately text-only:
 * raw microphone data has no place in the learning/evidence contract.
 */
export interface SpeechDraft {
  text: string;
  source: SpeechDraftSource;
  editable: true;
  audioRetained: false;
}

export interface SpeechSessionState {
  status: SpeechSessionStatus;
  permission: SpeechPermissionState;
  recording: SpeechRecordingState;
  model: SpeechModelState;
  transcription: SpeechTranscriptionState;
  transcript: string;
  draft: SpeechDraft;
  modelId: string;
  device?: SpeechExecutionDevice;
  modelProgress?: number;
  modelLoadedBytes?: number;
  modelTotalBytes?: number;
  modelActiveFile?: string;
  error?: SpeechError;
}

export function createEmptySpeechDraft(): SpeechDraft {
  return { text: "", source: "empty", editable: true, audioRetained: false };
}

export function createTypedSpeechDraft(text: string): SpeechDraft {
  return { text, source: text.trim() ? "typed" : "empty", editable: true, audioRetained: false };
}

export function createVoiceSpeechDraft(text: string): SpeechDraft {
  return { text, source: text.trim() ? "voice" : "empty", editable: true, audioRetained: false };
}

export function responseTextFromSpeechDraft(draft: SpeechDraft): string {
  return draft.text.trim();
}

export function normalizeSpeechTranscript(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function createSpeechError(code: SpeechErrorCode, message: string, recoverable: boolean): SpeechError {
  return { code, message, recoverable };
}

export function createInitialSpeechState(modelId = DEFAULT_WHISPER_MODEL): SpeechSessionState {
  return {
    status: "idle",
    permission: "unknown",
    recording: "idle",
    model: "not-loaded",
    transcription: "idle",
    transcript: "",
    draft: createEmptySpeechDraft(),
    modelId,
  };
}
