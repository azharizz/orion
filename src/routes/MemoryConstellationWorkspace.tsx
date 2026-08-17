import { useMemo, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent, type MutableRefObject, type ReactNode } from "react";
import { ArrowRight, BookOpen, BookOpenCheck, ChevronDown, CircleAlert, CircleCheck, Database, FileText, GitCompareArrows, LoaderCircle, LockKeyhole, RotateCcw, ShieldAlert, Sparkles, Trash2, X, type LucideIcon } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { constellationFor, type ConstellationAction, type ConstellationEdge, type ConstellationModel, type ConstellationNode } from "../domain/constellation";
import type { CounterfactualResult, GapCandidate, GapDecision, GapDecisionInput, LearningGoalInput, LearningMapNode, Mission, QuestMission, Snapshot } from "../domain/types";
import { isBlockingOperationError } from "../domain/operation";
import { confidenceLabel, missionDiff } from "../domain/policies";
import { useOrion } from "../app/AppContext";
import { LearningConstellation } from "../components/visual/LearningConstellation";
import { constellationRendererEdgeId, type ConstellationGraphHandle } from "../components/visual/ConstellationGraph";
import { CONSTELLATION_SECTORS, isConstellationAnchorPosition, layoutConstellation, sectorForWorldPosition, type ConstellationSector } from "../components/visual/constellationGraphLayout";
import { MissingLinkForge } from "../components/learning/MissingLinkForge";
import { TeachBackResult } from "../components/learning/TeachBackResult";
import { ProcessingButton } from "../components/ui/ProcessingButton";
import { LearnerPassport } from "../components/passport/LearnerPassport";
import { VoiceTeachBack, type SpeechToTextFactory } from "../components/speech/VoiceTeachBack";
import { BookArt } from "../components/visual/BookArt";
import { mockPassportProfileFor } from "../fixtures/passportProfile";
import { formatMissionTime, TracePanel, useMissionClock } from "./ProductPages";
import type { OrionCommand, RuntimeStatus } from "../ports/orionTransport";
import type { BootstrapStage } from "../app/OrionSessionStore";

export type WorkspacePanel = "home" | "mission" | "review" | "return" | "passport" | "memory" | "counterfactual" | "text";
type WorkspaceDispatch = (command: OrionCommand) => Promise<Snapshot>;

const APP_GUIDE_STORAGE_KEY = "orion.constellation.app.guide.v1";
const APP_GUIDE_STEPS = [
  {
    title: "Drag the sky to travel.",
    detail: "The rings are a map. The nodes stay stable so position never pretends to be learning truth.",
  },
  {
    title: "Select a star to inspect it.",
    detail: "The inspector explains the selected object and offers the one safe next action for this state.",
  },
  {
    title: "Follow a relationship line.",
    detail: "Lines are existing relationships between records. Select one to see both endpoints.",
  },
] as const;

function readAppGuideState() {
  try {
    return window.localStorage.getItem(APP_GUIDE_STORAGE_KEY) !== "dismissed";
  } catch {
    return true;
  }
}

const panelLabels: Record<WorkspacePanel, string> = {
  home: "Now",
  mission: "Teach-back",
  review: "Evidence",
  return: "Retrieve memory",
  passport: "Passport",
  memory: "Memory",
  counterfactual: "Proof",
  text: "Graph in words",
};

const panelIcons: Record<WorkspacePanel, LucideIcon> = {
  home: Sparkles,
  mission: BookOpenCheck,
  review: ShieldAlert,
  return: RotateCcw,
  passport: FileText,
  memory: Trash2,
  counterfactual: GitCompareArrows,
  text: Database,
};

function normalizePanel(value: string | null): WorkspacePanel {
  return value && value in panelLabels ? value as WorkspacePanel : "home";
}

function hasRetrievableMemory(snapshot: Snapshot) {
  return snapshot.memoryState === "confirmed" || snapshot.memoryState === "repaired";
}

function requiresHypothesisReview(snapshot: Snapshot) {
  return snapshot.memoryState === "hypothesis";
}

function memoryStateLabel(snapshot: Snapshot) {
  switch (snapshot.memoryState) {
    case "confirmed": return "confirmed gap";
    case "repaired": return "repaired connection";
    case "hypothesis": return "hypothesis only";
    case "dismissed": return "dismissed history";
    case "forgotten": return "forgotten memory";
    default: return "baseline path";
  }
}

function runtimeCapabilitySummary(runtimeStatus: RuntimeStatus): string {
  const provider = runtimeStatus.inferenceProvider === "bedrock-runtime"
    ? `NOVA MICRO ALTERNATIVE${runtimeStatus.modelId ? ` · ${runtimeStatus.modelId}` : ""}`
    : runtimeStatus.inferenceProvider === "bedrock"
      ? `BEDROCK MANTLE LUNA${runtimeStatus.modelId ? ` · ${runtimeStatus.modelId}` : ""}`
      : runtimeStatus.inferenceProvider
        ? `${runtimeStatus.inferenceProvider}${runtimeStatus.modelId ? ` · ${runtimeStatus.modelId}` : ""}${runtimeStatus.fallbackModelId ? ` · fallback ${runtimeStatus.fallbackModelId}` : ""}`
        : "provider / undisclosed";
  return [
    `inference / ${provider}`,
    `agent / ${runtimeStatus.agentMode}`,
    `database / ${runtimeStatus.databaseMode}`,
    `vector / ${runtimeStatus.vectorMode}`,
    `MCP / ${runtimeStatus.mcpMode}`,
    `artifacts / ${runtimeStatus.artifactMode}`,
  ].join(" · ");
}

function liveRuntimeNeedsAttention(snapshot: Snapshot, runtimeStatus: RuntimeStatus, isBootstrapping: boolean, error?: string): boolean {
  if (snapshot.mode.mode !== "live") return false;
  return isBootstrapping
    || Boolean(error)
    || isBlockingOperationError(snapshot)
    || runtimeStatus.dataMode !== "live"
    || runtimeStatus.agentMode === "unavailable"
    || runtimeStatus.databaseMode === "unavailable"
    || runtimeStatus.vectorMode === "unavailable"
    || runtimeStatus.mcpMode === "unavailable"
    || runtimeStatus.artifactMode === "unavailable";
}

function liveActionsBlocked(snapshot: Snapshot, runtimeStatus: RuntimeStatus, isBootstrapping: boolean): boolean {
  if (snapshot.mode.mode !== "live") return false;
  return isBootstrapping
    || isBlockingOperationError(snapshot)
    || runtimeStatus.dataMode !== "live"
    || runtimeStatus.agentMode === "unavailable"
    || runtimeStatus.databaseMode === "unavailable";
}

function runtimeBadgeLabel(snapshot: Snapshot, runtimeStatus: RuntimeStatus, isBootstrapping: boolean): string {
  if (snapshot.mode.mode !== "live") return snapshot.mode.label;
  if (isBootstrapping) return "LIVE · CONNECTING";
  if (isBlockingOperationError(snapshot) || runtimeStatus.dataMode !== "live" || runtimeStatus.agentMode === "unavailable") return "LIVE · UNAVAILABLE";
  return runtimeStatus.inferenceProvider === "bedrock-runtime"
    ? "LIVE · NOVA MICRO ALTERNATIVE"
    : runtimeStatus.inferenceProvider === "bedrock"
      ? "LIVE · BEDROCK MANTLE LUNA"
      : "LIVE BACKEND";
}

function runtimeBadgeDescription(snapshot: Snapshot, runtimeStatus: RuntimeStatus, isBootstrapping: boolean): string {
  if (snapshot.mode.mode !== "live") return snapshot.mode.description;
  if (isBootstrapping) return "The live backend is connecting. The preview constellation is read-only.";
  if (isBlockingOperationError(snapshot) || runtimeStatus.dataMode !== "live" || runtimeStatus.agentMode === "unavailable") return "The live backend is unavailable or incomplete. No mock action will be submitted.";
  return `Live session connected. Providers run on demand for each learning step. ${runtimeCapabilitySummary(runtimeStatus)}`;
}

function agentSourceLabel(snapshot: Snapshot, runtimeStatus: RuntimeStatus, isBootstrapping: boolean): string {
  if (snapshot.mode.mode === "replay") return "REPLAY FIXTURE";
  if (snapshot.mode.mode === "mock") return "MOCK AGENT";
  if (isBootstrapping) return "LIVE BACKEND · CONNECTING";
  if (runtimeStatus.agentMode === "live" && !isBlockingOperationError(snapshot)) {
    return runtimeStatus.inferenceProvider === "bedrock-runtime" ? "NOVA MICRO ALTERNATIVE" : runtimeStatus.inferenceProvider === "bedrock" ? "BEDROCK MANTLE LUNA" : "LIVE AGENT";
  }
  return "LIVE BACKEND · UNAVAILABLE";
}

function RuntimeRecoveryActions({ onRetry }: { onRetry: () => void }) {
  return <div className="constellation-workspace__runtime-actions"><button className="button button--quiet" onClick={onRetry} type="button">Retry live connection</button><button className="button button--quiet" onClick={() => { window.location.href = "/app?mode=replay&scenario=memory-present&panel=return"; }} type="button">Open replay demo</button></div>;
}

function WorkspaceRuntimeBanner({ snapshot, runtimeStatus, isBootstrapping, bootstrapStage, error, onRetry }: { snapshot: Snapshot; runtimeStatus: RuntimeStatus; isBootstrapping: boolean; bootstrapStage: BootstrapStage; error?: string; onRetry: () => void }) {
  if (!liveRuntimeNeedsAttention(snapshot, runtimeStatus, isBootstrapping, error)) return null;
  const capabilityIssue = !isBootstrapping && !error && !isBlockingOperationError(snapshot) && (runtimeStatus.dataMode !== "live" || runtimeStatus.agentMode === "unavailable" || runtimeStatus.databaseMode === "unavailable" || runtimeStatus.vectorMode === "unavailable" || runtimeStatus.mcpMode === "unavailable" || runtimeStatus.artifactMode === "unavailable");
  if (isBootstrapping) {
    const copy = bootstrapStage === "checking"
      ? { title: "Restoring your live constellation", detail: "Your signed session is open. Orion is checking the live runtime contract before enabling actions." }
      : { title: "Connecting to live backend", detail: "Opening a signed session and waking the API. The Lambda backend may be waking from standby (a cold start), so first load can take a few seconds; no provider action runs yet." };
    return <div aria-busy="true" aria-live="polite" className="status-banner status-banner--pending constellation-workspace__runtime-banner" role="status"><LoaderCircle aria-hidden="true" className="constellation-workspace__status-spin" size={17} /><div><strong>{copy.title}</strong><span>{copy.detail}</span></div></div>;
  }
  if (error) {
    return <div aria-live="assertive" className="status-banner status-banner--error constellation-workspace__runtime-banner" role="alert"><CircleAlert aria-hidden="true" size={17} /><div><strong>Live action needs attention</strong><span>{error} No local mock or replay fallback was used.</span><RuntimeRecoveryActions onRetry={onRetry} /></div></div>;
  }
  if (isBlockingOperationError(snapshot)) {
    return <div aria-live="assertive" className="status-banner status-banner--error constellation-workspace__runtime-banner" role="alert"><CircleAlert aria-hidden="true" size={17} /><div><strong>Live backend unavailable</strong><span>{snapshot.operation.detail ?? "The live backend did not return a usable session."} No local fallback will be submitted.</span><RuntimeRecoveryActions onRetry={onRetry} /></div></div>;
  }
  if (capabilityIssue) {
    return <div aria-live="assertive" className="status-banner status-banner--error constellation-workspace__runtime-banner" role="alert"><CircleAlert aria-hidden="true" size={17} /><div><strong>Live capabilities are incomplete</strong><span>{runtimeCapabilitySummary(runtimeStatus)}. Orion will not silently replace unavailable providers with mock data.</span><RuntimeRecoveryActions onRetry={onRetry} /></div></div>;
  }
  return null;
}

