import { describe, expect, it } from "vitest";
import { BrowserSpeechToText, type BrowserSpeechRecognitionLike } from "./BrowserSpeechToText";

class FakeRecognition implements BrowserSpeechRecognitionLike {
  continuous = false;
  interimResults = false;
  lang = "";
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onresult: ((event: Parameters<NonNullable<BrowserSpeechRecognitionLike["onresult"]>>[0]) => void) | null = null;
  onerror: ((event: Parameters<NonNullable<BrowserSpeechRecognitionLike["onerror"]>>[0]) => void) | null = null;
  onend: (() => void) | null = null;

  start(): void { this.onstart?.(); }
  stop(): void { this.onend?.(); }
  abort(): void { this.onend?.(); }

  result(text: string, isFinal = false): void {
    const alternative = { transcript: text };
    const item = { isFinal, length: 1, 0: alternative };
    this.onresult?.({ resultIndex: 0, results: { length: 1, 0: item } } as never);
  }
}

describe("BrowserSpeechToText", () => {
  it("uses the browser speech boundary without loading a model and returns editable text", async () => {
    const recognition = new FakeRecognition();
    const speech = new BrowserSpeechToText({ recognitionFactory: () => recognition });

    await speech.dispatch({ type: "request-permission" });
    await speech.dispatch({ type: "prepare-model" });
    await speech.dispatch({ type: "start-recording" });
    recognition.result("A shared factor", true);
    await speech.dispatch({ type: "stop-recording" });

    expect(speech.getState()).toMatchObject({ status: "final-transcript", modelId: "browser-speech-recognition", transcription: "final" });
    expect(speech.getState().draft).toMatchObject({ text: "A shared factor", source: "voice", editable: true, audioRetained: false });
  });

  it("reports unsupported browsers without inventing a transcript", async () => {
    const speech = new BrowserSpeechToText({ recognitionFactory: () => undefined });

    const state = await speech.dispatch({ type: "request-permission" });

    expect(state.status).toBe("unsupported");
    expect(state.draft.text).toBe("");
    expect(state.error?.code).toBe("UNSUPPORTED_BROWSER");
  });

  it("keeps a permission or recognition error recoverable", async () => {
    const recognition = new FakeRecognition();
    const speech = new BrowserSpeechToText({ recognitionFactory: () => recognition });
    await speech.dispatch({ type: "request-permission" });
    await speech.dispatch({ type: "prepare-model" });
    await speech.dispatch({ type: "start-recording" });
    recognition.onerror?.({ error: "not-allowed" } as never);

    expect(speech.getState().status).toBe("error");
    expect(speech.getState().error?.recoverable).toBe(true);
    expect(speech.getState().draft.audioRetained).toBe(false);
  });
});
