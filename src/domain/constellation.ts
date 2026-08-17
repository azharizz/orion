import type { EvidenceItem, GapStatus, LearningMapNode, Mission, Snapshot } from "./types";
import { largeGalaxyModel } from "../fixtures/largeGalaxy";

export type ConstellationNodeKind =
  | "mission"
  | "attempt"
  | "evidence"
  | "gap"
  | "intervention"
  | "artifact"
  | "quest"
  | "portal";

export type ConstellationNodeState =
  | "current"
  | "captured"
  | "hypothesis"
  | "confirmed"
  | "corrected"
  | "repaired"
  | "dismissed"
  | "forgotten"
  | "stale"
  | "upcoming"
  | "supported"
  | "partial"
  | "unsupported"
  | "available"
  | "locked"
  | "selected"
  | "pending"
  | "ready"
  | "failed"
  | "memory-present"
  | "memory-deleted";

export type ConstellationVisualKind = "planet" | "star" | "nebula" | "portal" | "comet";

export type ConstellationAction =
  | "select"
  | "start"
  | "confirm"
  | "correct"
  | "defer"
  | "dismiss"
  | "repair"
  | "forget"
  | "compare"
  | "open-artifact";

export interface ConstellationPosition {
  /** Stable percentage anchors in the semantic galaxy viewport; renderer motion is separate. */
  x: number;
  y: number;
}

export interface ConstellationNode {
  id: string;
  kind: ConstellationNodeKind;
  state: ConstellationNodeState;
  label: string;
  detail: string;
  sourceId?: string;
  /** Optional for backwards-compatible hand-authored models; constellationFor always supplies it. */
  position?: ConstellationPosition;
  /** The visual shape is derived from the semantic record, never from position or color. */
  visual?: ConstellationVisualKind;
  /** Route-owned actions are explicit data so a renderer never invents learning truth. */
  actions?: ConstellationAction[];
}

export interface ConstellationEdge {
  from: string;
  to: string;
  label: string;
}

export interface ConstellationModel {
  title: string;
  description: string;
  nodes: ConstellationNode[];
  edges: ConstellationEdge[];
  /** Identifies the fixed semantic layout without coupling the domain to a renderer. */
  layout?: "semantic-galaxy";
}

const POSITIONS = {
  initialMission: { x: 23, y: 43 },
  initialQuestExplain: { x: 68, y: 23 },
  initialQuestExample: { x: 68, y: 43 },
  initialQuestEvidence: { x: 68, y: 63 },
  initialPortal: { x: 17, y: 79 },
  // Leave the top-left minimap clear of the source mission in denser post-attempt graphs.
  sourceMission: { x: 20, y: 25 },
  attempt: { x: 34, y: 40 },
  gap: { x: 76, y: 40 },
  intervention: { x: 91, y: 23 },
  nextMission: { x: 91, y: 62 },
  // Keep the post-attempt quest below the evidence column without colliding with its last item.
  quest: { x: 35, y: 92 },
  portal: { x: 13, y: 79 },
  artifact: { x: 77, y: 92 },
} satisfies Record<string, ConstellationPosition>;

function missionForAttempt(snapshot: Snapshot): Mission {
  const attemptMissionId = snapshot.attempt?.missionId;
  const questMission = snapshot.learningMap.quests.find((quest) => quest.mission.missionId === attemptMissionId)?.mission;
  if (questMission) return questMission;
  return attemptMissionId === snapshot.adaptedMission.missionId
    ? snapshot.adaptedMission
    : snapshot.defaultMission;
}

function gapState(status?: GapStatus, correctedValue?: string): ConstellationNodeState {
  switch (status) {
    case "CONFIRMED":
      return correctedValue?.trim() ? "corrected" : "confirmed";
    case "REPAIRED":
      return "repaired";
    case "DISMISSED":
      return "dismissed";
    case "FORGOTTEN":
      return "forgotten";
    case "STALE":
      return "stale";
    default:
      return "hypothesis";
  }
}

function gapLabel(snapshot: Snapshot) {
  const gap = snapshot.activeGap;
  return gap?.correctedValue?.trim() || gap?.connection?.relationship || gap?.label || "Practice opportunity";
}

