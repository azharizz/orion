/**
 * Client-only Whisper adapter. It is constructed lazily by the voice control,
 * and keeps microphone bytes inside the browser until only editable transcript
 * text crosses the Orion transport boundary.
 */
import {
  createEmptySpeechDraft,
  createInitialSpeechState,
  createSpeechError,
  createVoiceSpeechDraft,
  DEFAULT_WHISPER_MODEL,
  normalizeSpeechTranscript,
  type SpeechDevicePreference,
  type SpeechError,
  type SpeechExecutionDevice,
  type SpeechSessionState,
} from "../../../domain/speech";
import type { SpeechToText, SpeechToTextCommand, SpeechToTextListener } from "../../../ports/speechToText";
import type {
  DecodedSpeechAudio,
  WhisperWorkerRequest,
  WhisperWorkerResponse,
} from "./whisperProtocol";

type MediaDevicesLike = Pick<MediaDevices, "getUserMedia">;
type MediaRecorderFactory = (stream: MediaStream, options?: MediaRecorderOptions) => MediaRecorder;
type WorkerFactory = () => Worker;
type RecordedAudioDecoder = (blob: Blob) => Promise<DecodedSpeechAudio>;

export interface ClientWhisperSpeechToTextOptions {
  modelId?: string;
  language?: string;
  devicePreference?: SpeechDevicePreference;
  maxRecordingMs?: number;
  recordingTimesliceMs?: number;
  mimeType?: string;
  mediaDevices?: MediaDevicesLike;
  mediaRecorderFactory?: MediaRecorderFactory;
  workerFactory?: WorkerFactory;
  decodeRecordedAudio?: RecordedAudioDecoder;
  isSecureContext?: () => boolean;
}

interface ModelReadyInfo {
  modelId: string;
  device: "webgpu" | "wasm";
}

const DEFAULT_MAX_RECORDING_MS = 90_000;
const DEFAULT_RECORDING_TIMESLICE_MS = 250;
const MODEL_PROGRESS_BEFORE_READY = 0.99;

function defaultMediaDevices(): MediaDevicesLike | undefined {
  return typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
}

function defaultSecureContext(): boolean {
  return typeof window !== "undefined" && window.isSecureContext === true;
}

function defaultWorkerFactory(): Worker {
  if (typeof Worker === "undefined") throw new Error("Workers are unavailable in this browser.");
  return new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
}

async function defaultDecodeRecordedAudio(blob: Blob): Promise<DecodedSpeechAudio> {
  if (typeof window === "undefined" || typeof window.AudioContext === "undefined") {
    throw new Error("Audio decoding is unavailable in this browser.");
  }

  const context = new window.AudioContext();
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    const channelCount = buffer.numberOfChannels;
    const samples = new Float32Array(buffer.length);
    for (let channel = 0; channel < channelCount; channel += 1) {
      const source = buffer.getChannelData(channel);
      for (let index = 0; index < source.length; index += 1) samples[index] += source[index] / channelCount;
    }
    return { samples, sampleRate: buffer.sampleRate };
  } finally {
    await context.close();
  }
}

function errorName(error: unknown): string {
  if (error && typeof error === "object" && "name" in error && typeof error.name === "string") return error.name;
  return "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isSpeechError(error: unknown): error is SpeechError {
  return Boolean(
    error
      && typeof error === "object"
      && "code" in error
      && "message" in error
      && "recoverable" in error,
  );
}

function isWorkerErrorCode(value: string): value is Extract<WhisperWorkerResponse, { type: "error" }>["code"] {
  return ["MISSING_DEPENDENCY", "MODEL_LOAD_FAILED", "TRANSCRIPTION_FAILED", "WORKER_UNAVAILABLE"].includes(value);
}

function speechErrorFromWorker(response: Extract<WhisperWorkerResponse, { type: "error" }>): SpeechError {
  const code = isWorkerErrorCode(response.code) ? response.code : "TRANSCRIPTION_FAILED";
  return createSpeechError(code, response.message, response.recoverable);
}

function speechErrorFromException(error: unknown, fallbackCode: SpeechError["code"], fallbackMessage: string): SpeechError {
  if (isSpeechError(error)) return error;
  return createSpeechError(fallbackCode, `${fallbackMessage} ${errorMessage(error)}`.trim(), true);
}

