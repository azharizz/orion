import { ArrowRight, BookOpenCheck, ChevronDown, FileText, GitCompareArrows, Lightbulb, LockKeyhole, RotateCcw, ShieldAlert, Trash2, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import type { CSSProperties } from "react";
import type { ConstellationModel, ConstellationNode } from "../../domain/constellation";
import type { Snapshot } from "../../domain/types";

interface Quest {
  id: string;
  label: string;
  purpose: string;
  detail: string;
  Icon: LucideIcon;
  to?: string;
  lockedReason?: string;
}

const orbitGridStyle: CSSProperties = {
  display: "grid",
  gap: "0.75rem",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 15rem), 1fr))",
};

const questCardStyle: CSSProperties = {
  border: "1px solid var(--orion-rail)",
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
  padding: "1rem",
};

function hasRetrievableMemory(snapshot: Snapshot) {
  return snapshot.memoryState === "confirmed" || snapshot.memoryState === "repaired";
}

function memoryStateLabel(snapshot: Snapshot) {
  switch (snapshot.memoryState) {
    case "confirmed":
      return "confirmed gap";
    case "repaired":
      return "repaired connection";
    case "hypothesis":
      return "hypothesis only";
    case "dismissed":
      return "dismissed history";
    case "forgotten":
      return "forgotten memory";
    default:
      return "baseline";
  }
}

function questsFor(snapshot: Snapshot): Quest[] {
  const hasAttempt = Boolean(snapshot.attempt);
  const retrievable = hasRetrievableMemory(snapshot);
  const terminal = snapshot.memoryState === "dismissed" || snapshot.memoryState === "forgotten";

  if (!hasAttempt) {
    return [
      {
        id: "explain",
        label: "Explain the mission",
        purpose: "Teach back",
        detail: "Give one clear explanation. This is the action that creates evidence.",
        Icon: BookOpenCheck,
        to: "/app/mission",
      },
      {
        id: "inspect",
        label: "Inspect the learning path",
        purpose: "Understand",
        detail: "See what is and is not active before you create a memory.",
        Icon: Lightbulb,
        to: "/app/memory",
      },
      {
        id: "compare",
        label: "Compare memory states",
        purpose: "Prove the effect",
        detail: "A comparison needs a confirmed, searchable gap first.",
        Icon: GitCompareArrows,
        lockedReason: "Locked until you confirm or correct a proposed gap.",
      },
    ];
  }

  if (!retrievable && !terminal) {
    return [
      {
        id: "review",
        label: "Review the possible gap",
        purpose: "Decide",
        detail: "Inspect the evidence, then confirm, correct, stay unsure, or dismiss it.",
        Icon: ShieldAlert,
        to: "/app/review",
      },
      {
        id: "retry",
        label: "Try the explanation again",
        purpose: "Explain",
        detail: "Rewrite the teach-back if the first explanation did not sound like you.",
        Icon: RotateCcw,
        to: "/app/mission",
      },
      {
        id: "compare",
        label: "Compare memory states",
        purpose: "Prove the effect",
        detail: "No retrieval beam exists while this remains a hypothesis.",
        Icon: GitCompareArrows,
        lockedReason: "Locked until a learner decision makes the gap searchable.",
      },
    ];
  }

  if (terminal) {
    return [
      {
        id: "baseline",
        label: "Return to the baseline mission",
        purpose: "Start again",
        detail: "Teach back without this dismissed or forgotten record shaping the prompt.",
        Icon: BookOpenCheck,
        to: "/app/mission",
      },
      {
        id: "history",
        label: "Inspect memory history",
        purpose: "Stay in control",
        detail: "The record remains inspectable, but it is not active retrieval memory.",
        Icon: Trash2,
        to: "/app/memory",
      },
      {
        id: "compare",
        label: "Compare memory states",
        purpose: "Prove the effect",
        detail: "There is no active memory left to compare in this snapshot.",
        Icon: GitCompareArrows,
        lockedReason: "Locked because dismissed or forgotten memory cannot shape retrieval.",
      },
    ];
  }

  if (snapshot.restartCount > 0) {
    return [
      {
        id: "transfer",
        label: snapshot.memoryState === "repaired" ? "Test the transfer again" : "Repair the connection",
        purpose: snapshot.memoryState === "repaired" ? "Transfer" : "Repair",
        detail: snapshot.memoryState === "repaired"
          ? "Use the lighter prompt to check whether the move travels to a new context."
          : "Give the targeted transfer teach-back so the gap can become a repaired connection.",
        Icon: BookOpenCheck,
        to: "/app/mission",
      },
      {
        id: "compare",
        label: "Compare memory states",
        purpose: "Prove the effect",
        detail: "Hold the adapted mission beside the same-seed baseline.",
        Icon: GitCompareArrows,
        to: "/app/counterfactual",
      },
      {
        id: "manage",
        label: "Manage or forget memory",
        purpose: "Give permission",
        detail: "Correct or stop using the memory from the controls page.",
        Icon: Trash2,
        to: "/app/memory",
      },
    ];
  }

  return [
    {
      id: "restart",
      label: "Restart and retrieve",
      purpose: "Return differently",
      detail: "Rebuild the next mission from the confirmed memory projection.",
      Icon: RotateCcw,
      to: "/app/return",
    },
    {
      id: "transfer",
      label: "Repair the connection",
      purpose: "Transfer",
      detail: "After restart, explain the target move in a new context.",
      Icon: BookOpenCheck,
      to: "/app/mission",
    },
    {
      id: "manage",
      label: "Manage or forget memory",
      purpose: "Give permission",
      detail: "Inspect the source event and remove retrieval influence when you choose.",
      Icon: Trash2,
      to: "/app/memory",
    },
  ];
}

