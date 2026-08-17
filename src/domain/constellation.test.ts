import { describe, expect, it } from "vitest";
import { MockOrionApi } from "../adapters/mock/mockApi";
import { createConfiguredMockApi, selectFirstHypothesis } from "../test/mockJourney";
import { constellationFor } from "./constellation";

function labels(model: ReturnType<typeof constellationFor>) {
  return model.edges.map((edge) => edge.label);
}

describe("Memory Constellation semantic graph", () => {
  it("starts with a mission planet and an explicit next-action quest", () => {
    const model = constellationFor(createConfiguredMockApi().getSnapshot());

    expect(model.layout).toBe("semantic-galaxy");
    expect(model.nodes.filter((node) => node.kind === "mission")).toHaveLength(2);
    expect(model.nodes.some((node) => node.kind === "mission" && node.state === "current" && node.visual === "planet")).toBe(true);
    expect(model.nodes.some((node) => node.label === "Explain the idea" && node.kind === "quest" && node.state === "available")).toBe(true);
    expect(model.nodes.some((node) => node.kind === "portal" && node.state === "locked" && node.visual === "portal")).toBe(true);
    expect(model.edges.length).toBeGreaterThan(4);
    expect(model.edges.every((edge) => model.nodes.some((node) => node.id === edge.from) && model.nodes.some((node) => node.id === edge.to))).toBe(true);
  });

  it("projects each approved quest as a distinct selectable mission context", () => {
    const model = constellationFor(createConfiguredMockApi().getSnapshot());
    const quests = model.nodes.filter((node) => node.kind === "quest" && node.id.startsWith("quest-"));

    expect(quests).toHaveLength(3);
    expect(new Set(quests.map((node) => node.sourceId)).size).toBe(3);
    expect(quests.map((node) => node.label)).toEqual(["Explain the idea", "Make it concrete", "Test with evidence"]);
    expect(quests.every((node) => node.actions?.includes("start"))).toBe(true);
  });

  it("keeps the three quest missions visible when a provider map has no mission node", () => {
    const snapshot = createConfiguredMockApi().getSnapshot();
    const providerShapedSnapshot = {
      ...snapshot,
      learningMap: {
        ...snapshot.learningMap,
        nodes: snapshot.learningMap.nodes.filter((node) => node.kind !== "mission" && node.kind !== "goal"),
      },
    };

    const model = constellationFor(providerShapedSnapshot);
    const quests = model.nodes.filter((node) => node.id.startsWith("quest-") && node.sourceId);

    expect(quests).toHaveLength(3);
    expect(quests.map((node) => node.label)).toEqual(["Explain the idea", "Make it concrete", "Test with evidence"]);
    expect(quests.every((node) => node.actions?.includes("start"))).toBe(true);
    expect(model.edges.every((edge) => model.nodes.some((node) => node.id === edge.from) && model.nodes.some((node) => node.id === edge.to))).toBe(true);
  });

  it("creates a stable starter mission anchor for an empty approved map with quests", () => {
    const snapshot = createConfiguredMockApi().getSnapshot();
    const emptyProviderMap = {
      ...snapshot,
      learningMap: {
        ...snapshot.learningMap,
        nodes: [],
        edges: [],
      },
    };

    const model = constellationFor(emptyProviderMap);

    expect(model.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "map-starter-mission", kind: "mission", sourceId: snapshot.learningMap.starterMission.missionId }),
      expect.objectContaining({ label: "Explain the idea", sourceId: snapshot.learningMap.quests[0]?.questId, actions: expect.arrayContaining(["start"]) }),
    ]));
    expect(model.nodes.filter((node) => node.id.startsWith("quest-") && node.sourceId)).toHaveLength(3);
    expect(model.edges.every((edge) => model.nodes.some((node) => node.id === edge.from) && model.nodes.some((node) => node.id === edge.to))).toBe(true);
  });

  it("loads the isolated large-galaxy performance fixture with stable semantic bounds", () => {
    const model = constellationFor(new MockOrionApi({ scenario: "large-galaxy", persist: false }).getSnapshot());

    expect(model.nodes).toHaveLength(128);
    expect(model.edges).toHaveLength(182);
    expect(model.nodes[0]).toMatchObject({ id: "large-galaxy-mission", kind: "mission", state: "current", position: { x: 50, y: 50 } });
    expect(model.nodes.slice(1).every((node) => node.position && node.position.x >= 0 && node.position.x <= 100 && node.position.y >= 0 && node.position.y <= 100)).toBe(true);
    expect(model.description).toContain("128 nodes and 182 relationships");
  });

  it("derives evidence stars and review state without activating an unchosen hypothesis", () => {
    const api = createConfiguredMockApi();
    const submitted = api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 4 });
    const model = constellationFor(submitted);

    expect(model.nodes.some((node) => node.kind === "mission" && node.state === "current")).toBe(true);
    expect(model.nodes.some((node) => node.kind === "attempt" && node.state === "captured")).toBe(true);
    expect(model.nodes.some((node) => node.kind === "gap")).toBe(false);
    expect(submitted.evaluationProposal?.gapProposals.length).toBeGreaterThan(1);
    expect(model.nodes.filter((node) => node.kind === "evidence" && node.id.startsWith("evidence-")).length).toBe(3);
    expect(labels(model)).toEqual(expect.arrayContaining(["learner explained", "showed"]));
    expect(model.nodes.every((node) => node.position && node.position.x >= 0 && node.position.x <= 100 && node.position.y >= 0 && node.position.y <= 100)).toBe(true);
    expect(model.edges.every((edge) => model.nodes.some((node) => node.id === edge.from) && model.nodes.some((node) => node.id === edge.to))).toBe(true);
  });

  it("keeps all evidence visible until a hypothesis connection is saved, then projects only its selection", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 4 });
    const selected = selectFirstHypothesis(api);
    const evidence = selected.attempt?.evidence ?? [];
    const selectedEvidenceId = evidence[0]?.id;
    if (!selectedEvidenceId) throw new Error("mock attempt did not return evidence");

    const beforeSave = constellationFor(selected);
    expect(beforeSave.nodes.filter((node) => node.kind === "evidence" && node.id.startsWith("evidence-")).length).toBe(evidence.length);

    const saved = api.decideGap({
      decision: "defer",
      connection: {
        evidenceIds: [selectedEvidenceId],
        relationship: "affects both outcomes",
        explanation: "A shared factor can change both observed outcomes.",
      },
    });
    const afterSave = constellationFor(saved);
    const projectedEvidence = afterSave.nodes.filter((node) => node.kind === "evidence" && node.id.startsWith("evidence-"));

    expect(saved.attempt?.evidence).toHaveLength(evidence.length);
    expect(projectedEvidence).toHaveLength(1);
    expect(projectedEvidence[0]?.sourceId).toBe(selectedEvidenceId);
    expect(projectedEvidence.some((node) => node.sourceId !== selectedEvidenceId)).toBe(false);
  });

  it("projects only pending practice proposals and hides approved, rejected, or non-practice proposals", () => {
    const api = createConfiguredMockApi();
    const withRecommendation = api.requestNodeProposals({ reason: "I need another example." });
    const pending = withRecommendation.nodeProposals[0];
    if (!pending) throw new Error("mock recommendation was not created");

    const mixed = {
      ...withRecommendation,
      nodeProposals: [
        pending,
        {
          ...pending,
          proposalId: "approved-stale-proposal",
          node: { ...pending.node, id: "approved-stale-practice" },
          metadata: { ...pending.metadata, proposalId: "approved-stale-proposal", approvalState: "approved" as const },
        },
        {
          ...pending,
          proposalId: "rejected-practice-proposal",
          node: { ...pending.node, id: "rejected-practice" },
          metadata: { ...pending.metadata, proposalId: "rejected-practice-proposal", approvalState: "rejected" as const },
        },
        {
          ...pending,
          proposalId: "pending-evidence-proposal",
          node: { ...pending.node, id: "pending-evidence", kind: "evidence" as const },
          metadata: { ...pending.metadata, proposalId: "pending-evidence-proposal" },
        },
      ],
    };

    const model = constellationFor(mixed);
    const proposalSourceIds = new Set([pending.node.id, "approved-stale-practice", "rejected-practice", "pending-evidence"]);
    const projectedRecommendations = model.nodes.filter((node) => node.sourceId && proposalSourceIds.has(node.sourceId));

    expect(projectedRecommendations).toEqual([
      expect.objectContaining({ sourceId: pending.node.id, state: "pending", kind: "quest" }),
    ]);
  });

  it("connects a confirmed gap to intervention, adapted mission, Passport, portal, and quest", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "Rainfall patterns affect travel across changing weather conditions.", confidence: 3 });
    selectFirstHypothesis(api);
    const confirmed = api.decideGap({ decision: "accept" });
    const beforeRestart = constellationFor(confirmed);

    expect(beforeRestart.nodes.some((node) => node.kind === "intervention" && node.state === "confirmed")).toBe(true);
    expect(beforeRestart.nodes.some((node) => node.kind === "artifact" && node.state === "ready")).toBe(true);
    expect(beforeRestart.nodes.some((node) => node.kind === "portal" && node.state === "memory-present")).toBe(true);
    expect(beforeRestart.nodes.some((node) => node.kind === "quest" && node.state === "available")).toBe(true);
    expect(labels(beforeRestart)).toEqual(expect.arrayContaining(["unlocks", "changes", "saved as", "compare memory states"]));
    expect(labels(beforeRestart)).not.toContain("retrieved from");

    const returned = constellationFor(api.restart());
    expect(returned.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "mission", state: "current", label: "Apply Rainfall patterns in a new case" }),
      expect.objectContaining({ kind: "portal", state: "memory-present" }),
    ]));
    expect(labels(returned)).toContain("retrieved from");
  });

  it("keeps forgotten memory visible as a tombstone and restores a baseline portal path", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 4 });
    selectFirstHypothesis(api);
    const forgotten = api.forgetGap();
    const model = constellationFor(forgotten);

    expect(model.nodes.find((node) => node.kind === "gap")).toMatchObject({ state: "forgotten", visual: "star" });
    expect(model.nodes.find((node) => node.kind === "portal")).toMatchObject({ state: "memory-deleted", label: "Memory-deleted universe" });
    expect(model.nodes.some((node) => node.kind === "intervention")).toBe(false);
    expect(labels(model)).toContain("baseline restored");
  });

  it("represents a failed Passport artifact without changing learning-memory semantics", () => {
    const api = createConfiguredMockApi({ scenario: "artifact-failure" });
    api.submitAttempt({ responseText: "Rainfall patterns affect travel across changing weather conditions.", confidence: 3 });
    selectFirstHypothesis(api);
    api.decideGap({ decision: "accept" });
    const model = constellationFor(api.getSnapshot());
    const artifact = model.nodes.find((node) => node.kind === "artifact");

    expect(artifact).toMatchObject({ state: "failed", visual: "comet" });
    expect(artifact?.detail).toContain("Learning memory remains intact");
  });

  it("keeps a learner correction distinct from an unedited confirmation", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They are correlated, but I am not sure what else explains both.", confidence: 3 });
    selectFirstHypothesis(api);
    const corrected = constellationFor(api.decideGap({ decision: "correct", correctedValue: "Shared weather factor" }));
    const gap = corrected.nodes.find((node) => node.kind === "gap");

    expect(gap).toMatchObject({ state: "corrected", label: "Shared weather factor", visual: "star" });
    expect(gap?.detail).toContain("You corrected Orion's wording");
  });
});
