import { AlertCircle, CheckCircle2, LoaderCircle, Mic, RotateCcw, Square, Trash2, Type } from "lucide-react";
import { type CSSProperties, useRef, useState } from "react";
import { ClientWhisperSpeechToText } from "../../adapters/speech/clientWhisper";
import {
  createEmptySpeechDraft,
  createSpeechError,
  DEFAULT_WHISPER_MODEL,
  getWhisperModelOption,
  WHISPER_MODEL_OPTIONS,
  type SpeechSessionState,
  type WhisperModelOption,
} from "../../domain/speech";
import type { SpeechToText, SpeechToTextCommand } from "../../ports/speechToText";
import "./voiceTeachBack.css";

export interface SpeechToTextFactoryOptions {
  modelId?: string;
}

export type SpeechToTextFactory = (options?: SpeechToTextFactoryOptions) => SpeechToText;

export interface VoiceTeachBackProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  onRecordingStart?: () => void;
  speechFactory?: SpeechToTextFactory;
  registerDispose?: (dispose: () => void) => void;
}

/**
 * The adapter is constructed only after the learner chooses Use voice. The
 * Worker and Whisper model remain lazy, while BrowserSpeechToText stays an
 * explicit manual injection for future compatibility testing.
 */
export const defaultSpeechFactory: SpeechToTextFactory = (options = {}) => new ClientWhisperSpeechToText(options);

function statusCopy(state: SpeechSessionState | undefined, factoryError: string | undefined) {
  if (factoryError) return { title: "Voice could not start", detail: factoryError };
  switch (state?.status) {
    case "requesting-permission": return { title: "Microphone permission", detail: "Allow microphone access. Recording starts only after permission is confirmed." };
    case "ready-to-record": return { title: "Whisper is ready", detail: "The local model is ready. Record a short explanation whenever you are ready." };
    case "recording": return { title: "Recording on this device", detail: "Raw audio stays on this device while you explain the mission in your own words." };
    case "stopping": return { title: "Preparing your transcript", detail: "Whisper is finishing the editable local voice draft." };
    case "loading-model": return { title: "Downloading local Whisper", detail: modelLoadingDetail(state) };
    case "transcribing": return { title: "Transcribing on this device", detail: "Local Whisper is converting speech into an editable transcript." };
    case "partial-transcript": return { title: "Transcript in progress", detail: "The draft is already in the editor and can be corrected." };
    case "final-transcript": return { title: "Transcript ready to edit", detail: "Review the text above. Only the edited text is submitted as your teach-back." };
    case "cancelled": return { title: "Recording cancelled", detail: "Nothing from the cancelled recording was added to the teach-back." };
    case "unsupported": return { title: "On-device voice unavailable", detail: "This browser cannot run local Whisper voice capture. Typed teach-back remains available." };
    case "error": return { title: "Voice draft unavailable", detail: state.error?.message ?? "Local Whisper could not finish. Typed teach-back remains available." };
    default: return { title: "Voice is optional", detail: "Choose Use voice to download Whisper and prepare a local transcript draft." };
  }
}

function modelLoadingDetail(state: SpeechSessionState): string {
  const runtime = state.device === "wasm" ? " using the compatible browser runtime" : state.device === "webgpu" ? " using WebGPU" : "";
  const modelLabel = getWhisperModelOption(state.modelId).label;
  if (state.modelProgress === undefined || state.modelProgress < 0.5) return `Downloading ${modelLabel}${runtime}. Audio stays on this device.`;
  if (state.modelProgress < 0.9) return `Preparing local Whisper${runtime}.`;
  if (state.modelProgress < 1) return `Finalizing local Whisper${runtime}. The model is not ready until setup completes.`;
  return `Finalizing local Whisper${runtime}.`;
}

function modelLoadingBand(progress: number | undefined): "starting" | "loading" | "nearly-ready" {
  if (progress === undefined || progress < 0.5) return "starting";
  if (progress < 0.9) return "loading";
  return "nearly-ready";
}

function modelProgressPercent(progress: number | undefined): number | undefined {
  if (progress === undefined || !Number.isFinite(progress)) return undefined;
  return Math.round(Math.max(0, Math.min(1, progress)) * 100);
}

function formatMegabytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return undefined;
  const megabytes = bytes / 1_000_000;
  return megabytes >= 100 ? Math.round(megabytes).toLocaleString() : megabytes.toFixed(1);
}

