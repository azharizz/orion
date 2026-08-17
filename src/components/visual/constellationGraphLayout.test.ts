import { describe, expect, it } from "vitest";
import type { ConstellationModel } from "../../domain/constellation";
import {
  CONSTELLATION_SECTORS,
  CONSTELLATION_WORLD,
  activeConstellationAnchor,
  constellationRendererEdgeId,
  isConstellationAnchorPosition,
  layoutConstellation,
  sectorForWorldPosition,
  worldPositionForNode,
} from "./constellationGraphLayout";

function model(overrides: Partial<ConstellationModel> = {}): ConstellationModel {
  return {
    title: "Test constellation",
    description: "Test graph",
    layout: "semantic-galaxy",
    nodes: overrides.nodes ?? [
      { id: "mission", kind: "mission", state: "current", label: "Mission", detail: "Anchor", position: { x: 23, y: 43 } },
      { id: "attempt", kind: "attempt", state: "captured", label: "Attempt", detail: "Explanation", position: { x: 34, y: 40 } },
      { id: "gap", kind: "gap", state: "hypothesis", label: "Gap", detail: "Hypothesis", position: { x: 76, y: 40 } },
    ],
    edges: overrides.edges ?? [
      { from: "mission", to: "attempt", label: "explained" },
      { from: "attempt", to: "gap", label: "suggests" },
    ],
  };
}

describe("constellation graph layout", () => {
  it("centers the active mission without mutating semantic positions", () => {
    const graph = model();
    const anchor = activeConstellationAnchor(graph);
    const positions = layoutConstellation(graph);

    expect(anchor?.id).toBe("mission");
    expect(positions.get("mission")).toEqual(CONSTELLATION_WORLD.center);
    expect(graph.nodes[0].position).toEqual({ x: 23, y: 43 });
  });

  it("is deterministic and keeps provided records separated", () => {
    const graph = model();
    const first = [...layoutConstellation(graph).values()];
    const second = [...layoutConstellation(graph).values()];

    expect(first).toEqual(second);
    expect(new Set(first.map((position) => `${position.x}:${position.y}`)).size).toBe(first.length);
  });

  it("assigns deterministic fallback positions across navigation rings", () => {
    const graph = model({
      nodes: Array.from({ length: 64 }, (_, index) => ({
        id: `fallback-${index}`,
        kind: "evidence" as const,
        state: "supported" as const,
        label: `Evidence ${index}`,
        detail: "Fallback node",
      })),
    });
    const positions = [...layoutConstellation(graph).values()];
    const unique = new Set(positions.map((position) => `${position.x}:${position.y}`));

    expect(unique.size).toBe(positions.length);
    expect(positions.every((position) => position.x >= 80 && position.x <= 1520 && position.y >= 80 && position.y <= 920)).toBe(true);
  });

  it("provides eight stable sectors and classifies positions consistently", () => {
    expect(CONSTELLATION_SECTORS).toHaveLength(8);
    const north = sectorForWorldPosition({ x: CONSTELLATION_WORLD.center.x, y: 100 });
    expect(north.label).toBe("North");
    expect(sectorForWorldPosition({ x: 1400, y: 500 }).id).toBe("sector-03");
    expect(isConstellationAnchorPosition(CONSTELLATION_WORLD.center)).toBe(true);
  });

  it("encodes relationship identity including parallel-edge index", () => {
    const edge = { from: "a:1", to: "b", label: "supports" };
    expect(constellationRendererEdgeId(edge, 0)).not.toBe(constellationRendererEdgeId(edge, 1));
    expect(constellationRendererEdgeId(edge, 0)).toContain(encodeURIComponent("a:1"));
  });

  it("centers the current mission when it is not the first record", () => {
    const graph = model({
      nodes: [
        { id: "future", kind: "mission", state: "upcoming", label: "Future", detail: "Future", position: { x: 90, y: 60 } },
        { id: "current", kind: "mission", state: "current", label: "Current", detail: "Current", position: { x: 10, y: 10 } },
      ],
    });
    const current = graph.nodes.find((node) => node.id === "current");
    expect(current).toBeDefined();
    expect(worldPositionForNode(current!, graph, graph.nodes.indexOf(current!))).toEqual(CONSTELLATION_WORLD.center);
  });
});