function primaryPanel(snapshot: Snapshot): { panel: WorkspacePanel; label: string } {
  if (!snapshot.attempt) {
    return {
      panel: "mission",
      label: "View quest details",
    };
  }
  if (snapshot.evaluationProposal?.evaluationResult?.status === "accepted" && !snapshot.activeGap) {
    return {
      panel: "mission",
      label: "View next quest details",
    };
  }
  if (snapshot.memoryState === "hypothesis") {
    return {
      panel: "review",
      label: "Review the gap",
    };
  }
  if (snapshot.memoryState === "confirmed" && snapshot.restartCount === 0) {
    return {
      panel: "return",
      label: "Restart and retrieve",
    };
  }
  if (snapshot.memoryState === "dismissed" || snapshot.memoryState === "forgotten") {
    return {
      panel: "mission",
      label: "View baseline details",
    };
  }
  return {
    panel: "mission",
    label: snapshot.memoryState === "repaired" ? "Test transfer again" : "Repair the connection",
  };
}

function nodePanel(node: ConstellationNode, snapshot: Snapshot): WorkspacePanel {
  if (node.kind === "artifact") return "passport";
  if (node.kind === "portal") return "counterfactual";
  if (node.kind === "gap" || node.kind === "attempt" || node.kind === "evidence") return snapshot.attempt ? "review" : "home";
  if (node.kind === "mission" || node.kind === "quest" || node.kind === "intervention") return "mission";
  return "home";
}

function nodeKindLabel(node: ConstellationNode) {
  return node.kind.replace(/(^|_)(\w)/g, (_match, _separator: string, letter: string) => ` ${letter.toUpperCase()}`).trim();
}

type SelectedQuestMissionContext =
  | { status: "ready"; source: "quest"; quest: QuestMission; mission: Mission }
  | { status: "ready"; source: "retrieved"; mission: Mission }
  | { status: "invalid"; detail: string };

function isRetrievedMissionContext(snapshot: Snapshot) {
  const currentMissionIsAdapted = snapshot.currentMission.missionId === snapshot.adaptedMission.missionId
    || (snapshot.memoryState === "repaired"
      && snapshot.currentMission.kind === "transfer"
      && snapshot.currentMission.conceptId === snapshot.adaptedMission.conceptId);
  return !snapshot.activeQuestId
    && snapshot.restartCount > 0
    && hasRetrievableMemory(snapshot)
    && snapshot.currentMission.missionId !== snapshot.defaultMission.missionId
    && currentMissionIsAdapted;
}

function selectedQuestMissionContext(snapshot: Snapshot, previewQuestId?: string): SelectedQuestMissionContext {
  const questId = previewQuestId ?? snapshot.activeQuestId;
  if (!questId) {
    if (isRetrievedMissionContext(snapshot)) {
      return { status: "ready", source: "retrieved", mission: snapshot.currentMission };
    }
    return {
      status: "invalid",
      detail: "No quest is selected. Select a quest before opening Teach Back.",
    };
  }

  const quest = snapshot.learningMap.quests.find((item) => item.questId === questId);
  if (!quest) {
    return {
      status: "invalid",
      detail: `Selected quest ${questId} is not present in the approved learning map.`,
    };
  }

  if (previewQuestId === undefined && quest.mission.missionId !== snapshot.currentMission.missionId) {
    return {
      status: "invalid",
      detail: `Selected quest ${quest.questId} uses mission ${quest.mission.missionId}, but the session reports ${snapshot.currentMission.missionId}. No teach-back was opened or submitted.`,
    };
  }

  return { status: "ready", source: "quest", quest, mission: quest.mission };
}

function missionContextError(detail: string) {
  return <div aria-live="assertive" className="status-banner status-banner--error" role="alert"><CircleAlert aria-hidden="true" size={17} /><div><strong>Teach-back unavailable</strong><span>{detail}</span></div></div>;
}

const workspaceActionLabels: Record<Exclude<ConstellationAction, "select">, string> = {
  start: "View quest details",
  confirm: "Confirm gap",
  correct: "Correct wording",
  defer: "Not sure yet",
  dismiss: "Dismiss gap",
  repair: "Repair connection",
  forget: "Forget memory",
  compare: "Compare memory states",
  "open-artifact": "Open Passport",
};

function WorkspaceRail({ activePanel, onOpen, onReset }: { activePanel: WorkspacePanel; onOpen: (panel: WorkspacePanel) => void; onReset: () => void }) {
  const [moreOpen, setMoreOpen] = useState(activePanel === "passport" || activePanel === "memory" || activePanel === "counterfactual" || activePanel === "text");
  const primaryItems: WorkspacePanel[] = ["home", "mission"];
  const secondaryItems: WorkspacePanel[] = ["passport", "memory", "counterfactual", "text"];
  function open(panel: WorkspacePanel) {
    if (secondaryItems.includes(panel)) setMoreOpen(true);
    onOpen(panel);
  }
  function railButton(panel: WorkspacePanel) {
    const Icon = panelIcons[panel];
    return (
      <button
        aria-current={activePanel === panel ? "page" : undefined}
        aria-label={panelLabels[panel]}
        className={`constellation-workspace__rail-button${activePanel === panel ? " is-active" : ""}`}
        key={panel}
        onClick={() => open(panel)}
        title={panelLabels[panel]}
        type="button"
      >
        <Icon aria-hidden="true" size={15} strokeWidth={1.5} />
        <span>{panelLabels[panel]}</span>
      </button>
    );
  }
  return (
    <nav aria-label="Memory constellation panels" className="constellation-workspace__rail" id="workspace-rail" tabIndex={-1}>
      {primaryItems.map(railButton)}
      <button aria-controls="workspace-more-panels" aria-expanded={moreOpen} aria-label="More workspace panels" className={`constellation-workspace__rail-button${moreOpen ? " is-active" : ""}`} onClick={() => setMoreOpen((value) => !value)} title="More" type="button"><ChevronDown aria-hidden="true" size={15} /><span>More</span></button>
      {moreOpen ? <div aria-label="More workspace panels" className="constellation-workspace__rail-more" id="workspace-more-panels" role="group">{secondaryItems.map(railButton)}<a aria-label="Open Orion documentation" className="constellation-workspace__rail-button" href="/docs/index.html" rel="noreferrer" target="_blank" title="Docs"><BookOpen aria-hidden="true" size={15} strokeWidth={1.5} /><span>Docs</span></a><button aria-label="Open learner reset controls" className="constellation-workspace__rail-button constellation-workspace__rail-button--danger" onClick={onReset} title="Start over" type="button"><Trash2 aria-hidden="true" size={15} /><span>Start over</span></button></div> : null}
    </nav>
  );
}

function WorkspaceOverlay({ panel, title, eyebrow, wide = false, onClose, children }: { panel: WorkspacePanel; title: string; eyebrow: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  const titleId = `workspace-${panel}-title`;
  const bodyId = `workspace-${panel}-body`;
  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex=\"-1\"])")].filter((element) => element.getClientRects().length > 0);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  return (
    <section aria-describedby={bodyId} aria-labelledby={titleId} aria-modal="true" className={`constellation-workspace__overlay${wide ? " constellation-workspace__overlay--wide" : ""}`} data-panel={panel} onKeyDown={handleKeyDown} role="dialog">
      <header className="constellation-workspace__overlay-header">
        <div>
          <span className="section-kicker">{eyebrow}</span>
          <h1 id={titleId}>{title}</h1>
        </div>
        <button aria-label={`Close ${panelLabels[panel]} panel`} autoFocus className="constellation-workspace__close" onClick={onClose} type="button"><X aria-hidden="true" size={17} /></button>
      </header>
      <div className="constellation-workspace__overlay-body" id={bodyId}>{children}</div>
    </section>
  );
}

function WorkspaceNotice({ snapshot }: { snapshot: Snapshot }) {
  const changed = snapshot.currentMission.missionId !== snapshot.defaultMission.missionId;
  const active = hasRetrievableMemory(snapshot);
  if (!snapshot.attempt && snapshot.restartCount === 0) return null;
  const title = changed
    ? "Retrieved from an earlier attempt."
    : active
      ? "Confirmed memory is ready to change the next mission."
      : snapshot.memoryState === "forgotten"
        ? "Memory forgotten — baseline path restored."
        : snapshot.memoryState === "dismissed"
          ? "Dismissed — this hypothesis is not used for retrieval."
          : "Hypothesis only — no retrieval beam yet.";
  const detail = changed
    ? snapshot.currentMission.memoryReason ?? "A confirmed learning gap changed the next mission."
    : active
      ? "Restart is the boundary that retrieves it."
      : snapshot.memoryState === "forgotten"
        ? "The record remains in history, but it is no longer searchable."
        : "It remains visible for review, but cannot change a future mission until you decide.";
  return <div aria-live="polite" className="constellation-workspace__notice" role="status"><GitCompareArrows aria-hidden="true" size={16} /><div><strong>{title}</strong><span>{detail}</span></div></div>;
}

interface WorkspaceMapTarget {
  id: string;
  label: string;
  node?: ConstellationNode;
}

