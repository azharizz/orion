import { describe, expect, it } from "vitest";
import { MockSpeechToText } from "./MockSpeechToText";

describe("deterministic speech mock", () => {
  it("publishes permission, recording, model, partial, and final states", async () => {
    const speech = new MockSpeechToText();
    const statuses: string[] = [];
    speech.subscribe((state) => statuses.push(state.status));

    await speech.dispatch({ type: "request-permission" });
    await speech.dispatch({ type: "start-recording" });
    await speech.dispatch({ type: "stop-recording" });

    expect(statuses).toEqual([
      "requesting-permission",
      "ready-to-record",
      "recording",
      "stopping",
      "loading-model",
      "transcribing",
      "partial-transcript",
      "final-transcript",
    ]);
    expect(speech.getState().draft).toMatchObject({ source: "voice", editable: true, audioRetained: false });
    expect(speech.getState().draft.text).toContain("shared factor");
  });

  it("keeps permission denial recoverable and does not invent a transcript", async () => {
    const speech = new MockSpeechToText({ scenario: "permission-denied" });

    const state = await speech.dispatch({ type: "request-permission" });

    expect(state.status).toBe("error");
    expect(state.permission).toBe("denied");
    expect(state.error?.recoverable).toBe(true);
    expect(state.transcript).toBe("");
    expect(state.draft.audioRetained).toBe(false);
  });

  it("cancels without producing an evidence-like result", async () => {
    const speech = new MockSpeechToText();
    await speech.dispatch({ type: "start-recording" });

    const state = await speech.dispatch({ type: "cancel" });

    expect(state.status).toBe("cancelled");
    expect(state.transcript).toBe("");
    expect(state.draft.source).toBe("empty");
  });
});
