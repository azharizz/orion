import type { CounterfactualResult, GapDecisionInput, LearningGoalInput, LearningMapNode, Snapshot, SubmitAttemptInput } from "../../domain/types";
import type { OrionApi } from "../../ports/orionApi";

export class HttpOrionApi implements OrionApi {
  private readonly snapshot: Snapshot;

  constructor(private readonly baseUrl: string, fallback: Snapshot) {
    const backendConfigured = baseUrl.trim().length > 0;
    this.snapshot = {
      ...fallback,
      mode: {
        ...fallback.mode,
        mode: "live",
        label: backendConfigured ? "LIVE BACKEND · CONNECTING" : "LIVE BACKEND · UNAVAILABLE",
        description: backendConfigured
          ? "Connecting to the configured FastAPI transport. Preview data is read-only until the live snapshot arrives."
          : "No FastAPI base URL is configured. Live actions are unavailable; no local fallback will be submitted.",
        source: "backend",
      },
      agentMode: "live",
      operation: {
        state: backendConfigured ? "pending" : "error",
        label: backendConfigured ? "Connecting to live backend" : "Live backend unavailable",
        detail: backendConfigured
          ? "Waiting for the live session snapshot. Actions remain locked while the connection is established."
          : `No FastAPI base URL is configured for ${baseUrl || "this environment"}. Set VITE_ORION_API_BASE_URL or choose replay/mock mode.`,
      },
    };
  }

  private unavailable(): Snapshot {
    return this.snapshot;
  }

  getSnapshot(): Snapshot { return this.unavailable(); }
  proposeLearningMap(_input: LearningGoalInput): Snapshot { return this.unavailable(); }
  approveLearningMap(_input: { proposalId: string; nodes: LearningMapNode[] }): Snapshot { return this.unavailable(); }
  rejectLearningMap(_proposalId: string): Snapshot { return this.unavailable(); }
  selectQuest(_questId: string): Snapshot { return this.unavailable(); }
  selectHypothesis(_candidateId: string): Snapshot { return this.unavailable(); }
  submitAttempt(_input: SubmitAttemptInput): Snapshot { return this.unavailable(); }
  decideGap(_input: GapDecisionInput): Snapshot { return this.unavailable(); }
  requestNodeProposals(_input?: { reason?: string }): Snapshot { return this.unavailable(); }
  approveNodeProposal(_proposalId: string): Snapshot { return this.unavailable(); }
  rejectNodeProposal(_proposalId: string): Snapshot { return this.unavailable(); }
  restart(): Snapshot { return this.unavailable(); }
  forgetGap(): Snapshot { return this.unavailable(); }
  getCounterfactual(): CounterfactualResult {
    return {
      sameSeed: "unavailable-live-seed",
      memoryAvailable: false,
      memoryPresent: this.snapshot.adaptedMission,
      memoryDeleted: this.snapshot.defaultMission,
      deletedRecords: [],
      projectionRebuilt: false,
      conclusion: "The live backend adapter is not connected, so no counterfactual was run.",
    };
  }
}
