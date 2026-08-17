import { describe, expect, it } from "vitest";
import type { SpeechToTextCommand } from "../../../ports/speechToText";
import { DEFAULT_WHISPER_MODEL, WHISPER_BASE_MODEL } from "../../../domain/speech";
import type { WhisperWorkerRequest, WhisperWorkerResponse } from "./whisperProtocol";
import { ClientWhisperSpeechToText } from "./WhisperSpeechToText";

class FakeWorker {
  readonly messages: WhisperWorkerRequest[] = [];
  onmessage: ((event: MessageEvent<WhisperWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  autoComplete = true;
  autoReady = true;
  failModelLoad = false;
  loadingEvents: Array<Extract<WhisperWorkerResponse, { type: "loading" }>> = [];
  readyDevice: "webgpu" | "wasm" = "wasm";

  postMessage(message: WhisperWorkerRequest): void {
    this.messages.push(message);
    if (message.type === "load-model") {
      queueMicrotask(() => {
        if (this.failModelLoad) {
          this.send({ type: "error", code: "MISSING_DEPENDENCY", message: "Install @huggingface/transformers before enabling local Whisper inference.", recoverable: false });
          return;
        }
        if (this.loadingEvents.length > 0) {
          this.loadingEvents.forEach((event) => this.send(event));
        } else {
          this.send({ type: "loading", modelId: message.modelId, device: "wasm", progress: 0.5 });
        }
        if (this.autoReady) this.send({ type: "ready", modelId: message.modelId, device: this.readyDevice });
      });
      return;
    }
    if (message.type === "transcribe" && this.autoComplete) {
      queueMicrotask(() => this.send({ type: "partial", requestId: message.requestId, text: "A shared factor" }));
      queueMicrotask(() => this.send({ type: "complete", requestId: message.requestId, text: "A shared factor changes both outcomes." }));
    }
  }

  terminate(): void {
    this.terminated = true;
  }

  send(message: WhisperWorkerResponse) {
    this.onmessage?.({ data: message } as MessageEvent<WhisperWorkerResponse>);
  }
}

class FakeRecorder {
  state: RecordingState = "inactive";
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onstop: (() => void) | null = null;

  start(): void {
    this.state = "recording";
  }

  stop(): void {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["temporary microphone bytes"], { type: "audio/webm" }) } as BlobEvent);
    this.onstop?.();
  }
}

type RecordingState = "inactive" | "recording";

function createHarness(worker: FakeWorker, options: { modelId?: string } = {}) {
  const track = { stop: () => undefined } as unknown as MediaStreamTrack;
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const recorder = new FakeRecorder();
  return new ClientWhisperSpeechToText({
    modelId: options.modelId,
    isSecureContext: () => true,
    mediaDevices: { getUserMedia: async () => stream },
    mediaRecorderFactory: () => recorder as unknown as MediaRecorder,
    workerFactory: () => worker as unknown as Worker,
    decodeRecordedAudio: async () => ({ samples: new Float32Array([0, 0.25, -0.1]), sampleRate: 16_000 }),
    maxRecordingMs: 10_000,
  });
}

