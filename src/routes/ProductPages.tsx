import { useRef, useState, type FocusEvent, type FormEvent, type ReactNode } from "react";
import { ArrowRight, Check, ChevronDown, CircleAlert, CircleCheck, Clock3, Database, FileText, GitCompareArrows, LockKeyhole, MessageCircleQuestion, RotateCcw, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { constellationFor } from "../domain/constellation";
import { isBlockingOperationError } from "../domain/operation";
import type { GapDecision, Mission, Snapshot } from "../domain/types";
import { confidenceLabel, missionDiff } from "../domain/policies";
import { useOrion } from "../app/AppContext";
import { LearningConstellation } from "../components/visual/LearningConstellation";
import { ConstellationTextEquivalent, LearningControlHint, MemoryChangeNotice, QuestOrbit, QuestRouteLinks } from "../components/learning/LearnerFlow";
import { MissingLinkForge } from "../components/learning/MissingLinkForge";
import { LearnerPassport } from "../components/passport/LearnerPassport";
import { VoiceTeachBack, type SpeechToTextFactory } from "../components/speech/VoiceTeachBack";
import { mockPassportProfileFor } from "../fixtures/passportProfile";

export function formatMissionTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function correctedWording(gap?: Snapshot["activeGap"]) {
  const wording = gap?.correctedValue?.trim();
  return wording || null;
}

function isHistoricalGap(snapshot: Snapshot, gap?: Snapshot["activeGap"]) {
  return Boolean(
    gap && (gap.status === "DISMISSED" || gap.status === "FORGOTTEN" || gap.status === "STALE")
      || snapshot.memoryState === "dismissed"
      || snapshot.memoryState === "forgotten",
  );
}

function HistoricalRecordNotice({ status }: { status: "DISMISSED" | "FORGOTTEN" | "STALE" }) {
  const forgotten = status === "FORGOTTEN";
  return (
    <div className="decision-complete" role="status">
      <CircleCheck aria-hidden="true" size={18} />
      <div>
        <strong>{forgotten ? "Forgotten record — read only." : "Historical record — read only."}</strong>
        <span>{forgotten ? "The gap and searchable embedding are tombstoned. This history cannot be forgotten again." : "This interpretation is not active memory and will not influence retrieval."}</span>
      </div>
    </div>
  );
}

function CorrectedWording({ gap }: { gap?: Snapshot["activeGap"] }) {
  const wording = correctedWording(gap);
  if (!wording) return null;
  return (
    <div className="decision-complete" role="note">
      <Check aria-hidden="true" size={18} />
      <div>
        <strong>Learner-corrected wording</strong>
        <span>{wording}</span>
        {gap?.label ? <small>Original proposal: {gap.label}</small> : null}
      </div>
    </div>
  );
}

export function useMissionClock(timeLimitSeconds: number) {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [observedAt, setObservedAt] = useState<number | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const startedAtRef = useRef<number | null>(null);
  const timedOutRef = useRef(false);
  const timeoutRef = useRef<number | null>(null);
  const durationMs = timeLimitSeconds * 1000;

  function clearScheduledTick() {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }

  function markTimedOut(now: number) {
    timedOutRef.current = true;
    setObservedAt(now);
    setTimedOut(true);
    clearScheduledTick();
  }

  function scheduleTick(start: number) {
    if (timeoutRef.current !== null || timedOutRef.current) return;
    timeoutRef.current = window.setTimeout(() => {
      timeoutRef.current = null;
      const now = Date.now();
      if (now >= start + durationMs) {
        markTimedOut(now);
        return;
      }
      setObservedAt(now);
      scheduleTick(start);
    }, 1000);
  }

  function begin() {
    const now = Date.now();
    const start = startedAtRef.current ?? now;
    if (startedAtRef.current === null) {
      startedAtRef.current = start;
      setStartedAt(start);
    }
    setObservedAt(now);
    if (timedOutRef.current || now >= start + durationMs) {
      markTimedOut(now);
      return true;
    }
    scheduleTick(start);
    return false;
  }

  function checkExpired() {
    const start = startedAtRef.current;
    if (start === null) return false;
    const now = Date.now();
    setObservedAt(now);
    if (timedOutRef.current || now >= start + durationMs) {
      markTimedOut(now);
      return true;
    }
    return false;
  }

  function stop() {
    clearScheduledTick();
  }

  function reset() {
    clearScheduledTick();
    startedAtRef.current = null;
    timedOutRef.current = false;
    setStartedAt(null);
    setObservedAt(null);
    setTimedOut(false);
  }

  const remainingSeconds = startedAt !== null && observedAt !== null
    ? Math.max(0, Math.ceil((durationMs - (observedAt - startedAt)) / 1000))
    : timeLimitSeconds;

  return { begin, checkExpired, remainingSeconds, startedAt, stop, reset, timedOut };
}

function PageHeading({ kicker, title, intro, eyebrow }: { kicker: string; title: ReactNode; intro: string; eyebrow?: string }) {
  return (
    <div className="page-heading">
      <div className="eyebrow-row"><span>{kicker}</span><span>{eyebrow ?? "Orion workspace"}</span></div>
      <h1>{title}</h1>
      <p>{intro}</p>
    </div>
  );
}

function StatusBanner({ snapshot }: { snapshot: Snapshot }) {
  const { operation } = snapshot;
  if (operation.state === "idle") return null;
  return (
    <div className={`status-banner status-banner--${operation.state}`} role={operation.state === "error" ? "alert" : "status"}>
      {operation.state === "error" ? <CircleAlert aria-hidden="true" size={17} /> : <CircleCheck aria-hidden="true" size={17} />}
      <div><strong>{operation.label}</strong>{operation.detail ? <span>{operation.detail}</span> : null}</div>
    </div>
  );
}

function ModeDisclosure({ snapshot }: { snapshot: Snapshot }) {
  return (
    <div className="mode-disclosure">
      <span className="mode-disclosure__dot" />
      <div><strong>{snapshot.mode.label}</strong><span>{snapshot.mode.description}</span></div>
      <span className="mode-disclosure__scenario">scenario / {snapshot.mode.scenario}</span>
    </div>
  );
}

function ConstellationPanel({ snapshot, compact = false }: { snapshot: Snapshot; compact?: boolean }) {
  const model = constellationFor(snapshot);
  const memoryPresent = snapshot.memoryState === "confirmed" || snapshot.memoryState === "repaired";
  const missionChanged = snapshot.currentMission.missionId !== snapshot.defaultMission.missionId;
  return (
    <section className={`constellation-panel${memoryPresent ? " constellation-panel--active" : ""}`}>
      <div className="constellation-panel__top">
        <span className="section-kicker">Memory constellation</span>
        <span className="constellation-panel__status">{missionChanged ? "memory is shaping the path" : memoryPresent ? "confirmed; ready for retrieval" : snapshot.attempt ? "awaiting your decision" : "starting point"}</span>
      </div>
      <LearningConstellation compact={compact} model={model} />
      <ConstellationTextEquivalent model={model} />
      {memoryPresent ? <p className="constellation-panel__reason">{missionChanged ? snapshot.currentMission.memoryReason ?? "This path is connected to a confirmed explanation gap." : "The gap is confirmed, but the baseline mission stays visible until the restart checkpoint retrieves it."}</p> : null}
    </section>
  );
}

function MissionBrief({ mission, compact = false }: { mission: Mission; compact?: boolean }) {
  return (
    <article className={`mission-card ${compact ? "mission-card--compact" : ""}`}>
      <div className="mission-card__top"><span className="section-kicker">Mission / {mission.kind}</span><span className="mission-card__time"><Clock3 aria-hidden="true" size={14} /> <time dateTime={`PT${mission.timeLimitSeconds}S`}>limit / {formatMissionTime(mission.timeLimitSeconds)}</time></span></div>
      <h2>{mission.title}</h2>
      <p className="mission-card__prompt">{mission.prompt}</p>
      <div className="mission-card__audience"><span>Teach this to</span><strong>{mission.audienceLabel}</strong></div>
      {compact ? <div className="mission-card__compact-note"><span>One clear explanation is enough.</span><span>{mission.requiredMoves.length} moves to look for</span></div> : <><div className="mission-card__moves"><span className="field-label">Required explanation moves</span><ol>{mission.requiredMoves.map((move) => <li key={move}><span className="number-dot" />{move}</li>)}</ol></div><div className="mission-card__scaffold"><Sparkles aria-hidden="true" size={15} /><span>{mission.scaffold}</span></div></>}
    </article>
  );
}

function ProcessRail({ current = "explain" }: { current?: string }) {
  const steps = ["Explain", "Confirm", "Persist", "Return differently"];
  return <div className="process-rail">{steps.map((step, index) => { const id = ["explain", "confirm", "persist", "return"][index]; const done = ["confirm", "persist", "return"].indexOf(current) >= index; return <div className={`process-rail__step ${id === current ? "is-current" : ""} ${done ? "is-done" : ""}`} key={id}><span>{String(index + 1).padStart(2, "0")}</span><strong>{step}</strong></div>; })}</div>;
}

export function NextMissionPage() {
  const { snapshot } = useOrion();
  return <div className="product-page">
    <ModeDisclosure snapshot={snapshot} />
    <PageHeading kicker="01 / Next mission" eyebrow="Open the loop" title={<>What should you<br /><em>teach next?</em></>} intro="Orion remembers the explanation gap, not a score. Your next mission is a small, inspectable step toward a stronger explanation." />
    <StatusBanner snapshot={snapshot} />
    <MemoryChangeNotice snapshot={snapshot} />
    <div className="mission-home-grid"><MissionBrief mission={snapshot.currentMission} /><ConstellationPanel snapshot={snapshot} /></div>
    <div className="action-row"><Link className="button button--signal" to="/app/mission">Begin mission <ArrowRight aria-hidden="true" size={16} /></Link>{snapshot.attempt ? <Link className="button button--ghost" to="/app/review">Review latest evidence</Link> : null}</div>
    <QuestOrbit snapshot={snapshot} />
    <LearningControlHint snapshot={snapshot} />
    <ProcessRail current={snapshot.attempt ? snapshot.memoryState === "hypothesis" ? "confirm" : "return" : "explain"} />
  </div>;
}

export function MissionPage({ speechFactory }: { speechFactory?: SpeechToTextFactory } = {}) {
  const { api, snapshot, setSnapshot } = useOrion();
  const navigate = useNavigate();
  const [responseText, setResponseText] = useState(snapshot.attempt?.responseText ?? "");
  const [confidence, setConfidence] = useState(snapshot.attempt?.confidence ?? 3);
  const [peerResponse, setPeerResponse] = useState(snapshot.attempt?.peerResponse ?? "");
  const [hintOpen, setHintOpen] = useState(false);
  const speechDisposeRef = useRef<(() => void) | null>(null);
  const clock = useMissionClock(snapshot.currentMission.timeLimitSeconds);
  const backendUnavailable = snapshot.mode.mode === "live" && isBlockingOperationError(snapshot);
  const controlsDisabled = backendUnavailable || clock.timedOut;
  const missionChanged = snapshot.currentMission.missionId !== snapshot.defaultMission.missionId;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (backendUnavailable) return;
    if (clock.begin() || clock.checkExpired()) return;
    speechDisposeRef.current?.();
    speechDisposeRef.current = null;
    const next = api.submitAttempt({ responseText, confidence, peerResponse });
    setSnapshot(next);
    if (next.attempt && next.operation.state !== "error") {
      clock.stop();
      navigate("/app/review");
    }
  }

  function handleMissionBlur(event: FocusEvent<HTMLFormElement>) {
    const nextTarget = event.relatedTarget;
    if (!nextTarget || !event.currentTarget.contains(nextTarget as Node)) clock.stop();
  }

  return <div className="product-page product-page--narrow">
    <ModeDisclosure snapshot={snapshot} />
    <PageHeading kicker="02 / Practice" eyebrow="Retrieve from memory" title={<>Teach it like<br /><em>someone is listening.</em></>} intro="This is not an open chat. Give a one-minute explanation, answer one bounded peer question, then inspect the reasoning together." />
    <StatusBanner snapshot={snapshot} />
    <MemoryChangeNotice snapshot={snapshot} />
    {clock.timedOut ? <div className="status-banner status-banner--error" role="alert"><CircleAlert aria-hidden="true" size={17} /><div><strong>Mission time limit reached</strong><span>This local checkpoint is read-only now. Return to the mission brief to begin a fresh teach-back.</span></div></div> : null}
    <MissionBrief compact mission={snapshot.currentMission} />
    <form aria-describedby="mission-time-help" className="teach-back-form" onBlur={handleMissionBlur} onFocus={clock.begin} onSubmit={submit}>
      <div className="form-block"><div className="form-block__top"><label className="field-label" htmlFor="response">Your teach-back</label><span aria-atomic="true" aria-live="polite" className="form-count" id="mission-time" role="timer">{clock.timedOut ? "time limit reached" : `${formatMissionTime(clock.remainingSeconds)} remaining`}</span></div><textarea aria-describedby="response-help mission-time-help" disabled={controlsDisabled} id="response" minLength={12} onChange={(event) => setResponseText(event.target.value)} placeholder="Explain the concept in your own words. What is the missing link?" required rows={7} value={responseText} /><div className="form-help" id="response-help">Use an example, counterexample, or causal connection. Short is fine; specific is better.</div><div className="form-help" id="mission-time-help">The local text countdown starts when you type or start recording. Voice recognition starts only after you choose it.</div></div>
      <VoiceTeachBack disabled={controlsDisabled} onChange={setResponseText} onRecordingStart={clock.begin} registerDispose={(dispose) => { speechDisposeRef.current = dispose; }} speechFactory={speechFactory} value={responseText} />
      <details className="mission-details"><summary><span>Confidence signal</span><strong>{confidenceLabel(confidence)}</strong></summary><div className="confidence-block"><fieldset disabled={controlsDisabled}><legend className="field-label">How confident are you?</legend><div className="confidence-options">{[1, 2, 3, 4, 5].map((value) => <label className={confidence === value ? "is-selected" : ""} key={value}><input checked={confidence === value} name="confidence" onChange={() => setConfidence(value)} type="radio" value={value} /><span>{value}</span><small>{confidenceLabel(value)}</small></label>)}</div></fieldset></div></details>
      <details className="mission-details mission-details--peer"><summary><span><MessageCircleQuestion aria-hidden="true" size={15} /> {missionChanged ? "Adapted peer challenge" : "Skeptical peer"}</span><strong>Optional response</strong></summary><div className="peer-block"><p>{snapshot.intervention.peerQuestion}</p><textarea aria-label={missionChanged ? "Answer to the adapted peer challenge" : "Answer to the peer challenge"} disabled={controlsDisabled} onChange={(event) => setPeerResponse(event.target.value)} placeholder="Answer in one or two sentences." rows={3} value={peerResponse} /></div></details>
      <div className="hint-row"><button className="text-button" disabled={controlsDisabled} onClick={() => setHintOpen((value) => !value)} type="button"><ChevronDown aria-hidden="true" size={15} /> {hintOpen ? "Hide hint" : "Need a hint?"}</button>{hintOpen ? <span>{snapshot.currentMission.scaffold}</span> : null}</div>
      <div className="form-actions"><button className="button button--signal" disabled={controlsDisabled} type="submit">{clock.timedOut ? "Time limit reached" : "Submit teach-back"} <ArrowRight aria-hidden="true" size={16} /></button><span className="form-actions__note"><LockKeyhole aria-hidden="true" size={14} /> {backendUnavailable ? "The live adapter is unavailable; replay or local mock mode is required." : "Your response becomes evidence, not a permanent label."}</span></div>
    </form>
    <ProcessRail current="explain" />
  </div>;
}

