import { describe, expect, it } from "vitest";
import {
  createInitialSpeechState,
  createTypedSpeechDraft,
  createVoiceSpeechDraft,
  getWhisperModelOption,
  DEFAULT_WHISPER_MODEL,
  WHISPER_BASE_MODEL,
  WHISPER_MEDIUM_MODEL,
  WHISPER_MODEL_OPTIONS,
  WHISPER_TINY_MODEL,
  responseTextFromSpeechDraft,
} from "./speech";

describe("speech domain boundary", () => {
  it("starts idle with an unloaded local model and no audio output", () => {
    const state = createInitialSpeechState();

    expect(state).toMatchObject({
      status: "idle",
      permission: "unknown",
      recording: "idle",
      model: "not-loaded",
      transcription: "idle",
      transcript: "",
      modelId: DEFAULT_WHISPER_MODEL,
    });
    expect(state.draft).toEqual({ text: "", source: "empty", editable: true, audioRetained: false });
  });

  it("keeps typed input first-class and submits only editable text", () => {
    const draft = createTypedSpeechDraft("  typed teach-back  ");

    expect(draft).toEqual({ text: "  typed teach-back  ", source: "typed", editable: true, audioRetained: false });
    expect(responseTextFromSpeechDraft(draft)).toBe("typed teach-back");
  });

  it("turns a final voice result into an editable text-only draft", () => {
    const draft = createVoiceSpeechDraft("A local transcript");

    expect(draft.source).toBe("voice");
    expect(draft.editable).toBe(true);
    expect(draft.audioRetained).toBe(false);
    expect(responseTextFromSpeechDraft(draft)).toBe("A local transcript");
  });

  it("exposes the complete local Whisper catalog with Small as the default", () => {
    expect(WHISPER_MODEL_OPTIONS.map((option) => option.modelId)).toEqual([
      WHISPER_TINY_MODEL,
      WHISPER_BASE_MODEL,
      DEFAULT_WHISPER_MODEL,
      WHISPER_MEDIUM_MODEL,
    ]);
    expect(getWhisperModelOption(DEFAULT_WHISPER_MODEL)).toMatchObject({ qualityLabel: "Balanced" });
    expect(getWhisperModelOption(WHISPER_MEDIUM_MODEL)).toMatchObject({ experimental: true, requiresConfirmation: true });
  });
});
