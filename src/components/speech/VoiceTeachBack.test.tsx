/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ClientWhisperSpeechToText } from "../../adapters/speech/clientWhisper";
import { MockSpeechToText } from "../../adapters/speech/mock";
import { createInitialSpeechState, DEFAULT_WHISPER_MODEL, WHISPER_BASE_MODEL, WHISPER_MEDIUM_MODEL, type SpeechSessionState } from "../../domain/speech";
import type { SpeechToText, SpeechToTextCommand, SpeechToTextListener } from "../../ports/speechToText";
import { defaultSpeechFactory, VoiceTeachBack } from "./VoiceTeachBack";

let root: Root | undefined;
type SpeechScenario = NonNullable<ConstructorParameters<typeof MockSpeechToText>[0]>["scenario"];

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderVoice(scenario: SpeechScenario = "success") {
  return renderVoiceWithSpeech(new MockSpeechToText({ scenario }));
}

function renderVoiceWithSpeech(speech: SpeechToText, onRecordingStart?: () => void) {
  const mount = document.createElement("div");
  document.body.append(mount);
  const transcriptChanges: string[] = [];
  root = createRoot(mount);
  act(() => {
    root?.render(<VoiceTeachBack onChange={(value) => transcriptChanges.push(value)} onRecordingStart={onRecordingStart} speechFactory={() => speech} value="" />);
  });
  return { mount, speech, transcriptChanges };
}

class LoadingSpeechToText implements SpeechToText {
  private state: SpeechSessionState;
  private readonly listeners = new Set<SpeechToTextListener>();

  constructor(modelId = DEFAULT_WHISPER_MODEL) {
    this.state = createInitialSpeechState(modelId);
  }

  getState(): SpeechSessionState {
    return this.state;
  }

  subscribe(listener: SpeechToTextListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispatch(command: SpeechToTextCommand): Promise<SpeechSessionState> {
    if (command.type === "request-permission") {
      this.emit({ ...this.state, status: "ready-to-record", permission: "granted" });
    } else if (command.type === "prepare-model") {
      this.emit({ ...this.state, status: "loading-model", model: "loading", modelProgress: 0.5, modelLoadedBytes: 128_000_000, modelTotalBytes: 1_120_000_000, device: "wasm" });
      this.emit({ ...this.state, status: "ready-to-record", model: "ready", modelProgress: 1, device: "wasm" });
    } else if (command.type === "start-recording") {
      this.emit({ ...this.state, status: "recording", recording: "recording", permission: "granted" });
    } else if (command.type === "stop-recording") {
      this.emit({ ...this.state, status: "loading-model", model: "loading", modelProgress: 0.9, modelLoadedBytes: 248_000_000, modelTotalBytes: 1_120_000_000, device: "wasm" });
    }
    return this.state;
  }

  dispose(): void {
    this.listeners.clear();
  }

  finishModel(): void {
    this.emit({ ...this.state, status: "transcribing", model: "ready", modelProgress: 1, transcription: "transcribing", device: "wasm" });
  }

  private emit(next: SpeechSessionState): void {
    this.state = next;
    this.listeners.forEach((listener) => listener(this.state));
  }
}

class RejectingSpeechToText implements SpeechToText {
  private state = createInitialSpeechState();
  private readonly listeners = new Set<SpeechToTextListener>();

  getState(): SpeechSessionState {
    return this.state;
  }

  subscribe(listener: SpeechToTextListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispatch(command: SpeechToTextCommand): Promise<SpeechSessionState> {
    if (command.type === "request-permission") throw new Error("permission request failed");
    return this.state;
  }

  dispose(): void {
    this.listeners.clear();
  }
}

class DeferredRecordingSpeechToText implements SpeechToText {
  private state = createInitialSpeechState();
  private readonly listeners = new Set<SpeechToTextListener>();
  private resolveStart?: (state: SpeechSessionState) => void;

  getState(): SpeechSessionState {
    return this.state;
  }