function modelDownloadLabel(state: SpeechSessionState | undefined): string {
  const loaded = formatMegabytes(state?.modelLoadedBytes);
  const total = formatMegabytes(state?.modelTotalBytes);
  if (loaded && total) return `Downloaded ${loaded} MB / ${total} MB`;
  if (loaded) return `Downloaded ${loaded} MB · total size not reported yet`;
  return "Download size will appear as the browser receives files.";
}

function statusClass(state: SpeechSessionState | undefined, factoryError: string | undefined) {
  if (factoryError || state?.status === "error" || state?.status === "unsupported") return "speech-voice__status--error";
  if (state?.status === "final-transcript") return "speech-voice__status--ready";
  if (state?.status === "recording") return "speech-voice__status--recording";
  return "";
}

function isBusy(state: SpeechSessionState | undefined) {
  return state?.status === "requesting-permission"
    || state?.status === "stopping"
    || state?.status === "loading-model"
    || state?.status === "transcribing"
    || state?.status === "partial-transcript";
}

export function VoiceTeachBack({ value, onChange, disabled = false, onRecordingStart, speechFactory = defaultSpeechFactory, registerDispose }: VoiceTeachBackProps) {
  const [active, setActive] = useState(false);
  const [state, setState] = useState<SpeechSessionState>();
  const [factoryError, setFactoryError] = useState<string>();
  const [selectedModelId, setSelectedModelId] = useState(DEFAULT_WHISPER_MODEL);
  const [pendingModelId, setPendingModelId] = useState<string>();
  const speechRef = useRef<SpeechToText>();
  const unsubscribeRef = useRef<(() => void)>();
  const speechGenerationRef = useRef(0);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const registerDisposeRef = useRef(registerDispose);
  valueRef.current = value;
  onChangeRef.current = onChange;
  registerDisposeRef.current = registerDispose;

  function disposeSpeechInstance() {
    speechGenerationRef.current += 1;
    unsubscribeRef.current?.();
    unsubscribeRef.current = undefined;
    speechRef.current?.dispose();
    speechRef.current = undefined;
    setState(undefined);
    setFactoryError(undefined);
  }

  function disposeSpeech() {
    disposeSpeechInstance();
    setActive(false);
    setPendingModelId(undefined);
    registerDisposeRef.current?.(() => undefined);
  }

  function handleSpeechState(next: SpeechSessionState) {
    setState(next);
    if (next.draft.source === "voice" && next.draft.text !== valueRef.current) onChangeRef.current(next.draft.text);
  }

  function ensureSpeech(modelId = selectedModelId) {
    if (speechRef.current?.getState().modelId === modelId) return speechRef.current;
    if (speechRef.current) disposeSpeechInstance();
    try {
      const speech = speechFactory({ modelId });
      speechRef.current = speech;
      setState(speech.getState());
      unsubscribeRef.current = speech.subscribe(handleSpeechState);
      registerDisposeRef.current?.(disposeSpeech);
      return speech;
    } catch (error) {
      setFactoryError(error instanceof Error ? error.message : "The local voice adapter is unavailable.");
      return undefined;
    }
  }

  async function dispatch(command: SpeechToTextCommand, targetSpeech = speechRef.current): Promise<SpeechSessionState | undefined> {
    const speech = targetSpeech;
    if (!speech) return undefined;
    const generation = speechGenerationRef.current;
    try {
      const next = await speech.dispatch(command);
      if (speechRef.current !== speech || generation !== speechGenerationRef.current) return undefined;
      setState(next);
      return next;
    } catch (error) {
      if (speechRef.current !== speech || generation !== speechGenerationRef.current) return undefined;
      const message = error instanceof Error && error.message.trim()
        ? `Local Whisper voice operation failed: ${error.message}`
        : "Local Whisper voice operation failed. Typed teach-back remains available.";
      const next: SpeechSessionState = {
        ...speech.getState(),
        status: "error",
        recording: "idle",
        transcription: "error",
        transcript: "",
        draft: createEmptySpeechDraft(),
        error: createSpeechError("TRANSCRIPTION_FAILED", message, true),
      };
      setState(next);
      return next;
    }
  }

  async function activateVoice() {
    if (disabled || pendingModelId) return;
    setActive(true);
    const speech = ensureSpeech(selectedModelId);
    if (speech) {
      const next = await dispatch({ type: "request-permission" });
      if (next?.permission === "granted" || next?.status === "ready-to-record") {
        await dispatch({ type: "prepare-model" });
      }
    }
  }

  async function prepareSelectedModel(modelId: string) {
    if (disabled) return;
    const currentState = speechRef.current?.getState();
    if (currentState && (isBusy(currentState) || currentState.status === "recording")) return;
    setSelectedModelId(modelId);
    setPendingModelId(undefined);
    disposeSpeechInstance();
    setActive(true);
    const speech = ensureSpeech(modelId);
    if (speech) await dispatch({ type: "prepare-model" }, speech);
  }

  function handleModelSelection(modelId: string) {
    const option = getWhisperModelOption(modelId);
    setSelectedModelId(modelId);
    if (option.requiresConfirmation) {
      setPendingModelId(modelId);
      return;
    }
    void prepareSelectedModel(modelId);
  }

  function cancelPendingModel() {
    setPendingModelId(undefined);
    setSelectedModelId(speechRef.current?.getState().modelId ?? DEFAULT_WHISPER_MODEL);
  }

  async function startRecording() {
    const next = await dispatch({ type: "start-recording" });
    if (next?.status === "recording" && next.recording === "recording") onRecordingStart?.();
  }

  async function stopRecording() {
    await dispatch({ type: "stop-recording" });
  }

  async function cancelRecording() {
    await dispatch({ type: "cancel" });
  }

  async function retryVoice() {
    setFactoryError(undefined);
    const next = await dispatch({ type: "retry" });
    if (next?.permission === "granted") await dispatch({ type: "prepare-model" });
  }

  async function clearDraft() {
    onChangeRef.current("");
    await dispatch({ type: "reset" });
  }

  const copy = statusCopy(state, factoryError);
  const busy = isBusy(state);
  const status = state?.status ?? (factoryError ? "error" : "idle");
  const showClear = active && Boolean(value.trim() || state?.transcript);
  const showRetry = status === "final-transcript" || status === "cancelled" || status === "error";
  const modelProgress = modelProgressPercent(state?.modelProgress);
  const modelProgressLabel = modelProgress === undefined ? "Preparing…" : `${modelProgress}%`;
  const selectedModel: WhisperModelOption = getWhisperModelOption(selectedModelId);
  const pendingModel = pendingModelId ? getWhisperModelOption(pendingModelId) : undefined;
  const modelSelectionDisabled = disabled || isBusy(state) || state?.recording === "recording";
  const modelProgressText = modelProgress === undefined
    ? `${modelDownloadLabel(state)} — ${copy.detail}`
    : `${modelProgress}% — ${modelDownloadLabel(state)} — ${copy.detail}`;

  return (
    <section aria-describedby="speech-privacy" aria-labelledby="speech-heading" className="speech-voice" onFocus={(event) => event.stopPropagation()}>
      <div className="speech-voice__header">
        <div>
          <span className="speech-voice__eyebrow">Optional voice draft</span>
          <h2 id="speech-heading">Teach back by voice</h2>
        </div>
        {active ? <button className="speech-voice__text-button" disabled={disabled} onClick={disposeSpeech} type="button"><Type aria-hidden="true" size={14} /> Type instead</button> : <button className="button button--outline speech-voice__use-button" disabled={disabled} onClick={() => void activateVoice()} type="button"><Mic aria-hidden="true" size={16} /> Use voice</button>}
      </div>
      <p className="speech-voice__privacy" id="speech-privacy">Uses on-device {selectedModel.label} ({selectedModel.modelId}). The selected model downloads only after you choose it; raw audio never leaves this device or reaches Orion. Review the editable transcript before only its text is submitted. Typed teach-back remains available.</p>
      <div className="speech-voice__model-choice">
        <div className="speech-voice__model-choice-header">
          <label htmlFor="speech-whisper-model">Local Whisper model</label>
          <span>{selectedModel.qualityLabel}</span>
        </div>
        <select aria-describedby="speech-model-note" aria-label="Local Whisper model" disabled={modelSelectionDisabled} id="speech-whisper-model" onChange={(event) => handleModelSelection(event.currentTarget.value)} value={selectedModelId}>
          {WHISPER_MODEL_OPTIONS.map((option) => <option key={option.modelId} value={option.modelId}>{option.label} · {option.qualityLabel}{option.experimental ? " · Experimental" : ""}</option>)}
        </select>
        <p className="speech-voice__model-note" id="speech-model-note">{selectedModel.description} {selectedModel.downloadLabel}; the live MB counter is the source of truth.</p>
        {pendingModel ? <div aria-live="polite" className="speech-voice__model-warning" role="alert">
          <strong>{pendingModel.label} is an experimental choice.</strong>
          <span>It can require several gigabytes and enough device memory. Confirm only if this browser can handle the download.</span>
          <div className="speech-voice__model-warning-actions">
            <button className="button button--signal" disabled={disabled} onClick={() => void prepareSelectedModel(pendingModel.modelId)} type="button">Download {pendingModel.label}</button>
            <button className="button button--quiet" disabled={disabled} onClick={cancelPendingModel} type="button">Keep current model</button>
          </div>
        </div> : null}
      </div>
      {active ? <div className="speech-voice__body">
        <div aria-atomic="true" aria-busy={busy} aria-live="polite" className={`speech-voice__status ${statusClass(state, factoryError)}`} role="status">
          {factoryError || status === "error" || status === "unsupported" ? <AlertCircle aria-hidden="true" size={17} /> : status === "final-transcript" ? <CheckCircle2 aria-hidden="true" size={17} /> : busy ? <LoaderCircle aria-hidden="true" className="speech-voice__spin" size={17} /> : status === "recording" ? <Mic aria-hidden="true" size={17} /> : <Mic aria-hidden="true" size={17} />}
          <div><strong>{copy.title}</strong><span>{copy.detail}</span></div>
        </div>
        {status === "loading-model" ? <div className="speech-voice__model-progress">
          <div className="speech-voice__model-progress-header">
            <span className="speech-voice__model-progress-label">Voice setup progress</span>
            <strong className="speech-voice__model-progress-percent">{modelProgressLabel}</strong>
          </div>
          <strong className="speech-voice__model-progress-bytes">{modelDownloadLabel(state)}</strong>
          <div aria-label="Local Whisper model setup" aria-valuemax={100} aria-valuemin={0} aria-valuenow={modelProgress} aria-valuetext={modelProgressText} className={`speech-voice__model-progress-track speech-voice__model-progress-track--${modelLoadingBand(state?.modelProgress)}${modelProgress === undefined ? " speech-voice__model-progress-track--indeterminate" : ""}`} role="progressbar" style={{ "--speech-model-progress": `${modelProgress ?? 0}%` } as CSSProperties}>
            <span aria-hidden="true" className="speech-voice__model-progress-indicator" />
          </div>
          <span className="speech-voice__model-progress-note">This is one continuous local setup step. Saved files are reused after reload or reopening this site when browser storage is available.</span>
        </div> : null}
        {status === "transcribing" && state?.model === "ready" ? <p className="speech-voice__model-ready"><CheckCircle2 aria-hidden="true" size={15} /> Local Whisper is ready; finishing your transcript.</p> : null}
        <div className="speech-voice__controls">
          {status === "idle" || status === "ready-to-record" || status === "cancelled" ? <button className="button button--signal" disabled={disabled} onClick={() => void startRecording()} type="button"><Mic aria-hidden="true" size={16} /> {status === "ready-to-record" ? "Start recording" : "Record again"}</button> : null}
          {status === "requesting-permission" ? <button className="button button--quiet" disabled type="button"><LoaderCircle aria-hidden="true" className="speech-voice__spin" size={15} /> Requesting permission…</button> : null}
          {status === "recording" ? <><button className="button button--signal" disabled={disabled} onClick={() => void stopRecording()} type="button"><Square aria-hidden="true" size={14} /> Stop recording</button><button className="button button--quiet" disabled={disabled} onClick={() => void cancelRecording()} type="button">Cancel</button></> : null}
          {status === "stopping" || status === "loading-model" || status === "transcribing" || status === "partial-transcript" ? <button className="button button--quiet" disabled={disabled} onClick={() => void cancelRecording()} type="button">Cancel</button> : null}
          {showRetry && state?.error?.recoverable ? <button className="button button--outline" disabled={disabled} onClick={() => void retryVoice()} type="button"><RotateCcw aria-hidden="true" size={15} /> Retry voice</button> : null}
          {status === "unsupported" ? <button className="button button--outline" onClick={disposeSpeech} type="button"><Type aria-hidden="true" size={15} /> Type instead</button> : null}
          {showClear ? <button className="button button--quiet" disabled={disabled} onClick={() => void clearDraft()} type="button"><Trash2 aria-hidden="true" size={15} /> Clear draft</button> : null}
        </div>
        {state?.draft.source === "voice" && state.transcript ? <p className="speech-voice__editor-note">The transcript is in <strong>Your teach-back</strong> above. Edit it freely before submitting.</p> : null}
      </div> : null}
    </section>
  );
}
