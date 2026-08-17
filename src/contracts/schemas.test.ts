import { describe, expect, it } from "vitest";
import { evaluationProposalSchema, parseSnapshot } from "./schemas";
import { createFixtureSnapshot } from "../adapters/mock/mockApi";

describe("snapshot evaluation result compatibility", () => {
  it("parses a legacy evaluation proposal without evaluationResult", () => {
    const parsed = evaluationProposalSchema.parse({
      metadata: {
        proposalId: "evaluation-legacy",
        mode: "mock",
        sourceRefs: [],
        sourceEventIds: [],
        confidence: 0.5,
        approvalState: "pending",
        source: "mock-agent",
        agentVersion: "legacy",
        rubricVersion: "legacy",
      },
      observations: {},
      evidence: [],
      recommendedAction: "Review the evidence.",
    });

    expect(parsed.evaluationResult).toBeUndefined();
  });

  it("requires the nullable nextMove field for a new result", () => {
    const parsed = evaluationProposalSchema.parse({
      metadata: {
        proposalId: "evaluation-new",
        mode: "live",
        sourceRefs: [],
        sourceEventIds: [],
        confidence: 0.8,
        approvalState: "pending",
        source: "live-agent",
        agentVersion: "live",
        rubricVersion: "goal-rubric-v1",
      },
      observations: {},
      evidence: [],
      recommendedAction: "Review the result.",
      evaluationResult: {
        scorePercent: 100,
        status: "accepted",
        summary: "All required moves are present.",
        nextMove: null,
      },
    });

    expect(parsed.evaluationResult?.nextMove).toBeNull();
  });

  it("hydrates quests and the active quest for a legacy approved snapshot", () => {
    const current = createFixtureSnapshot("baseline");
    const legacy = JSON.parse(JSON.stringify(current)) as Record<string, unknown>;
    const learningMap = legacy.learningMap as Record<string, unknown>;
    delete learningMap.quests;
    delete legacy.activeQuestId;

    const hydrated = parseSnapshot(legacy);
    expect(hydrated.learningMap.quests).toHaveLength(3);
    expect(hydrated.activeQuestId).toBe(hydrated.learningMap.quests[0]?.questId);
  });
});