export class ClientWhisperSpeechToText implements SpeechToText {
  private readonly options: Required<Pick<ClientWhisperSpeechToTextOptions, "modelId" | "devicePreference" | "maxRecordingMs" | "recordingTimesliceMs">> & ClientWhisperSpeechToTextOptions;
  private state: SpeechSessionState;
  private readonly listeners = new Set<SpeechToTextListener>();
  private stream?: MediaStream;
  private recorder?: MediaRecorder;
  private audioChunks: Blob[] = [];
  private stopTimer?: ReturnType<typeof setTimeout>;
  private ignoreRecorderStop = false;
  private worker?: Worker;
  private modelInfo?: ModelReadyInfo;
  private modelLoadPromise?: Promise<ModelReadyInfo>;
  private resolveModelLoad?: (value: ModelReadyInfo) => void;
  private rejectModelLoad?: (reason?: unknown) => void;
  private modelLoadActive = false;
  private modelLoadingDevice?: SpeechExecutionDevice;
  private modelLoadingProgress?: number;
  private modelLoadingLoadedBytes?: number;
  private modelLoadingTotalBytes?: number;
  private modelLoadingActiveFile?: string;
  private activeRequestId?: string;
  private runSequence = 0;
  private activeRunId?: number;
  private cancelledRunId?: number;
  private workerGeneration = 0;
  private disposed = false;

  constructor(options: ClientWhisperSpeechToTextOptions = {}) {
    this.options = {
      ...options,
      modelId: options.modelId ?? DEFAULT_WHISPER_MODEL,
      devicePreference: options.devicePreference ?? "auto",
      maxRecordingMs: options.maxRecordingMs ?? DEFAULT_MAX_RECORDING_MS,
      recordingTimesliceMs: options.recordingTimesliceMs ?? DEFAULT_RECORDING_TIMESLICE_MS,
    };
    this.state = createInitialSpeechState(this.options.modelId);
  }

  getState(): SpeechSessionState {
    return this.state;
  }

