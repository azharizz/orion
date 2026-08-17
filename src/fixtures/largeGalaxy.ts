import type {
  ConstellationEdge,
  ConstellationModel,
  ConstellationNode,
  ConstellationNodeKind,
  ConstellationNodeState,
  ConstellationPosition,
  ConstellationVisualKind,
} from "../domain/constellation";

export const LARGE_GALAXY_NODE_COUNT = 128;
export const LARGE_GALAXY_EDGE_COUNT = 182;

const GENERATED_NODE_COUNT = LARGE_GALAXY_NODE_COUNT - 1;
const NODES_PER_RING = 16;
const TAU = Math.PI * 2;

function ringPosition(index: number): ConstellationPosition {
  const ring = Math.floor(index / NODES_PER_RING);
  const slot = index % NODES_PER_RING;
  const angle = (slot / NODES_PER_RING) * TAU + (ring % 2) * 0.11;
  return {
    x: 50 + Math.cos(angle) * (13 + ring * 4.6),
    y: 50 + Math.sin(angle) * (10 + ring * 4),
  };
}

function generatedKind(index: number): Exclude<ConstellationNodeKind, "mission" | "portal"> {
  if (index % 19 === 0 || index % 19 === 11) return "quest";
  if (index % 19 === 3) return "attempt";
  if (index % 19 === 7) return "gap";
  if (index % 19 === 13) return "intervention";
  if (index % 19 === 17) return "artifact";
  return "evidence";
}

function nodeState(kind: ConstellationNodeKind): ConstellationNodeState {
  switch (kind) {
    case "quest":
      return "available";
    case "attempt":
      return "captured";
    case "gap":
    case "intervention":
      return "confirmed";
    case "artifact":
      return "ready";
    default:
      return "supported";
  }
}

function nodeVisual(kind: ConstellationNodeKind): ConstellationVisualKind {
  switch (kind) {
    case "gap":
      return "nebula";
    case "intervention":
      return "planet";
    case "artifact":
      return "comet";
    default:
      return "star";
  }
}

function nodeLabel(kind: Exclude<ConstellationNodeKind, "mission" | "portal">, index: number) {
  const labels: Record<Exclude<ConstellationNodeKind, "mission" | "portal">, string> = {
    attempt: "Teach-back",
    artifact: "Passport comet",
    evidence: "Evidence star",
    gap: "Practice gap",
    intervention: "Repair planet",
    quest: "Quest signal",
  };
  return `${labels[kind]} ${String(index + 1).padStart(3, "0")}`;
}

function generatedNode(index: number): ConstellationNode {
  const kind = generatedKind(index);
  return {
    id: `large-galaxy-${String(index + 1).padStart(3, "0")}`,
    kind,
    state: nodeState(kind),
    label: nodeLabel(kind, index),
    detail: "Synthetic performance fixture. Motion is atmospheric; position never represents learning truth.",
    sourceId: `stress-fixture-${String(index + 1).padStart(3, "0")}`,
    position: ringPosition(index),
    visual: nodeVisual(kind),
    actions: ["select"],
  };
}

export function largeGalaxyModel(): ConstellationModel {
  const mission: ConstellationNode = {
    id: "large-galaxy-mission",
    kind: "mission",
    state: "current",
    label: "100+ node motion lab",
    detail: "Synthetic stress fixture for testing XYFlow responsiveness. No learner data or backend request is used.",
    sourceId: "stress-fixture-mission",
    position: { x: 50, y: 50 },
    visual: "planet",
    actions: ["select"],
  };
  const generated = Array.from({ length: GENERATED_NODE_COUNT }, (_, index) => generatedNode(index));
  const nodes = [mission, ...generated];
  const edges: ConstellationEdge[] = [];

  generated.forEach((node, index) => {
    if (index % 4 === 0) edges.push({ from: mission.id, to: node.id, label: "anchors" });
    if (index > 0) edges.push({ from: generated[index - 1].id, to: node.id, label: "neighbor link" });
  });
  for (let index = 0; index < 95; index += 4) {
    edges.push({ from: generated[index].id, to: generated[index + 32].id, label: "memory thread" });
  }

  return {
    title: "Large galaxy / motion lab",
    description: `Synthetic stress fixture with ${nodes.length} nodes and ${edges.length} relationships. Motion is atmospheric only.`,
    nodes,
    edges,
    layout: "semantic-galaxy",
  };
}
