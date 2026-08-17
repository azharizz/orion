import type { SpeechDevicePreference, SpeechExecutionDevice } from "../../../domain/speech";

export interface DecodedSpeechAudio {
  samples: Float32Array;
  sampleRate: number;
}

export type WhisperWorkerRequest =
  | {
      type: "load-model";
      modelId: string;
      devicePreference: SpeechDevicePreference;
    }
  | {
      type: "transcribe";
      requestId: string;
      samples: Float32Array;
      sampleRate: number;
      language?: string;
    }
  | { type: "cancel"; requestId: string }
  | { type: "dispose" };

export type WhisperWorkerErrorCode =
  | "MISSING_DEPENDENCY"
  | "MODEL_LOAD_FAILED"
  | "TRANSCRIPTION_FAILED"
  | "WORKER_UNAVAILABLE";

export type WhisperWorkerResponse =
  | {
      type: "loading";
      modelId: string;
      device: SpeechExecutionDevice;
      progress?: number;
      loadedBytes?: number;
      totalBytes?: number;
      activeFile?: string;
    }
  | { type: "ready"; modelId: string; device: SpeechExecutionDevice }
  | { type: "partial"; requestId: string; text: string }
  | { type: "complete"; requestId: string; text: string }
  | { type: "cancelled"; requestId: string }
  | {
      type: "error";
      requestId?: string;
      code: WhisperWorkerErrorCode;
      message: string;
      recoverable: boolean;
    };
