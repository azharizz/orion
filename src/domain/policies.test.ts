import { describe, expect, it } from "vitest";
import { createConfiguredMockApi, selectFirstHypothesis, TEST_GOAL } from "../test/mockJourney";
import { confidenceLabel, missionDiff, validateTeachBack } from "./policies";

describe("Orion mock memory loop", () => {
  it("keeps a hypothesis out of active memory until the learner confirms it", () => {
    const api = createConfiguredMockApi();
    const submitted = api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 4, peerResponse: "Maybe summer changes both." });

    expect(submitted.memoryState).toBe("hypothesis");
    expect(submitted.activeGap).toBeUndefined();
    expect(submitted.evaluationProposal?.gapProposals.length).toBeGreaterThan(0);

    selectFirstHypothesis(api);
    expect(api.getSnapshot().activeGap?.searchable).toBe(false);
    const confirmed = api.decideGap({ decision: "accept" });
    expect(confirmed.memoryState).toBe("confirmed");
    expect(confirmed.activeGap?.searchable).toBe(true);
  });

  it("changes the mission after restart and restores the baseline after forgetting", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They are correlated, but I need to name a third factor and connect it to both.", confidence: 3 });
    selectFirstHypothesis(api);
    api.decideGap({ decision: "accept" });
    const returned = api.restart();

    expect(returned.currentMission.missionId).toBe("mission-goal-rainfall-patterns-adapted");
    expect(returned.memoryTrace.selectedEventId).toBe("attempt-mock-001");

    const forgotten = api.forgetGap();
    expect(forgotten.currentMission.missionId).toBe("mission-goal-rainfall-patterns-explain");
    expect(forgotten.memoryState).toBe("forgotten");
    expect(forgotten.memoryTrace.candidates).toHaveLength(0);
    expect(api.getCounterfactual().memoryAvailable).toBe(false);
  });

  it("rebuilds an honest retrieval trace after confirmation", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They are correlated, but a rainy season affects both events and I would compare rainy and dry days.", confidence: 3 });
    selectFirstHypothesis(api);
    api.decideGap({ decision: "accept" });
    const returned = api.restart();

    expect(returned.memoryTrace.source).toBe("local-mock");
    expect(returned.memoryTrace.relationalLookup).toContain("status = CONFIRMED");
    expect(returned.memoryTrace.vectorLookup).toContain("DVI cosine search");
    expect(returned.memoryTrace.toolCalls.every((call) => call.status === "simulated")).toBe(true);
    expect(returned.memoryTrace.candidates[0]?.filters).toMatchObject({ learnerId: "learner-demo-001", conceptId: "concept-goal-rainfall-patterns", status: "CONFIRMED", consent: "allowed" });
    expect(returned.intervention.peerQuestion).toContain(TEST_GOAL.topic);
  });

  it("keeps a learner correction visible in the durable gap and retrieval trace", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They are correlated, but I am not sure what else explains both.", confidence: 3 });
    selectFirstHypothesis(api);
    const corrected = api.decideGap({ decision: "correct", correctedValue: "Shared weather factor" });
    const returned = api.restart();

    expect(corrected.activeGap?.correctedValue).toBe("Shared weather factor");
    expect(returned.memoryTrace.vectorLookup).toContain("Shared weather factor");
    expect(returned.memoryTrace.candidates[0]?.summary).toContain("Shared weather factor");
  });

  it("stores a Missing-Link Forge connection as an editable hypothesis", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 3 });
    const selected = selectFirstHypothesis(api);
    const saved = api.decideGap({
      decision: "defer",
      connection: {
        evidenceIds: ["evidence-non-causation", "evidence-third-variable"],
        relationship: "affects both outcomes",
        explanation: "Rain can change both outcomes without either outcome causing the other.",
      },
    });

    expect(selected.activeGap?.status).toBe("HYPOTHESIS");
    expect(saved.activeGap?.connection).toEqual({
      evidenceIds: ["evidence-non-causation", "evidence-third-variable"],
      relationship: "affects both outcomes",
      explanation: "Rain can change both outcomes without either outcome causing the other.",
    });
    expect(saved.activeGap?.status).toBe("HYPOTHESIS");
    expect(saved.activeGap?.searchable).toBe(false);
    expect(saved.operation.detail).toContain("not silently become active memory");
  });

  it("keeps the learner connection when the existing confirm action activates the gap", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 3 });
    selectFirstHypothesis(api);
    api.decideGap({
      decision: "defer",
      connection: {
        evidenceIds: ["evidence-third-variable"],
        relationship: "explains why both outcomes changed",
        explanation: "Rain is a shared factor that changes both outcomes.",
      },
    });
    const confirmed = api.decideGap({ decision: "accept" });
    const returned = api.restart();

    expect(confirmed.activeGap?.status).toBe("CONFIRMED");
    expect(confirmed.activeGap?.connection?.evidenceIds).toEqual(["evidence-third-variable"]);
    expect(returned.memoryTrace.vectorLookup).toContain("explains why both outcomes changed");
    expect(returned.memoryTrace.candidates[0]?.summary).toContain("Rain is a shared factor");
  });

  it("does not mark a negated factor as a demonstrated strong move", () => {
    const api = createConfiguredMockApi();
    const submitted = api.submitAttempt({ responseText: "Rain is not the factor and it does not explain both events.", confidence: 3 });

    expect(submitted.attempt?.observations.hasExample).toBe(false);
    expect(submitted.attempt?.evidence.find((item) => item.id === "evidence-example")?.present).toBe(false);
  });

  it("keeps dismissed and forgotten records out of the retrieval boundary", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 3 });
    selectFirstHypothesis(api);
    const dismissed = api.decideGap({ decision: "dismiss" });

    expect(dismissed.memoryState).toBe("dismissed");
    expect(dismissed.activeGap?.searchable).toBe(false);
    expect(api.restart().currentMission.missionId).toBe("mission-goal-rainfall-patterns-explain");

    const forgotten = api.forgetGap();
    expect(forgotten.memoryState).toBe("forgotten");
    expect(api.decideGap({ decision: "accept" }).memoryState).toBe("forgotten");
  });

  it("exposes a same-seed deletion counterfactual", () => {
    const api = createConfiguredMockApi();
    const baseline = api.getCounterfactual();
    expect(baseline.memoryAvailable).toBe(false);
    api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 3 });
    selectFirstHypothesis(api);
    api.decideGap({ decision: "accept" });
    const result = api.getCounterfactual();
    expect(result.sameSeed).toBe("orion-seed-01");
    expect(result.memoryAvailable).toBe(true);
    expect(result.memoryPresent.missionId).toBe("mission-goal-rainfall-patterns-adapted");
    expect(result.memoryDeleted.missionId).toBe("mission-goal-rainfall-patterns-explain");
    expect(result.projectionRebuilt).toBe(true);
  });

  it("accepts a strong transfer response without creating another gap", () => {
    const api = createConfiguredMockApi();
    api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 4 });
    selectFirstHypothesis(api);
    api.decideGap({ decision: "accept" });
    api.restart();

    const accepted = api.submitAttempt({ responseText: "For example, rain affects both umbrella purchases and traffic accidents, and I would compare rainy and dry days as evidence.", confidence: 4 });

    expect(accepted.memoryState).toBe("confirmed");
    expect(accepted.evaluationProposal?.evaluationResult?.status).toBe("accepted");
    expect(accepted.evaluationProposal?.gapProposals).toHaveLength(0);
    expect(accepted.activeGap?.status).toBe("CONFIRMED");
  });

  it("keeps artifact failure visible without losing learning memory", () => {
    const api = createConfiguredMockApi({ scenario: "artifact-failure" });
    api.submitAttempt({ responseText: "Rainfall patterns affect travel across changing weather conditions.", confidence: 3 });
    selectFirstHypothesis(api);
    api.decideGap({ decision: "accept" });
    const snapshot = api.getSnapshot();

    expect(snapshot.passport?.manifest.status).toBe("failed");
    expect(snapshot.passport?.manifest.storageLabel).toBe("S3 artifact layer (simulated)");
    expect(snapshot.passport?.manifest.failureMessage).toContain("Learning memory remains intact");
    expect(snapshot.activeGap?.searchable).toBe(true);
  });
});

describe("frontend guardrails", () => {
  it("validates teach-back input and labels confidence without a client effect", () => {
    expect(validateTeachBack("short", 2).responseOk).toBe(false);
    expect(validateTeachBack("A complete explanation with evidence.", 4).responseOk).toBe(true);
    expect(confidenceLabel(5)).toBe("ready to teach");
    expect(missionDiff({ changedFields: ["scenario"] } as never)).toEqual(["scenario"]);
  });
});
