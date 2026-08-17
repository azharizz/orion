import { MockOrionApi } from "../adapters/mock/mockApi";
import type { LearningGoalInput } from "../domain/types";

export const TEST_GOAL: LearningGoalInput = {
  displayName: "Test learner",
  topic: "Rainfall patterns",
  outcome: "explain shared factors with evidence",
  audience: "a curious beginner",
  background: "The learner has seen weather change across several days.",
};

/** Build the same goal-first path that a learner follows in local mock mode. */
export function createConfiguredMockApi(options: { scenario?: "baseline" | "artifact-failure" } = {}) {
  const api = new MockOrionApi({ ...options, persist: false, reset: true, setup: true });
  const proposed = api.proposeLearningMap(TEST_GOAL);
  const proposal = proposed.mapProposal;
  if (!proposal) throw new Error("mock goal proposal was not created");
  api.approveLearningMap({ proposalId: proposal.proposalId, nodes: proposal.map.nodes });
  return api;
}

/** Select the first deterministic candidate in tests that need an active gap. */
export function selectFirstHypothesis(api: MockOrionApi) {
  const candidate = api.getSnapshot().evaluationProposal?.gapProposals[0];
  if (!candidate) throw new Error("mock teach-back did not produce a hypothesis candidate");
  return api.selectHypothesis(candidate.candidateId);
}
