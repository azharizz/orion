import { describe, expect, it } from "vitest";
import { boundMockPracticeProposals, MAX_APPROVED_PRACTICE_NODES, MockLearningAgent } from "./mockLearningAgent";
import { createFixtureSnapshot, MockOrionApi } from "./mockApi";
import { constellationFor } from "../../domain/constellation";
import { mockPassportProfileFor } from "../../fixtures/passportProfile";

const goal = {
  displayName: "Test learner",
  topic: "Photosynthesis",
  outcome: "explain the energy conversion with evidence",
  audience: "a curious beginner",
  background: "The learner already knows plants need light.",
};

describe("bounded learning agent seam", () => {
  function expectNoLegacyFixtureCopy(value: unknown) {
    const serialized = JSON.stringify(value).toLowerCase();
    expect(serialized).not.toContain("ice-cream");
    expect(serialized).not.toContain("drowning");
    expect(serialized).not.toContain("correlation");
  }

  it("returns a small typed map proposal with provenance and valid relationships", () => {
    const agent = new MockLearningAgent();
    const proposal = agent.proposeLearningMap(goal, {
      learnerId: "learner-1",
      sessionId: "session-1",
      concept: {
        conceptId: "concept-1",
        title: "Learning",
        family: "demo",
        description: "A test concept",
        sourceNote: "fixture",
        rubricVersion: "test-v1",
        allowedMoves: [],
      },
      currentMission: {
        missionId: "mission-1",
        conceptId: "concept-1",
        kind: "initial",
        title: "Start",
        prompt: "Start",
        audience: "learner",
        audienceLabel: "learner",
        timeLimitSeconds: 90,
        requiredMoves: [],
        scaffold: "Start",
        changedFields: [],
      },
      learningMap: {
        mapId: "empty",
        revision: 0,
        status: "none",
        goal,
        starterMission: {
          missionId: "mission-1",
          conceptId: "concept-1",
          kind: "initial",
          title: "Start",
          prompt: "Start",
          audience: "learner",
          audienceLabel: "learner",
          timeLimitSeconds: 90,
          requiredMoves: [],
          scaffold: "Start",
          changedFields: [],
        },
        quests: [],
        nodes: [],
        edges: [],
        metadata: {
          proposalId: "none",
          mode: "mock",
          sourceRefs: [],
          sourceEventIds: [],
          confidence: 0,
          approvalState: "rejected",
          source: "learner",
          agentVersion: "none",
          rubricVersion: "test-v1",
        },
      },
    });

    expect(proposal.map.nodes).toHaveLength(6);
    expect(proposal.map.nodes.every((node) => node.status === "proposed" && node.source === "mock-agent")).toBe(true);
    expect(proposal.map.edges).toHaveLength(6);
    expect(proposal.map.edges.every((edge) => proposal.map.nodes.some((node) => node.id === edge.from) && proposal.map.nodes.some((node) => node.id === edge.to))).toBe(true);
    expect(proposal.metadata).toMatchObject({ mode: "mock", approvalState: "pending", source: "mock-agent" });
    expect(proposal.map.quests).toHaveLength(3);
    expect(new Set(proposal.map.quests.map((quest) => quest.mission.missionId)).size).toBe(3);
    expect(proposal.map.quests.map((quest) => quest.label)).toEqual(["Explain the idea", "Make it concrete", "Test with evidence"]);
  });

  it("selects a goal-specific quest and records that mission on the attempt", () => {
    const api = new MockOrionApi({ persist: false, setup: true });
    const proposed = api.proposeLearningMap(goal);
    const approved = api.approveLearningMap({ proposalId: proposed.mapProposal!.proposalId, nodes: proposed.mapProposal!.map.nodes });
    const selectedQuest = approved.learningMap.quests[1]!;

    const selected = api.selectQuest(selectedQuest.questId);
    expect(selected.activeQuestId).toBe(selectedQuest.questId);
    expect(selected.currentMission.missionId).toBe(selectedQuest.mission.missionId);
    expect(selected.currentMission.title).not.toBe(approved.currentMission.title);

    const attempted = api.submitAttempt({
      responseText: "Photosynthesis uses light to make stored energy. For example, leaves capture light, and evidence would measure the conversion.",
      confidence: 3,
    });
    expect(attempted.attempt?.missionId).toBe(selectedQuest.mission.missionId);
  });

  it("keeps map approval and recommendations learner-controlled", () => {
    const api = new MockOrionApi({ persist: false, setup: true });
    expect(api.getSnapshot().learningMap.status).toBe("none");
    expect(constellationFor(api.getSnapshot()).nodes).toHaveLength(0);

    const proposed = api.proposeLearningMap(goal);
    expect(proposed.learningMap.status).toBe("proposed");
    expect(proposed.mapProposal?.status).toBe("pending");
    expect(proposed.activeGap).toBeUndefined();
    expect(proposed.nodeProposals).toHaveLength(0);

    const approved = api.approveLearningMap({
      proposalId: proposed.mapProposal!.proposalId,
      nodes: proposed.mapProposal!.map.nodes.map((node, index) => index === 0 ? { ...node, label: "A learner-edited outcome" } : node),
    });
    expect(approved.learningMap.status).toBe("approved");
    expect(approved.learningMap.nodes).toHaveLength(6);
    expect(approved.learningMap.nodes[0]?.label).toBe("A learner-edited outcome");
    expect(approved.learningMap.nodes.every((node) => node.status === "approved")).toBe(true);
    expect(approved.activeGap).toBeUndefined();

    const withRecommendation = api.requestNodeProposals({ reason: "I am still unsure." });
    expect(withRecommendation.nodeProposals).toHaveLength(1);
    expect(withRecommendation.nodeProposals[0]?.metadata.approvalState).toBe("pending");
    expect(constellationFor(withRecommendation).nodes.some((node) => node.label === "Practice Photosynthesis with a new example" && node.state === "pending")).toBe(true);

    const afterApproval = api.approveNodeProposal(withRecommendation.nodeProposals[0]!.proposalId);
    expect(afterApproval.learningMap.nodes.some((node) => node.label === "Practice Photosynthesis with a new example" && node.status === "approved")).toBe(true);
    expect(afterApproval.nodeProposals[0]?.metadata.approvalState).toBe("approved");
  });

  it("rejects an edited map that falls outside the 4–8 node boundary", () => {
    const api = new MockOrionApi({ persist: false, setup: true });
    const proposed = api.proposeLearningMap(goal);
    const rejected = api.approveLearningMap({ proposalId: proposed.mapProposal!.proposalId, nodes: proposed.mapProposal!.map.nodes.slice(0, 3) });

    expect(rejected.learningMap.status).toBe("proposed");
    expect(rejected.operation.state).toBe("error");
    expect(rejected.operation.label).toBe("Keep the map focused");
  });

  it("keeps a non-correlation learner path goal-specific through Passport", () => {
    const api = new MockOrionApi({ persist: false, setup: true });
    const proposed = api.proposeLearningMap({
      displayName: "Test learner",
      topic: "Urban gardening",
      outcome: "plan a water-efficient balcony garden",
      audience: "a first-time gardener",
      background: "The balcony gets morning sun and has limited water access.",
    });
    expectNoLegacyFixtureCopy(proposed);
    expect(proposed.currentMission.title).toContain("Urban gardening");
    expect(proposed.currentMission.prompt).toContain("water-efficient balcony garden");

    const approved = api.approveLearningMap({
      proposalId: proposed.mapProposal!.proposalId,
      nodes: proposed.mapProposal!.map.nodes,
    });
    expectNoLegacyFixtureCopy(approved);
    expect(approved.intervention.prompt).toContain("first-time gardener");

    const attempted = api.submitAttempt({
      responseText: "Urban gardening can use drip watering and shade-tolerant plants. For example, I would plan the balcony.",
      confidence: 3,
    });
    expectNoLegacyFixtureCopy(attempted);
    const candidate = attempted.evaluationProposal?.gapProposals[0];
    expect(candidate).toBeDefined();
    api.selectHypothesis(candidate!.candidateId);
    const confirmed = api.decideGap({ decision: "accept" });
    expectNoLegacyFixtureCopy(confirmed);
    expect(confirmed.passport?.title).toBe("Teach-Back Passport / Urban gardening");
    expect(confirmed.passport?.summary).toContain("water-efficient balcony garden");
    expect(confirmed.passport?.summary).toContain("morning sun");
    const restarted = api.restart();
    expectNoLegacyFixtureCopy(restarted);
    expect(restarted.currentMission.title).toContain("Urban gardening");
    expectNoLegacyFixtureCopy(mockPassportProfileFor(restarted));
    expect(mockPassportProfileFor(restarted).descriptor).toBe("Urban gardening explorer");
  });

  it("keeps the active mock path neutral before onboarding and clears old fixture state for a new goal", () => {
    const api = new MockOrionApi({ persist: false, setup: false });
    expectNoLegacyFixtureCopy(api.getSnapshot());
    expect(api.getSnapshot().concept.conceptId).toBe("concept-onboarding");
    expect(api.getSnapshot().currentMission.missionId).toBe("mission-onboarding-topic");

    const proposed = api.proposeLearningMap(goal);
    expectNoLegacyFixtureCopy(proposed);
    expect(proposed.learningGoal?.topic).toBe("Photosynthesis");
    expect(proposed.attempt).toBeUndefined();
    expect(proposed.activeGap).toBeUndefined();
    expect(proposed.nodeProposals).toHaveLength(0);

    for (const scenario of ["memory-present", "repaired", "dismissed", "counterfactual", "artifact-failure"] as const) {
      expectNoLegacyFixtureCopy(new MockOrionApi({ persist: false, setup: false, scenario }).getSnapshot());
    }
  });

  it("keeps the correlation story available only through the explicit replay fixture", () => {
    const replay = createFixtureSnapshot("memory-present");
    expect(JSON.stringify(replay).toLowerCase()).toContain("ice-cream");
    expect(replay.mode.mode).toBe("replay");
    expect(replay.mode.source).toBe("fixture");
  });

  it("fails closed when a mock provider tries to reuse a replay mission for another goal", () => {
    const agent = new MockLearningAgent();
    const originalPropose = agent.proposeLearningMap.bind(agent);
    agent.proposeLearningMap = (input, context) => {
      const proposal = originalPropose(input, context);
      return {
        ...proposal,
        map: {
          ...proposal.map,
          starterMission: {
            ...proposal.map.starterMission,
            title: "Teach the summer coincidence",
            prompt: "Ice-cream sales and drowning incidents rise together during summer.",
          },
          nodes: proposal.map.nodes.map((node) => ({
            ...node,
            label: "Correlation evidence",
            detail: "Ice-cream sales and drowning incidents are correlated.",
          })),
        },
      };
    };
    const api = new MockOrionApi({ persist: false, setup: true, agent });
    const rejected = api.proposeLearningMap(goal);

    expect(rejected.operation.label).toBe("Goal-specific mission unavailable");
    expectNoLegacyFixtureCopy(rejected);
  });

  it("reuses one pending practice slot, suppresses accepted teach-backs, and enforces the three-node cap", () => {
    const api = new MockOrionApi({ persist: false, setup: true });
    const proposed = api.proposeLearningMap(goal);
    const approved = api.approveLearningMap({
      proposalId: proposed.mapProposal!.proposalId,
      nodes: proposed.mapProposal!.map.nodes,
    });

    const unresolved = api.submitAttempt({ responseText: "Photosynthesis is a process for plants.", confidence: 2 });
    const first = api.requestNodeProposals({ reason: "I need another example." });
    const repeated = api.requestNodeProposals({ reason: "I still need another example." });
    expect(first.nodeProposals).toHaveLength(1);
    expect(repeated.nodeProposals).toHaveLength(1);
    expect(repeated.nodeProposals[0]?.proposalId).toBe(first.nodeProposals[0]?.proposalId);
    const replacement = {
      ...first.nodeProposals[0]!,
      proposalId: "new-mock-proposal-id",
      node: { ...first.nodeProposals[0]!.node, id: "new-mock-practice-node" },
      metadata: { ...first.nodeProposals[0]!.metadata, proposalId: "new-mock-proposal-id" },
    };
    const reused = boundMockPracticeProposals({
      learningMap: approved.learningMap,
      evaluation: unresolved.evaluationProposal,
      existingProposals: first.nodeProposals,
      incomingProposals: [replacement],
    });
    expect(reused.action).toBe("reused");
    expect(reused.proposals).toHaveLength(1);
    expect(reused.proposals[0]?.proposalId).toBe(first.nodeProposals[0]?.proposalId);
    expect(reused.proposals[0]?.node.id).toBe("new-mock-practice-node");

    const accepted = api.submitAttempt({
      responseText: "Photosynthesis converts light into energy. For example, leaves store energy, and evidence would measure the conversion.",
      confidence: 4,
    });
    expect(accepted.evaluationProposal?.evaluationResult?.status).toBe("accepted");
    expect(accepted.nodeProposals).toHaveLength(0);
    expect(api.requestNodeProposals().nodeProposals).toHaveLength(0);

    const candidate = new MockLearningAgent().proposeNextNodes({ reason: "practice" }, {
      learnerId: approved.learnerId,
      sessionId: approved.sessionId,
      concept: approved.concept,
      currentMission: approved.currentMission,
      learningGoal: approved.learningGoal,
      learningMap: approved.learningMap,
      attemptId: unresolved.attempt?.eventId,
    })[0];
    const cappedMap = {
      ...approved.learningMap,
      nodes: [
        ...approved.learningMap.nodes,
        ...Array.from({ length: MAX_APPROVED_PRACTICE_NODES }, (_, index) => ({
          ...candidate.node,
          id: `approved-practice-${index}`,
          status: "approved" as const,
        })),
      ],
    };
    const capped = boundMockPracticeProposals({
      learningMap: cappedMap,
      evaluation: unresolved.evaluationProposal,
      existingProposals: [],
      incomingProposals: [candidate],
    });
    expect(capped.action).toBe("suppressed");
    expect(capped.proposals).toHaveLength(0);
  });
});
