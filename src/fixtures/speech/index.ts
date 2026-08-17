import { DEFAULT_WHISPER_MODEL, type SpeechError } from "../../domain/speech";

export type SpeechFixtureScenario =
  | "success"
  | "empty-transcript"
  | "permission-denied"
  | "unsupported-browser"
  | "model-error"
  | "worker-error"
  | "cancelled";

export interface SpeechFixture {
  scenario: SpeechFixtureScenario;
  modelId: string;
  partialTranscript: string;
  finalTranscript: string;
  permission: "granted" | "denied" | "unsupported";
  error?: SpeechError;
}

const modelId = DEFAULT_WHISPER_MODEL;

export const speechFixtures: Record<SpeechFixtureScenario, SpeechFixture> = {
  success: {
    scenario: "success",
    modelId,
    partialTranscript: "A shared factor can affect both outcomes",
    finalTranscript: "A shared factor can affect both outcomes, so I would compare the groups before deciding that one caused the other.",
    permission: "granted",
  },
  "empty-transcript": {
    scenario: "empty-transcript",
    modelId,
    partialTranscript: "",
    finalTranscript: "",
    permission: "granted",
    error: { code: "EMPTY_TRANSCRIPT", message: "No words were detected. You can type the teach-back instead.", recoverable: true },
  },
  "permission-denied": {
    scenario: "permission-denied",
    modelId,
    partialTranscript: "",
    finalTranscript: "",
    permission: "denied",
    error: { code: "PERMISSION_DENIED", message: "Microphone access was denied. You can type the teach-back instead.", recoverable: true },
  },
  "unsupported-browser": {
    scenario: "unsupported-browser",
    modelId,
    partialTranscript: "",
    finalTranscript: "",
    permission: "unsupported",
    error: { code: "UNSUPPORTED_BROWSER", message: "This browser cannot run local Whisper voice capture. You can type the teach-back instead.", recoverable: false },
  },
  "model-error": {
    scenario: "model-error",
    modelId,
    partialTranscript: "",
    finalTranscript: "",
    permission: "granted",
    error: { code: "MODEL_LOAD_FAILED", message: "Local Whisper could not start. Try again or type the teach-back.", recoverable: true },
  },
  "worker-error": {
    scenario: "worker-error",
    modelId,
    partialTranscript: "",
    finalTranscript: "",
    permission: "granted",
    error: { code: "TRANSCRIPTION_FAILED", message: "Local Whisper transcription failed. Your typed teach-back is still available.", recoverable: true },
  },
  cancelled: {
    scenario: "cancelled",
    modelId,
    partialTranscript: "",
    finalTranscript: "",
    permission: "granted",
  },
};

export const defaultSpeechFixture = speechFixtures.success;