export function EvidenceReviewPage() {
  const { api, snapshot, setSnapshot } = useOrion();
  const navigate = useNavigate();
  const [correction, setCorrection] = useState(snapshot.activeGap?.correctedValue ?? "");
  if (!snapshot.attempt) return <EmptyState title="No teach-back to review yet" detail="Complete a mission first so Orion can show the evidence behind its hypothesis." action="Go to mission" to="/app/mission" />;
  const gap = snapshot.activeGap;
  const historical = isHistoricalGap(snapshot, gap);
  const repaired = gap?.status === "REPAIRED";
  const hasDecision = Boolean(gap && (gap.status !== "HYPOTHESIS" || historical));
  const decisionBlocked = snapshot.mode.mode === "live" && isBlockingOperationError(snapshot);
  const canCorrect = correction.trim().length > 0;
  function decide(decision: GapDecision) {
    if (decisionBlocked || !gap || (decision === "correct" && !canCorrect)) return;
    const next = api.decideGap({ decision, correctedValue: correction.trim() || undefined });
    setSnapshot(next);
    if (decision !== "defer" && next.operation.state !== "error") navigate("/app/return");
  }

  function saveForgeHypothesis(input: Parameters<typeof api.decideGap>[0]) {
    if (decisionBlocked || !gap) return;
    setSnapshot(api.decideGap(input));
  }
  return <div className="product-page">
    <ModeDisclosure snapshot={snapshot} />
    <PageHeading kicker="03 / Evidence review" eyebrow="Make the memory yours" title={<>What did your<br /><em>explanation reveal?</em></>} intro="Orion proposes a bounded learning gap. You decide whether it is accurate enough to influence what comes next." />
    <StatusBanner snapshot={snapshot} />
    <ConstellationPanel snapshot={snapshot} />
    <LearningControlHint snapshot={snapshot} />
    <div className="review-grid">
      <section>
        <div className="response-receipt">
          <div className="response-receipt__top"><span className="section-kicker">Attempt / {snapshot.attempt.eventId}</span><span>confidence / {snapshot.attempt.confidence} · {confidenceLabel(snapshot.attempt.confidence)}</span></div>
          <p>{snapshot.attempt.responseText}</p>
          <div className="response-receipt__footer"><span>mission / {snapshot.attempt.missionId}</span><span>captured / {snapshot.attempt.createdAt}</span></div>
        </div>
        <h2 className="subheading">Evidence in the explanation</h2>
        <MissingLinkForge attempt={snapshot.attempt} disabled={decisionBlocked || hasDecision} gap={gap} onSubmit={saveForgeHypothesis} />
      </section>
      <section>
        <div className="gap-review-card">
          <div className="gap-review-card__top"><span className="section-kicker">Proposed memory</span><span className={`status-pill status-pill--${gap?.status.toLowerCase() ?? "hypothesis"}`}>{gap?.status ?? "HYPOTHESIS"}</span></div>
          <h2>{correctedWording(gap) ?? gap?.label ?? "A bounded explanation gap"}</h2>
          <p>{gap?.plainLanguage ?? "Orion is not ready to name a durable gap yet."}</p>
          <CorrectedWording gap={gap} />
          {hasDecision ? <div className="decision-complete" role="status">
            <CircleCheck aria-hidden="true" size={18} />
            <div>
              <strong>{repaired ? "The learning move is repaired." : gap?.status === "DISMISSED" ? "You dismissed this interpretation." : gap?.status === "FORGOTTEN" ? "This interpretation is forgotten." : "You chose what to remember."}</strong>
              <span>{repaired ? "Your second teach-back connected the third variable to both outcomes. Orion is ready to test transfer with lighter scaffolding." : historical ? "It remains visible as history, but it cannot influence active retrieval or be acted on again here." : "It will remain visible in the history, with its future use controlled by this status."}</span>
              {repaired ? <div className="action-row action-row--compact"><Link className="button button--outline button--compact" to="/app/passport">Open Passport</Link><Link className="button button--quiet button--compact" to="/app/return">See return proof <ArrowRight aria-hidden="true" size={15} /></Link></div> : null}
            </div>
          </div> : <>
            <label className="field-label" htmlFor="correction">If you would correct the wording, what would you call it?</label>
            <input aria-describedby="correction-help" disabled={decisionBlocked} id="correction" onChange={(event) => setCorrection(event.target.value)} placeholder="Optional correction" value={correction} />
            <div className="form-help" id="correction-help">Correct wording is enabled only after you enter the replacement phrase.</div>
            <p className="form-help" id="decision-help">Confirm or correct makes this gap searchable. Not sure keeps it a hypothesis. Dismiss archives it without retrieval influence.</p>
            <div aria-describedby="decision-help" className="decision-grid"><button aria-label="Confirm this learning gap" className="button button--signal" disabled={decisionBlocked || !gap} onClick={() => decide("accept")} type="button">Confirm gap</button><button aria-label="Correct the proposed learning gap" className="button button--outline" disabled={decisionBlocked || !gap || !canCorrect} onClick={() => decide("correct")} type="button">Correct wording</button><button aria-label="Keep this learning gap as an uncertain hypothesis" className="button button--quiet" disabled={decisionBlocked || !gap} onClick={() => decide("defer")} type="button">Not sure yet</button><button aria-label="Dismiss this learning gap" className="button button--quiet button--danger" disabled={decisionBlocked || !gap} onClick={() => decide("dismiss")} type="button">Dismiss</button></div>
            <p className="microcopy"><ShieldAlert aria-hidden="true" size={13} /> A model hypothesis never becomes a permanent label without your decision.</p>
          </>}
        </div>
      </section>
    </div>
    <ProcessRail current="confirm" />
  </div>;
}

