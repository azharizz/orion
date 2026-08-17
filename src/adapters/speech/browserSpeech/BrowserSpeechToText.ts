import {
  createEmptySpeechDraft,
  createInitialSpeechState,
  createSpeechError,
  createVoiceSpeechDraft,
  DEFAULT_BROWSER_SPEECH_MODEL,
  normalizeSpeechTranscript,
  type SpeechError,
  type SpeechSessionState,
} from "../../../domain/speech";
import type { SpeechToText, SpeechToTextCommand, SpeechToTextListener } from "../../../ports/speechToText";

interface BrowserSpeechRecognitionAlternativeLike {
  transcript: string;
}

interface BrowserSpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: BrowserSpeechRecognitionAlternativeLike;
}

interface BrowserSpeechRecognitionResultListLike {
  length: number;
  [index: number]: BrowserSpeechRecognitionResultLike;
}

interface BrowserSpeechRecognitionResultEventLike extends Event {
  resultIndex: number;
  results: BrowserSpeechRecognitionResultListLike;
}

interface BrowserSpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

export interface BrowserSpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognitionLike;

export interface BrowserSpeechToTextOptions {
  language?: string;
  recognitionFactory?: () => BrowserSpeechRecognitionLike | undefined;
}

const DEFAULT_LANGUAGE = "en-US";

function defaultRecognitionFactory(): BrowserSpeechRecognitionLike | undefined {
  if (typeof window === "undefined") return undefined;
  const browserWindow = window as Window & {
    SpeechRecognition?: BrowserSpeechRecognitionConstructor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
  };
  const Recognition = browserWindow.SpeechRecognition ?? browserWindow.webkitSpeechRecognition;
  return Recognition ? new Recognition() : undefined;
}

function recognitionError(error: BrowserSpeechRecognitionErrorEventLike): SpeechError {
  switch (error.error) {
    case "not-allowed":
    case "service-not-allowed":
      return createSpeechError("PERMISSION_DENIED", "Browser speech recognition permission was denied. You can type the teach-back instead.", true);
    case "audio-capture":
      return createSpeechError("NO_MICROPHONE", "The browser could not access a microphone. You can type the teach-back instead.", true);
    case "no-speech":
      return createSpeechError("NO_AUDIO", "No words were detected. Try again or type the teach-back instead.", true);
    default:
      return createSpeechError(
        "TRANSCRIPTION_FAILED",
        `Browser speech recognition failed${error.message ? `: ${error.message}` : ". You can type the teach-back instead."}`,
        true,
      );
  }
}

/**
 * Zero-direct-cost speech adapter backed by the browser's native
 * SpeechRecognition capability. It returns editable text only. Whisper is
 * deliberately not imported here, so the large local model is not shipped or
 * initialized by the production voice path.
 */
export class BrowserSpeechToText implements SpeechToText {
  private readonly options: Required<Pick<BrowserSpeechToTextOptions, "language">> & BrowserSpeechToTextOptions;
  private readonly listeners = new Set<SpeechToTextListener>();
  private state: SpeechSessionState;
  private recognition?: BrowserSpeechRecognitionLike;
  private resultSegments = new Map<number, { final: boolean; text: string }>();
  private cancelRequested = false;
  private sessionErrored = false;
  private disposed = false;

  constructor(options: BrowserSpeechToTextOptions = {}) {
    this.options = { ...options, language: options.language ?? DEFAULT_LANGUAGE };
    this.state = createInitialSpeechState(DEFAULT_BROWSER_SPEECH_MODEL);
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
      case "request-permission": return this.requestPermission();
      case "prepare-model": return this.prepareModel();
      case "start-recording": return this.startRecording();
      case "stop-recording": return this.stopRecording();
      case "cancel": return this.cancel();
      case "retry": return this.retry();
      case "reset": return this.reset();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelRequested = true;
    try { this.recognition?.abort(); } catch { /* browser may already have ended */ }
    this.unbindRecognition();
    this.listeners.clear();
  }

  private emit(next: SpeechSessionState): void {
    if (this.disposed) return;
    this.state = next;
    this.listeners.forEach((listener) => listener(this.state));
  }

  private patch(patch: Partial<SpeechSessionState>): void {
    this.emit({ ...this.state, ...patch });
  }