  subscribe(listener: SpeechToTextListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispatch(command: SpeechToTextCommand): Promise<SpeechSessionState> {
    if (command.type === "request-permission") {
      this.emit({ ...this.state, status: "ready-to-record", permission: "granted" });
      return this.state;
    }
    if (command.type === "prepare-model") {
      this.emit({ ...this.state, status: "ready-to-record", model: "ready", modelProgress: 1, permission: "granted", device: "wasm" });
      return this.state;
    }
    if (command.type === "start-recording") {
      return new Promise((resolve) => {
        this.resolveStart = resolve;
      });
    }
    return this.state;
  }

  confirmRecording(): void {
    this.emit({ ...this.state, status: "recording", recording: "recording", permission: "granted", model: "ready" });
    this.resolveStart?.(this.state);
    this.resolveStart = undefined;
  }

  dispose(): void {
    this.listeners.clear();
  }

  private emit(next: SpeechSessionState): void {
    this.state = next;
    this.listeners.forEach((listener) => listener(this.state));
  }
}

async function click(mount: HTMLElement, label: string) {
  const button = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(label));
  expect(button, `button containing ${label}`).toBeDefined();
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
}

async function changeModel(mount: HTMLElement, modelId: string) {
  const select = mount.querySelector<HTMLSelectElement>("#speech-whisper-model");
  expect(select).toBeDefined();
  await act(async () => {
    if (select) {
      select.value = modelId;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await Promise.resolve();
  });
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("VoiceTeachBack", () => {
  it("keeps Client Whisper as the lazy default and exposes the expected model", () => {
    const speech = defaultSpeechFactory();

    expect(speech).toBeInstanceOf(ClientWhisperSpeechToText);
    expect(speech.getState().modelId).toBe(DEFAULT_WHISPER_MODEL);
    speech.dispose();
  });

  it("does not construct or download a model on page load, but prepares the selected model", async () => {
    const calls: Array<string | undefined> = [];
    const mount = document.createElement("div");
    document.body.append(mount);
    root = createRoot(mount);
    act(() => {
      root?.render(<VoiceTeachBack onChange={() => undefined} speechFactory={(options) => {
        calls.push(options?.modelId);
        return new LoadingSpeechToText(options?.modelId);
      }} value="" />);
    });

    expect(calls).toHaveLength(0);
    await changeModel(mount, WHISPER_BASE_MODEL);

    expect(calls).toEqual([WHISPER_BASE_MODEL]);
    expect(mount.textContent).toContain("Whisper is ready");
  });

  it("requires an explicit confirmation before preparing the experimental Medium model", async () => {
    const calls: Array<string | undefined> = [];
    const mount = document.createElement("div");
    document.body.append(mount);
    root = createRoot(mount);
    act(() => {
      root?.render(<VoiceTeachBack onChange={() => undefined} speechFactory={(options) => {
        calls.push(options?.modelId);
        return new LoadingSpeechToText(options?.modelId);
      }} value="" />);
    });

    await changeModel(mount, WHISPER_MEDIUM_MODEL);
    expect(calls).toHaveLength(0);
    expect(mount.textContent).toContain("Whisper Medium is an experimental choice");

    await click(mount, "Download Whisper Medium");
    expect(calls).toEqual([WHISPER_MEDIUM_MODEL]);
  });

  it("starts lazily, maps the mock transcript into the existing editor value, and exposes local-only copy", async () => {
    const { mount, transcriptChanges } = renderVoice();

    expect(mount.textContent).toContain("on-device Whisper");
    expect(mount.textContent).toContain("raw audio never leaves this device");
    expect(mount.textContent).not.toContain("browser's speech recognition");
    expect(mount.textContent).not.toContain("Microphone ready");
    await click(mount, "Use voice");
    await click(mount, "Start recording");
    await click(mount, "Stop recording");

    expect(mount.textContent).toContain("Transcript ready to edit");
    expect(transcriptChanges.at(-1)).toContain("shared factor");
    expect(transcriptChanges.at(-1)).toContain("compare the groups");
    expect(transcriptChanges.some((value) => /audio|microphone bytes/i.test(value))).toBe(false);
    expect(mount.textContent).toContain("Only the edited text is submitted");
  });

  it("does not start the mission timer callback until recording is confirmed", async () => {
    const speech = new DeferredRecordingSpeechToText();
    const timerStarts: string[] = [];
    const { mount } = renderVoiceWithSpeech(speech, () => timerStarts.push("recording"));

    await click(mount, "Use voice");
    await click(mount, "Start recording");
    expect(timerStarts).toHaveLength(0);

    await act(async () => {
      speech.confirmRecording();
      await Promise.resolve();
    });
    expect(timerStarts).toEqual(["recording"]);
  });

  it("renders rejected async speech operations instead of leaking an unhandled rejection", async () => {
    const { mount } = renderVoiceWithSpeech(new RejectingSpeechToText());

    await click(mount, "Use voice");

    expect(mount.textContent).toContain("Local Whisper voice operation failed: permission request failed");
    expect(mount.textContent).toContain("Typed teach-back remains available");
    expect(mount.textContent).toContain("Retry voice");
  });

  it("keeps typed fallback visible after a model error and supports retry/clear controls", async () => {
    const { mount, transcriptChanges } = renderVoice("model-error");

    await click(mount, "Use voice");

    expect(mount.textContent).toContain("Voice draft unavailable");
    expect(mount.textContent).toContain("type the teach-back");
    expect(mount.textContent).toContain("Retry voice");
    expect(mount.textContent).toContain("Type instead");
    expect(transcriptChanges).not.toContain(expect.stringContaining("microphone"));
  });

  it("reports unsupported browsers without disabling the voice-independent composer", async () => {
    const { mount } = renderVoice("unsupported-browser");

    await click(mount, "Use voice");

    expect(mount.textContent).toContain("On-device voice unavailable");
    expect(mount.textContent).toContain("Typed teach-back remains available");
    expect(mount.querySelector("button" + ":disabled")).toBeNull();
  });

  it("clears the editable draft explicitly without persisting audio state", async () => {
    const { mount, speech, transcriptChanges } = renderVoice();

    await click(mount, "Use voice");
    await click(mount, "Start recording");
    await click(mount, "Stop recording");
    await click(mount, "Clear draft");

    expect(transcriptChanges.at(-1)).toBe("");
    expect(speech.getState().draft.audioRetained).toBe(false);
    expect(mount.textContent).toContain("Voice is optional");
  });

  it("shows stable visible model progress and an explicit ready transition", async () => {
    const speech = new LoadingSpeechToText();
    const { mount } = renderVoiceWithSpeech(speech);

    await click(mount, "Use voice");
    await click(mount, "Start recording");
    await click(mount, "Stop recording");

    expect(mount.textContent).toContain("Downloading local Whisper");
    expect(mount.textContent).toContain("one continuous local setup step");
    expect(mount.textContent).toContain("Downloaded 248 MB / 1,120 MB");
    expect(mount.textContent).toContain("90%");
    expect(mount.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("90");
    expect(mount.querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext")).toContain("90%");

    await act(async () => {
      speech.finishModel();
      await Promise.resolve();
    });

    expect(mount.textContent).toContain("Local Whisper is ready");
    expect(mount.querySelector('[role="progressbar"]')).toBeNull();
  });
});