function WorkspaceMapToolbar({
  model,
  query,
  results,
  targets,
  sectors,
  onQueryChange,
  onSubmit,
  onSelectResult,
  onSelectTarget,
  onSelectSector,
  onFitView,
  onReplayGuide,
}: {
  model: ConstellationModel;
  query: string;
  results: ConstellationNode[];
  targets: WorkspaceMapTarget[];
  sectors: Array<{ sector: ConstellationSector; count: number }>;
  onQueryChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onSelectResult: (node: ConstellationNode) => void;
  onSelectTarget: (target: WorkspaceMapTarget) => void;
  onSelectSector: (sector: ConstellationSector) => void;
  onFitView: () => void;
  onReplayGuide: () => void;
}) {
  return (
    <section aria-label="Constellation map tools" className="constellation-workspace__map-tools">
      <div className="constellation-workspace__map-tools-top">
        <span className="section-kicker">Map / {model.nodes.length} nodes · {model.edges.length} links</span>
        <button className="constellation-workspace__map-tool-link" onClick={onReplayGuide} type="button">Replay guide</button>
      </div>
      <form className="constellation-workspace__map-search" onSubmit={onSubmit}>
        <label htmlFor="workspace-map-search">Find a star</label>
        <div><input aria-autocomplete="list" aria-controls="workspace-map-search-results" aria-expanded={results.length > 0} id="workspace-map-search" onChange={(event) => onQueryChange(event.target.value)} placeholder="Label or source ID" role="combobox" value={query} /><button aria-label="Search constellation" type="submit">Go</button></div>
      </form>
      {results.length > 0 ? <div aria-label="Constellation search results" className="constellation-workspace__map-results" id="workspace-map-search-results" role="listbox">{results.map((node) => <button aria-selected="false" key={node.id} onClick={() => onSelectResult(node)} role="option" type="button"><strong>{node.label}</strong><small>{node.kind} · {node.sourceId ?? node.id}</small></button>)}</div> : null}
      <div className="constellation-workspace__map-actions"><button onClick={onFitView} type="button">Fit view</button>{targets.map((target) => <button disabled={!target.node} key={target.id} onClick={() => onSelectTarget(target)} type="button">{target.label}</button>)}</div>
      {sectors.length > 0 ? <div className="constellation-workspace__map-sectors"><span>Populated sectors</span><div>{sectors.map(({ sector, count }) => <button key={sector.id} onClick={() => onSelectSector(sector)} title={`${sector.label}: ${count} nodes`} type="button">{sector.label} <small>{count}</small></button>)}</div></div> : null}
    </section>
  );
}

function WorkspaceGuide({ model, step, onDismiss, onNext, onBack }: { model: ConstellationModel; step: number; onDismiss: () => void; onNext: () => void; onBack: () => void }) {
  const copy = APP_GUIDE_STEPS[step] ?? APP_GUIDE_STEPS[0];
  return <div className="constellation-workspace__guide"><div aria-labelledby="workspace-guide-title" aria-modal="false" className="constellation-workspace__guide-card" role="dialog"><span className="section-kicker">First orbit · {step + 1} / {APP_GUIDE_STEPS.length}</span><h2 id="workspace-guide-title">{copy.title}</h2><p>{copy.detail}</p><small>{model.nodes.length} nodes loaded · {model.edges.length} relationships loaded · motion is atmospheric only</small><div className="constellation-workspace__guide-actions"><button onClick={onDismiss} type="button">Skip</button>{step > 0 ? <button onClick={onBack} type="button">Back</button> : null}<button className="button--signal" onClick={step === APP_GUIDE_STEPS.length - 1 ? onDismiss : onNext} type="button">{step === APP_GUIDE_STEPS.length - 1 ? "Start exploring" : "Next"}</button></div></div></div>;
}

function GoalSetupOverlay({ agentLabel, agentDisclosure, errorMessage, initialGoal, isBlocked, isPending, onSubmit }: { agentLabel: string; agentDisclosure: string; errorMessage?: string; initialGoal?: LearningGoalInput; isBlocked: boolean; isPending: boolean; onSubmit: (input: LearningGoalInput) => void | Promise<void> }) {
  const [displayName, setDisplayName] = useState(initialGoal?.displayName ?? "");
  const [topic, setTopic] = useState(initialGoal?.topic === "Your learning topic" ? "" : initialGoal?.topic ?? "");
  const [outcome, setOutcome] = useState(initialGoal?.outcome === "explain the central idea clearly" ? "" : initialGoal?.outcome ?? "");
  const [audience, setAudience] = useState(initialGoal?.audience === "a curious new learner" ? "" : initialGoal?.audience ?? "");
  const [background, setBackground] = useState(initialGoal?.background ?? "");
  const [submitting, setSubmitting] = useState(false);
  const valid = displayName.trim().length > 0 && displayName.trim().length <= 48 && topic.trim().length > 0 && outcome.trim().length > 0 && audience.trim().length > 0;
  const generationPending = isPending || submitting;
  const controlsDisabled = generationPending || isBlocked;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || controlsDisabled) return;
    setSubmitting(true);
    try {
      await onSubmit({ displayName: displayName.trim(), topic: topic.trim(), outcome: outcome.trim(), audience: audience.trim(), background: background.trim() });
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <div className="constellation-workspace__onboarding">
      <section aria-busy={generationPending} aria-labelledby="goal-setup-title" aria-modal="false" className="constellation-workspace__onboarding-card" role="dialog">
        <div className="constellation-workspace__onboarding-heading"><span className="section-kicker">First map / goal setup</span><span className="agent-pill">{agentLabel}</span></div>
        <h1 id="goal-setup-title">Give the constellation a reason to exist.</h1>
        <p className="constellation-workspace__onboarding-intro">Tell Orion what you want to learn. It will propose a small map for you to edit and approve before the first teach-back.</p>
        <form className="constellation-workspace__goal-form" onSubmit={submit}>
          <div className="constellation-workspace__goal-grid">
            <label><span>Your name</span><input autoComplete="name" id="goal-display-name" maxLength={48} onChange={(event) => setDisplayName(event.target.value)} placeholder="e.g. Azhar" required value={displayName} /></label>
            <label><span>Topic</span><input autoComplete="off" id="goal-topic" onChange={(event) => setTopic(event.target.value)} placeholder="e.g. photosynthesis or project planning" required value={topic} /></label>
            <label><span>Desired outcome</span><input autoComplete="off" id="goal-outcome" onChange={(event) => setOutcome(event.target.value)} placeholder="e.g. explain it with evidence" required value={outcome} /></label>
            <label><span>Audience</span><input autoComplete="off" id="goal-audience" onChange={(event) => setAudience(event.target.value)} placeholder="e.g. a skeptical new learner" required value={audience} /></label>
            <label className="constellation-workspace__goal-field--wide"><span>Background <small>optional</small></span><textarea id="goal-background" onChange={(event) => setBackground(event.target.value)} placeholder="What do you already know or what prompted this goal?" rows={3} value={background} /></label>
          </div>
          <div className="constellation-workspace__onboarding-footer"><span>Starts with 4–8 proposed nodes · no memory is active yet.</span><ProcessingButton busy={generationPending} busyLabel="Generating map…" className="button--signal" disabled={!valid || isBlocked} icon={isBlocked ? <LockKeyhole size={15} /> : <ArrowRight size={15} />} statusText={generationPending ? `Orion is shaping your first map through the ${agentLabel.toLowerCase()} path. This may take a moment.` : undefined} type="submit">{isBlocked ? "Live setup unavailable" : errorMessage ? "Retry map generation" : "Generate learning map"}</ProcessingButton></div>
        </form>
        {errorMessage && !generationPending ? <div aria-live="assertive" className="constellation-workspace__onboarding-error" role="alert"><CircleAlert aria-hidden="true" size={16} /><div><strong>Map generation did not finish.</strong><span>{errorMessage}</span></div></div> : null}
        <p className="constellation-workspace__onboarding-disclosure"><Sparkles aria-hidden="true" size={14} /> {agentDisclosure} Generated relationships are suggestions, not verified truth.</p>
      </section>
    </div>
  );
}

export function MapProposalOverlay({ snapshot, isPending, onApprove, onReject }: { snapshot: Snapshot; isPending: boolean; onApprove: (proposalId: string, nodes: LearningMapNode[]) => void | Promise<void>; onReject: (proposalId: string) => void | Promise<void> }) {
  const proposal = snapshot.mapProposal;
  const [draftNodes, setDraftNodes] = useState<LearningMapNode[]>(() => proposal?.map.nodes ?? []);
  const [pendingAction, setPendingAction] = useState<string>();
  const pendingActionRef = useRef<string | undefined>(undefined);
  if (!proposal || proposal.status !== "pending") return null;
  const validNodes = draftNodes.filter((node) => node.label.trim().length > 0);
  async function runMapAction(action: string, callback: () => void | Promise<void>) {
    if (isPending || pendingActionRef.current) return;
    pendingActionRef.current = action;
    setPendingAction(action);
    try {
      await callback();
    } finally {
      if (pendingActionRef.current === action) {
        pendingActionRef.current = undefined;
        setPendingAction(undefined);
      }
    }
  }
  async function removeNode(nodeId: string) {
    const action = `remove:${nodeId}`;
    if (isPending || pendingActionRef.current || validNodes.length <= 4) return;
    pendingActionRef.current = action;
    setPendingAction(action);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    setDraftNodes((current) => current.filter((node) => node.id !== nodeId));
    // Keep the processing state mounted for the render that reflects the
    // removal. This prevents the remaining controls from flashing enabled
    // during the local mutation and keeps duplicate edits impossible.
    window.setTimeout(() => {
      if (pendingActionRef.current === action) {
        pendingActionRef.current = undefined;
        setPendingAction(undefined);
      }
    }, 0);
  }
  return (
    <div className="constellation-workspace__onboarding">
      <section aria-labelledby="map-proposal-title" aria-modal="false" className="constellation-workspace__onboarding-card constellation-workspace__onboarding-card--proposal" role="dialog">
        <div className="constellation-workspace__onboarding-heading"><span className="section-kicker">Map proposal / revision {proposal.map.revision}</span><span className="agent-pill">{proposal.metadata.mode.toUpperCase()} AGENT · PENDING APPROVAL</span></div>
        <h1 id="map-proposal-title">Shape the first learning map.</h1>
        <p className="constellation-workspace__onboarding-intro">These nodes came from your goal. Rename or remove anything that does not belong. Approval makes the structure visible; it does not make any learning gap searchable.</p>
        <div aria-live="polite" className="constellation-workspace__proposal-meta"><span>{proposal.map.nodes.length} proposed nodes</span><span>{proposal.map.edges.length} proposed relationships</span><span>confidence / {Math.round(proposal.metadata.confidence * 100)}%</span></div>
        <div className="constellation-workspace__proposal-nodes">
          {draftNodes.map((node) => { const action = `remove:${node.id}`; return <div className="constellation-workspace__proposal-node" key={node.id}><label><span>{node.kind} <small>{Math.round(node.confidence * 100)}%</small></span><input aria-label={`Rename ${node.label}`} disabled={isPending || pendingAction !== undefined} onChange={(event) => setDraftNodes((current) => current.map((item) => item.id === node.id ? { ...item, label: event.target.value } : item))} value={node.label} /></label><ProcessingButton aria-label={`Remove ${node.label}`} busy={pendingAction === action} busyLabel="Removing node…" className="text-button constellation-workspace__proposal-remove" disabled={isPending || pendingAction !== undefined || validNodes.length <= 4} inline onClick={() => { void removeNode(node.id); }} statusText={pendingAction === action ? `Removing ${node.label} from the editable map.` : undefined} type="button">Remove</ProcessingButton></div>; })}
        </div>
        <div className="constellation-workspace__proposal-links"><span className="field-label">Relationships</span><ul>{proposal.map.edges.map((edge) => <li key={edge.id}>{draftNodes.find((node) => node.id === edge.from)?.label ?? edge.from} <strong>— {edge.relation} →</strong> {draftNodes.find((node) => node.id === edge.to)?.label ?? edge.to}</li>)}</ul></div>
        <div className="constellation-workspace__onboarding-footer"><ProcessingButton busy={pendingAction === "reject"} busyLabel="Discarding map…" className="button--quiet button--danger" disabled={isPending || pendingAction !== undefined} icon={<Trash2 size={15} />} onClick={() => { void runMapAction("reject", () => onReject(proposal.proposalId)); }} statusText={pendingAction === "reject" ? "Discarding this proposed map." : undefined}>Start over</ProcessingButton><ProcessingButton busy={pendingAction === "approve"} busyLabel="Approving map…" className="button--signal" disabled={isPending || pendingAction !== undefined || validNodes.length < 4} icon={<ArrowRight size={15} />} onClick={() => { void runMapAction("approve", () => onApprove(proposal.proposalId, validNodes)); }} statusText={pendingAction === "approve" ? "Approving the learner-edited map." : undefined}>Approve this map</ProcessingButton></div>
        <p className="constellation-workspace__onboarding-disclosure"><Database aria-hidden="true" size={14} /> Source / {proposal.metadata.sourceRefs.join(", ") || "your goal"} · approval / learner-controlled</p>
      </section>
    </div>
  );
}

