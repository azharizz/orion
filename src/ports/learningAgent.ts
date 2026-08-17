import type {
  Concept,
  EvaluationProposal,
  LearningGoalInput,
  LearningMap,
  MapProposal,
  Mission,
  NodeProposal,
  SubmitAttemptInput,
} from "../domain/types";

export interface LearningAgentContext {
  learnerId: string;
  sessionId: string;
  concept: Concept;
  currentMission: Mission;
  learningGoal?: LearningGoalInput;
  learningMap: LearningMap;
  attemptId?: string;
}

export interface LearningAgentPort {
  proposeLearningMap(input: LearningGoalInput, context: LearningAgentContext): MapProposal;
  evaluateTeachBack(input: SubmitAttemptInput, context: LearningAgentContext): EvaluationProposal;
  proposeNextNodes(input: { reason?: string }, context: LearningAgentContext): NodeProposal[];
}