  subscribe(listener: SpeechToTextListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispatch(command: SpeechToTextCommand): Promise<SpeechSessionState> {
    if (this.disposed) return this.state;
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
    if (this.disposed) return;
    this.disposed = true;
    this.cancelActiveRun();
    this.releaseStream();
    this.audioChunks = [];
    this.terminateWorker();
    this.listeners.clear();
  }

  private emit(next: SpeechSessionState) {
    this.state = next;
    this.listeners.forEach((listener) => listener(this.state));
  }

  private patch(patch: Partial<SpeechSessionState>) {
    this.emit({ ...this.state, ...patch });
  }

  private supportError(): SpeechError | undefined {
    const secureContext = this.options.isSecureContext?.() ?? defaultSecureContext();
    const mediaDevices = this.options.mediaDevices ?? defaultMediaDevices();
    const hasMediaRecorder = Boolean(this.options.mediaRecorderFactory || typeof MediaRecorder !== "undefined");
    const hasWorker = Boolean(this.options.workerFactory || typeof Worker !== "undefined");
    if (!secureContext || !mediaDevices?.getUserMedia || !hasMediaRecorder || !hasWorker) {
      return createSpeechError(
        "UNSUPPORTED_BROWSER",
        "Local voice teach-back needs a secure context, microphone access, MediaRecorder, and Web Worker support. You can type the teach-back instead.",
        false,
      );
    }
    return undefined;
  }

  private setUnsupported(error = this.supportError() ?? createSpeechError("UNSUPPORTED_BROWSER", "Local voice teach-back is unavailable.", false)) {
    this.releaseStream();
    this.emit({
      ...this.state,
      status: "unsupported",
      permission: "unsupported",
      recording: "idle",
      model: "not-loaded",
      transcription: "idle",
      transcript: "",
      draft: createEmptySpeechDraft(),
      error,
    });
  }

  private async requestPermission(): Promise<SpeechSessionState> {
    const unsupported = this.supportError();
    if (unsupported) {
      this.setUnsupported(unsupported);
      return this.state;
    }

    if (this.stream) {
      this.patch({ status: "ready-to-record", permission: "granted", recording: "idle", transcription: "idle", error: undefined });
      return this.state;
    }

    const mediaDevices = this.options.mediaDevices ?? defaultMediaDevices();
    if (!mediaDevices) {
      this.setUnsupported();
      return this.state;
    }

    this.patch({ status: "requesting-permission", permission: "requesting", recording: "idle", transcription: "idle", error: undefined });
    try {
      this.stream = await mediaDevices.getUserMedia({ audio: true, video: false });
      if (this.disposed) {
        this.releaseStream();
        return this.state;
      }
      this.patch({ status: "ready-to-record", permission: "granted", recording: "idle", transcription: "idle", error: undefined });
    } catch (error) {
      const denied = errorName(error) === "NotAllowedError" || errorName(error) === "PermissionDeniedError";
      const code = denied ? "PERMISSION_DENIED" : errorName(error) === "NotFoundError" ? "NO_MICROPHONE" : "MEDIA_RECORDER_FAILED";
      this.releaseStream();
      this.emit({
        ...this.state,
        status: "error",
        permission: denied ? "denied" : "unknown",
        recording: "idle",
        transcription: "error",
        transcript: "",
        draft: createEmptySpeechDraft(),
        error: createSpeechError(code, denied ? "Microphone access was denied. You can type the teach-back instead." : `Microphone setup failed. ${errorMessage(error)}`, true),
      });
    }
    return this.state;
  }

  private async startRecording(): Promise<SpeechSessionState> {
    const unsupported = this.supportError();
    if (unsupported) {
      this.setUnsupported(unsupported);
      return this.state;
    }

    if (!this.stream) {
      const permissionState = await this.requestPermission();
      if (permissionState.permission !== "granted" || !this.stream) return this.state;
    }

    if (!this.stream) return this.state;
    this.clearStopTimer();
    this.audioChunks = [];
    this.ignoreRecorderStop = false;
    this.activeRunId = ++this.runSequence;
    this.cancelledRunId = undefined;

    try {
      const recorder = this.createRecorder(this.stream);
      this.recorder = recorder;
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) this.audioChunks.push(event.data);
      };
      recorder.onerror = () => {
        this.failCurrentRun(createSpeechError("MEDIA_RECORDER_FAILED", "Recording failed. You can retry or type the teach-back instead.", true));
      };
      recorder.onstop = () => {
        const runId = this.activeRunId;
        this.recorder = undefined;
        if (this.ignoreRecorderStop) {
          this.ignoreRecorderStop = false;
          return;
        }
        if (runId !== undefined) void this.processRecording(runId);
      };
      recorder.start(this.options.recordingTimesliceMs);
      this.patch({
        status: "recording",
        permission: "granted",
        recording: "recording",
        transcription: "idle",
        transcript: "",
        draft: createEmptySpeechDraft(),
        error: undefined,
      });
      this.stopTimer = setTimeout(() => {
        void this.dispatch({ type: "stop-recording" });
      }, this.options.maxRecordingMs);
    } catch (error) {
      this.failCurrentRun(speechErrorFromException(error, "MEDIA_RECORDER_FAILED", "Recording could not start."));
    }
    return this.state;
  }

  private async prepareModel(): Promise<SpeechSessionState> {
    const unsupported = this.supportError();
    if (unsupported) {
      this.setUnsupported(unsupported);
      return this.state;
    }

    try {
      const ready = await this.ensureModelLoaded();
      if (this.disposed) return this.state;
      if (this.state.status !== "error" && this.state.status !== "cancelled") {
        this.patch({
          // Model selection can happen before microphone permission. The
          // recording command requests permission lazily when needed, so a
          // successfully loaded model must not remain visually stuck in the
          // loading state just because this new model instance has no stream.
          status: "ready-to-record",
          model: "ready",
          device: ready.device,
          modelProgress: 1,
          transcription: "idle",
          error: undefined,
        });
      }
    } catch (error) {
      if (this.disposed || this.state.status === "error" || this.state.status === "cancelled") return this.state;
      const speechError = speechErrorFromException(error, "MODEL_LOAD_FAILED", "The local Whisper model could not load.");
      this.emit({
        ...this.state,
        status: "error",
        model: "unavailable",
        transcription: "error",
        error: speechError,
      });
    }
    return this.state;
  }

  private async stopRecording(): Promise<SpeechSessionState> {
    if (!this.recorder || this.state.recording !== "recording") return this.state;
    this.clearStopTimer();
    this.patch({ status: "stopping", recording: "stopping", error: undefined });
    try {
      this.recorder.stop();
    } catch (error) {
      this.failCurrentRun(speechErrorFromException(error, "MEDIA_RECORDER_FAILED", "Recording could not stop."));
    }
    return this.state;
  }

  private async cancel(): Promise<SpeechSessionState> {
    const modelWasLoading = this.modelLoadActive;
    this.cancelActiveRun();
    if (modelWasLoading) {
      this.terminateWorker();
      this.modelInfo = undefined;
    }
    this.audioChunks = [];
    this.releaseStream();
    this.patch({
      status: "cancelled",
      recording: "cancelled",
      model: modelWasLoading ? "not-loaded" : this.state.model,
      transcription: "cancelled",
      transcript: "",
      draft: createEmptySpeechDraft(),
      modelProgress: modelWasLoading ? undefined : this.state.modelProgress,
      modelLoadedBytes: modelWasLoading ? undefined : this.state.modelLoadedBytes,
      modelTotalBytes: modelWasLoading ? undefined : this.state.modelTotalBytes,
      modelActiveFile: modelWasLoading ? undefined : this.state.modelActiveFile,
      error: undefined,
    });
    return this.state;
  }

  private async retry(): Promise<SpeechSessionState> {
    if (this.state.status === "unsupported") return this.state;
    this.terminateWorker();
    this.modelInfo = undefined;
    if (this.state.permission !== "granted" || !this.stream) return this.requestPermission();
    this.emit({
      ...this.state,
      status: "ready-to-record",
      recording: "idle",
      model: "not-loaded",
      transcription: "idle",
      transcript: "",
      draft: createEmptySpeechDraft(),
      modelProgress: undefined,
      modelLoadedBytes: undefined,
      modelTotalBytes: undefined,
      modelActiveFile: undefined,
      error: undefined,
    });
    return this.state;
  }

  private async reset(): Promise<SpeechSessionState> {
    this.cancelActiveRun();
    this.releaseStream();
    this.audioChunks = [];
    this.terminateWorker();
    this.modelInfo = undefined;
    this.activeRunId = undefined;
    this.cancelledRunId = undefined;
    this.state = createInitialSpeechState(this.options.modelId);
    this.emit(this.state);
    return this.state;
  }

  private createRecorder(stream: MediaStream): MediaRecorder {
    const factory = this.options.mediaRecorderFactory ?? ((input: MediaStream, options?: MediaRecorderOptions) => new MediaRecorder(input, options));
    const mimeType = this.options.mimeType ?? this.defaultMimeType();
    return factory(stream, mimeType ? { mimeType } : undefined);
  }

  private defaultMimeType(): string | undefined {
    if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
    return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate));
  }

  private async processRecording(runId: number): Promise<void> {
    const chunks = this.audioChunks;
    this.audioChunks = [];
    this.releaseStream();
    if (!this.isCurrentRun(runId)) return;
    if (chunks.length === 0) {
      this.failCurrentRun(createSpeechError("NO_AUDIO", "No audio was captured. You can retry or type the teach-back instead.", true));
      return;
    }

    const blob = new Blob(chunks, { type: chunks[0]?.type || "audio/webm" });
    try {
      const decoded = await (this.options.decodeRecordedAudio ?? defaultDecodeRecordedAudio)(blob);
      if (!this.isCurrentRun(runId)) return;
      if (decoded.samples.length === 0) {
        this.failCurrentRun(createSpeechError("NO_AUDIO", "No audio was captured. You can retry or type the teach-back instead.", true));
        return;
      }
      const ready = await this.ensureModelLoaded();
      if (!this.isCurrentRun(runId)) return;
      const worker = this.worker;
      if (!worker) throw new Error("The Whisper Worker is unavailable.");
      const requestId = `speech-${runId}-${++this.runSequence}`;
      this.activeRequestId = requestId;
      this.patch({ status: "transcribing", recording: "idle", transcription: "transcribing", model: "ready", device: ready.device, modelProgress: 1, error: undefined });
      const request: Extract<WhisperWorkerRequest, { type: "transcribe" }> = {
        type: "transcribe",
        requestId,
        samples: decoded.samples,
        sampleRate: decoded.sampleRate,
        language: this.options.language,
      };
      worker.postMessage(request, [decoded.samples.buffer]);
    } catch (error) {
      if (!this.isCurrentRun(runId)) return;
      this.failCurrentRun(speechErrorFromException(error, "AUDIO_DECODE_FAILED", "Recorded audio could not be prepared for local transcription."));
    }
  }

  private ensureModelLoaded(): Promise<ModelReadyInfo> {
    if (this.modelInfo) return Promise.resolve(this.modelInfo);
    if (this.modelLoadPromise) return this.modelLoadPromise;

    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch (error) {
      return Promise.reject(speechErrorFromException(error, "WORKER_UNAVAILABLE", "The Whisper Worker could not start."));
    }

    this.modelLoadActive = true;
    this.modelLoadingDevice = undefined;
    this.modelLoadingProgress = undefined;
    this.modelLoadingLoadedBytes = undefined;
    this.modelLoadingTotalBytes = undefined;
    this.modelLoadingActiveFile = undefined;
    this.patch({
      status: "loading-model",
      model: "loading",
      transcription: "idle",
      modelProgress: undefined,
      modelLoadedBytes: undefined,
      modelTotalBytes: undefined,
      modelActiveFile: undefined,
      error: undefined,
    });
    this.modelLoadPromise = new Promise<ModelReadyInfo>((resolve, reject) => {
      this.resolveModelLoad = resolve;
      this.rejectModelLoad = reject;
      const request: Extract<WhisperWorkerRequest, { type: "load-model" }> = {
        type: "load-model",
        modelId: this.options.modelId,
        devicePreference: this.options.devicePreference,
      };
      try {
        worker.postMessage(request);
      } catch (error) {
        this.modelLoadActive = false;
        reject(error);
        this.clearModelLoadPromise();
      }
    });
    return this.modelLoadPromise;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const factory = this.options.workerFactory ?? defaultWorkerFactory;
    const worker = factory();
    const generation = ++this.workerGeneration;
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<WhisperWorkerResponse>) => {
      if (generation !== this.workerGeneration || this.worker !== worker) return;
      this.handleWorkerMessage(event.data);
    };
    worker.onerror = () => {
      if (generation !== this.workerGeneration || this.worker !== worker) return;
      const error = createSpeechError("WORKER_UNAVAILABLE", "The Whisper Worker stopped responding. You can retry or type the teach-back instead.", true);
      this.modelLoadActive = false;
      this.rejectModelLoad?.(error);
      this.clearModelLoadPromise();
      this.failCurrentRun(error);
    };
    return worker;
  }

  private handleWorkerMessage(message: WhisperWorkerResponse) {
    if (this.disposed) return;
    if (message.type === "loading") {
      if (!this.modelLoadActive || this.modelInfo || message.modelId !== this.options.modelId) return;
      if (this.modelLoadingDevice === "wasm" && message.device === "webgpu") return;

      // Transformers.js can report every model file as downloaded before the
      // pipeline has finished loading its runtime/session. Keep 100% reserved
      // for the worker's explicit `ready` message so the progress bar never
      // claims that a model is usable while it is still initializing.
      const nextProgress = message.progress === undefined
        ? undefined
        : Math.min(MODEL_PROGRESS_BEFORE_READY, message.progress);
      const deviceChanged = this.modelLoadingDevice !== message.device;
      this.modelLoadingDevice = message.device;
      if (nextProgress !== undefined) this.modelLoadingProgress = Math.max(this.modelLoadingProgress ?? 0, nextProgress);
      if (message.loadedBytes !== undefined) this.modelLoadingLoadedBytes = Math.max(this.modelLoadingLoadedBytes ?? 0, message.loadedBytes);
      if (message.totalBytes !== undefined) this.modelLoadingTotalBytes = Math.max(this.modelLoadingTotalBytes ?? 0, message.totalBytes);
      if (message.activeFile !== undefined) this.modelLoadingActiveFile = message.activeFile;

      const shouldShowLoading = this.state.status !== "cancelled" && this.state.status !== "error";
      const nextStatus = shouldShowLoading ? "loading-model" : this.state.status;
      const nextTranscription = shouldShowLoading ? "idle" : this.state.transcription;
      if (!deviceChanged
        && this.state.model === "loading"
        && this.state.device === message.device
        && this.state.modelProgress === this.modelLoadingProgress
        && this.state.modelLoadedBytes === this.modelLoadingLoadedBytes
        && this.state.modelTotalBytes === this.modelLoadingTotalBytes
        && this.state.modelActiveFile === this.modelLoadingActiveFile
        && this.state.status === nextStatus
        && this.state.transcription === nextTranscription) return;

      this.emit({
        ...this.state,
        status: nextStatus,
        model: "loading",
        transcription: nextTranscription,
        device: message.device,
        modelProgress: this.modelLoadingProgress,
        modelLoadedBytes: this.modelLoadingLoadedBytes,
        modelTotalBytes: this.modelLoadingTotalBytes,
        modelActiveFile: this.modelLoadingActiveFile,
        error: shouldShowLoading ? undefined : this.state.error,
      });
      return;
    }
    if (message.type === "ready") {
      if (!this.modelLoadActive || this.modelInfo || message.modelId !== this.options.modelId) return;
      this.modelInfo = { modelId: message.modelId, device: message.device };
      this.modelLoadActive = false;
      this.modelLoadingDevice = message.device;
      this.modelLoadingProgress = 1;
      this.patch({
        model: "ready",
        device: message.device,
        modelProgress: 1,
        modelLoadedBytes: this.modelLoadingTotalBytes ?? this.modelLoadingLoadedBytes,
        modelTotalBytes: this.modelLoadingTotalBytes,
        modelActiveFile: undefined,
        error: undefined,
      });
      this.resolveModelLoad?.(this.modelInfo);
      this.clearModelLoadPromise();
      return;
    }
    if (message.type === "partial") {
      if (message.requestId !== this.activeRequestId) return;
      const transcript = normalizeSpeechTranscript(message.text);
      this.patch({ status: "partial-transcript", transcription: "partial", transcript, draft: createVoiceSpeechDraft(transcript), error: undefined });
      return;
    }
    if (message.type === "complete") {
      if (message.requestId !== this.activeRequestId) return;
      this.activeRequestId = undefined;
      const transcript = normalizeSpeechTranscript(message.text);
      if (!transcript) {
        this.failCurrentRun(createSpeechError("EMPTY_TRANSCRIPT", "No words were detected. You can type the teach-back instead.", true));
        return;
      }
      this.patch({ status: "final-transcript", recording: "idle", transcription: "final", transcript, draft: createVoiceSpeechDraft(transcript), error: undefined });
      return;
    }
    if (message.type === "cancelled") {
      if (message.requestId !== this.activeRequestId) return;
      this.activeRequestId = undefined;
      this.patch({ status: "cancelled", recording: "cancelled", transcription: "cancelled", transcript: "", draft: createEmptySpeechDraft(), error: undefined });
      return;
    }

    const error = speechErrorFromWorker(message);
    if (message.requestId && message.requestId === this.activeRequestId) {
      this.activeRequestId = undefined;
      this.failCurrentRun(error);
      return;
    }
    this.modelInfo = undefined;
    this.modelLoadActive = false;
    this.rejectModelLoad?.(error);
    this.clearModelLoadPromise();
    this.emit({ ...this.state, status: "error", model: "unavailable", transcription: "error", transcript: "", draft: createEmptySpeechDraft(), error });
  }

  private failCurrentRun(error: SpeechError) {
    if (this.activeRunId === undefined || this.cancelledRunId === this.activeRunId) return;
    this.activeRequestId = undefined;
    this.clearStopTimer();
    this.recorder = undefined;
    this.audioChunks = [];
    this.releaseStream();
    this.emit({
      ...this.state,
      status: "error",
      recording: "idle",
      transcription: "error",
      transcript: "",
      draft: createEmptySpeechDraft(),
      error,
    });
  }

  private cancelActiveRun() {
    this.clearStopTimer();
    if (this.activeRunId !== undefined) this.cancelledRunId = this.activeRunId;
    if (this.activeRequestId && this.worker) this.worker.postMessage({ type: "cancel", requestId: this.activeRequestId });
    this.activeRequestId = undefined;
    if (this.recorder) {
      this.ignoreRecorderStop = true;
      try {
        this.recorder.stop();
      } catch {
        this.recorder = undefined;
      }
    }
    this.recorder = undefined;
  }

  private releaseStream() {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
  }

  private clearStopTimer() {
    if (this.stopTimer !== undefined) clearTimeout(this.stopTimer);
    this.stopTimer = undefined;
  }

  private isCurrentRun(runId: number): boolean {
    return !this.disposed && this.activeRunId === runId && this.cancelledRunId !== runId;
  }

  private clearModelLoadPromise() {
    this.modelLoadPromise = undefined;
    this.resolveModelLoad = undefined;
    this.rejectModelLoad = undefined;
  }

  private terminateWorker() {
    this.workerGeneration += 1;
    this.modelLoadActive = false;
    this.modelLoadingDevice = undefined;
    this.modelLoadingProgress = undefined;
    this.modelLoadingLoadedBytes = undefined;
    this.modelLoadingTotalBytes = undefined;
    this.modelLoadingActiveFile = undefined;
    if (!this.worker) return;
    this.worker.postMessage({ type: "dispose" });
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
    this.worker = undefined;
    this.rejectModelLoad?.(new Error("Whisper model loading was reset."));
    this.clearModelLoadPromise();
  }
}
