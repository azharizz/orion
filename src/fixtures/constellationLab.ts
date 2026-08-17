import type { ConstellationEdge, ConstellationModel, ConstellationNode, ConstellationPosition } from "../domain/constellation";
import { largeGalaxyModel } from "./largeGalaxy";

export const LAB_SIZES = [128, 250, 500, 1000] as const;
export type LabSize = (typeof LAB_SIZES)[number];

export const LAB_SEMANTIC_KINDS = new Set<ConstellationNode["kind"]>([
  "mission",
  "attempt",
  "gap",
  "intervention",
  "artifact",
  "quest",
  "portal",
]);

export const LAB_SECTOR_COUNT = 8;
export const LAB_ORBITAL_BANDS = 7;

const TAU = Math.PI * 2;
const SECTOR_SPAN = TAU / LAB_SECTOR_COUNT;
const SECTOR_ARC = SECTOR_SPAN * 0.72;
const SECTOR_ARC_INSET = SECTOR_ARC * 0.12;
const FIRST_ORBIT_RADIUS = 14;
const ORBITAL_BAND_GAP = 5;
const ORBITAL_Y_SCALE = 0.78;
const MIN_POSITION = 5;
const MAX_POSITION = 95;

const SECTOR_NAMES = [
  "North",
  "North-east",
  "East",
  "South-east",
  "South",
  "South-west",
  "West",
  "North-west",
] as const;

export type LabSector = {
  index: number;
  id: string;
  label: string;
  angle: number;
  center: ConstellationPosition;
};

/** Stable camera targets for the eight navigation sectors. */
export const LAB_SECTORS: readonly LabSector[] = SECTOR_NAMES.map((label, index) => {
  const angle = -Math.PI / 2 + index * SECTOR_SPAN;
  return {
    index,
    id: `sector-${String(index + 1).padStart(2, "0")}`,
    label,
    angle,
    center: {
      x: 50 + Math.cos(angle) * 35,
      y: 50 + Math.sin(angle) * 35 * ORBITAL_Y_SCALE,
    },
  };
});

export type LabProjection = {
  /** All node IDs in the graph state; this is never a sampled subset. */
  nodeIds: Set<string>;
  /** All relationships in the graph state; every endpoint must exist in nodeIds. */
  edges: ConstellationEdge[];
  /** Endpoint-pair keys retained for compatibility with the current lab route. */
  edgeIds: Set<string>;
  /** Stable renderer IDs that distinguish parallel relationships. */
  rendererEdgeIds: Set<string>;
  semanticEdgeIds: Set<string>;
  teachBackEdgeIds: Set<string>;
};

function clampPosition(value: number) {
  return Math.max(MIN_POSITION, Math.min(MAX_POSITION, value));
}

function generatedOrdinal(index: number) {
  return Math.max(0, Math.floor(index) - 1);
}

/** Returns the deterministic sector for a node index; index 0 is the mission anchor. */
export function labSectorForNodeIndex(index: number) {
  return index === 0 ? 0 : generatedOrdinal(index) % LAB_SECTOR_COUNT;
}

/** Returns the deterministic orbital band for a node index; index 0 is the mission anchor. */
export function labRingForNodeIndex(index: number) {
  return index === 0
    ? 0
    : Math.floor(generatedOrdinal(index) / LAB_SECTOR_COUNT) % LAB_ORBITAL_BANDS;
}

function labOrbitPassForNodeIndex(index: number) {
  return index === 0
    ? 0
    : Math.floor(generatedOrdinal(index) / (LAB_SECTOR_COUNT * LAB_ORBITAL_BANDS));
}

/**
 * Places every generated node in a deterministic sector/ring slot.
 *
 * The position is deliberately renderer-owned fixture data: it gives the lab
 * a navigable galaxy without introducing a continuously-running force solver.
 * `total` controls how many angular slots are reserved in each ring so the
 * same fixture size always produces the same geometry.
 */
export function labPositionForNodeIndex(index: number, total: number): ConstellationPosition {
  if (index === 0) return { x: 50, y: 50 };

  const generatedCount = Math.max(1, Math.floor(total) - 1);
  const slotsPerSectorRing = Math.max(
    1,
    Math.ceil(generatedCount / (LAB_SECTOR_COUNT * LAB_ORBITAL_BANDS)),
  );
  const sectorIndex = labSectorForNodeIndex(index);
  const ringIndex = labRingForNodeIndex(index);
  const orbitPass = labOrbitPassForNodeIndex(index);
  const sectorAngle = -Math.PI / 2 + sectorIndex * SECTOR_SPAN;
  const angularFraction = slotsPerSectorRing === 1
    ? 0.5
    : (orbitPass + 0.5) / slotsPerSectorRing;
  const angle = sectorAngle
    - SECTOR_ARC / 2
    + SECTOR_ARC_INSET
    + angularFraction * (SECTOR_ARC - SECTOR_ARC_INSET * 2);
  const radius = FIRST_ORBIT_RADIUS + ringIndex * ORBITAL_BAND_GAP;

  return {
    x: clampPosition(50 + Math.cos(angle) * radius),
    y: clampPosition(50 + Math.sin(angle) * radius * ORBITAL_Y_SCALE),
  };
}

