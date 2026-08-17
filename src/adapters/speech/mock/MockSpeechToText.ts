import {
  createEmptySpeechDraft,
  createInitialSpeechState,
  createVoiceSpeechDraft,
  type SpeechSessionState,
} from "../../../domain/speech";
import { defaultSpeechFixture, speechFixtures, type SpeechFixture, type SpeechFixtureScenario } from "../../../fixtures/speech";
import type { SpeechToText, SpeechToTextCommand, SpeechToTextListener } from "../../../ports/speechToText";

export interface MockSpeechToTextOptions {
  scenario?: SpeechFixtureScenario;
  fixture?: SpeechFixture;
}

/**
 * Deterministic rehearsal adapter. It models the same lifecycle as the Worker
 * adapter without opening a microphone, loading a model, or retaining audio.
 */
export class MockSpeechToText implements SpeechToText {
  private readonly fixture: SpeechFixture;
  private state: SpeechSessionState;
  private readonly listeners = new Set<SpeechToTextListener>();

  constructor(options: MockSpeechToTextOptions = {}) {
    this.fixture = options.fixture ?? speechFixtures[options.scenario ?? defaultSpeechFixture.scenario];
    this.state = createInitialSpeechState(this.fixture.modelId);
  }

  getState(): SpeechSessionState {
    return this.state;
  }

  subscribe(listener: SpeechToTextListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispatch(command: SpeechToTextCommand): Promise<SpeechSessionState> {
    switch (command.type) {
      case "request-permission":
        return this.requestPermission();
      case "prepare-model":
        return this.prepareModel();
      case "start-recording":
        return this.startRecording();
      case "stop-recording":
        return this.stopRecording();
      case "cancel":
        return this.cancel();
      case "retry":
        return this.retry();
      case "reset":
        return this.reset();
    }
  }

  dispose(): void {
    this.listeners.clear();
  }

  private emit(next: SpeechSessionState) {
    this.state = next;
    this.listeners.forEach((listener) => listener(this.state));
  }

  private patch(patch: Partial<SpeechSessionState>) {
    this.emit({ ...this.state, ...patch });
  }

  private async requestPermission(): Promise<SpeechSessionState> {
    if (this.fixture.permission === "unsupported") {
      this.emit({
        ...this.state,
        status: "unsupported",
        permission: "unsupported",
        error: this.fixture.error,
      });
      return this.state;
    }
    if (this.fixture.permission === "denied") {
      this.emit({
        ...this.state,
        status: "error",
        permission: "denied",
        transcription: "error",
        error: this.fixture.error,
      });
      return this.state;
    }
    this.patch({ status: "requesting-permission", permission: "requesting", error: undefined });
    this.patch({ status: "ready-to-record", permission: "granted", recording: "idle", transcription: "idle", error: undefined });
    return this.state;
  }

  private async startRecording(): Promise<SpeechSessionState> {
    if (this.state.permission !== "granted") {
      const permission = await this.requestPermission();
      if (permission.permission !== "granted") return this.state;
    }
    this.patch({
      status: "recording",
      recording: "recording",
      transcription: "idle",
      transcript: "",
      draft: createEmptySpeechDraft(),
      error: undefined,
    });
    return this.state;
  }

  private async prepareModel(): Promise<SpeechSessionState> {
    if (this.state.permission !== "granted") return this.state;
    this.patch({ status: "loading-model", model: "loading", modelProgress: 0, transcription: "idle", error: undefined });
    if (this.fixture.scenario === "model-error") return this.fail(this.fixture.error);
    this.patch({ status: "ready-to-record", model: "ready", modelProgress: 1, transcription: "idle", error: undefined });
    return this.state;
  }

  private async stopRecording(): Promise<SpeechSessionState> {
    if (this.state.recording !== "recording") return this.state;
    this.patch({ status: "stopping", recording: "stopping" });
    if (this.fixture.scenario === "cancelled") return this.cancel();

    if (this.state.model !== "ready") {
      this.patch({ status: "loading-model", model: "loading", modelProgress: 0 });
      if (this.fixture.scenario === "model-error") return this.fail(this.fixture.error);
    }
    this.patch({ status: "transcribing", model: "ready", modelProgress: 1, transcription: "transcribing" });
    if (this.fixture.scenario === "worker-error") return this.fail(this.fixture.error);
    if (this.fixture.scenario === "empty-transcript") return this.fail(this.fixture.error);

    const partial = this.fixture.partialTranscript;
    this.patch({ status: "partial-transcript", transcription: "partial", transcript: partial, draft: createVoiceSpeechDraft(partial) });
    const finalTranscript = this.fixture.finalTranscript.trim();
    this.patch({ status: "final-transcript", recording: "idle", transcription: "final", transcript: finalTranscript, draft: createVoiceSpeechDraft(finalTranscript), error: undefined });
    return this.state;
  }

  private async cancel(): Promise<SpeechSessionState> {
    this.patch({ status: "cancelled", recording: "cancelled", transcription: "cancelled", transcript: "", draft: createEmptySpeechDraft(), error: undefined });
    return this.state;
  }

  private async retry(): Promise<SpeechSessionState> {
    if (this.state.status === "unsupported") return this.state;
    return this.requestPermission();
  }

  private async reset(): Promise<SpeechSessionState> {
    this.state = createInitialSpeechState(this.fixture.modelId);
    this.emit(this.state);
    return this.state;
  }

  private async fail(error = this.fixture.error): Promise<SpeechSessionState> {
    this.emit({
      ...this.state,
      status: "error",
      recording: "idle",
      model: this.fixture.scenario === "model-error" ? "unavailable" : this.state.model,
      transcription: "error",
      transcript: "",
      draft: createEmptySpeechDraft(),
      error,
    });
    return this.state;
  }
}