function connectionDetail(snapshot: Snapshot) {
  const gap = snapshot.activeGap;
  const connection = gap?.connection;
  if (!connection) return "";
  const evidenceLabels = connection.evidenceIds.map((id) => snapshot.attempt?.evidence.find((item) => item.id === id)?.label ?? id);
  const provenance = evidenceLabels.length > 0 ? `Selected evidence: ${evidenceLabels.join(" + ")}.` : "Selected evidence was not returned by this snapshot.";
  const status = gap.status === "HYPOTHESIS"
    ? "This learner connection stays editable and cannot influence retrieval until the gap is confirmed."
    : "This learner connection remains linked to the source evidence.";
  return `Learner connection: ${connection.relationship}. ${connection.explanation} ${provenance} ${status}`;
}

function gapDetail(snapshot: Snapshot) {
  const gap = snapshot.activeGap;
  if (!gap) return "Orion is waiting for an explanation to inspect.";
  if (gap.status === "DISMISSED") return "You dismissed this interpretation. It stays in history but cannot shape a future mission.";
  if (gap.status === "FORGOTTEN") return "You forgot this memory. It stays in history but is no longer searchable.";
  if (gap.status === "REPAIRED") return "A later explanation showed the missing move. Orion is testing transfer now.";
  if (gap.correctedValue?.trim()) return `You corrected Orion's wording. The confirmed memory now uses: ${gap.correctedValue.trim()}.${connectionDetail(snapshot) ? ` ${connectionDetail(snapshot)}` : ""}`;
  if (connectionDetail(snapshot)) return connectionDetail(snapshot);
  return gap.plainLanguage;
}

function evidenceState(evidence: EvidenceItem): ConstellationNodeState {
  if (evidence.present) return "supported";
  return evidence.kind === "uncertainty" ? "unsupported" : "partial";
}

function evidenceVisual(evidence: EvidenceItem): ConstellationVisualKind {
  return evidence.present ? "star" : "nebula";
}

function evidenceDetail(evidence: EvidenceItem) {
  return evidence.quote ? `${evidence.detail} Learner wording: “${evidence.quote}”` : evidence.detail;
}

function projectedEvidence(snapshot: Snapshot): EvidenceItem[] {
  const evidence = snapshot.attempt?.evidence ?? [];
  const selectedEvidenceIds = snapshot.activeGap?.connection?.evidenceIds;
  if (!selectedEvidenceIds) return evidence;

  const selected = new Set(selectedEvidenceIds);
  return evidence.filter((item) => selected.has(item.id));
}

function evidencePosition(index: number, count: number): ConstellationPosition {
  const y = count <= 1 ? 42 : 14 + (index * 72) / (count - 1);
  return { x: 55, y };
}

function addEdge(edges: ConstellationEdge[], from: ConstellationNode, to: ConstellationNode, label: string) {
  edges.push({ from: from.id, to: to.id, label });
}

function addEvidenceNodes(
  nodes: ConstellationNode[],
  edges: ConstellationEdge[],
  attemptNode: ConstellationNode,
  gapNode: ConstellationNode | undefined,
  evidence: EvidenceItem[],
) {
  evidence.forEach((item, index) => {
    const evidenceNode: ConstellationNode = {
      id: `evidence-${attemptNode.sourceId ?? attemptNode.id}-${item.id}`,
      kind: "evidence",
      state: evidenceState(item),
      label: item.label,
      detail: evidenceDetail(item),
      sourceId: item.id,
      position: evidencePosition(index, evidence.length),
      visual: evidenceVisual(item),
      actions: ["select"],
    };
    nodes.push(evidenceNode);
    addEdge(edges, attemptNode, evidenceNode, "showed");

    if (gapNode) {
      addEdge(edges, evidenceNode, gapNode, item.present ? "supports" : item.kind === "uncertainty" ? "leaves open" : "suggests");
    }
  });
}

function activeMemory(snapshot: Snapshot) {
  return Boolean(
    snapshot.activeGap?.searchable
      && (snapshot.activeGap.status === "CONFIRMED" || snapshot.activeGap.status === "REPAIRED")
      && (snapshot.memoryState === "confirmed" || snapshot.memoryState === "repaired"),
  );
}

