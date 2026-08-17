import { DEFAULT_WHISPER_MODEL, type SpeechExecutionDevice } from "../../../domain/speech";
import type {
  WhisperWorkerRequest,
  WhisperWorkerResponse,
} from "./whisperProtocol";
import { resampleAudioToWhisperRate, WHISPER_SAMPLE_RATE } from "./audioResampling";

interface WhisperModelConfig {
  is_multilingual?: unknown;
}

interface WhisperPipelineModel {
  config?: WhisperModelConfig;
  generation_config?: WhisperModelConfig;
}

type WhisperPipeline = ((audio: Float32Array, options?: Record<string, unknown>) => Promise<unknown>) & {
  model?: WhisperPipelineModel;
};

interface TransformersRuntime {
  pipeline(
    task: "automatic-speech-recognition",
    modelId: string,
    options?: Record<string, unknown>,
  ): Promise<WhisperPipeline>;
  env?: {
    useBrowserCache?: boolean;
    useWasmCache?: boolean;
    cacheKey?: string;
  };
}

interface WhisperWorkerScope {
  caches?: CacheStorage;
  navigator?: { gpu?: unknown };
  onmessage: ((event: MessageEvent<WhisperWorkerRequest>) => void) | null;
  postMessage(message: WhisperWorkerResponse): void;
}

const workerScope = globalThis as unknown as WhisperWorkerScope;
let pipelineInstance: WhisperPipeline | undefined;
let loadedModelId: string | undefined;
let loadedDevice: SpeechExecutionDevice | undefined;
let loadPromise: Promise<void> | undefined;
const cancelledRequests = new Set<string>();
const requestControllers = new Map<string, AbortController>();
export const WHISPER_CACHE_KEY = "orion-whisper-small-en-v1";
const MODEL_SETUP_TIMEOUT_MS = 90_000;
const MODEL_FINALIZATION_TIMEOUT_MS = 30_000;

export interface WhisperDownloadProgress {
  progress?: number;
  loadedBytes?: number;
  totalBytes?: number;
  activeFile?: string;
}

interface FileDownloadProgress {
  loadedBytes: number;
  totalBytes?: number;
}

export type WhisperLanguageSupport = "english-only" | "multilingual" | "unknown";