function WorkspaceActionCard({ snapshot, onOpen }: { snapshot: Snapshot; onOpen: (panel: WorkspacePanel) => void }) {
  const action = primaryPanel(snapshot);
  const context = selectedQuestMissionContext(snapshot);
  const contextLabel = context.status !== "ready"
    ? "quest selection needs attention"
    : context.source === "quest"
      ? `Quest / ${context.quest.label}`
      : "Retrieved mission";
  return (
    <aside aria-label="Current selected mission" className="constellation-workspace__action-card">
      <div className="constellation-workspace__action-top"><span className="section-kicker">Current mission</span><span className="quiet-pill">{contextLabel}</span></div>
      <h1>{context.status === "ready" ? context.mission.title : "Mission context needs attention"}</h1>
      <div className="constellation-workspace__action-buttons">
        <button aria-label={context.status === "ready" ? action.label : `${action.label}; selected quest context needs attention`} className="button button--signal" onClick={() => onOpen(action.panel)} type="button">{action.label} <ArrowRight aria-hidden="true" size={15} /></button>
      </div>
    </aside>
  );
}

function WorkspaceInspector({ node, edge, model, snapshot, onAction, onOpen }: { node?: ConstellationNode; edge?: ConstellationEdge; model: ConstellationModel; snapshot: Snapshot; onAction: (action: ConstellationAction, node: ConstellationNode) => void; onOpen: (panel: WorkspacePanel) => void }) {
  if (!node && !edge) return null;
  if (edge) {
    const labels = new Map(model.nodes.map((item) => [item.id, item.label]));
    return <aside aria-label="Selected relationship" className="constellation-workspace__inspector"><span className="section-kicker">Selected relationship</span><strong>{edge.label}</strong><span>{labels.get(edge.from) ?? edge.from} → {labels.get(edge.to) ?? edge.to}</span></aside>;
  }
  const targetPanel = nodePanel(node!, snapshot);
  const actions = node!.actions?.filter((action): action is Exclude<ConstellationAction, "select"> => action !== "select") ?? [];
  return (
    <aside aria-label="Selected constellation object" className="constellation-workspace__inspector">
      <span className="section-kicker">Selected {nodeKindLabel(node!)}</span>
      <strong>{node!.label}</strong>
      <p>{node!.detail}</p>
      <div><span className="quiet-pill">{node!.state}</span>{actions.length === 0 ? <button className="text-button" onClick={() => onOpen(targetPanel)} type="button">Open {panelLabels[targetPanel]} <ArrowRight aria-hidden="true" size={13} /></button> : null}</div>
      {actions.length > 0 ? <div className="constellation-workspace__inspector-actions">{actions.map((action) => <button className="text-button" key={action} onClick={() => onAction(action, node!)} type="button">{workspaceActionLabels[action]} <ArrowRight aria-hidden="true" size={13} /></button>)}</div> : null}
    </aside>
  );
}

interface MissionOverlayProps {
  snapshot: Snapshot;
  previewQuestId?: string;
  responseText: string;
  setResponseText: (value: string) => void;
  confidence: number;
  setConfidence: (value: number) => void;
  peerResponse: string;
  setPeerResponse: (value: string) => void;
  hintOpen: boolean;
  setHintOpen: (value: boolean) => void;
  clock: ReturnType<typeof useMissionClock>;
  controlsDisabled: boolean;
  isPending: boolean;
  isStarted: boolean;
  speechFactory?: SpeechToTextFactory;
  speechDisposeRef: MutableRefObject<(() => void) | null>;
  onBegin?: () => void | Promise<void>;
  onOpenReview?: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function MissionOverlay(props: MissionOverlayProps) {
  const context = selectedQuestMissionContext(props.snapshot, props.previewQuestId);
  if (context.status === "invalid") return missionContextError(context.detail);
  return <MissionOverlayContent {...props} context={context} />;
}

function MissionOverlayContent({ snapshot, responseText, setResponseText, confidence, setConfidence, peerResponse, setPeerResponse, hintOpen, setHintOpen, clock, controlsDisabled, isPending, isStarted, speechFactory, speechDisposeRef, onBegin, onOpenReview, onSubmit, context }: MissionOverlayProps & { context: Extract<SelectedQuestMissionContext, { status: "ready" }> }) {
  const { mission } = context;
  const hypothesisReviewRequired = requiresHypothesisReview(snapshot);
  const missionControlsDisabled = controlsDisabled || hypothesisReviewRequired;
  const summaryLabel = context.source === "quest" ? `Quest / ${context.quest.label}` : `Retrieved mission / ${mission.kind}`;
  const missionChanged = mission.missionId !== snapshot.defaultMission.missionId;
  function handleBlur(event: FocusEvent<HTMLFormElement>) {
    const nextTarget = event.relatedTarget;
    if (!nextTarget || !event.currentTarget.contains(nextTarget as Node)) clock.stop();
  }
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (hypothesisReviewRequired) {
      event.preventDefault();
      onOpenReview?.();
      return;
    }
    onSubmit(event);
  }
  function handleBegin() {
    if (!hypothesisReviewRequired) void onBegin?.();
  }
  return (
    <>
      {hypothesisReviewRequired ? <div aria-live="polite" className="constellation-workspace__notice constellation-workspace__notice--action" role="status"><ShieldAlert aria-hidden="true" size={16} /><div><strong>Review your current hypothesis first.</strong><span>Choose Confirm, Correct, Not sure yet, or Dismiss before starting another teach-back.</span>{onOpenReview ? <button className="button button--outline button--compact" onClick={onOpenReview} type="button">Open Review <ArrowRight aria-hidden="true" size={13} /></button> : null}</div></div> : <WorkspaceNotice snapshot={snapshot} />}
      <div className="constellation-workspace__mission-summary" data-mission-id={mission.missionId} data-quest-id={context.source === "quest" ? context.quest.questId : undefined}>
        <div className="constellation-workspace__mission-summary-top"><span className="section-kicker">{summaryLabel}</span><span className="quiet-pill">{isStarted ? "Teach-back ready" : "Preview · not started"}</span></div>
        {context.source === "quest" ? <p className="constellation-workspace__mission-summary-description"><strong>Quest focus</strong>{context.quest.description}</p> : mission.memoryReason ? <p className="constellation-workspace__mission-summary-description"><strong>Retrieved context</strong>{mission.memoryReason}</p> : null}
        <h2>{mission.title}</h2>
        <p>{mission.prompt}</p>
        <span>Teach this to <strong>{mission.audienceLabel}</strong></span>
        {!isStarted ? <p className="constellation-workspace__mission-summary-scaffold"><strong>Scaffold</strong>{mission.scaffold}</p> : null}
      </div>
      {!isStarted ? <div className="constellation-workspace__mission-preview-note" role="status"><BookOpenCheck aria-hidden="true" size={16} /><span>Preview only. Read the quest before you begin; no timer, recording, or attempt is started.</span></div> : null}
      {!isStarted ? <div className="form-actions constellation-workspace__mission-preview-actions"><ProcessingButton busy={isPending} busyLabel="Preparing teach-back…" className="button--signal" disabled={missionControlsDisabled || isPending} icon={<ArrowRight size={15} />} onClick={handleBegin} statusText={isPending ? "Preparing this quest without losing its mission context." : undefined} type="button">Begin teach-back</ProcessingButton></div> : null}
      {!isStarted ? null : <>
      {clock.timedOut ? <div className="status-banner status-banner--error" role="alert"><CircleAlert aria-hidden="true" size={17} /><div><strong>Mission time limit reached</strong><span>This local checkpoint is read-only now. Open Now to begin a fresh teach-back.</span></div></div> : null}
      <form aria-describedby="workspace-mission-help" className="teach-back-form" onBlur={handleBlur} onSubmit={handleSubmit}>
        <div className="form-block"><div className="form-block__top"><label className="field-label" htmlFor="workspace-response">Your teach-back</label><span aria-atomic="true" aria-live="polite" className="form-count" id="workspace-mission-time" role="timer">{clock.timedOut ? "time limit reached" : `${formatMissionTime(clock.remainingSeconds)} remaining`}</span></div><textarea aria-describedby="workspace-response-help workspace-mission-help" disabled={missionControlsDisabled} id="workspace-response" minLength={12} onChange={(event) => { setResponseText(event.target.value); clock.begin(); }} placeholder="Explain the concept in your own words. What is the missing link?" required rows={6} value={responseText} /><div className="form-help" id="workspace-response-help">Use an example, counterexample, or causal connection. Short is fine; specific is better.</div><div className="form-help" id="workspace-mission-help">The countdown starts when you type or after recording is confirmed. Local Whisper setup does not consume mission time. Your response becomes evidence, not a permanent label.</div></div>
        <VoiceTeachBack disabled={missionControlsDisabled} onChange={setResponseText} onRecordingStart={clock.begin} registerDispose={(dispose) => { speechDisposeRef.current = dispose; }} speechFactory={speechFactory} value={responseText} />
        <details className="mission-details"><summary><span>Confidence signal</span><strong>{confidenceLabel(confidence)}</strong></summary><div className="confidence-block"><fieldset disabled={missionControlsDisabled}><legend className="field-label">How confident are you?</legend><div className="confidence-options">{[1, 2, 3, 4, 5].map((value) => <label className={confidence === value ? "is-selected" : ""} key={value}><input checked={confidence === value} name="workspace-confidence" onChange={() => setConfidence(value)} type="radio" value={value} /><span>{value}</span><small>{confidenceLabel(value)}</small></label>)}</div></fieldset></div></details>
        <details className="mission-details mission-details--peer"><summary><span>{missionChanged ? "Adapted peer challenge" : "Skeptical peer"}</span><strong>Optional response</strong></summary><div className="peer-block"><p>{snapshot.intervention.peerQuestion}</p><textarea aria-label={missionChanged ? "Answer to the adapted peer challenge" : "Answer to the peer challenge"} disabled={missionControlsDisabled} onChange={(event) => setPeerResponse(event.target.value)} placeholder="Answer in one or two sentences." rows={3} value={peerResponse} /></div></details>
        <div className="hint-row"><button className="text-button" disabled={missionControlsDisabled} onClick={() => setHintOpen(!hintOpen)} type="button"><ChevronDown aria-hidden="true" size={15} /> {hintOpen ? "Hide hint" : "Need a hint?"}</button>{hintOpen ? <span><strong>Scaffold</strong> {mission.scaffold}</span> : null}</div>
        <div className="form-actions"><ProcessingButton busy={isPending} busyLabel="Evaluating teach-back…" className="button--signal" disabled={missionControlsDisabled || clock.timedOut} icon={<ArrowRight size={16} />} type="submit">{clock.timedOut ? "Time limit reached" : "Submit teach-back"}</ProcessingButton><span className="form-actions__note"><LockKeyhole aria-hidden="true" size={14} /> Typed and on-device Whisper drafts are editable before submission.</span></div>
      </form>
      </>}
    </>
  );
}