async function settle() {
  await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("client Whisper speech adapter", () => {
  it("keeps microphone capture and inference behind the Worker, returning an editable transcript", async () => {
    const worker = new FakeWorker();
    const speech = createHarness(worker);
    const statuses: string[] = [];
    speech.subscribe((state) => statuses.push(state.status));

    await speech.dispatch({ type: "start-recording" });
    await speech.dispatch({ type: "stop-recording" });
    await settle();

    expect(statuses).toContain("recording");
    expect(statuses).toContain("loading-model");
    expect(statuses).toContain("transcribing");
    expect(statuses).toContain("partial-transcript");
    expect(speech.getState()).toMatchObject({ status: "final-transcript", transcription: "final", transcript: "A shared factor changes both outcomes." });
    expect(speech.getState().draft).toMatchObject({ source: "voice", editable: true, audioRetained: false });
    expect(worker.messages.map((message) => message.type)).toEqual(["load-model", "transcribe"]);
    expect(worker.messages[1]?.type === "transcribe" && worker.messages[1].samples).toBeInstanceOf(Float32Array);
    expect(JSON.stringify(speech.getState())).not.toContain("microphone bytes");
  });

  it("can prepare the model before recording so a cached model is ready for the next teach-back", async () => {
    const worker = new FakeWorker();
    const speech = createHarness(worker);

    await speech.dispatch({ type: "request-permission" });
    const state = await speech.dispatch({ type: "prepare-model" });

    expect(state).toMatchObject({ status: "ready-to-record", model: "ready", modelProgress: 1 });
    expect(worker.messages.map((message) => message.type)).toEqual(["load-model"]);
  });

  it("reports the isolated dependency when the Worker cannot load Transformers.js", async () => {
    const worker = new FakeWorker();
    worker.failModelLoad = true;
    const speech = createHarness(worker);

    await speech.dispatch({ type: "start-recording" });
    await speech.dispatch({ type: "stop-recording" });
    await settle();

    expect(speech.getState().status).toBe("error");
    expect(speech.getState().error).toMatchObject({ code: "MISSING_DEPENDENCY", recoverable: false });
    expect(speech.getState().error?.message).toContain("@huggingface/transformers");
  });

  it("keeps model loading monotonic across fallback, duplicate, and out-of-order callbacks", async () => {
    const worker = new FakeWorker();
    const speech = createHarness(worker);
    const modelId = speech.getState().modelId;
    worker.readyDevice = "wasm";
    worker.loadingEvents = [
      { type: "loading", modelId, device: "webgpu", progress: 0 },
      { type: "loading", modelId, device: "webgpu", progress: 0.56 },
      { type: "loading", modelId, device: "webgpu", progress: 0.2 },
      { type: "loading", modelId, device: "webgpu", progress: 0.56 },
      { type: "loading", modelId, device: "wasm", progress: 0 },
      { type: "loading", modelId, device: "wasm", progress: 0.86 },
      { type: "loading", modelId, device: "wasm", progress: 0.99 },
    ];
    const loadingStates: Array<{ progress: number | undefined; device: string | undefined }> = [];
    speech.subscribe((state) => {
      if (state.status === "loading-model") loadingStates.push({ progress: state.modelProgress, device: state.device });
    });

    await speech.dispatch({ type: "start-recording" });
    await speech.dispatch({ type: "stop-recording" });
    await settle();

    const progress = loadingStates.map((state) => state.progress ?? -1);
    expect(progress.every((value, index) => index === 0 || value >= progress[index - 1]!)).toBe(true);
    expect(progress.at(-1)).toBe(1);
    expect(progress.slice(0, -1).every((value) => value < 1)).toBe(true);
    expect(loadingStates.some((state) => state.device === "wasm" && state.progress === 0.56)).toBe(true);
    expect(speech.getState()).toMatchObject({ status: "final-transcript", model: "ready", device: "wasm", modelProgress: 1 });
  });

  it("keeps the light model below 100% until the Worker confirms readiness", async () => {
    const worker = new FakeWorker();
    worker.autoReady = false;
    worker.loadingEvents = [{ type: "loading", modelId: WHISPER_BASE_MODEL, device: "wasm", progress: 1 }];
    const speech = createHarness(worker, { modelId: WHISPER_BASE_MODEL });
    await speech.dispatch({ type: "request-permission" });
    const preparation = speech.dispatch({ type: "prepare-model" });

    await settle();

    expect(speech.getState()).toMatchObject({ status: "loading-model", model: "loading", modelId: WHISPER_BASE_MODEL, modelProgress: 0.99 });
    expect(speech.getState().modelProgress).toBeLessThan(1);

    worker.send({ type: "ready", modelId: WHISPER_BASE_MODEL, device: "wasm" });
    await preparation;

    expect(speech.getState()).toMatchObject({ status: "ready-to-record", model: "ready", modelId: WHISPER_BASE_MODEL, modelProgress: 1 });
  });

  it("finishes model preparation when permission has not been requested yet", async () => {
    const worker = new FakeWorker();
    const speech = createHarness(worker, { modelId: WHISPER_BASE_MODEL });

    const state = await speech.dispatch({ type: "prepare-model" });

    expect(state).toMatchObject({
      status: "ready-to-record",
      permission: "unknown",
      model: "ready",
      modelId: WHISPER_BASE_MODEL,
      modelProgress: 1,
    });
  });

  it("surfaces aggregate model bytes and keeps unknown totals honest", async () => {
    const worker = new FakeWorker();
    worker.autoReady = false;
    worker.loadingEvents = [
      { type: "loading", modelId: DEFAULT_WHISPER_MODEL, device: "wasm", progress: 0.25, loadedBytes: 2_000_000, totalBytes: 8_000_000, activeFile: "encoder.onnx" },
      { type: "loading", modelId: DEFAULT_WHISPER_MODEL, device: "wasm", loadedBytes: 5_000_000, activeFile: "decoder.onnx" },
    ];
    const speech = createHarness(worker);
    const preparation = speech.dispatch({ type: "prepare-model" });
    await settle();

    expect(speech.getState()).toMatchObject({ modelLoadedBytes: 5_000_000, modelTotalBytes: 8_000_000 });
    expect(speech.getState().modelActiveFile).toBe("decoder.onnx");
    await speech.dispatch({ type: "cancel" });
    await preparation;
  });

  it("sends the selected model to the Worker", async () => {
    const worker = new FakeWorker();
    const speech = new ClientWhisperSpeechToText({
      modelId: WHISPER_BASE_MODEL,
      isSecureContext: () => true,
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] } as unknown as MediaStream) },
      mediaRecorderFactory: () => new FakeRecorder() as unknown as MediaRecorder,
      workerFactory: () => worker as unknown as Worker,
    });

    await speech.dispatch({ type: "prepare-model" });

    expect(worker.messages[0]).toMatchObject({ type: "load-model", modelId: WHISPER_BASE_MODEL });
  });

  it("cancels model preparation by terminating the Worker", async () => {
    const worker = new FakeWorker();
    worker.autoReady = false;
    const speech = createHarness(worker);
    const preparation = speech.dispatch({ type: "prepare-model" });
    await settle();
    expect(speech.getState().status).toBe("loading-model");

    await speech.dispatch({ type: "cancel" });
    await preparation;

    expect(worker.terminated).toBe(true);
    expect(speech.getState()).toMatchObject({ status: "cancelled", model: "not-loaded" });
    expect(speech.getState().modelProgress).toBeUndefined();
  });

  it("ignores a stale Worker callback after the model load is reset", async () => {
    const worker = new FakeWorker();
    worker.autoReady = false;
    const speech = createHarness(worker);
    await speech.dispatch({ type: "start-recording" });
    await speech.dispatch({ type: "stop-recording" });
    await settle();
    expect(speech.getState().status).toBe("loading-model");

    const staleHandler = worker.onmessage;
    await speech.dispatch({ type: "reset" });
    staleHandler?.({ data: { type: "ready", modelId: speech.getState().modelId, device: "wasm" } } as MessageEvent<WhisperWorkerResponse>);

    expect(speech.getState()).toMatchObject({ status: "idle", model: "not-loaded" });
    expect(speech.getState().modelProgress).toBeUndefined();
  });

  it("cancels an in-flight Worker request without producing a transcript", async () => {
    const worker = new FakeWorker();
    worker.autoComplete = false;
    const speech = createHarness(worker);

    await speech.dispatch({ type: "start-recording" });
    await speech.dispatch({ type: "stop-recording" });
    await settle();
    expect(speech.getState().status).toBe("transcribing");

    const state = await speech.dispatch({ type: "cancel" });

    expect(state).toMatchObject({ status: "cancelled", transcription: "cancelled", transcript: "" });
    expect(worker.messages.some((message) => message.type === "cancel")).toBe(true);
  });

  it("resets without retaining a Worker or audio lifecycle", async () => {
    const worker = new FakeWorker();
    const speech = createHarness(worker);
    await speech.dispatch({ type: "start-recording" });
    await speech.dispatch({ type: "stop-recording" });
    await settle();
    await speech.dispatch({ type: "reset" });

    expect(speech.getState().status).toBe("idle");
    expect(speech.getState().draft.audioRetained).toBe(false);
    expect(worker.terminated).toBe(true);
  });

  it("accepts only the declared command vocabulary", () => {
    const commands: SpeechToTextCommand[] = [
      { type: "request-permission" },
      { type: "prepare-model" },
      { type: "start-recording" },
      { type: "stop-recording" },
      { type: "cancel" },
      { type: "retry" },
      { type: "reset" },
    ];

    expect(commands).toHaveLength(7);
  });
});