export function TracePanel({ snapshot }: { snapshot: Snapshot }) {
  const { runtimeStatus } = useOrion();
  const provider = runtimeStatus.inferenceProvider === "openrouter"
    ? `OPENROUTER${runtimeStatus.modelId ? ` · ${runtimeStatus.modelId}` : ""}${runtimeStatus.fallbackModelId ? ` · fallback ${runtimeStatus.fallbackModelId}` : ""}`
    : runtimeStatus.inferenceProvider === "bedrock-runtime"
      ? `NOVA MICRO ALTERNATIVE${runtimeStatus.modelId ? ` · ${runtimeStatus.modelId}` : ""}`
      : runtimeStatus.inferenceProvider === "bedrock"
        ? `BEDROCK MANTLE LUNA${runtimeStatus.modelId ? ` · ${runtimeStatus.modelId}` : ""}`
        : runtimeStatus.inferenceProvider ?? "LOCAL PROVIDER";
  return <details className="trace-panel"><summary><Database aria-hidden="true" size={16} /><span>Evidence & provenance</span><ChevronDown aria-hidden="true" size={15} /></summary><div className="trace-panel__body"><div className="trace-meta"><div><span>trace</span><strong>{snapshot.memoryTrace.traceId}</strong></div><div><span>source</span><strong>{snapshot.memoryTrace.source}</strong></div><div><span>provider</span><strong>{provider}</strong></div><div><span>selected event</span><strong>{snapshot.memoryTrace.selectedEventId ?? "none"}</strong></div></div><div className="trace-lookups"><div><span>relational lookup</span><code>{snapshot.memoryTrace.relationalLookup}</code></div><div><span>vector lookup</span><code>{snapshot.memoryTrace.vectorLookup}</code></div></div><div className="tool-trace">{snapshot.memoryTrace.toolCalls.map((call) => <div className="tool-trace__row" key={call.name}><span className={`tool-status tool-status--${call.status}`} /> <strong>{call.name}</strong><span>{call.detail}</span></div>)}</div>{snapshot.memoryTrace.candidates.length ? <div aria-label="Retrieved memory candidates" className="candidate-table" role="list">{snapshot.memoryTrace.candidates.map((candidate) => <article className="candidate-table__candidate" key={candidate.candidateId} role="listitem"><div><span className="field-label">Candidate</span><strong>{candidate.eventId}</strong><span>{candidate.summary}</span></div><dl><div><dt>Similarity</dt><dd>{candidate.similarity.toFixed(2)}</dd></div><div><dt>Filters</dt><dd>{candidate.filters.learnerId} · {candidate.filters.status} · {candidate.filters.consent}</dd></div></dl></article>)}</div> : null}</div></details>;
}