  private ensureRecognition(): BrowserSpeechRecognitionLike | undefined {
    if (this.recognition) return this.recognition;
    const recognition = this.options.recognitionFactory?.() ?? (this.options.recognitionFactory ? undefined : defaultRecognitionFactory());
    if (!recognition) return undefined;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = this.options.language;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      this.patch({ status: "recording", permission: "granted", recording: "recording", model: "ready", transcription: "idle", error: undefined });
    };
    recognition.onresult = (event) => this.handleResult(event);
    recognition.onerror = (event) => this.handleError(event);
    recognition.onend = () => this.handleEnd();
    this.recognition = recognition;
    return recognition;
  }

  private unbindRecognition(): void {
    if (!this.recognition) return;
    this.recognition.onstart = null;
    this.recognition.onresult = null;
    this.recognition.onerror = null;
    this.recognition.onend = null;
    this.recognition = undefined;
  }

  private unsupported(): SpeechSessionState {
    const error = createSpeechError(
      "UNSUPPORTED_BROWSER",
      "This browser does not provide speech recognition. You can type the teach-back instead.",
      false,
    );
    this.emit({
      ...this.state,
      status: "unsupported",
      permission: "unsupported",
      recording: "idle",
      model: "unavailable",
      transcription: "idle",
      transcript: "",
      draft: createEmptySpeechDraft(),
      error,
    });
    return this.state;
  }

  private requestPermission(): SpeechSessionState {
    if (!this.ensureRecognition()) return this.unsupported();
    // SpeechRecognition requests microphone permission on start(). We disclose
    // that boundary in the UI and keep the permission state unknown until then.
    this.patch({ status: "ready-to-record", permission: "unknown", recording: "idle", model: "ready", modelProgress: 1, transcription: "idle", error: undefined });
    return this.state;
  }

  private prepareModel(): SpeechSessionState {
    if (!this.ensureRecognition()) return this.unsupported();
    this.patch({ status: "ready-to-record", model: "ready", modelProgress: 1, transcription: "idle", error: undefined });
    return this.state;
  }

  private startRecording(): SpeechSessionState {
    const recognition = this.ensureRecognition();
    if (!recognition) return this.unsupported();
    this.resultSegments.clear();
    this.cancelRequested = false;
    this.sessionErrored = false;
    this.patch({ status: "requesting-permission", permission: "requesting", recording: "idle", transcription: "idle", transcript: "", draft: createEmptySpeechDraft(), error: undefined });
    try {
      recognition.start();
    } catch (error) {
      this.handleError({ error: "start-failed", message: error instanceof Error ? error.message : String(error) } as BrowserSpeechRecognitionErrorEventLike);
    }
    return this.state;
  }

  private stopRecording(): SpeechSessionState {
    if (this.state.recording !== "recording") return this.state;
    this.patch({ status: "stopping", recording: "stopping", transcription: "partial" });
    try { this.recognition?.stop(); } catch (error) {
      this.handleError({ error: "stop-failed", message: error instanceof Error ? error.message : String(error) } as BrowserSpeechRecognitionErrorEventLike);
    }
    return this.state;
  }

  private cancel(): SpeechSessionState {
    this.cancelRequested = true;
    try { this.recognition?.abort(); } catch { /* browser may already have ended */ }
    this.resultSegments.clear();
    this.patch({ status: "cancelled", permission: this.state.permission === "requesting" ? "unknown" : this.state.permission, recording: "cancelled", transcription: "cancelled", transcript: "", draft: createEmptySpeechDraft(), error: undefined });
    return this.state;
  }

  private retry(): SpeechSessionState {
    this.sessionErrored = false;
    return this.requestPermission();
  }

  private reset(): SpeechSessionState {
    this.cancelRequested = true;
    try { this.recognition?.abort(); } catch { /* browser may already have ended */ }
    this.resultSegments.clear();
    this.sessionErrored = false;
    this.state = createInitialSpeechState(DEFAULT_BROWSER_SPEECH_MODEL);
    this.listeners.forEach((listener) => listener(this.state));
    return this.state;
  }

  private handleResult(event: BrowserSpeechRecognitionResultEventLike): void {
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      const alternative = result?.[0];
      if (alternative) this.resultSegments.set(index, { final: result.isFinal, text: alternative.transcript });
    }
    const finalText = [...this.resultSegments.entries()]
      .filter(([, segment]) => segment.final)
      .sort(([left], [right]) => left - right)
      .map(([, segment]) => segment.text)
      .join(" ");
    const interimText = [...this.resultSegments.entries()]
      .filter(([, segment]) => !segment.final)
      .sort(([left], [right]) => left - right)
      .map(([, segment]) => segment.text)
      .join(" ");
    const text = normalizeSpeechTranscript(`${finalText} ${interimText}`);
    if (!text) return;
    this.patch({ status: "partial-transcript", permission: "granted", recording: "recording", model: "ready", transcription: "partial", transcript: text, draft: createVoiceSpeechDraft(text), error: undefined });
  }

  private handleError(event: BrowserSpeechRecognitionErrorEventLike): void {
    this.sessionErrored = true;
    const error = recognitionError(event);
    this.emit({
      ...this.state,
      status: "error",
      permission: error.code === "PERMISSION_DENIED" ? "denied" : this.state.permission === "requesting" ? "unknown" : this.state.permission,
      recording: "idle",
      transcription: "error",
      transcript: "",
      draft: createEmptySpeechDraft(),
      error,
    });
  }

  private handleEnd(): void {
    if (this.cancelRequested) return;
    if (this.sessionErrored) return;
    const text = normalizeSpeechTranscript([...this.resultSegments.values()].sort((left, right) => Number(right.final) - Number(left.final)).map((segment) => segment.text).join(" "));
    if (!text) {
      this.emit({
        ...this.state,
        status: "error",
        recording: "idle",
        transcription: "error",
        transcript: "",
        draft: createEmptySpeechDraft(),
        error: createSpeechError("EMPTY_TRANSCRIPT", "No words were detected. Try again or type the teach-back instead.", true),
      });
      return;
    }
    this.patch({ status: "final-transcript", permission: "granted", recording: "idle", model: "ready", transcription: "final", transcript: text, draft: createVoiceSpeechDraft(text), error: undefined });
  }
}