function CorrectedWording({ gap }: { gap?: Snapshot["activeGap"] }) {
  const wording = gap?.correctedValue?.trim();
  if (!wording) return null;
  return <div className="decision-complete" role="note"><CircleCheck aria-hidden="true" size={18} /><div><strong>Learner-corrected wording</strong><span>{wording}</span></div></div>;
}

function AgentProposalDisclosure({ snapshot, agentLabel }: { snapshot: Snapshot; agentLabel: string }) {
  const metadata = snapshot.evaluationProposal?.metadata;
  if (!metadata) return null;
  return <div className="workspace-agent-disclosure" role="note"><Sparkles aria-hidden="true" size={14} /><div><strong>{agentLabel} · proposal, not truth</strong><span>Source / {metadata.sourceRefs.join(", ") || "learner response"} · confidence / {Math.round(metadata.confidence * 100)}% · approval / {metadata.approvalState}</span></div></div>;
}

function HypothesisCandidateReview({ dispatch, isPending, snapshot, decisionBlocked }: { dispatch: WorkspaceDispatch; isPending: boolean; snapshot: Snapshot; decisionBlocked: boolean }) {
  const evaluation = snapshot.evaluationProposal;
  const candidates = evaluation?.gapProposals ?? [];
  if (candidates.length === 0) return null;
  const selected = evaluation?.selectedCandidateId
    ? candidates.find((candidate) => candidate.candidateId === evaluation.selectedCandidateId)
    : undefined;
  if (selected) {
    return <div className="workspace-hypothesis-selected" role="status"><CircleCheck aria-hidden="true" size={17} /><div><strong>One hypothesis selected</strong><span>{selected.label} is the only candidate active in the constellation. The other {Math.max(0, candidates.length - 1)} candidate{candidates.length === 2 ? " remains" : "s remain"} in attempt history only.</span></div></div>;
  }
  return (
    <section aria-label="Hypothesis candidates" className="workspace-hypothesis-review">
      <div className="workspace-hypothesis-review__heading"><div><span className="section-kicker">Review / {candidates.length} bounded hypotheses</span><h2>Choose the link worth testing.</h2></div><span className="status-pill status-pill--hypothesis">No active star</span></div>
      <p>Orion found more than one unresolved rubric move. Pick one to review and decide. None of these candidates can affect retrieval or add a constellation star until you choose.</p>
      <div className="workspace-hypothesis-grid">
        {candidates.map((candidate) => <HypothesisCandidateCard candidate={candidate} decisionBlocked={decisionBlocked} dispatch={dispatch} isPending={isPending} key={candidate.candidateId} />)}
      </div>
    </section>
  );
}

function HypothesisCandidateCard({ candidate, decisionBlocked, dispatch, isPending }: { candidate: GapCandidate; decisionBlocked: boolean; dispatch: WorkspaceDispatch; isPending: boolean }) {
  return <article className="workspace-hypothesis-card"><div className="workspace-hypothesis-card__top"><span className="section-kicker">{candidate.criterionId}</span><span className={`status-pill status-pill--${candidate.confidence}`}>{candidate.confidence} confidence</span></div><h3>{candidate.label}</h3><p>{candidate.plainLanguage}</p><small>{candidate.rationale}</small><ProcessingButton aria-label={`Use hypothesis: ${candidate.label}`} busy={isPending} busyLabel="Selecting hypothesis…" className="button--outline button--compact" disabled={decisionBlocked} onClick={() => { void dispatch({ type: "select-hypothesis", input: { candidateId: candidate.candidateId } }).catch(() => undefined); }}>Use this hypothesis</ProcessingButton></article>;
}

function AgentRecommendationBlock({ dispatch, snapshot, isPending, agentLabel }: { dispatch: WorkspaceDispatch; snapshot: Snapshot; isPending: boolean; agentLabel: string }) {
  if (snapshot.learningMap.status !== "approved") return null;
  const pending = snapshot.nodeProposals.filter((proposal) => proposal.metadata.approvalState === "pending");
  const approved = snapshot.nodeProposals.filter((proposal) => proposal.metadata.approvalState === "approved");
  return (
    <section aria-label="Agent practice recommendations" className="workspace-agent-recommendations">
      <div className="workspace-agent-recommendations__heading"><div><span className="section-kicker">Bounded recommendation</span><h2>Need another way in?</h2></div><span className="agent-pill">{agentLabel}</span></div>
      <p>The agent can suggest one focused practice node when you are still unsure. It stays outside the active map until you approve it.</p>
      <ProcessingButton busy={isPending} busyLabel="Preparing a practice node…" className="button--outline" icon={<Sparkles size={14} />} onClick={() => { void dispatch({ type: "request-node-proposals", input: { reason: "Learner says they are still unsure and wants another practice step." } }).catch(() => undefined); }}>I’m still unsure — propose a practice node</ProcessingButton>
      {pending.map((proposal) => <article className="workspace-agent-recommendations__proposal" key={proposal.proposalId}><div><span className="section-kicker">Pending node · {proposal.node.kind}</span><h3>{proposal.node.label}</h3><p>{proposal.rationale}</p><small>source / {proposal.metadata.sourceRefs.join(", ")} · confidence / {Math.round(proposal.metadata.confidence * 100)}%</small></div><div className="action-row action-row--compact"><ProcessingButton busy={isPending} busyLabel="Approving…" className="button--signal button--compact" onClick={() => { void dispatch({ type: "approve-node-proposal", input: { proposalId: proposal.proposalId } }).catch(() => undefined); }}>Approve node</ProcessingButton><ProcessingButton busy={isPending} busyLabel="Declining…" className="button--quiet button--compact" onClick={() => { void dispatch({ type: "reject-node-proposal", input: { proposalId: proposal.proposalId } }).catch(() => undefined); }}>Not now</ProcessingButton></div></article>)}
      {pending.length === 0 && approved.length > 0 ? <p className="workspace-agent-recommendations__approved"><CircleCheck aria-hidden="true" size={14} /> Approved practice nodes: {approved.map((proposal) => proposal.node.label).join(", ")}</p> : null}
    </section>
  );
}

interface ReviewOverlayProps {
  dispatch: WorkspaceDispatch;
  isPending: boolean;
  snapshot: Snapshot;
  correction: string;
  setCorrection: (value: string) => void;
  onOpen: (panel: WorkspacePanel) => void;
  agentLabel: string;
}

export function ReviewOverlay({ dispatch, isPending, snapshot, correction, setCorrection, onOpen, agentLabel }: ReviewOverlayProps) {
  const attempt = snapshot.attempt;
  const gap = snapshot.activeGap;
  const historical = Boolean(gap && (gap.status === "DISMISSED" || gap.status === "FORGOTTEN" || gap.status === "STALE") || snapshot.memoryState === "dismissed" || snapshot.memoryState === "forgotten");
  const repaired = gap?.status === "REPAIRED";
  const accepted = snapshot.evaluationProposal?.evaluationResult?.status === "accepted";
  const hypothesisCandidates = snapshot.evaluationProposal?.gapProposals ?? [];
  const selectionRequired = hypothesisCandidates.length > 0 && !gap;
  const hasDecision = Boolean(gap && (gap.status !== "HYPOTHESIS" || historical));
  const decisionBlocked = snapshot.mode.mode === "live" && isBlockingOperationError(snapshot);
  const canCorrect = correction.trim().length > 0;

  if (!attempt) return <div className="constellation-workspace__empty"><CircleAlert aria-hidden="true" size={20} /><strong>No teach-back to review yet.</strong><span>Start with one explanation so Orion can show the evidence behind its hypothesis.</span><button className="button button--signal" onClick={() => onOpen("mission")} type="button">Open teach-back <ArrowRight aria-hidden="true" size={15} /></button></div>;

  async function decide(decision: GapDecision) {
    if (decisionBlocked || !gap || (decision === "correct" && !canCorrect)) return;
    try {
      const next = await dispatch({ type: "decide-gap", input: { decision, correctedValue: correction.trim() || undefined } });
      if (decision !== "defer" && next.operation.state !== "error") onOpen("return");
    } catch {
      // The session store exposes the provider error in the workspace shell.
    }
  }

  async function saveForgeHypothesis(input: GapDecisionInput) {
    if (decisionBlocked || !gap) return;
    try {
      await dispatch({ type: "decide-gap", input });
    } catch {
      // The session store exposes the provider error in the workspace shell.
    }
  }

  return (
    <>
      <WorkspaceNotice snapshot={snapshot} />
      <div className="workspace-response-receipt"><div><span className="section-kicker">Attempt / {attempt.eventId}</span><span>confidence / {attempt.confidence} · {confidenceLabel(attempt.confidence)}</span></div><p>{attempt.responseText}</p><small>mission / {attempt.missionId} · captured / {attempt.createdAt}</small></div>
      <AgentProposalDisclosure agentLabel={agentLabel} snapshot={snapshot} />
      {snapshot.evaluationProposal?.evaluationResult ? <TeachBackResult agentProposalConfidence={snapshot.evaluationProposal.metadata.confidence} evaluationResult={snapshot.evaluationProposal.evaluationResult} learnerConfidence={attempt.confidence} /> : null}
      {accepted ? <div className="decision-complete workspace-accepted-result" role="status"><CircleCheck aria-hidden="true" size={18} /><div><strong>Accepted — no practice gap created.</strong><span>Orion found every required learning move, so it did not add another star or ask you to approve a memory label.</span><div className="action-row action-row--compact"><button className="button button--signal button--compact" onClick={() => onOpen("mission")} type="button">Start another teach-back <ArrowRight aria-hidden="true" size={15} /></button></div></div></div> : selectionRequired ? <HypothesisCandidateReview decisionBlocked={decisionBlocked} dispatch={dispatch} isPending={isPending} snapshot={snapshot} /> : <>
        <HypothesisCandidateReview decisionBlocked={decisionBlocked} dispatch={dispatch} isPending={isPending} snapshot={snapshot} />
        <MissingLinkForge attempt={attempt} disabled={decisionBlocked || hasDecision || isPending} gap={gap} onSubmit={saveForgeHypothesis} />
        <AgentRecommendationBlock agentLabel={agentLabel} dispatch={dispatch} isPending={isPending} snapshot={snapshot} />
      <div className="workspace-decision-card">
        <div className="gap-review-card__top"><span className="section-kicker">Proposed memory</span><span className={`status-pill status-pill--${gap?.status.toLowerCase() ?? "hypothesis"}`}>{gap?.status ?? "HYPOTHESIS"}</span></div>
        <h2>{gap?.correctedValue?.trim() ?? gap?.label ?? "A bounded explanation gap"}</h2>
        <p>{gap?.plainLanguage ?? "Orion is not ready to name a durable gap yet."}</p>
        <CorrectedWording gap={gap} />
        {hasDecision ? <div className="decision-complete" role="status"><CircleCheck aria-hidden="true" size={18} /><div><strong>{repaired ? "The learning move is repaired." : gap?.status === "DISMISSED" ? "You dismissed this interpretation." : gap?.status === "FORGOTTEN" ? "This interpretation is forgotten." : "You chose what to remember."}</strong><span>{repaired ? "Orion is ready to test transfer with lighter scaffolding." : historical ? "It remains visible as history, but cannot influence active retrieval." : "Its future use is controlled by this status."}</span>{repaired ? <div className="action-row action-row--compact"><button className="button button--outline button--compact" onClick={() => onOpen("passport")} type="button">Open Passport</button><button className="button button--quiet button--compact" onClick={() => onOpen("return")} type="button">See retrieval proof <ArrowRight aria-hidden="true" size={15} /></button></div> : null}</div></div> : <><label className="field-label" htmlFor="workspace-correction">Correct the wording (optional)</label><input aria-describedby="workspace-correction-help" disabled={decisionBlocked || isPending} id="workspace-correction" onChange={(event) => setCorrection(event.target.value)} placeholder="Optional correction" value={correction} /><div className="form-help" id="workspace-correction-help">Correct wording is enabled when you enter the replacement phrase.</div><p className="form-help">Confirm or correct makes this gap searchable. Not sure keeps it a hypothesis. Dismiss archives it.</p><div className="decision-grid"><ProcessingButton aria-label="Confirm this learning gap" busy={isPending} busyLabel="Confirming…" className="button--signal" disabled={decisionBlocked || !gap} onClick={() => void decide("accept")}>Confirm gap</ProcessingButton><ProcessingButton aria-label="Correct the proposed learning gap" busy={isPending} busyLabel="Saving correction…" className="button--outline" disabled={decisionBlocked || !gap || !canCorrect} onClick={() => void decide("correct")}>Correct wording</ProcessingButton><ProcessingButton aria-label="Keep this learning gap as an uncertain hypothesis" busy={isPending} busyLabel="Keeping as hypothesis…" className="button--quiet" disabled={decisionBlocked || !gap} onClick={() => void decide("defer")}>Not sure yet</ProcessingButton><ProcessingButton aria-label="Dismiss this learning gap" busy={isPending} busyLabel="Dismissing…" className="button--quiet button--danger" disabled={decisionBlocked || !gap} onClick={() => void decide("dismiss")}>Dismiss</ProcessingButton></div><p className="microcopy"><ShieldAlert aria-hidden="true" size={13} /> A model hypothesis never becomes a permanent label without your decision.</p></>}
      </div></>}
    </>
  );
}

