import { describe, expect, it } from "vitest";
import {
  balancedLabProjection,
  completeLabProjection,
  constellationLabModel,
  LAB_ORBITAL_BANDS,
  LAB_SECTOR_COUNT,
  labEdgeId,
  labEdgeKey,
  labPositionForNodeIndex,
  labRingForNodeIndex,
  labSectorForNodeIndex,
} from "./constellationLab";

const LAB_SIZES = [128, 250, 500, 1000] as const;

describe("constellation lab fixtures", () => {
  it.each(LAB_SIZES)("retains a complete deterministic %s-node graph", (size) => {
    const first = constellationLabModel(size);
    const second = constellationLabModel(size);
    const nodeIds = new Set(first.nodes.map((node) => node.id));
    const positions = first.nodes.map((node) => `${node.position?.x}:${node.position?.y}`);

    expect(first.nodes).toHaveLength(size);
    expect(first.nodes.map((node) => node.id)).toEqual(second.nodes.map((node) => node.id));
    expect(first.nodes.map((node) => node.position)).toEqual(second.nodes.map((node) => node.position));
    expect(new Set(first.nodes.map((node) => node.id)).size).toBe(size);
    expect(new Set(positions).size).toBe(size);
    expect(first.nodes.every((node) => node.position && node.position.x >= 5 && node.position.x <= 95 && node.position.y >= 5 && node.position.y <= 95)).toBe(true);
    expect(first.edges.length).toBeGreaterThan(0);
    expect(first.edges.every((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))).toBe(true);
  });

  it("spreads generated nodes across eight deterministic sectors and seven orbital bands", () => {
    const model = constellationLabModel(1000);
    const sectors = new Set(model.nodes.slice(1).map((_, index) => labSectorForNodeIndex(index + 1)));
    const rings = new Set(model.nodes.slice(1).map((_, index) => labRingForNodeIndex(index + 1)));

    expect(sectors).toEqual(new Set(Array.from({ length: LAB_SECTOR_COUNT }, (_, index) => index)));
    expect(rings).toEqual(new Set(Array.from({ length: LAB_ORBITAL_BANDS }, (_, index) => index)));
    expect(labSectorForNodeIndex(0)).toBe(0);
    expect(labRingForNodeIndex(0)).toBe(0);
  });

  it.each(LAB_SIZES)("uses stable, non-collapsed ring positions for %s nodes", (size) => {
    const first = Array.from({ length: size }, (_, index) => labPositionForNodeIndex(index, size));
    const second = Array.from({ length: size }, (_, index) => labPositionForNodeIndex(index, size));

    expect(first).toEqual(second);
    expect(new Set(first.map((position) => `${position.x}:${position.y}`)).size).toBe(size);
    expect(first[0]).toEqual({ x: 50, y: 50 });
  });

  it("keeps all nodes and edges in the complete projection", () => {
    const model = constellationLabModel(1000);
    const projection = completeLabProjection(model);
    const expectedNodeIds = new Set(model.nodes.map((node) => node.id));

    expect(projection.nodeIds).toEqual(expectedNodeIds);
    expect(projection.edges).toEqual(model.edges);
    expect(projection.edges).toHaveLength(model.edges.length);
    expect(projection.edges.every((edge) => projection.nodeIds.has(edge.from) && projection.nodeIds.has(edge.to))).toBe(true);
    expect(projection.rendererEdgeIds.size).toBe(model.edges.length);
  });

  it("makes the legacy balanced projection a complete, non-sampling projection", () => {
    const model = constellationLabModel(1000);
    const projection = balancedLabProjection(model, new Set([model.nodes[0].id]), null);

    expect(projection.nodeIds.size).toBe(model.nodes.length);
    expect(projection.edges).toEqual(model.edges);
    expect(projection.edges.length).toBe(model.edges.length);
  });

  it("gives every relationship a stable unique renderer ID", () => {
    const model = constellationLabModel(1000);
    const firstIds = model.edges.map(labEdgeId);
    const secondIds = constellationLabModel(1000).edges.map(labEdgeId);

    expect(new Set(firstIds).size).toBe(model.edges.length);
    expect(firstIds).toEqual(secondIds);
    expect(model.edges.map(labEdgeKey)).toHaveLength(model.edges.length);
  });

  it("uses the edge index to distinguish parallel relationships", () => {
    const edge = { from: "source", to: "target", label: "supports" };

    expect(labEdgeId(edge, 0)).not.toBe(labEdgeId(edge, 1));
  });

  it("keeps the larger fixture connected to its anchor", () => {
    const model = constellationLabModel(1000);
    const anchor = model.nodes[0].id;
    expect(model.edges.filter((edge) => edge.from === anchor || edge.to === anchor).length).toBeGreaterThan(0);
  });
});