function cloneNode(
  node: ConstellationNode,
  index: number,
  block: number,
  globalIndex: number,
  total: number,
): ConstellationNode {
  const id = `${node.id}-lab-${String(block + 1).padStart(2, "0")}`;
  const sectorNode = block > 0 && node.kind === "mission"
    ? {
      ...node,
      kind: "evidence" as const,
      state: "supported" as const,
      visual: "star" as const,
      label: `Sector anchor / ${String(block + 1).padStart(2, "0")}`,
    }
    : node;

  return {
    ...sectorNode,
    id,
    label: block === 0 || sectorNode.label.includes("sector") || sectorNode.label.includes("Sector")
      ? sectorNode.label
      : `${sectorNode.label} / sector ${String(block + 1).padStart(2, "0")}`,
    detail: `${sectorNode.detail} This is a deterministic renderer fixture, not learner data.`,
    sourceId: sectorNode.sourceId ? `${sectorNode.sourceId}-lab-${block + 1}` : undefined,
    position: labPositionForNodeIndex(globalIndex, total),
  };
}

export function constellationLabModel(size: LabSize): ConstellationModel {
  const canonical = largeGalaxyModel();

  if (size === canonical.nodes.length) {
    return {
      ...canonical,
      nodes: canonical.nodes.map((node, index) => ({
        ...node,
        position: labPositionForNodeIndex(index, size),
      })),
      edges: canonical.edges.map((edge) => ({ ...edge })),
    };
  }

  const nodes: ConstellationNode[] = [];
  const edges: ConstellationEdge[] = [];
  const blockCount = Math.ceil(size / canonical.nodes.length);
  const nodeByBlock = new Map<number, ConstellationNode[]>();
  const canonicalIndexById = new Map(canonical.nodes.map((node, index) => [node.id, index]));

  for (let block = 0; block < blockCount; block += 1) {
    const remaining = size - nodes.length;
    const count = Math.min(canonical.nodes.length, remaining);
    const globalOffset = nodes.length;
    const blockNodes = canonical.nodes
      .slice(0, count)
      .map((node, index) => cloneNode(node, index, block, globalOffset + index, size));
    nodeByBlock.set(block, blockNodes);
    nodes.push(...blockNodes);

    canonical.edges.forEach((edge) => {
      const fromIndex = canonicalIndexById.get(edge.from);
      const toIndex = canonicalIndexById.get(edge.to);
      const from = fromIndex === undefined ? undefined : blockNodes[fromIndex];
      const to = toIndex === undefined ? undefined : blockNodes[toIndex];
      if (from && to) edges.push({ from: from.id, to: to.id, label: edge.label });
    });
  }

  // Add a sparse inter-sector backbone so larger fixtures still read as one galaxy.
  for (let block = 1; block < blockCount; block += 1) {
    const previous = nodeByBlock.get(block - 1)?.[0];
    const current = nodeByBlock.get(block)?.[0];
    if (previous && current) edges.push({ from: previous.id, to: current.id, label: "sector bridge" });
  }

  return {
    title: `${size}-node orbital constellation lab`,
    description: `Deterministic XYFlow stress fixture with ${nodes.length} nodes and ${edges.length} relationships.`,
    nodes,
    edges,
    layout: "semantic-galaxy",
  };
}

/** Endpoint-pair key retained for callers that group relationships by endpoints. */
export function labEdgeKey(edge: ConstellationEdge) {
  return `${edge.from}::${edge.to}`;
}

/**
 * Stable XYFlow edge ID. The fixture index distinguishes parallel relationships
 * that share the same endpoints and label.
 */
export function labEdgeId(edge: ConstellationEdge, index: number) {
  return ["lab-edge", edge.from, edge.to, edge.label, String(index)]
    .map((part) => encodeURIComponent(part))
    .join(":");
}

function projectionFor(model: ConstellationModel): LabProjection {
  const nodeIds = new Set(model.nodes.map((node) => node.id));
  const nodeById = new Map(model.nodes.map((node) => [node.id, node]));
  const edges = model.edges.map((edge) => ({ ...edge }));
  const edgeIds = new Set(edges.map(labEdgeKey));
  const rendererEdgeIds = new Set(edges.map(labEdgeId));
  const semanticEdgeIds = new Set(
    edges
      .filter((edge) => LAB_SEMANTIC_KINDS.has(nodeById.get(edge.from)?.kind as ConstellationNode["kind"])
        || LAB_SEMANTIC_KINDS.has(nodeById.get(edge.to)?.kind as ConstellationNode["kind"]))
      .map(labEdgeKey),
  );
  const teachBackEdgeIds = new Set(
    edges
      .filter((edge) => nodeById.get(edge.from)?.kind === "attempt" || nodeById.get(edge.to)?.kind === "attempt")
      .map(labEdgeKey),
  );

  return { nodeIds, edges, edgeIds, rendererEdgeIds, semanticEdgeIds, teachBackEdgeIds };
}

/** Complete graph projection: no node or relationship is sampled or discarded. */
export function completeLabProjection(model: ConstellationModel): LabProjection {
  return projectionFor(model);
}

/**
 * Compatibility name for the existing lab route. It now intentionally ignores
 * sampling inputs and returns the complete graph so the default view cannot lie
 * about the requested fixture size.
 */
export function balancedLabProjection(
  model: ConstellationModel,
  _sampledIds: Set<string>,
  _selectedId: string | null,
): LabProjection {
  return completeLabProjection(model);
}
