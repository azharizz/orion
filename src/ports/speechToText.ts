import type { SpeechSessionState } from "../domain/speech";

export type SpeechToTextCommand =
  | { type: "request-permission" }
  | { type: "prepare-model" }
  | { type: "start-recording" }
  | { type: "stop-recording" }
  | { type: "cancel" }
  | { type: "retry" }
  | { type: "reset" };

export type SpeechToTextListener = (state: SpeechSessionState) => void;

/**
 * Replaceable client-side speech boundary. Implementations publish state and
 * return only editable text; they never expose microphone buffers or evidence.
 */
export interface SpeechToText {
  getState(): SpeechSessionState;
  subscribe(listener: SpeechToTextListener): () => void;
  dispatch(command: SpeechToTextCommand): Promise<SpeechSessionState>;
  dispose(): void;
}