function QuestCard({ quest }: { quest: Quest }) {
  const Icon = quest.Icon;
  const locked = Boolean(quest.lockedReason);
  const reasonId = `quest-${quest.id}-reason`;

  return (
    <article aria-describedby={locked ? reasonId : undefined} style={{ ...questCardStyle, opacity: locked ? 0.78 : 1 }}>
      <div style={{ alignItems: "flex-start", display: "flex", gap: "0.6rem", justifyContent: "space-between" }}>
        <span aria-hidden="true" style={{ alignItems: "center", border: "1px solid var(--orion-signal)", color: "var(--orion-signal-pale)", display: "inline-flex", height: "2rem", justifyContent: "center", width: "2rem" }}>
          <Icon size={15} />
        </span>
        <span className={locked ? "quiet-pill" : "changed-pill"}>{locked ? "Locked" : "Available"}</span>
      </div>
      <span className="section-kicker" style={{ marginTop: "0.9rem" }}>{quest.purpose}</span>
      <h3 style={{ fontFamily: "var(--orion-display)", fontSize: "1.55rem", fontWeight: 400, lineHeight: 1, margin: "0.55rem 0 0.65rem", overflowWrap: "anywhere" }}>{quest.label}</h3>
      <p style={{ color: "var(--orion-rail-strong)", fontSize: "0.76rem", lineHeight: 1.5, margin: 0, overflowWrap: "anywhere" }}>{quest.detail}</p>
      {locked ? (
        <div id={reasonId} style={{ alignItems: "flex-start", borderTop: "1px solid var(--orion-rail)", color: "var(--orion-rail-strong)", display: "flex", fontSize: "0.7rem", gap: "0.4rem", lineHeight: 1.45, marginTop: "1rem", paddingTop: "0.75rem" }}>
          <LockKeyhole aria-hidden="true" size={13} />
          <span>{quest.lockedReason}</span>
        </div>
      ) : (
        <Link aria-label={`${quest.label}: ${quest.detail}`} className="button button--outline" style={{ alignSelf: "flex-start", marginTop: "1rem" }} to={quest.to ?? "/app"}>
          Choose this quest <ArrowRight aria-hidden="true" size={14} />
        </Link>
      )}
    </article>
  );
}

export function MemoryChangeNotice({ snapshot }: { snapshot: Snapshot }) {
  const changed = snapshot.currentMission.missionId !== snapshot.defaultMission.missionId;
  const retrievable = hasRetrievableMemory(snapshot);
  const sourceEvent = snapshot.memoryTrace.selectedEventId ?? snapshot.activeGap?.evidenceEventId;

  if (!snapshot.attempt && snapshot.restartCount === 0) return null;

  let title = "Hypothesis only — no retrieval beam yet.";
  let detail = "This explanation is visible for review, but it cannot change a future mission until you make a decision.";
  if (changed) {
    title = "Retrieved from your earlier attempt.";
    detail = snapshot.currentMission.memoryReason ?? "A confirmed learning gap changed the next mission.";
  } else if (retrievable) {
    title = "Confirmed memory is ready to change the next mission.";
    detail = "Restart is the boundary that retrieves it. Until then, the baseline prompt remains visible.";
  } else if (snapshot.memoryState === "forgotten") {
    title = "Memory forgotten — baseline path restored.";
    detail = "This record remains in history, but it is no longer searchable and cannot shape the next mission.";
  } else if (snapshot.memoryState === "dismissed") {
    title = "Dismissed — this hypothesis is not used for retrieval.";
    detail = "The record remains in history, but dismissing it does not create active memory or change the next mission.";
  } else if (snapshot.restartCount > 0) {
    title = "Baseline restored.";
    detail = "No confirmed, searchable memory is changing this mission.";
  }

  return (
    <div aria-label="Why this mission is on the path" className="decision-complete" role="status" style={{ margin: "0 0 1.2rem" }}>
      <GitCompareArrows aria-hidden="true" size={18} />
      <div>
        <strong>{title}</strong>
        <span>{detail}</span>
        {sourceEvent ? <small style={{ color: "var(--orion-rail-strong)", display: "block", fontSize: "0.68rem", lineHeight: 1.45, marginTop: "0.3rem" }}>Source event: {sourceEvent}. Mode: {snapshot.mode.label.toLowerCase()}.</small> : null}
      </div>
    </div>
  );
}