function addQuestNode(
  nodes: ConstellationNode[],
  edges: ConstellationEdge[],
  detail: string,
  source: ConstellationNode,
  position = POSITIONS.quest,
  id = "quest-next-action",
  label = "Choose your next move",
  actions: ConstellationAction[] = ["select", "start"],
  sourceId = source.sourceId ?? source.id,
) {
  const questNode: ConstellationNode = {
    id,
    kind: "quest",
    state: "available",
    label,
    detail,
    sourceId,
    position,
    visual: "star",
    actions,
  };
  nodes.push(questNode);
  addEdge(edges, source, questNode, "next action");
}

function addPortalNode(nodes: ConstellationNode[], edges: ConstellationEdge[], snapshot: Snapshot, target: ConstellationNode) {
  if (snapshot.memoryState !== "confirmed" && snapshot.memoryState !== "repaired" && snapshot.memoryState !== "forgotten") return;

  const memoryDeleted = snapshot.memoryState === "forgotten";
  const portalNode: ConstellationNode = {
    id: "portal-memory-proof",
    kind: "portal",
    state: memoryDeleted ? "memory-deleted" : "memory-present",
    label: memoryDeleted ? "Memory-deleted universe" : "Twin galaxy portal",
    detail: memoryDeleted
      ? "The retrieval beam is gone and the same-seed baseline mission is restored."
      : "Compare this memory-present path with the same learner and seed after the gap is removed.",
    sourceId: snapshot.memoryTrace.selectedEventId ?? snapshot.activeGap?.evidenceEventId,
    position: POSITIONS.portal,
    visual: "portal",
    actions: memoryDeleted ? ["select"] : ["select", "compare", "forget"],
  };
  nodes.push(portalNode);
  addEdge(edges, portalNode, target, memoryDeleted ? "baseline restored" : "compare memory states");
}

function addLockedPortalNode(nodes: ConstellationNode[], edges: ConstellationEdge[], source: ConstellationNode) {
  const portalNode: ConstellationNode = {
    id: "portal-memory-proof",
    kind: "portal",
    state: "locked",
    label: "Twin galaxy portal",
    detail: "Available after you confirm a bounded gap; there is no memory-present comparison to show yet.",
    sourceId: source.sourceId ?? source.id,
    position: POSITIONS.initialPortal,
    visual: "portal",
    actions: ["select"],
  };
  nodes.push(portalNode);
  addEdge(edges, source, portalNode, "unlocks after confirm");
}

function addArtifactNode(nodes: ConstellationNode[], edges: ConstellationEdge[], snapshot: Snapshot, target: ConstellationNode) {
  if (!snapshot.passport) return;

  const manifest = snapshot.passport.manifest;
  const artifactNode: ConstellationNode = {
    id: manifest.artifactId,
    kind: "artifact",
    state: manifest.status === "created" ? "ready" : manifest.status === "failed" ? "failed" : "pending",
    label: "Teach-Back Passport",
    detail: manifest.status === "created"
      ? `Version ${manifest.passportVersion} records this learning turn.`
      : manifest.status === "failed"
        ? manifest.failureMessage ?? "The artifact layer failed; learning memory remains separate."
        : "The artifact is waiting for the storage layer.",
    sourceId: manifest.versionId,
    position: POSITIONS.artifact,
    visual: "comet",
    actions: ["select", "open-artifact"],
  };
  nodes.push(artifactNode);
  addEdge(edges, target, artifactNode, "saved as");
}

function learningMapProjectionKind(node: LearningMapNode): ConstellationNodeKind {
  if (node.kind === "goal" || node.kind === "mission") return "mission";
  if (node.kind === "evidence") return "evidence";
  if (node.kind === "gap") return "gap";
  if (node.kind === "artifact") return "artifact";
  return "quest";
}

function learningMapProjectionState(node: LearningMapNode, mapStatus: Snapshot["learningMap"]["status"]): ConstellationNodeState {
  if (node.status === "pending" || node.status === "proposed" || mapStatus === "proposed") return "pending";
  if (node.status === "rejected") return "stale";
  if (node.kind === "goal") return "current";
  if (node.kind === "mission") return "upcoming";
  if (node.kind === "evidence") return "supported";
  if (node.kind === "gap") return "hypothesis";
  if (node.kind === "artifact") return "ready";
  return "available";
}

function learningMapPosition(index: number, count: number, node: LearningMapNode): ConstellationPosition {
  if (node.kind === "goal") return { x: 50, y: 50 };
  const angle = -Math.PI / 2 + ((index + 1) / Math.max(1, count)) * Math.PI * 2;
  return {
    x: 50 + Math.cos(angle) * 30,
    y: 50 + Math.sin(angle) * 28,
  };
}