function ReturnOverlay({ dispatch, isPending, snapshot, onOpen }: { dispatch: WorkspaceDispatch; isPending: boolean; snapshot: Snapshot; onOpen: (panel: WorkspacePanel) => void }) {
  const changed = snapshot.currentMission.missionId !== snapshot.defaultMission.missionId;
  return (
    <>
      <WorkspaceNotice snapshot={snapshot} />
      {snapshot.restartCount === 0 ? <div className="workspace-restart-card"><RotateCcw aria-hidden="true" size={21} /><div><span className="section-kicker">Restart boundary</span><h2>Close the old conversation.</h2><p>Rebuild the next view from the adapter. The graph will show whether the confirmed memory changed the route.</p><ProcessingButton busy={isPending} busyLabel="Retrieving memory…" className="button--signal" icon={<RotateCcw size={15} />} onClick={() => { void dispatch({ type: "restart", input: {} }).catch(() => undefined); }}>Restart and retrieve</ProcessingButton></div></div> : <><div className="workspace-return-proof"><div><span className="section-kicker">Restart / {snapshot.restartCount}</span><h2>{changed ? "Memory present. Motion changed." : "Baseline restored."}</h2><p>{snapshot.operation.detail}</p></div><span className={`proof-chip ${changed ? "proof-chip--signal" : ""}`}><span /> {changed ? "adapted mission" : "default mission"}</span></div><div className="workspace-mission-compare"><article><span>Without confirmed memory</span><h3>{snapshot.defaultMission.title}</h3><p>{snapshot.defaultMission.prompt}</p></article><ArrowRight aria-hidden="true" size={18} /><article className={changed ? "is-changed" : ""}><span>With retrieved memory</span><h3>{snapshot.currentMission.title}</h3><p>{snapshot.currentMission.prompt}</p><div className="changed-fields">{missionDiff(snapshot.currentMission).map((field) => <span key={field}>{field}</span>)}</div></article></div><TracePanel snapshot={snapshot} /><div className="action-row"><button className="button button--signal" onClick={() => onOpen("mission")} type="button">Open current mission <ArrowRight aria-hidden="true" size={15} /></button>{snapshot.passport ? <button className="button button--quiet" onClick={() => onOpen("passport")} type="button">Open Passport</button> : null}<button className="button button--quiet" onClick={() => onOpen("counterfactual")} type="button">Twin galaxies</button></div></>}
    </>
  );
}

function PassportOverlay({ snapshot, onOpen, onReset }: { snapshot: Snapshot; onOpen: (panel: WorkspacePanel) => void; onReset: () => Promise<void> }) {
  const passport = snapshot.passport;
  return <LearnerPassport compact onOpenMission={() => onOpen("mission")} onReset={onReset} passport={passport} profile={mockPassportProfileFor(snapshot)} />;
}

export function MemoryOverlay({ dispatch, isPending, snapshot }: { dispatch: WorkspaceDispatch; isPending: boolean; snapshot: Snapshot }) {
  const [confirming, setConfirming] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const gap = snapshot.activeGap;
  const historical = Boolean(gap && (gap.status === "DISMISSED" || gap.status === "FORGOTTEN" || gap.status === "STALE") || snapshot.memoryState === "dismissed" || snapshot.memoryState === "forgotten");
  const busy = isPending || forgetting;
  async function forget() {
    if (busy) return;
    setForgetting(true);
    try {
      await dispatch({ type: "forget-gap", input: {} });
    } catch {
      // The session store exposes the provider error in the workspace shell.
    } finally {
      setForgetting(false);
      setConfirming(false);
    }
  }
  if (!gap) return <div className="constellation-workspace__empty"><Database aria-hidden="true" size={20} /><strong>No active memory.</strong><span>A clean slate is a real state. Complete and confirm a teach-back to create a bounded record.</span></div>;
  return <div className="workspace-memory-record"><div className="memory-record__top"><span className="section-kicker">{historical ? "Historical record" : "Active record"}</span><span className={`status-pill status-pill--${gap.status.toLowerCase()}`}>{gap.status}</span></div><h2>{gap.correctedValue?.trim() ?? gap.label}</h2><p>{gap.plainLanguage}</p><CorrectedWording gap={gap} /><div className="memory-record__meta"><div><span>source event</span><strong>{gap.evidenceEventId}</strong></div><div><span>embedding</span><strong>{gap.embeddingId}</strong></div><div><span>searchable</span><strong>{gap.searchable ? "yes · filtered" : "no · tombstoned"}</strong></div></div>{gap.status === "FORGOTTEN" || gap.status === "DISMISSED" || gap.status === "STALE" ? <div className="decision-complete" role="status"><CircleCheck aria-hidden="true" size={18} /><div><strong>Historical record — read only.</strong><span>This interpretation cannot influence active retrieval.</span></div></div> : confirming ? <div className="confirm-delete"><strong>Stop using this gap?</strong><p>Orion will tombstone the structured gap and searchable embedding in this adapter. The Passport artifact remains until separately deleted.</p><div className="action-row"><ProcessingButton busy={busy} busyLabel="Forgetting…" className="button--danger" icon={<Trash2 size={15} />} onClick={() => void forget()}>Forget this gap</ProcessingButton><button className="button button--quiet" disabled={busy} onClick={() => setConfirming(false)} type="button">Keep it</button></div></div> : <ProcessingButton busy={busy} className="button--outline button--danger" icon={<Trash2 size={15} />} onClick={() => setConfirming(true)}>Forget this gap</ProcessingButton>}<TracePanel snapshot={snapshot} /></div>;
}

function CounterfactualOverlay({ dispatch, isPending, result, onLoad, onOpen, snapshot }: { dispatch: WorkspaceDispatch; isPending: boolean; result?: CounterfactualResult; onLoad: () => Promise<void>; onOpen: (panel: WorkspacePanel) => void; snapshot: Snapshot }) {
  const deleted = snapshot.memoryState === "forgotten";
  const canDelete = Boolean(result?.memoryAvailable && !deleted);
  const [confirming, setConfirming] = useState(false);
  const [tombstoning, setTombstoning] = useState(false);
  const busy = isPending || tombstoning;
  async function forget() {
    if (busy || !canDelete) return;
    setTombstoning(true);
    try {
      await dispatch({ type: "forget-gap", input: {} });
      await onLoad();
    } catch {
      // The session store exposes the provider error in the workspace shell.
    } finally {
      setTombstoning(false);
      setConfirming(false);
    }
  }
  const showTombstoneProgress = tombstoning || (confirming && isPending);
  const tombstoneConfirmation = <div className="confirm-delete"><strong>Remove this memory from retrieval?</strong><p>Orion will tombstone the structured gap and searchable embedding. The Passport artifact remains as a separate record.</p><div className="action-row"><ProcessingButton busy={busy} busyLabel="Tombstoning…" className="button--danger" icon={<Trash2 size={15} />} onClick={() => void forget()}>Confirm tombstone</ProcessingButton><button className="button button--quiet" disabled={busy} onClick={() => setConfirming(false)} type="button">Keep memory</button></div></div>;
  if (!result) return <div className="counterfactual-empty"><span className="section-kicker">Proof / same seed</span><h2>Load the memory comparison.</h2><p>The backend computes this when the proof panel opens, so render never performs a data request.</p><ProcessingButton busy={busy} busyLabel="Loading proof…" className="button--signal" icon={<GitCompareArrows size={15} />} onClick={onLoad}>Load proof</ProcessingButton></div>;
  return <><div className="counterfactual-banner"><GitCompareArrows aria-hidden="true" size={18} /><div><strong>same seed / {result.sameSeed}</strong><span>{result.conclusion}</span></div></div>{result.memoryAvailable ? <div className="counterfactual-grid"><article className="counterfactual-card counterfactual-card--present"><div className="counterfactual-card__top"><span>memory present</span><span>targeted</span></div><h2>{result.memoryPresent.title}</h2><p>{result.memoryPresent.prompt}</p><div className="counterfactual-card__fields">{result.memoryPresent.changedFields.map((field) => <span key={field}>{field}</span>)}</div></article><div className="counterfactual-arrow"><GitCompareArrows aria-hidden="true" size={22} /><span>delete + rebuild</span></div><article className="counterfactual-card"><div className="counterfactual-card__top"><span>memory deleted</span><span>baseline</span></div><h2>{result.memoryDeleted.title}</h2><p>{result.memoryDeleted.prompt}</p><div className="counterfactual-card__fields"><span>default scenario</span><span>no active gap</span></div></article></div> : <div className="counterfactual-empty"><span className="section-kicker">No comparison yet</span><h2>Give the memory a starting point.</h2><p>Confirm a teach-back gap first so this comparison has a real memory event.</p><button className="button button--signal" onClick={() => onOpen("mission")} type="button">Start a mission <ArrowRight aria-hidden="true" size={15} /></button></div>}<div className="counterfactual-actions">{showTombstoneProgress || confirming ? tombstoneConfirmation : deleted ? <div className="decision-complete"><CircleCheck aria-hidden="true" size={18} /><div><strong>Counterfactual complete.</strong><span>Gap and embedding are tombstoned; the default mission is restored.</span></div></div> : !result.memoryAvailable ? <div className="decision-complete"><CircleAlert aria-hidden="true" size={18} /><div><strong>No confirmed memory to delete.</strong><span>Complete and confirm a teach-back first.</span></div></div> : <ProcessingButton busy={busy} className="button--danger" disabled={!canDelete} icon={<Trash2 size={15} />} onClick={() => setConfirming(true)}>Tombstone gap + embedding</ProcessingButton>}</div></>;
}