function post(message: WhisperWorkerResponse) {
  workerScope.postMessage(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasWebGpu(): boolean {
  return Boolean(workerScope.navigator?.gpu);
}

function resolveDevice(preference: "auto" | SpeechExecutionDevice): SpeechExecutionDevice {
  if (preference === "wasm") return "wasm";
  return hasWebGpu() ? "webgpu" : "wasm";
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function normalizeProgress(value: unknown): number | undefined {
  const progress = finiteNonNegative(value);
  if (progress === undefined) return undefined;
  return Math.max(0, Math.min(1, progress > 1 ? progress / 100 : progress));
}

/**
 * Transformers.js reports progress per file. Keep a per-file ledger so the
 * UI can show the aggregate model bytes rather than the last file's bytes.
 * If any file has no total, the aggregate total stays unknown and we do not
 * manufacture a denominator.
 */
export function progressFrom(value: unknown, files = new Map<string, FileDownloadProgress>()): WhisperDownloadProgress {
  if (typeof value === "number") return { progress: normalizeProgress(value) };
  if (!value || typeof value !== "object") return {};

  const record = value as Record<string, unknown>;
  const callbackProgress = normalizeProgress(record.progress);
  const file = typeof record.file === "string"
    ? record.file
    : typeof record.name === "string"
      ? record.name
      : "__model__";
  const loaded = finiteNonNegative(record.loaded);
  const total = finiteNonNegative(record.total);
  const existing = files.get(file);
  const completed = record.status === "done" || record.status === "ready";
  if (loaded !== undefined || total !== undefined || completed) {
    const nextTotal = total !== undefined && total > 0 ? total : existing?.totalBytes;
    const nextLoaded = Math.max(existing?.loadedBytes ?? 0, loaded ?? (completed && nextTotal !== undefined ? nextTotal : 0));
    files.set(file, { loadedBytes: nextLoaded, totalBytes: nextTotal });
  }

  const entries = [...files.values()];
  const hasByteData = entries.length > 0;
  const loadedBytes = hasByteData ? entries.reduce((sum, entry) => sum + entry.loadedBytes, 0) : undefined;
  const hasUnknownTotal = entries.some((entry) => entry.totalBytes === undefined);
  const totalBytes = hasByteData && !hasUnknownTotal
    ? entries.reduce((sum, entry) => sum + (entry.totalBytes ?? 0), 0)
    : undefined;
  const progress = totalBytes !== undefined && totalBytes > 0
    ? Math.max(0, Math.min(1, (loadedBytes ?? 0) / totalBytes))
    : loadedBytes === undefined
      ? callbackProgress
      : undefined;

  return {
    progress,
    loadedBytes,
    totalBytes,
    activeFile: typeof record.file === "string" ? record.file : typeof record.name === "string" ? record.name : undefined,
  };
}

export function whisperCacheKeyForModel(modelId: string): string {
  if (modelId === DEFAULT_WHISPER_MODEL) return WHISPER_CACHE_KEY;
  const slug = modelId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `orion-whisper-${slug || "custom"}-v1`;
}

function textFrom(value: unknown): string {
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (!value || typeof value !== "object") return "";

  const record = value as Record<string, unknown>;
  if (typeof record.text === "string") return record.text.replace(/\s+/g, " ").trim();
  if (Array.isArray(record.chunks)) return record.chunks.map(textFrom).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (Array.isArray(value)) return value.map(textFrom).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  return "";
}

function isMissingDependency(error: unknown): boolean {
  return /@huggingface\/transformers|cannot find module|failed to resolve module specifier/i.test(errorMessage(error));
}

function isEnglishOnlyGenerationError(error: unknown): boolean {
  return /Cannot specify `task` or `language` for an English-only model/i.test(errorMessage(error));
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function resolveWhisperLanguageSupport(
  modelId: string,
  model?: WhisperPipelineModel,
): WhisperLanguageSupport {
  const configuredValues = [model?.generation_config?.is_multilingual, model?.config?.is_multilingual];
  const configured = configuredValues.find(isBoolean);
  if (configured === true) return "multilingual";
  if (configured === false) return "english-only";

  // Whisper's English-only checkpoints conventionally use the `.en` suffix.
  // Metadata remains authoritative when it is available, so this is only a fallback
  // for custom/older exports that omit generation_config.json.
  if (/\.en(?:$|[/?#])/i.test(modelId)) return "english-only";
  return "unknown";
}

type WhisperTranscriptionRequest = Pick<Extract<WhisperWorkerRequest, { type: "transcribe" }>, "sampleRate" | "language">;

export function createWhisperTranscriptionOptions(
  request: WhisperTranscriptionRequest,
  controller: AbortController,
  onPartial: (partial: unknown) => void,
  languageSupport: WhisperLanguageSupport,
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    sampling_rate: request.sampleRate,
    signal: controller.signal,
    callback_function: onPartial,
  };

  // English-only Whisper checkpoints already contain the correct decoder prefix.
  // Passing either `task` or `language` makes Transformers.js reject the request.
  if (languageSupport === "english-only") return options;

  options.task = "transcribe";
  if (request.language) options.language = request.language;
  if (languageSupport === "multilingual") options.is_multilingual = true;
  return options;
}

function withoutWhisperLanguageOptions(options: Record<string, unknown>): Record<string, unknown> {
  const fallback = { ...options };
  delete fallback.language;
  delete fallback.task;
  delete fallback.is_multilingual;
  return fallback;
}

async function transcribeWithCompatibilityFallback(
  pipeline: WhisperPipeline,
  samples: Float32Array,
  options: Record<string, unknown>,
  languageSupport: WhisperLanguageSupport,
): Promise<unknown> {
  try {
    return await pipeline(samples, options);
  } catch (error) {
    if (!isEnglishOnlyGenerationError(error)) throw error;

    // If a custom multilingual export omitted its generation metadata, make the
    // intended mode explicit before falling back to English-only-safe options.
    if (languageSupport !== "english-only") {
      try {
        return await pipeline(samples, { ...options, is_multilingual: true });
      } catch {
        // A genuinely English-only custom export may fail with a different error
        // after the explicit override. The option-free retry remains safe.
      }
    }

    return pipeline(samples, withoutWhisperLanguageOptions(options));
  }
}

async function importTransformers(modelId: string): Promise<TransformersRuntime> {
  // Keep this as a literal dynamic import: Vite can bundle the worker chunk,
  // while the runtime and model remain lazy until the learner chooses voice.
  const runtime = (await import("@huggingface/transformers")) as unknown as TransformersRuntime;
  configureTransformersEnvironment(runtime, Boolean(workerScope.caches), modelId);
  return runtime;
}

export function configureTransformersEnvironment(
  runtime: Pick<TransformersRuntime, "env">,
  browserCacheAvailable: boolean,
  modelId = DEFAULT_WHISPER_MODEL,
): void {
  if (!runtime.env) return;
  // Transformers.js uses CacheStorage for browser model files and WASM
  // binaries. Keep the cache key scoped to this model revision so a future
  // model change cannot accidentally reuse incompatible assets.
  runtime.env.useBrowserCache = browserCacheAvailable;
  runtime.env.useWasmCache = browserCacheAvailable;
  runtime.env.cacheKey = whisperCacheKeyForModel(modelId);
}

async function createPipeline(
  runtime: TransformersRuntime,
  modelId: string,
  device: SpeechExecutionDevice,
  onProgress?: (progress: WhisperDownloadProgress) => void,
): Promise<WhisperPipeline> {
  const fileProgress = new Map<string, FileDownloadProgress>();
  const options: Record<string, unknown> = {
    progress_callback: (progress: unknown) => {
      const download = progressFrom(progress, fileProgress);
      onProgress?.(download);
      post({ type: "loading", modelId, device, ...download });
    },
  };
  if (device === "webgpu") options.device = "webgpu";
  return runtime.pipeline("automatic-speech-recognition", modelId, options);
}

function createPipelineWithWatchdog(runtime: TransformersRuntime, modelId: string, device: SpeechExecutionDevice): Promise<WhisperPipeline> {
  let latestProgress: number | undefined;
  let latestProgressSignature = "";
  let lastProgressAt = Date.now();
  let settled = false;
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  const pipelinePromise = createPipeline(runtime, modelId, device, (progress) => {
    const signature = `${progress.progress ?? ""}:${progress.loadedBytes ?? ""}:${progress.totalBytes ?? ""}:${progress.activeFile ?? ""}`;
    if (signature !== latestProgressSignature) lastProgressAt = Date.now();
    latestProgressSignature = signature;
    latestProgress = progress.progress;
  });

  return new Promise<WhisperPipeline>((resolve, reject) => {
    const finishResolve = (pipeline: WhisperPipeline) => {
      if (settled) return;
      settled = true;
      if (checkTimer !== undefined) clearTimeout(checkTimer);
      resolve(pipeline);
    };
    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      if (checkTimer !== undefined) clearTimeout(checkTimer);
      reject(error);
    };

    pipelinePromise.then(
      finishResolve,
      finishReject,
    );

    const check = () => {
      if (settled) return;
      const now = Date.now();
      const setupTimedOut = now - lastProgressAt >= MODEL_SETUP_TIMEOUT_MS;
      const finalizationStalled = latestProgress !== undefined
        && latestProgress >= 0.99
        && now - lastProgressAt >= MODEL_FINALIZATION_TIMEOUT_MS;
      if (setupTimedOut || finalizationStalled) {
        // The underlying pipeline promise may still settle later. It must not
        // become an unhandled rejection after a fallback or retry takes over.
        pipelinePromise.catch(() => undefined);
        finishReject(new Error(`Whisper ${device} setup stalled before the model became ready; retry the voice model.`));
        return;
      }
      checkTimer = setTimeout(check, 1000);
    };
    check();
  });
}

async function loadModel(modelId: string, preference: "auto" | SpeechExecutionDevice): Promise<void> {
  if (pipelineInstance && loadedModelId === modelId && loadedDevice) {
    post({ type: "ready", modelId, device: loadedDevice });
    return;
  }

  // A model switch is serialized by loadPromise. Drop the old pipeline before
  // constructing the new one so it cannot be accidentally reused or reported
  // as ready for a different model.
  pipelineInstance = undefined;
  loadedModelId = undefined;
  loadedDevice = undefined;

  const preferredDevice = resolveDevice(preference);
  post({ type: "loading", modelId, device: preferredDevice });

  try {
    const runtime = await importTransformers(modelId);
    let device = preferredDevice;
    try {
      pipelineInstance = await createPipelineWithWatchdog(runtime, modelId, device);
    } catch (error) {
      if (device !== "webgpu" || isMissingDependency(error)) throw error;
      // WebGPU is an optimization, not a requirement. Retry the same model on WASM.
      device = "wasm";
      post({ type: "loading", modelId, device });
      pipelineInstance = await createPipelineWithWatchdog(runtime, modelId, device);
    }
    loadedModelId = modelId;
    loadedDevice = device;
    post({ type: "ready", modelId, device });
  } catch (error) {
    pipelineInstance = undefined;
    loadedModelId = undefined;
    loadedDevice = undefined;
    post({
      type: "error",
      code: isMissingDependency(error) ? "MISSING_DEPENDENCY" : "MODEL_LOAD_FAILED",
      message: isMissingDependency(error)
        ? "Install @huggingface/transformers before enabling local Whisper inference."
        : `The local Whisper model could not load: ${errorMessage(error)}`,
      recoverable: !isMissingDependency(error),
    });
    throw error;
  }
}

async function handleLoadModel(request: Extract<WhisperWorkerRequest, { type: "load-model" }>) {
  if (!loadPromise) {
    loadPromise = loadModel(request.modelId, request.devicePreference).finally(() => {
      loadPromise = undefined;
    });
  }
  try {
    await loadPromise;
  } catch {
    // The error response was already sent by loadModel.
  }
}

async function handleTranscription(request: Extract<WhisperWorkerRequest, { type: "transcribe" }>) {
  const pipeline = pipelineInstance;
  if (!pipeline) {
    post({
      type: "error",
      requestId: request.requestId,
      code: "MODEL_LOAD_FAILED",
      message: "The Whisper model is not ready. Try loading it again or type the teach-back.",
      recoverable: true,
    });
    return;
  }

  if (cancelledRequests.has(request.requestId)) {
    cancelledRequests.delete(request.requestId);
    post({ type: "cancelled", requestId: request.requestId });
    return;
  }

  const controller = new AbortController();
  requestControllers.set(request.requestId, controller);
  try {
    const samples = resampleAudioToWhisperRate(request.samples, request.sampleRate, WHISPER_SAMPLE_RATE);
    const normalizedRequest = { ...request, samples, sampleRate: WHISPER_SAMPLE_RATE };
    const languageSupport = resolveWhisperLanguageSupport(loadedModelId ?? "", pipeline.model);
    const output = await transcribeWithCompatibilityFallback(
      pipeline,
      samples,
      createWhisperTranscriptionOptions(
        normalizedRequest,
        controller,
        (partial: unknown) => {
          if (cancelledRequests.has(request.requestId)) return;
          const text = textFrom(partial);
          if (text) post({ type: "partial", requestId: request.requestId, text });
        },
        languageSupport,
      ),
      languageSupport,
    );

    if (cancelledRequests.has(request.requestId) || controller.signal.aborted) {
      cancelledRequests.delete(request.requestId);
      post({ type: "cancelled", requestId: request.requestId });
      return;
    }
    post({ type: "complete", requestId: request.requestId, text: textFrom(output) });
  } catch (error) {
    if (cancelledRequests.has(request.requestId) || controller.signal.aborted) {
      cancelledRequests.delete(request.requestId);
      post({ type: "cancelled", requestId: request.requestId });
      return;
    }
    post({
      type: "error",
      requestId: request.requestId,
      code: "TRANSCRIPTION_FAILED",
      message: `Local transcription failed: ${errorMessage(error)}`,
      recoverable: true,
    });
  } finally {
    requestControllers.delete(request.requestId);
  }
}

function handleCancel(requestId: string) {
  cancelledRequests.add(requestId);
  requestControllers.get(requestId)?.abort();
}

workerScope.onmessage = (event) => {
  const request = event.data;
  if (request.type === "load-model") {
    void handleLoadModel(request);
    return;
  }
  if (request.type === "transcribe") {
    void handleTranscription(request);
    return;
  }
  if (request.type === "cancel") {
    handleCancel(request.requestId);
    return;
  }
  pipelineInstance = undefined;
  loadedModelId = undefined;
  loadedDevice = undefined;
  cancelledRequests.clear();
  requestControllers.forEach((controller) => controller.abort());
  requestControllers.clear();
};
