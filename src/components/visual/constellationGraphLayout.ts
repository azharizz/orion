import type {
  ConstellationEdge,
  ConstellationModel,
  ConstellationNode,
  ConstellationPosition,
} from "../../domain/constellation";

export const CONSTELLATION_WORLD = {
  center: { x: 800, y: 500 },
  height: 1000,
  width: 1600,
  xScale: 16,
  yScale: 10,
} as const;

export const CONSTELLATION_NODE_SIZE = 30;
export const CONSTELLATION_SECTOR_COUNT = 8;
export const CONSTELLATION_ORBITAL_BANDS = 7;

const TAU = Math.PI * 2;
const SECTOR_SPAN = TAU / CONSTELLATION_SECTOR_COUNT;
const SECTOR_ARC = SECTOR_SPAN * 0.72;
const FIRST_ORBIT_RADIUS = 150;
const ORBITAL_BAND_GAP = 64;
const MIN_WORLD_X = 80;
const MAX_WORLD_X = CONSTELLATION_WORLD.width - 80;
const MIN_WORLD_Y = 80;
const MAX_WORLD_Y = CONSTELLATION_WORLD.height - 80;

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

export interface ConstellationSector {
  index: number;
  id: string;
  label: string;
  angle: number;
  center: ConstellationPosition;
}

export const CONSTELLATION_SECTORS: readonly ConstellationSector[] = SECTOR_NAMES.map((label, index) => {
  const angle = -Math.PI / 2 + index * SECTOR_SPAN;
  return {
    index,
    id: `sector-${String(index + 1).padStart(2, "0")}`,
    label,
    angle,
    center: {
      x: 50 + Math.cos(angle) * 35,
      y: 50 + Math.sin(angle) * 35 * .78,
    },
  };
});

export type ConstellationWorldPosition = { x: number; y: number };

export function isConstellationAnchorPosition(position: ConstellationWorldPosition) {
  return position.x === CONSTELLATION_WORLD.center.x && position.y === CONSTELLATION_WORLD.center.y;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value));
}

function normalizedPosition(position?: ConstellationPosition): ConstellationPosition {
  return position ?? { x: 50, y: 50 };
}

function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967295;
}

function fallbackWorldPosition(slot: number, total: number): ConstellationWorldPosition {
  if (slot <= 0 || total <= 0) return CONSTELLATION_WORLD.center;

  const generatedIndex = slot - 1;
  const slotsPerSectorRing = Math.max(
    1,
    Math.ceil(total / (CONSTELLATION_SECTOR_COUNT * CONSTELLATION_ORBITAL_BANDS)),
  );
  const sectorIndex = generatedIndex % CONSTELLATION_SECTOR_COUNT;
  const ringIndex = Math.floor(generatedIndex / CONSTELLATION_SECTOR_COUNT) % CONSTELLATION_ORBITAL_BANDS;
  const orbitPass = Math.floor(generatedIndex / (CONSTELLATION_SECTOR_COUNT * CONSTELLATION_ORBITAL_BANDS));
  const sectorAngle = -Math.PI / 2 + sectorIndex * SECTOR_SPAN;
  const fraction = slotsPerSectorRing === 1 ? .5 : (orbitPass + .5) / slotsPerSectorRing;
  const angle = sectorAngle - SECTOR_ARC / 2 + fraction * SECTOR_ARC;
  const radius = FIRST_ORBIT_RADIUS + ringIndex * ORBITAL_BAND_GAP;

  return {
    x: clamp(CONSTELLATION_WORLD.center.x + Math.cos(angle) * radius, MIN_WORLD_X, MAX_WORLD_X),
    y: clamp(CONSTELLATION_WORLD.center.y + Math.sin(angle) * radius * .78, MIN_WORLD_Y, MAX_WORLD_Y),
  };
}

export function activeConstellationAnchor(model: ConstellationModel): ConstellationNode | undefined {
  return model.nodes.find((node) => node.kind === "mission" && node.state === "current")
    ?? model.nodes.find((node) => node.kind === "mission")
    ?? model.nodes[0];
}

export function worldPositionForNode(
  node: ConstellationNode,
  model: ConstellationModel,
  index = model.nodes.indexOf(node),
): ConstellationWorldPosition {
  const anchor = activeConstellationAnchor(model);
  if (!anchor || node.id === anchor.id) return CONSTELLATION_WORLD.center;

  const anchorPosition = normalizedPosition(anchor.position);
  if (node.position) {
    const offset = {
      x: (node.position.x - anchorPosition.x) * CONSTELLATION_WORLD.xScale,
      y: (node.position.y - anchorPosition.y) * CONSTELLATION_WORLD.yScale,
    };
    const jitter = stableHash(node.id) * .001;
    return {
      x: clamp(CONSTELLATION_WORLD.center.x + offset.x + jitter, MIN_WORLD_X, MAX_WORLD_X),
      y: clamp(CONSTELLATION_WORLD.center.y + offset.y + jitter, MIN_WORLD_Y, MAX_WORLD_Y),
    };
  }

  const anchorIndex = model.nodes.findIndex((candidate) => candidate.id === anchor.id);
  const slot = index > anchorIndex ? index : index + 1;
  return fallbackWorldPosition(slot, Math.max(1, model.nodes.length - 1));
}

export function layoutConstellation(model: ConstellationModel) {
  return new Map(model.nodes.map((node, index) => [node.id, worldPositionForNode(node, model, index)]));
}

export function sectorForWorldPosition(position: ConstellationWorldPosition): ConstellationSector {
  const angle = Math.atan2(position.y - CONSTELLATION_WORLD.center.y, position.x - CONSTELLATION_WORLD.center.x);
  const normalized = (angle + Math.PI / 2 + TAU) % TAU;
  return CONSTELLATION_SECTORS[Math.floor((normalized / TAU) * CONSTELLATION_SECTOR_COUNT) % CONSTELLATION_SECTOR_COUNT];
}

export function sectorCenterWorld(sector: ConstellationSector): ConstellationWorldPosition {
  return {
    x: sector.center.x * CONSTELLATION_WORLD.xScale,
    y: sector.center.y * CONSTELLATION_WORLD.yScale,
  };
}

export function constellationRendererEdgeId(edge: ConstellationEdge, index: number) {
  return ["constellation-edge", edge.from, edge.to, edge.label, String(index)]
    .map((part) => encodeURIComponent(part))
    .join(":");
}

export function constellationTopologyKey(model: ConstellationModel) {
  return [
    ...model.nodes.map((node) => `${node.id}:${node.label}:${node.state}`),
    ...model.edges.map((edge, index) => `${constellationRendererEdgeId(edge, index)}:${edge.label}`),
  ].join("|");
}