function TextEquivalentOverlay({ model }: { model: ConstellationModel }) {
  const labels = new Map(model.nodes.map((node) => [node.id, node.label]));
  return <div className="workspace-text-equivalent"><p>{model.description}</p><ol aria-label="Constellation objects">{model.nodes.map((node) => <li key={node.id}><strong>{nodeKindLabel(node)}: {node.label}</strong><span>{node.detail}</span><small>state / {node.state}</small></li>)}</ol>{model.edges.length ? <div className="workspace-text-equivalent__relationships"><span className="field-label">Relationships</span><ul aria-label="Constellation relationships">{model.edges.map((edge, index) => <li key={`${edge.from}-${edge.to}-${edge.label}-${index}`}>{labels.get(edge.from) ?? edge.from} <strong>— {edge.label} →</strong> {labels.get(edge.to) ?? edge.to}</li>)}</ul></div> : null}</div>;
}

export interface MemoryConstellationWorkspaceProps {
  speechFactory?: SpeechToTextFactory;
}

export function MemoryConstellationWorkspace({ speechFactory }: MemoryConstellationWorkspaceProps) {
  const { snapshot, dispatch, isPending, isBootstrapping, bootstrapStage, error, runtimeStatus, counterfactual, loadCounterfactual, transport } = useOrion();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>();
  const graphRef = useRef<ConstellationGraphHandle | null>(null);
  const [mapSearch, setMapSearch] = useState("");
  const [guideOpen, setGuideOpen] = useState(readAppGuideState);
  const [guideStep, setGuideStep] = useState(0);
  const [mapProposalOpen, setMapProposalOpen] = useState(() => snapshot.mapProposal?.status === "pending");
  const [responseText, setResponseText] = useState(snapshot.attempt?.responseText ?? "");
  const [confidence, setConfidence] = useState(snapshot.attempt?.confidence ?? 3);
  const [peerResponse, setPeerResponse] = useState(snapshot.attempt?.peerResponse ?? "");
  const [hintOpen, setHintOpen] = useState(false);
  const [correction, setCorrection] = useState(snapshot.activeGap?.correctedValue ?? "");
  const [startedMissionId, setStartedMissionId] = useState<string>();
  const speechDisposeRef = useRef<(() => void) | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const activePanel = normalizePanel(searchParams.get("panel"));
  const goalSetupVisible = snapshot.learningMap.status === "none" && snapshot.mapProposal?.status !== "pending";
  const mapProposalVisible = mapProposalOpen || snapshot.mapProposal?.status === "pending";
  const onboardingOpen = goalSetupVisible || mapProposalVisible;
  const model = useMemo(() => constellationFor(snapshot), [snapshot]);
  const canvasModel = useMemo<ConstellationModel>(() => goalSetupVisible ? {
    ...model,
    nodes: [],
    edges: [],
    title: "Choose a learning goal",
    description: "Define a goal to create your constellation.",
  } : model, [goalSetupVisible, model]);
  const layout = useMemo(() => layoutConstellation(model), [model]);
  const selectedNode = model.nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = selectedEdgeId ? model.edges.find((edge, index) => constellationRendererEdgeId(edge, index) === selectedEdgeId) : undefined;
  const mapResults = useMemo(() => {
    const query = mapSearch.trim().toLowerCase();
    if (!query) return [];
    return model.nodes.filter((node) => `${node.label} ${node.sourceId ?? ""} ${node.id}`.toLowerCase().includes(query)).slice(0, 6);
  }, [mapSearch, model.nodes]);
  const mapTargets = useMemo<WorkspaceMapTarget[]>(() => [
    { id: "mission", label: "Mission", node: model.nodes.find((node) => node.kind === "mission" && node.state === "current") ?? model.nodes.find((node) => node.kind === "mission") },
    { id: "evidence", label: "Evidence", node: model.nodes.find((node) => node.kind === "evidence") },
    { id: "next", label: "Next action", node: model.nodes.find((node) => node.kind === "quest" || node.kind === "intervention" || (node.kind === "mission" && node.state === "upcoming")) },
  ], [model.nodes]);
  const populatedSectors = useMemo(() => {
    const counts = new Map<string, number>();
    model.nodes.forEach((node) => {
      const position = layout.get(node.id);
      if (!position || isConstellationAnchorPosition(position)) return;
      const sector = sectorForWorldPosition(position);
      counts.set(sector.id, (counts.get(sector.id) ?? 0) + 1);
    });
    return CONSTELLATION_SECTORS.flatMap((sector) => counts.has(sector.id) ? [{ sector, count: counts.get(sector.id) ?? 0 }] : []);
  }, [layout, model.nodes]);
  const previewQuestId = searchParams.get("quest") ?? undefined;
  const missionContext = selectedQuestMissionContext(snapshot, previewQuestId);
  const clock = useMissionClock(missionContext.status === "ready" ? missionContext.mission.timeLimitSeconds : snapshot.currentMission.timeLimitSeconds);
  const missionStarted = missionContext.status === "ready" && startedMissionId === missionContext.mission.missionId;
  const backendUnavailable = liveActionsBlocked(snapshot, runtimeStatus, isBootstrapping);
  const controlsDisabled = backendUnavailable || clock.timedOut;
  const runtimeBannerVisible = liveRuntimeNeedsAttention(snapshot, runtimeStatus, isBootstrapping, error);
  const agentLabel = agentSourceLabel(snapshot, runtimeStatus, isBootstrapping);
  const agentPillLabel = `${agentLabel}${backendUnavailable || Boolean(error) ? "" : " · PROPOSAL ONLY"}`;

  function clearLearnerBrowserState() {
    try {
      window.sessionStorage.removeItem("orion.session.id");
      window.sessionStorage.removeItem("orion.session.token");
      window.localStorage.removeItem("orion.passport.avatar.v2");
      window.localStorage.removeItem("orion.mock.snapshot.v2");
      window.localStorage.removeItem("orion.mock.snapshot.v1");
    } catch {
      // Storage may be unavailable; the server-side reset still remains authoritative.
    }
  }

  async function resetLearner() {
    if (snapshot.mode.mode === "replay") {
      throw new Error("Replay is read-only. Switch to live or mock mode to erase learner data.");
    }
    if (snapshot.mode.mode === "live") {
      if (!transport.resetSession) throw new Error("This live transport cannot erase a learner session.");
      await transport.resetSession();
    }
    clearLearnerBrowserState();
    window.location.assign(`/app?mode=${snapshot.mode.mode}&reset=1`);
  }

  function openPanel(panel: WorkspacePanel, replace = false, questId?: string | null) {
    if (activePanel === "home" && panel !== "home" && typeof document !== "undefined") {
      const activeElement = document.activeElement;
      restoreFocusRef.current = activeElement instanceof HTMLElement ? activeElement : null;
    }
    if (panel !== "mission") speechDisposeRef.current?.();
    if (panel === "counterfactual") void loadCounterfactual().catch(() => undefined);
    const next = new URLSearchParams(searchParams);
    if (panel === "home") next.delete("panel");
    else next.set("panel", panel);
    if (questId === null) next.delete("quest");
    else if (questId !== undefined) next.set("quest", questId);
    setSearchParams(next, { replace });
    setSelectedEdgeId(undefined);
  }

  function setPreviewQuestId(questId: string | null) {
    const next = new URLSearchParams(searchParams);
    if (questId === null) next.delete("quest");
    else next.set("quest", questId);
    setSearchParams(next, { replace: true });
  }

  async function beginTeachBack() {
    if (missionContext.status !== "ready") return;
    if (requiresHypothesisReview(snapshot)) {
      openPanel("review");
      return;
    }
    const questToStart = missionContext.source === "quest" ? missionContext.quest : undefined;
    if (questToStart && (questToStart.questId !== snapshot.activeQuestId || snapshot.currentMission.missionId !== questToStart.mission.missionId)) {
      try {
        const next = await dispatch({ type: "select-quest", input: { questId: questToStart.questId } });
        if (next.operation.state === "error" || next.activeQuestId !== questToStart.questId || next.currentMission.missionId !== questToStart.mission.missionId) return;
      } catch {
        return;
      }
    }
    clock.reset();
    setPreviewQuestId(null);
    setStartedMissionId(missionContext.mission.missionId);
  }

  function closePanel() {
    clock.stop();
    const restoreTarget = restoreFocusRef.current;
    restoreFocusRef.current = null;
    openPanel("home", true);
    if (restoreTarget) {
      const restore = () => {
        if (restoreTarget.isConnected) restoreTarget.focus({ preventScroll: true });
      };
      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => window.requestAnimationFrame(restore));
      } else {
        restore();
      }
    }
  }

  function dismissGuide() {
    setGuideOpen(false);
    try {
      window.localStorage.setItem(APP_GUIDE_STORAGE_KEY, "dismissed");
    } catch {
      // Storage can be unavailable in private contexts.
    }
  }

  function focusMapNode(node: ConstellationNode) {
    selectNode(node);
    graphRef.current?.focusNode(node.id);
    setMapSearch("");
  }

  function focusMapTarget(target: WorkspaceMapTarget) {
    if (target.node) focusMapNode(target.node);
  }

  function resetOnboardingScroll() {
    const reset = () => document.querySelector<HTMLElement>(".constellation-workspace__onboarding-card")?.scrollTo({ top: 0, left: 0, behavior: "auto" });
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(reset);
    } else {
      reset();
    }
  }

  async function proposeLearningMap(input: LearningGoalInput) {
    try {
      const next = await dispatch({ type: "propose-learning-map", input });
      if (next.mapProposal?.status === "pending") {
        setMapProposalOpen(true);
      }
    } catch {
      // The session store exposes the provider error in the workspace shell.
      resetOnboardingScroll();
    }
  }

  async function approveLearningMap(proposalId: string, nodes: LearningMapNode[]) {
    try {
      const next = await dispatch({ type: "approve-learning-map", input: { proposalId, nodes } });
      if (next.learningMap.status === "approved") {
        setMapProposalOpen(false);
        setGuideStep(0);
      }
    } catch {
      // The session store exposes the provider error in the workspace shell.
    }
  }

  async function rejectLearningMap(proposalId: string) {
    try {
      await dispatch({ type: "reject-learning-map", input: { proposalId } });
      setMapProposalOpen(false);
    } catch {
      // The session store exposes the provider error in the workspace shell.
    }
  }

  function handleNodeAction(action: ConstellationAction, node: ConstellationNode) {
    switch (action) {
      case "start":
        if (node.kind === "quest" && node.sourceId) {
          const quest = snapshot.learningMap.quests.find((item) => item.questId === node.sourceId);
          if (!quest) return;
          clock.reset();
          setStartedMissionId(undefined);
          setResponseText("");
          setPeerResponse("");
          setConfidence(3);
          setHintOpen(false);
          openPanel("mission", false, quest.questId);
          break;
        }
        openPanel("mission");
        break;
      case "confirm":
      case "correct":
      case "defer":
      case "dismiss":
        openPanel("review");
        break;
      case "repair":
        openPanel("return");
        break;
      case "forget":
        openPanel("memory");
        break;
      case "compare":
        openPanel("counterfactual");
        break;
      case "open-artifact":
        openPanel("passport");
        break;
      default:
        break;
    }
  }

  async function submitTeachBack(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const context = selectedQuestMissionContext(snapshot);
    if (context.status === "invalid" || backendUnavailable || clock.checkExpired()) return;
    if (requiresHypothesisReview(snapshot)) {
      openPanel("review");
      return;
    }
    speechDisposeRef.current?.();
    speechDisposeRef.current = null;
    try {
      const next = await dispatch({ type: "submit-attempt", input: { responseText, confidence, peerResponse } });
      const questIdentityMatches = context.source !== "quest" || next.activeQuestId === context.quest.questId;
      if (next.attempt && next.operation.state !== "error" && questIdentityMatches && next.currentMission.missionId === context.mission.missionId && next.attempt.missionId === context.mission.missionId) {
        clock.stop();
        openPanel("review");
      }
    } catch {
      // The session store exposes the provider error in the workspace shell.
    }
  }

  function selectNode(node: ConstellationNode) {
    setSelectedNodeId(node.id);
    setSelectedEdgeId(undefined);
    if (node.kind === "quest" && node.sourceId && snapshot.learningMap.quests.some((quest) => quest.questId === node.sourceId)) {
      setPreviewQuestId(node.sourceId);
    } else {
      setPreviewQuestId(null);
    }
  }

  function selectEdge(edgeId: string, _edge: ConstellationEdge) {
    setSelectedNodeId(undefined);
    setSelectedEdgeId(edgeId);
  }

  const overlayTitle: Record<Exclude<WorkspacePanel, "home">, { title: string; eyebrow: string; wide?: boolean }> = {
    mission: { title: "Teach it like someone is listening.", eyebrow: "Quest details / selected quest", wide: true },
    review: { title: "Make the memory yours.", eyebrow: "Evidence / learner decision", wide: true },
    return: { title: "The next question remembers.", eyebrow: "Retrieve memory / retrieval proof", wide: true },
    passport: { title: "Celebrate what you lit.", eyebrow: "Passport / learner achievement card", wide: true },
    memory: { title: "Remember with permission.", eyebrow: "Memory / control layer", wide: true },
    counterfactual: { title: "Delete the memory. Watch the path return.", eyebrow: "Proof / same-seed comparison", wide: true },
    text: { title: "Read the constellation as text.", eyebrow: "Accessible equivalent", wide: true },
  };

  function renderOverlay() {
    if (activePanel === "home") return null;
    const copy = overlayTitle[activePanel];
    return <WorkspaceOverlay eyebrow={copy.eyebrow} onClose={closePanel} panel={activePanel} title={copy.title} wide={copy.wide}>{activePanel === "mission" ? <MissionOverlay clock={clock} confidence={confidence} controlsDisabled={controlsDisabled || isPending} hintOpen={hintOpen} isPending={isPending} isStarted={missionStarted} onBegin={beginTeachBack} onOpenReview={() => openPanel("review")} onSubmit={submitTeachBack} peerResponse={peerResponse} previewQuestId={previewQuestId} responseText={responseText} setConfidence={setConfidence} setHintOpen={setHintOpen} setPeerResponse={setPeerResponse} setResponseText={setResponseText} snapshot={snapshot} speechDisposeRef={speechDisposeRef} speechFactory={speechFactory} /> : activePanel === "review" ? <ReviewOverlay agentLabel={agentLabel} correction={correction} dispatch={dispatch} isPending={isPending} onOpen={openPanel} setCorrection={setCorrection} snapshot={snapshot} /> : activePanel === "return" ? <ReturnOverlay dispatch={dispatch} isPending={isPending} onOpen={openPanel} snapshot={snapshot} /> : activePanel === "passport" ? <PassportOverlay onOpen={openPanel} onReset={resetLearner} snapshot={snapshot} /> : activePanel === "memory" ? <MemoryOverlay dispatch={dispatch} isPending={isPending} snapshot={snapshot} /> : activePanel === "counterfactual" ? <CounterfactualOverlay dispatch={dispatch} isPending={isPending} onLoad={() => loadCounterfactual().then(() => undefined)} onOpen={openPanel} result={counterfactual.result} snapshot={snapshot} /> : <TextEquivalentOverlay model={model} />}</WorkspaceOverlay>;
  }

  return (
    <main aria-busy={isBootstrapping || isPending} aria-label="Memory constellation workspace" className={`constellation-workspace${runtimeBannerVisible ? " has-runtime-banner" : ""}`}>
      <a className="skip-link" href="#workspace-rail">Skip to workspace controls</a>
      <div className="constellation-workspace__canvas" id="workspace-main">
        <LearningConstellation fullscreen graphRef={graphRef} model={canvasModel} onAction={handleNodeAction} onClearSelection={() => { setSelectedNodeId(undefined); setSelectedEdgeId(undefined); }} onEdgeSelect={selectEdge} onNodeSelect={selectNode} selectedEdgeId={selectedEdge ? selectedEdgeId : null} selectedNodeId={selectedNodeId} showCaption={false} showLegend={false} showSelectionDetails={false} showTextEquivalent={false} />
      </div>
      <div className="constellation-workspace__hud">
        <header className="constellation-workspace__header">
          <button aria-label="Return to landing page" className="constellation-workspace__brand" onClick={() => { window.location.href = "/"; }} type="button"><BookArt className="constellation-workspace__brand-art" decorative /><span><strong>Orion</strong><small>memory constellation</small></span></button>
          <div className="constellation-workspace__status"><span aria-label={runtimeBadgeDescription(snapshot, runtimeStatus, isBootstrapping)} className={`mode-badge mode-badge--${isBootstrapping ? "pending" : backendUnavailable ? "error" : "ready"}`} title={runtimeBadgeDescription(snapshot, runtimeStatus, isBootstrapping)}><span aria-hidden="true" className="mode-badge__dot" /><span className="mode-badge__label">{runtimeBadgeLabel(snapshot, runtimeStatus, isBootstrapping)}</span></span><span className="constellation-workspace__memory-status">{snapshot.learningMap.status === "none" ? "goal setup" : snapshot.learningMap.status === "proposed" ? "map proposal" : `${memoryStateLabel(snapshot)} · map approved`}</span></div>
        </header>
        <WorkspaceRuntimeBanner bootstrapStage={bootstrapStage} error={error} isBootstrapping={isBootstrapping} onRetry={() => window.location.reload()} runtimeStatus={runtimeStatus} snapshot={snapshot} />
        {!onboardingOpen && activePanel === "home" ? <WorkspaceMapToolbar model={model} onFitView={() => graphRef.current?.fitView()} onQueryChange={setMapSearch} onReplayGuide={() => { setGuideStep(0); setGuideOpen(true); }} onSelectResult={focusMapNode} onSelectSector={(sector) => graphRef.current?.focusSector(sector.id)} onSelectTarget={focusMapTarget} onSubmit={(event) => { event.preventDefault(); if (mapResults[0]) focusMapNode(mapResults[0]); }} query={mapSearch} results={mapResults} sectors={populatedSectors} targets={mapTargets} /> : null}
        {!onboardingOpen && activePanel === "home" && guideOpen ? <WorkspaceGuide model={model} onBack={() => setGuideStep((step) => Math.max(0, step - 1))} onDismiss={dismissGuide} onNext={() => setGuideStep((step) => Math.min(APP_GUIDE_STEPS.length - 1, step + 1))} step={guideStep} /> : null}
        {!onboardingOpen ? <WorkspaceRail activePanel={activePanel} key={activePanel} onOpen={openPanel} onReset={() => openPanel("passport")} /> : null}
        {!onboardingOpen && activePanel === "home" && !selectedNode && !selectedEdge ? <WorkspaceActionCard onOpen={openPanel} snapshot={snapshot} /> : null}
        {!onboardingOpen && activePanel === "home" ? <WorkspaceInspector edge={selectedEdge} model={model} node={selectedNode} onAction={handleNodeAction} onOpen={openPanel} snapshot={snapshot} /> : null}
        {!onboardingOpen ? renderOverlay() : null}
        {!onboardingOpen ? <p className="constellation-workspace__hint">Drag a star · select a relationship · open one clear action</p> : null}
        {goalSetupVisible ? <GoalSetupOverlay agentDisclosure={snapshot.mode.mode === "replay" ? "This replay uses deterministic fixture data. No live provider is contacted." : snapshot.mode.mode === "mock" ? "This local demo uses deterministic mock data." : isBootstrapping ? "The live backend is connecting; no proposal can be submitted yet." : backendUnavailable || error ? "The live backend did not confirm agent availability. No mock proposal will be substituted." : "The bounded live agent proposes this map through the backend."} agentLabel={agentPillLabel} errorMessage={snapshot.operation.state === "error" ? snapshot.operation.detail ?? error : error} initialGoal={snapshot.learningGoal} isBlocked={backendUnavailable && !isBootstrapping} isPending={isPending || (isBootstrapping && snapshot.mode.mode === "live")} onSubmit={proposeLearningMap} /> : null}
        {mapProposalVisible ? <MapProposalOverlay isPending={isPending} onApprove={approveLearningMap} onReject={rejectLearningMap} snapshot={snapshot} /> : null}
      </div>
    </main>
  );
}
