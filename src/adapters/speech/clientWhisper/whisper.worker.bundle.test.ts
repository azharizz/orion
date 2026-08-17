import { describe, expect, it } from "vitest";
import workerSource from "./whisper.worker.ts?raw";
import {
  configureTransformersEnvironment,
  createWhisperTranscriptionOptions,
  progressFrom,
  resolveWhisperLanguageSupport,
  WHISPER_CACHE_KEY,
  whisperCacheKeyForModel,
} from "./whisper.worker";

describe("Whisper Worker bundling boundary", () => {
  it("keeps Transformers.js as a literal lazy import for Vite", () => {
    expect(workerSource).toContain('import("@huggingface/transformers")');
    expect(workerSource).not.toContain("@vite-ignore");
    expect(workerSource).not.toContain("TRANSFORMERS_PACKAGE");
  });

  it("omits language and task controls for English-only Whisper checkpoints", () => {
    const controller = new AbortController();
    const options = createWhisperTranscriptionOptions(
      { sampleRate: 16_000, language: "en" },
      controller,
      () => undefined,
      resolveWhisperLanguageSupport("onnx-community/whisper-small.en"),
    );

    expect(options).toMatchObject({ sampling_rate: 16_000, signal: controller.signal });
    expect(options).not.toHaveProperty("language");
    expect(options).not.toHaveProperty("task");
    expect(options).not.toHaveProperty("is_multilingual");
  });

  it("keeps language and task controls for multilingual Whisper checkpoints", () => {
    const options = createWhisperTranscriptionOptions(
      { sampleRate: 16_000, language: "id" },
      new AbortController(),
      () => undefined,
      resolveWhisperLanguageSupport("onnx-community/whisper-small", {
        generation_config: { is_multilingual: true },
      }),
    );

    expect(options).toMatchObject({ language: "id", task: "transcribe", is_multilingual: true });
  });

  it("trusts loaded generation metadata before the model-id suffix", () => {
    expect(
      resolveWhisperLanguageSupport("custom/whisper-tiny.en", {
        generation_config: { is_multilingual: true },
      }),
    ).toBe("multilingual");
    expect(
      resolveWhisperLanguageSupport("custom/whisper-small", {
        generation_config: { is_multilingual: false },
      }),
    ).toBe("english-only");
  });

  it("configures persistent browser model and WASM caching when CacheStorage is available", () => {
    const runtime: { env: Record<string, unknown> } = { env: {} };

    configureTransformersEnvironment(runtime, true);

    expect(runtime.env).toEqual({
      useBrowserCache: true,
      useWasmCache: true,
      cacheKey: WHISPER_CACHE_KEY,
    });

    configureTransformersEnvironment(runtime, false);
    expect(runtime.env.useBrowserCache).toBe(false);
    expect(runtime.env.useWasmCache).toBe(false);
  });

  it("aggregates loaded and total bytes across model files", () => {
    const files = new Map<string, { loadedBytes: number; totalBytes?: number }>();

    expect(progressFrom({ file: "encoder.onnx", loaded: 2_000_000, total: 10_000_000 }, files)).toMatchObject({
      loadedBytes: 2_000_000,
      totalBytes: 10_000_000,
      progress: 0.2,
      activeFile: "encoder.onnx",
    });
    expect(progressFrom({ file: "decoder.onnx", loaded: 3_000_000, total: 6_000_000 }, files)).toMatchObject({
      loadedBytes: 5_000_000,
      totalBytes: 16_000_000,
      progress: 0.3125,
      activeFile: "decoder.onnx",
    });
    expect(progressFrom({ file: "decoder.onnx", loaded: 2_000_000, total: 6_000_000 }, files)).toMatchObject({
      loadedBytes: 5_000_000,
      totalBytes: 16_000_000,
      progress: 0.3125,
    });
  });

  it("does not invent a total when a provider omits file size", () => {
    const files = new Map<string, { loadedBytes: number; totalBytes?: number }>();

    expect(progressFrom({ file: "unknown.bin", loaded: 4_000_000 }, files)).toMatchObject({ loadedBytes: 4_000_000 });
    expect(progressFrom({ file: "known.bin", loaded: 1_000_000, total: 2_000_000 }, files)).toMatchObject({
      loadedBytes: 5_000_000,
      totalBytes: undefined,
      progress: undefined,
    });
  });

  it("uses a stable but model-specific cache key", () => {
    expect(whisperCacheKeyForModel("onnx-community/whisper-base.en")).not.toBe(WHISPER_CACHE_KEY);
    expect(whisperCacheKeyForModel("onnx-community/whisper-base.en")).toBe(whisperCacheKeyForModel("onnx-community/whisper-base.en"));
    expect(whisperCacheKeyForModel("onnx-community/whisper-medium-ONNX")).not.toBe(whisperCacheKeyForModel("onnx-community/whisper-base.en"));
  });
});
