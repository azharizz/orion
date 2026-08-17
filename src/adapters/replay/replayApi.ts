import type { CounterfactualResult, GapDecisionInput, LearningGoalInput, LearningMapNode, ReplayScenario, Snapshot, SubmitAttemptInput } from "../../domain/types";
import type { OrionApi } from "../../ports/orionApi";
import { createFixtureSnapshot, isEligibleMemory } from "../mock/mockApi";

export class ReplayOrionApi implements OrionApi {
  private snapshot: Snapshot;

  constructor(scenario: ReplayScenario = "baseline") {
    this.snapshot = createFixtureSnapshot(scenario);
  }

  getSnapshot() {
    return this.snapshot;
  }

  proposeLearningMap(_input: LearningGoalInput) {
    return this.readOnly("propose a learning map");
  }

  approveLearningMap(_input: { proposalId: string; nodes: LearningMapNode[] }) {
    return this.readOnly("approve a learning map");
  }

  rejectLearningMap(_proposalId: string) {
    return this.readOnly("reject a learning map");
  }

  selectQuest(_questId: string) {
    return this.readOnly("select a quest");
  }

  selectHypothesis(_candidateId: string) {
    return this.readOnly("select a hypothesis");
  }

  submitAttempt(_input: SubmitAttemptInput) {
    return this.readOnly("submit a teach-back");
  }

  decideGap(_input: GapDecisionInput) {
    return this.readOnly("change a memory decision");
  }

  requestNodeProposals(_input?: { reason?: string }) {
    return this.readOnly("request a practice recommendation");
  }

  approveNodeProposal(_proposalId: string) {
    return this.readOnly("approve a practice recommendation");
  }

  rejectNodeProposal(_proposalId: string) {
    return this.readOnly("reject a practice recommendation");
  }

  restart() {
    return this.readOnly("restart the replay");
  }

  forgetGap() {
    return this.readOnly("forget a replay memory");
  }

  getCounterfactual(): CounterfactualResult {
    return {
      ...this.snapshotCounterfactual(),
      conclusion: "Replay is read-only. Use local mock mode to run the deletion counterfactual interactively.",
    };
  }

  private readOnly(action: string) {
    this.snapshot = {
      ...this.snapshot,
      operation: {
        state: "error",
        label: "Replay is read-only",
        detail: `Cannot ${action} in deterministic replay. Switch to local mock mode for interactive state changes.`,
      },
    };
    return this.snapshot;
  }

  private snapshotCounterfactual(): CounterfactualResult {
    const memoryAvailable = isEligibleMemory(this.snapshot) || this.snapshot.mode.scenario === "counterfactual";
    return {
      sameSeed: "orion-seed-01",
      memoryAvailable,
      memoryPresent: memoryAvailable ? this.snapshot.adaptedMission : this.snapshot.defaultMission,
      memoryDeleted: this.snapshot.defaultMission,
      deletedRecords: memoryAvailable ? [this.snapshot.activeGap?.gapId ?? "gap-missing-third-variable", this.snapshot.activeGap?.embeddingId ?? "embedding-attempt-001"] : [],
      projectionRebuilt: true,
      conclusion: memoryAvailable
        ? "The same learner, concept, and seed can compare a memory-present mission with the default mission."
        : "No confirmed memory exists in this snapshot, so there is no deletion counterfactual to run yet.",
    };
  }
}

export function createReplayApi(scenario?: ReplayScenario) {
  return new ReplayOrionApi(scenario);
}