function ensureStarterMissionAnchor(nodes: ConstellationNode[], edges: ConstellationEdge[], snapshot: Snapshot): ConstellationNode {
  const map = snapshot.learningMap;
  const existingMission = nodes.find((node) => node.kind === "mission" && (node.sourceId === "mission" || node.sourceId === map.starterMission.missionId));
  if (existingMission) return existingMission;

  const starterMission: ConstellationNode = {
    id: "map-starter-mission",
    kind: "mission",
    state: map.status === "approved" ? "current" : "pending",
    label: map.starterMission.title,
    detail: `${map.starterMission.prompt} This is the goal-specific starting mission for this map.`,
    sourceId: map.starterMission.missionId,
    position: POSITIONS.initialMission,
    visual: "planet",
    actions: map.status === "approved" ? ["select", "start"] : ["select"],
  };
  nodes.push(starterMission);

  const goalNode = nodes.find((node) => node.sourceId === "goal" && node.id !== starterMission.id);
  if (goalNode) addEdge(edges, goalNode, starterMission, "leads-to");
  return starterMission;
}

function addLearningMapProjection(nodes: ConstellationNode[], edges: ConstellationEdge[], snapshot: Snapshot) {
  const map = snapshot.learningMap;
  if (map.status === "none") return;
  const nodeIds = new Set(map.nodes.map((node) => node.id));
  map.nodes.forEach((node, index) => {
    const kind = learningMapProjectionKind(node);
    const projected: ConstellationNode = {
      id: `map-${node.id}`,
      kind,
      state: learningMapProjectionState(node, map.status),
      label: node.label,
      detail: `${node.detail} ${node.status === "proposed" || node.status === "pending" ? "This is an agent proposal awaiting your approval." : "This node is part of your approved learning map."}`,
      sourceId: node.id,
      position: learningMapPosition(index, map.nodes.length, node),
      visual: kind === "mission" ? "planet" : kind === "gap" ? "nebula" : kind === "artifact" ? "comet" : "star",
      actions: kind === "mission" ? ["select", "start"] : ["select"],
    };
    nodes.push(projected);
  });
  map.edges.forEach((edge) => {
    if (nodeIds.has(edge.from) && nodeIds.has(edge.to)) edges.push({ from: `map-${edge.from}`, to: `map-${edge.to}`, label: edge.relation });
  });
  const missionAnchor = ensureStarterMissionAnchor(nodes, edges, snapshot);
  const pendingRecommendations = snapshot.nodeProposals.filter((proposal) =>
    proposal.node.kind === "practice"
      && proposal.metadata.approvalState === "pending"
      && !nodeIds.has(proposal.node.id),
  );
  pendingRecommendations.forEach((proposal, index) => {
    const node = proposal.node;
    const kind = learningMapProjectionKind(node);
    nodes.push({
      id: `map-${node.id}`,
      kind,
      state: learningMapProjectionState(node, map.status),
      label: node.label,
      detail: `${node.detail} This recommendation is pending your approval.`,
      sourceId: node.id,
      position: learningMapPosition(map.nodes.length + index, map.nodes.length + pendingRecommendations.length, node),
      visual: kind === "gap" ? "nebula" : "star",
      actions: ["select"],
    });
    edges.push({ from: missionAnchor.id, to: `map-${node.id}`, label: "proposed next" });
  });
}