export function ReturnMissionPage() {
  const { api, snapshot, setSnapshot } = useOrion();
  const changed = snapshot.currentMission.missionId !== snapshot.defaultMission.missionId;
  function restart() { setSnapshot(api.restart()); }
  return <div className="product-page">
    <ModeDisclosure snapshot={snapshot} />
    <PageHeading kicker="04 / Return signal" eyebrow="Restart boundary" title={<>The next question<br /><em>remembers.</em></>} intro="Restart the application checkpoint, then inspect the memory retrieval that changes the mission. The counterfactual lives beside the story." />
    <StatusBanner snapshot={snapshot} />
    <MemoryChangeNotice snapshot={snapshot} />
    <ConstellationPanel snapshot={snapshot} />
    {snapshot.restartCount === 0 ? <section className="restart-card"><div className="restart-card__icon"><RotateCcw aria-hidden="true" size={22} /></div><div><span className="section-kicker">Application restart required</span><h2>Close the old conversation.</h2><p>Run the deterministic checkpoint. Orion will rebuild the next view from the adapter, not from this screen's chat state.</p></div><button className="button button--signal" onClick={restart} type="button">Restart and retrieve <RotateCcw aria-hidden="true" size={15} /></button></section> : <><div className="return-proof"><div className="return-proof__heading"><div><span className="section-kicker">Restart / {snapshot.restartCount}</span><h2>{changed ? "Memory present. Motion changed." : "No active memory. Baseline restored."}</h2></div><span className={`proof-chip ${changed ? "proof-chip--signal" : ""}`}><span /> {changed ? "adapted mission" : "default mission"}</span></div><p>{snapshot.operation.detail}</p></div><div className="return-grid"><div><div className="mission-diff"><div className="mission-diff__heading"><span className="section-kicker">Mission comparison</span><span>same learner / concept</span></div><div className="mission-diff__columns"><article><span className="diff-label">Without confirmed memory</span><h3>{snapshot.defaultMission.title}</h3><p>{snapshot.defaultMission.prompt}</p><ul>{snapshot.defaultMission.requiredMoves.map((move) => <li key={move}>{move}</li>)}</ul></article><ArrowRight aria-hidden="true" className="mission-diff__arrow" size={19} /><article className={changed ? "is-changed" : ""}><span className="diff-label">With retrieved memory</span><h3>{snapshot.currentMission.title}</h3><p>{snapshot.currentMission.prompt}</p><ul>{snapshot.currentMission.requiredMoves.map((move) => <li key={move}>{move}</li>)}</ul><div className="changed-fields">{missionDiff(snapshot.currentMission).map((field) => <span key={field}>{field}</span>)}</div></article></div></div><TracePanel snapshot={snapshot} /></div><aside className="return-aside"><div className="why-panel why-panel--changed"><span className="section-kicker">Because</span><h2>{changed ? "A different question is the intervention." : "The default is honest."}</h2><p>{changed ? snapshot.currentMission.memoryReason : "The gap is not active, so the baseline mission remains unchanged. That is the point of the counterfactual."}</p><div className="return-aside__stat"><span>source event</span><strong>{snapshot.memoryTrace.selectedEventId ?? "none"}</strong></div><div className="return-aside__stat"><span>memory state</span><strong>{snapshot.memoryState}</strong></div>{snapshot.passport ? <Link className="button button--outline button--full" to="/app/passport">Open Passport artifact <FileText aria-hidden="true" size={15} /></Link> : null}</div></aside></div></>}
    {snapshot.restartCount > 0 ? <><QuestOrbit snapshot={snapshot} /><QuestRouteLinks snapshot={snapshot} /></> : null}
    <ProcessRail current="return" />
  </div>;
}

export function PassportPage() {
  const { snapshot } = useOrion();
  const navigate = useNavigate();
  const passport = snapshot.passport;
  return <div className="product-page">
    <ModeDisclosure snapshot={snapshot} />
    <PageHeading kicker="05 / Constellation Passport" eyebrow="Your learning identity" title={<>A record of<br /><em>what you lit.</em></>} intro="Keep a private celebration of the learning work you completed. Share the small public summary only when you choose; the evidence and memory controls stay yours." />
    <StatusBanner snapshot={snapshot} />
    {passport?.manifest.status === "failed" ? <div className="failure-card"><CircleAlert aria-hidden="true" size={19} /><div><strong>The artifact layer is unavailable.</strong><span>{passport.manifest.failureMessage}</span></div></div> : null}
    <LearnerPassport onOpenMission={() => navigate("/app?panel=mission")} passport={passport} profile={mockPassportProfileFor(snapshot)} />
    <ProcessRail current={passport ? "persist" : "explain"} />
  </div>;
}

export function MemoryControlsPage() {
  const { api, snapshot, setSnapshot } = useOrion();
  const [confirming, setConfirming] = useState(false);
  const gap = snapshot.activeGap;
  const historical = isHistoricalGap(snapshot, gap);
  function forget() { setSnapshot(api.forgetGap()); setConfirming(false); }
  return <div className="product-page">
    <ModeDisclosure snapshot={snapshot} />
    <PageHeading kicker="06 / Memory controls" eyebrow="Your correction layer" title={<>Remember with<br /><em>permission.</em></>} intro="A learning hypothesis is useful only when it stays bounded, visible, and under your control." />
    <StatusBanner snapshot={snapshot} />
    {gap ? <div className="memory-control-grid"><section className="memory-record"><div className="memory-record__top"><span className="section-kicker">{historical ? "Historical record" : "Active record"}</span><span className={`status-pill status-pill--${gap.status.toLowerCase()}`}>{gap.status}</span></div><h2>{correctedWording(gap) ?? gap.label}</h2><p>{gap.plainLanguage}</p><CorrectedWording gap={gap} /><div className="memory-record__meta"><div><span>source event</span><strong>{gap.evidenceEventId}</strong></div><div><span>embedding</span><strong>{gap.embeddingId}</strong></div><div><span>searchable</span><strong>{gap.searchable ? "yes · filtered" : "no · tombstoned"}</strong></div></div><div className="memory-record__actions">{gap.status === "FORGOTTEN" ? <HistoricalRecordNotice status="FORGOTTEN" /> : gap.status === "DISMISSED" || gap.status === "STALE" ? <HistoricalRecordNotice status={gap.status} /> : confirming ? <div className="confirm-delete"><strong>Stop using this gap?</strong><p>Orion will tombstone the structured gap and searchable embedding in this adapter. The Passport artifact remains until you separately delete it.</p><div className="action-row"><button className="button button--danger" onClick={forget} type="button">Forget this gap <Trash2 aria-hidden="true" size={15} /></button><button className="button button--quiet" onClick={() => setConfirming(false)} type="button">Keep it</button></div></div> : <button className="button button--outline button--danger" onClick={() => setConfirming(true)} type="button">Forget this gap <Trash2 aria-hidden="true" size={15} /></button>}</div></section><aside className="policy-card"><ShieldAlert aria-hidden="true" size={19} /><h2>What each decision means</h2><ul><li><strong>Correct</strong><span>Change the interpretation but retain the original evidence.</span></li><li><strong>Dismiss</strong><span>Stop this hypothesis from becoming active memory.</span></li><li><strong>Forget</strong><span>Remove it from personalization and searchable memory.</span></li></ul></aside></div> : <EmptyState title="No active memory" detail="A clean slate is a real state. Complete a teach-back to create a bounded hypothesis." action="Start a mission" to="/app/mission" />}
    <TracePanel snapshot={snapshot} />
  </div>;
}

export function CounterfactualPage() {
  const { api, snapshot, setSnapshot } = useOrion();
  const result = api.getCounterfactual();
  const deleted = snapshot.memoryState === "forgotten";
  const canDelete = result.memoryAvailable && !deleted;
  return <div className="product-page">
    <ModeDisclosure snapshot={snapshot} />
    <PageHeading kicker="07 / Counterfactual" eyebrow="Prove the cause" title={<>Delete the memory.<br /><em>Watch the path return.</em></>} intro="The same learner, concept, seed, and replay response. The only changed variable is whether the learning gap is present." />
    <div className="counterfactual-banner"><GitCompareArrows aria-hidden="true" size={18} /><div><strong>same seed / {result.sameSeed}</strong><span>{result.conclusion}</span></div></div>
    {result.memoryAvailable ? <div className="counterfactual-grid"><article className="counterfactual-card counterfactual-card--present"><div className="counterfactual-card__top"><span>memory present</span><span>targeted</span></div><h2>{result.memoryPresent.title}</h2><p>{result.memoryPresent.prompt}</p><div className="counterfactual-card__fields">{result.memoryPresent.changedFields.map((field) => <span key={field}>{field}</span>)}</div></article><div className="counterfactual-arrow"><GitCompareArrows aria-hidden="true" size={22} /><span>delete + rebuild</span></div><article className="counterfactual-card"><div className="counterfactual-card__top"><span>memory deleted</span><span>baseline</span></div><h2>{result.memoryDeleted.title}</h2><p>{result.memoryDeleted.prompt}</p><div className="counterfactual-card__fields"><span>default scenario</span><span>no active gap</span></div></article></div> : <div className="counterfactual-empty"><span className="section-kicker">No comparison yet</span><h2>Give the memory a starting point.</h2><p>Confirm a teach-back gap, then return here to compare the targeted mission with the same-seed baseline.</p><Link className="button button--outline" to="/app/mission">Start a mission <ArrowRight aria-hidden="true" size={16} /></Link></div>}
    <div className="counterfactual-actions">{deleted ? <div className="decision-complete"><CircleCheck aria-hidden="true" size={18} /><div><strong>Counterfactual complete.</strong><span>Gap and embedding are tombstoned; the default mission is restored.</span></div></div> : !result.memoryAvailable ? <div className="decision-complete"><CircleAlert aria-hidden="true" size={18} /><div><strong>No confirmed memory to delete.</strong><span>Complete and confirm a teach-back first so this comparison has a real memory event.</span></div></div> : <button className="button button--danger" disabled={!canDelete} onClick={() => setSnapshot(api.forgetGap())} type="button">Tombstone gap + embedding <Trash2 aria-hidden="true" size={15} /></button>}<div className="deleted-records"><span>records affected</span>{result.deletedRecords.map((record) => <code key={record}>{record}</code>)}</div></div>
  </div>;
}

function EmptyState({ title, detail, action, to }: { title: string; detail: string; action: string; to: string }) {
  return <div className="empty-state"><div className="empty-state__icon"><CircleAlert aria-hidden="true" size={22} /></div><span className="section-kicker">No current evidence</span><h1>{title}</h1><p>{detail}</p><Link className="button button--signal" to={to}>{action} <ArrowRight aria-hidden="true" size={16} /></Link></div>;
}
