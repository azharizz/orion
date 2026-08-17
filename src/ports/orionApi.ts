import type { CounterfactualResult, GapDecisionInput, LearningGoalInput, LearningMapNode, Snapshot, SubmitAttemptInput } from "../domain/types";

export interface OrionApi {
  getSnapshot(): Snapshot;
  proposeLearningMap(input: LearningGoalInput): Snapshot;
  approveLearningMap(input: { proposalId: string; nodes: LearningMapNode[] }): Snapshot;
  rejectLearningMap(proposalId: string): Snapshot;
  selectQuest(questId: string): Snapshot;
  selectHypothesis(candidateId: string): Snapshot;
  submitAttempt(input: SubmitAttemptInput): Snapshot;
  decideGap(input: GapDecisionInput): Snapshot;
  requestNodeProposals(input?: { reason?: string }): Snapshot;
  approveNodeProposal(proposalId: string): Snapshot;
  rejectNodeProposal(proposalId: string): Snapshot;
  restart(): Snapshot;
  forgetGap(): Snapshot;
  getCounterfactual(): CounterfactualResult;
}