export function constellationFor(snapshot: Snapshot): ConstellationModel {
  if (snapshot.mode.scenario === "large-galaxy") return largeGalaxyModel();

  const nodes: ConstellationNode[] = [];
  const edges: ConstellationEdge[] = [];

  if (!snapshot.attempt) {
    if (snapshot.learningMap.status === "none" && !snapshot.learningGoal) {
      return {
        title: "Choose a learning goal",
        description: "Your constellation is empty until you define a topic, outcome, and audience.",
        nodes,
        edges,
        layout: "semantic-galaxy",
      };
    }
    if (snapshot.learningMap.status !== "none") {
      addLearningMapProjection(nodes, edges, snapshot);
      const mapMission = nodes.find((node) => node.kind === "mission" && node.sourceId === snapshot.learningMap.starterMission.missionId)
        ?? nodes.find((node) => node.kind === "mission" && node.sourceId === "mission")
        ?? nodes.find((node) => node.kind === "mission");
      if (mapMission) {
        const questPositions = [POSITIONS.initialQuestExplain, POSITIONS.initialQuestExample, POSITIONS.initialQuestEvidence];
        if (snapshot.learningMap.quests.length > 0) {
          snapshot.learningMap.quests.forEach((quest, index) => {
            addQuestNode(
              nodes,
              edges,
              `${quest.description} Mission: ${quest.mission.title}.`,
              mapMission,
              questPositions[index] ?? POSITIONS.quest,
              `quest-${quest.questId}`,
              quest.label,
              snapshot.learningMap.status === "approved" ? ["select", "start"] : ["select"],
              quest.questId,
            );
          });
        } else {
          addQuestNode(nodes, edges, "Your approved map is ready. Start the first teach-back to turn the map into evidence.", mapMission, POSITIONS.initialQuestExplain, "quest-map-start", "Start the first teach-back", snapshot.learningMap.status === "approved" ? ["select", "start"] : ["select"]);
        }
        addLockedPortalNode(nodes, edges, mapMission);
      }
      return {
        title: snapshot.learningMap.status === "proposed" ? "A map is waiting for your decision" : "Your learning map",
        description: snapshot.learningMap.status === "proposed" ? "These stars are agent proposals. Approve the map before it becomes your active learning structure." : "The constellation is a small, approved plan for reaching the outcome you chose.",
        nodes,
        edges,
        layout: "semantic-galaxy",
      };
    }
    const missionNode: ConstellationNode = {
      id: "mission-current",
      kind: "mission",
      state: "current",
      label: snapshot.currentMission.title,
      detail: "Start here. Explain the concept in your own words.",
      sourceId: snapshot.currentMission.missionId,
      position: POSITIONS.initialMission,
      visual: "planet",
      actions: ["select", "start"],
    };
    nodes.push(missionNode);
    addQuestNode(
      nodes,
      edges,
      "Teach back the concept without notes. Your explanation will create the first evidence stars.",
      missionNode,
      POSITIONS.initialQuestExplain,
      "quest-explain",
      "Explain without notes",
      ["select", "start"],
    );
    addQuestNode(
      nodes,
      edges,
      "Give one concrete example or counterexample that would help a skeptical learner follow your reasoning.",
      missionNode,
      POSITIONS.initialQuestExample,
      "quest-example",
      "Give an example",
      ["select", "start"],
    );
    addQuestNode(
      nodes,
      edges,
      "Name what evidence would change your mind. This is a learning move, not a score.",
      missionNode,
      POSITIONS.initialQuestEvidence,
      "quest-evidence",
      "Name the evidence",
      ["select", "start"],
    );
    addLockedPortalNode(nodes, edges, missionNode);

    return {
      title: "A place to begin",
      description: "The planet is your current mission; its orbit points to the next meaningful learning action.",
      nodes,
      edges,
      layout: "semantic-galaxy",
    };
  }

  const sourceMission = missionForAttempt(snapshot);
  addLearningMapProjection(nodes, edges, snapshot);
  const missionNode: ConstellationNode = {
    id: "mission-source",
    kind: "mission",
    state: "captured",
    label: sourceMission.title,
    detail: "The mission that started this teach-back.",
    sourceId: sourceMission.missionId,
    position: POSITIONS.sourceMission,
    visual: "planet",
    actions: ["select"],
  };
  const attemptNode: ConstellationNode = {
    id: `attempt-${snapshot.attempt.eventId}`,
    kind: "attempt",
    state: "captured",
    label: "Your explanation",
    detail: snapshot.attempt.responseText,
    sourceId: snapshot.attempt.eventId,
    position: POSITIONS.attempt,
    visual: "star",
    actions: ["select"],
  };
  nodes.push(missionNode, attemptNode);
  addEdge(edges, missionNode, attemptNode, "learner explained");

  const gapNode: ConstellationNode | undefined = snapshot.activeGap
    ? {
        id: snapshot.activeGap.gapId,
        kind: "gap",
        state: gapState(snapshot.activeGap.status, snapshot.activeGap.correctedValue),
        label: gapLabel(snapshot),
        detail: gapDetail(snapshot),
        sourceId: snapshot.activeGap.evidenceEventId,
        position: POSITIONS.gap,
        visual: snapshot.activeGap.status === "HYPOTHESIS" || snapshot.activeGap.status === "OBSERVED" ? "nebula" : "star",
        actions: snapshot.activeGap.status === "REPAIRED"
          ? ["select", "forget"]
          : snapshot.activeGap.status === "CONFIRMED"
            ? ["select", "repair", "forget"]
            : ["select", "confirm", "correct", "defer", "dismiss"],
      }
    : undefined;

  if (gapNode) nodes.push(gapNode);
  addEvidenceNodes(nodes, edges, attemptNode, gapNode, projectedEvidence(snapshot));

  if (!gapNode) {
    addQuestNode(nodes, edges, "Review the evidence stars before Orion proposes a bounded memory.", attemptNode);
    return {
      title: "Your first learning star",
      description: "The explanation and its evidence were captured. Orion has not named a memory yet.",
      nodes,
      edges,
      layout: "semantic-galaxy",
    };
  }

  const confirmed = snapshot.activeGap?.status === "CONFIRMED" || snapshot.activeGap?.status === "REPAIRED";
  if (!confirmed) {
    addQuestNode(nodes, edges, "Decide whether this hypothesis describes your explanation. You can confirm, correct, defer, or dismiss it.", gapNode);
    if (snapshot.memoryState === "forgotten") {
      const baselineMissionNode: ConstellationNode = {
        id: "mission-baseline",
        kind: "mission",
        state: "current",
        label: snapshot.currentMission.title,
        detail: "The same-seed baseline mission is available because the retrieval memory was forgotten.",
        sourceId: snapshot.currentMission.missionId,
        position: POSITIONS.nextMission,
        visual: "planet",
        actions: ["select", "start"],
      };
      nodes.push(baselineMissionNode);
      addPortalNode(nodes, edges, snapshot, baselineMissionNode);
    }
    return {
      title: "A memory proposal",
      description: "The nebula is a bounded hypothesis, not a diagnosis. Your decision determines whether it can shape a future mission.",
      nodes,
      edges,
      layout: "semantic-galaxy",
    };
  }

  const interventionNode: ConstellationNode = {
    id: snapshot.intervention.interventionId,
    kind: "intervention",
    state: snapshot.memoryState === "repaired" ? "repaired" : "confirmed",
    label: snapshot.intervention.title,
    detail: snapshot.intervention.peerQuestion,
    sourceId: snapshot.intervention.version,
    position: POSITIONS.intervention,
    visual: "planet",
    actions: ["select", "start"],
  };
  nodes.push(interventionNode);
  addEdge(edges, gapNode, interventionNode, "unlocks");

  const nextMission = snapshot.restartCount > 0 ? snapshot.currentMission : snapshot.adaptedMission;
  const nextMissionNode: ConstellationNode = {
    id: "mission-next",
    kind: "mission",
    state: snapshot.restartCount > 0 ? "current" : "upcoming",
    label: nextMission.title,
    detail: snapshot.restartCount > 0
      ? (nextMission.memoryReason || "This mission was selected from the retrieved memory.")
      : "This mission is ready after the restart checkpoint.",
    sourceId: nextMission.missionId,
    position: POSITIONS.nextMission,
    visual: "planet",
    actions: ["select", "start"],
  };
  nodes.push(nextMissionNode);
  addEdge(edges, interventionNode, nextMissionNode, "changes");

  if (activeMemory(snapshot) && snapshot.restartCount > 0) {
    addEdge(edges, attemptNode, nextMissionNode, "retrieved from");
  }

  addArtifactNode(nodes, edges, snapshot, gapNode);
  addPortalNode(nodes, edges, snapshot, nextMissionNode);
  addQuestNode(
    nodes,
    edges,
    snapshot.memoryState === "repaired"
      ? "Try the transfer mission, then compare the repaired explanation with the memory-deleted baseline."
      : "Return to the adapted mission and explain the missing link in a new context.",
    nextMissionNode,
  );

  return {
    title: snapshot.restartCount > 0 ? "Memory changed the path" : "A path is forming",
    description: snapshot.restartCount > 0
      ? "The retrieval beam connects your earlier explanation to a targeted mission; the portal exposes the same-seed counterfactual."
      : "Confirm the practice opportunity, then restart to see the next mission change.",
    nodes,
    edges,
    layout: "semantic-galaxy",
  };
}