export function QuestOrbit({ snapshot }: { snapshot: Snapshot }) {
  const quests = questsFor(snapshot);
  const headingId = "quest-orbit-heading";

  return (
    <section aria-labelledby={headingId} style={{ border: "1px solid var(--orion-rail-strong)", marginTop: "1.5rem", padding: "clamp(1rem, 2.2vw, 1.6rem)" }}>
      <div style={{ alignItems: "flex-start", display: "flex", flexWrap: "wrap", gap: "0.75rem", justifyContent: "space-between" }}>
        <span className="section-kicker">Mission Galaxy / Quest Orbit</span>
        <span className="quiet-pill">{memoryStateLabel(snapshot)}</span>
      </div>
      <h2 id={headingId} style={{ fontFamily: "var(--orion-display)", fontSize: "clamp(1.8rem, 4vw, 3rem)", fontWeight: 400, lineHeight: 0.95, margin: "1rem 0 0.65rem", maxWidth: "18ch" }}>Choose one meaningful next move.</h2>
      <p style={{ color: "var(--orion-rail-strong)", fontSize: "0.8rem", lineHeight: 1.55, margin: 0, maxWidth: "42rem" }}>
        Current mission: <strong style={{ color: "var(--orion-signal-pale)", fontWeight: 400 }}>{snapshot.currentMission.title}</strong>. The choices below come from the current Snapshot; there are no points, streaks, or hidden mastery score.
      </p>
      <div aria-label="Available and locked quests" style={{ ...orbitGridStyle, marginTop: "1rem" }}>
        {quests.map((quest) => <QuestCard key={quest.id} quest={quest} />)}
      </div>
    </section>
  );
}

function nodeKindLabel(node: ConstellationNode) {
  return node.kind.replace(/(^|_)(\w)/g, (_match, _separator: string, letter: string) => ` ${letter.toUpperCase()}`).trim();
}

export function ConstellationTextEquivalent({ model }: { model: ConstellationModel }) {
  const labels = new Map(model.nodes.map((node) => [node.id, node.label]));

  return (
    <details className="trace-panel" style={{ marginTop: "0.75rem" }}>
      <summary aria-label="Read the constellation as text"><Lightbulb aria-hidden="true" size={15} /><span>Read the constellation as text</span><ChevronDown aria-hidden="true" size={15} /></summary>
      <div className="trace-panel__body">
        <p style={{ color: "var(--orion-rail-strong)", fontSize: "0.76rem", lineHeight: 1.5, margin: "0 0 0.8rem" }}>{model.description}</p>
        <ol aria-label="Constellation objects" style={{ color: "var(--orion-rail-strong)", display: "grid", fontSize: "0.75rem", gap: "0.65rem", lineHeight: 1.5, margin: 0, paddingLeft: "1.25rem" }}>
          {model.nodes.map((node) => <li key={node.id}><strong style={{ color: "var(--orion-signal-pale)", fontWeight: 500 }}>{nodeKindLabel(node)}: {node.label}</strong> — {node.detail} State: {node.state}.</li>)}
        </ol>
        {model.edges.length ? <div style={{ borderTop: "1px solid var(--orion-rail)", marginTop: "1rem", paddingTop: "0.8rem" }}>
          <span className="field-label">Relationships</span>
          <ul aria-label="Constellation relationships" style={{ color: "var(--orion-rail-strong)", display: "grid", fontSize: "0.75rem", gap: "0.5rem", lineHeight: 1.45, margin: "0.65rem 0 0", paddingLeft: "1.1rem" }}>
            {model.edges.map((edge) => <li key={`${edge.from}-${edge.to}`}>{labels.get(edge.from) ?? edge.from} <strong style={{ color: "var(--orion-signal-pale)", fontWeight: 500 }}>— {edge.label} →</strong> {labels.get(edge.to) ?? edge.to}.</li>)}
          </ul>
        </div> : null}
      </div>
    </details>
  );
}

export function LearningControlHint({ snapshot }: { snapshot: Snapshot }) {
  const active = hasRetrievableMemory(snapshot);
  return (
    <p className="microcopy" style={{ marginTop: "0.8rem" }}>
      {active ? <RotateCcw aria-hidden="true" size={13} /> : <ShieldAlert aria-hidden="true" size={13} />}
      {active ? "Restart retrieves this confirmed memory; Forget removes its retrieval influence." : "Only a confirmed, searchable memory can change the next mission."}
    </p>
  );
}

export function QuestRouteLinks({ snapshot }: { snapshot: Snapshot }) {
  const active = hasRetrievableMemory(snapshot);
  return (
    <div aria-label="Related learner controls" className="action-row" style={{ marginBottom: 0 }}>
      <Link className="button button--quiet" to="/app/memory">Memory controls <Trash2 aria-hidden="true" size={14} /></Link>
      <Link className="button button--quiet" to="/app/counterfactual">{active ? "Twin galaxies" : "Memory proof"} <GitCompareArrows aria-hidden="true" size={14} /></Link>
      {snapshot.passport ? <Link className="button button--quiet" to="/app/passport">Passport <FileText aria-hidden="true" size={14} /></Link> : null}
    </div>
  );
}
