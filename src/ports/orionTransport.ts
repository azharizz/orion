import type {
  CounterfactualResult,
  GapDecisionInput,
  LearningGoalInput,
  LearningMapNode,
  RuntimeMode,
  Snapshot,
  SubmitAttemptInput,
} from "../domain/types";
import type { OrionApi } from "./orionApi";

export type OrionCommand =
  | { type: "propose-learning-map"; input: LearningGoalInput; commandId?: string }
  | { type: "approve-learning-map"; input: { proposalId: string; nodes: LearningMapNode[] }; commandId?: string }
  | { type: "reject-learning-map"; input: { proposalId: string }; commandId?: string }
  | { type: "select-quest"; input: { questId: string }; commandId?: string }
  | { type: "select-hypothesis"; input: { candidateId: string }; commandId?: string }
  | { type: "submit-attempt"; input: SubmitAttemptInput; commandId?: string }
  | { type: "decide-gap"; input: GapDecisionInput; commandId?: string }
  | { type: "request-node-proposals"; input: { reason?: string }; commandId?: string }
  | { type: "approve-node-proposal"; input: { proposalId: string }; commandId?: string }
  | { type: "reject-node-proposal"; input: { proposalId: string }; commandId?: string }
  | { type: "restart"; input: Record<string, never>; commandId?: string }
  | { type: "forget-gap"; input: Record<string, never>; commandId?: string };

export interface DispatchOptions {
  expectedSnapshotVersion?: number;
}

export interface RuntimeStatus {
  dataMode: "mock" | "live";
  agentMode: "mock" | "live" | "unavailable";
  databaseMode: "mock" | "cockroach" | "unknown" | "unavailable";
  vectorMode: "simulated" | "cockroach" | "unknown" | "unavailable";
  mcpMode: "simulated" | "available" | "unavailable" | "unknown";
  artifactMode: "mock" | "localstack" | "s3" | "unknown" | "unavailable";
  runtimeMode: RuntimeMode;
  transport: "local" | "http";
  source: "local" | "backend";
  inferenceProvider?: "bedrock" | "bedrock-runtime" | "openrouter" | "openai-compatible" | "mock";
  modelId?: string;
  fallbackModelId?: string;
  region?: string;
  sessionMode?: "local" | "signed";
}

export interface ResetSessionResult {
  status: "erased";
  nextSessionRequired: true;
  deletedArtifactCount: number;
}

export interface OrionTransport {
  bootstrap(): Promise<Snapshot>;
  dispatch(command: OrionCommand, options?: DispatchOptions): Promise<Snapshot>;
  getCounterfactual(): Promise<CounterfactualResult>;
  getRuntimeStatus(): Promise<RuntimeStatus>;
  /** Permanently erase the current live learner session and its server-side records. */
  resetSession?(): Promise<ResetSessionResult>;
  /** Optional session-scoped passport retrieval for HTTP-backed consumers. */
  getPassport?(passportId: string): Promise<unknown>;
}

export function createCommandId(prefix = "orion-command"): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) return `${prefix}-${randomUuid}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function withCommandId(command: OrionCommand): OrionCommand {
  return command.commandId ? command : { ...command, commandId: createCommandId() };
}

export function createLocalTransport(api: OrionApi, runtimeStatus: RuntimeStatus): OrionTransport {
  return new LocalOrionTransport(api, runtimeStatus);
}

class LocalOrionTransport implements OrionTransport {
  constructor(private readonly api: OrionApi, private readonly runtimeStatus: RuntimeStatus) {}

  bootstrap(): Promise<Snapshot> {
    return Promise.resolve(this.api.getSnapshot());
  }

  dispatch(command: OrionCommand): Promise<Snapshot> {
    let snapshot: Snapshot;
    switch (command.type) {
      case "propose-learning-map":
        snapshot = this.api.proposeLearningMap(command.input);
        break;
      case "approve-learning-map":
        snapshot = this.api.approveLearningMap(command.input);
        break;
      case "reject-learning-map":
        snapshot = this.api.rejectLearningMap(command.input.proposalId);
        break;
      case "select-quest":
        snapshot = this.api.selectQuest(command.input.questId);
        break;
      case "select-hypothesis":
        snapshot = this.api.selectHypothesis(command.input.candidateId);
        break;
      case "submit-attempt":
        snapshot = this.api.submitAttempt(command.input);
        break;
      case "decide-gap":
        snapshot = this.api.decideGap(command.input);
        break;
      case "request-node-proposals":
        snapshot = this.api.requestNodeProposals(command.input);
        break;
      case "approve-node-proposal":
        snapshot = this.api.approveNodeProposal(command.input.proposalId);
        break;
      case "reject-node-proposal":
        snapshot = this.api.rejectNodeProposal(command.input.proposalId);
        break;
      case "restart":
        snapshot = this.api.restart();
        break;
      case "forget-gap":
        snapshot = this.api.forgetGap();
        break;
    }
    return Promise.resolve(snapshot);
  }

  getCounterfactual(): Promise<CounterfactualResult> {
    return Promise.resolve(this.api.getCounterfactual());
  }

  getRuntimeStatus(): Promise<RuntimeStatus> {
    return Promise.resolve(this.runtimeStatus);
  }
}

export { LocalOrionTransport };
