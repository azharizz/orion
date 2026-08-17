export type RuntimeMode = "replay" | "mock" | "live";
export type ReplayScenario = "baseline" | "memory-present" | "repaired" | "dismissed" | "counterfactual" | "artifact-failure" | "large-galaxy";
export type GapStatus = "OBSERVED" | "HYPOTHESIS" | "CONFIRMED" | "REPAIRED" | "DISMISSED" | "STALE" | "FORGOTTEN";
export type GapDecision = "accept" | "correct" | "defer" | "dismiss";
export type EvidenceKind = "strength" | "missing_move" | "uncertainty";
export type AgentMode = "mock" | "live";
export type LearningMapStatus = "none" | "proposed" | "approved";
export type ProposalApprovalState = "pending" | "approved" | "rejected";
export type LearningMapNodeKind = "goal" | "concept" | "skill" | "practice" | "evidence" | "mission" | "gap" | "artifact";
export type LearningMapNodeStatus = "proposed" | "approved" | "pending" | "rejected";
export type LearningMapSource = "learner" | "mock-agent" | "live-agent" | "document";
export type AgentProvider = "bedrock" | "bedrock-runtime" | "openrouter" | "openai-compatible";

export interface ModeInfo { mode: RuntimeMode; label: string; description: string; scenario: ReplayScenario; source: "fixture" | "local-storage" | "backend"; }
export interface Concept { conceptId: string; title: string; family: string; description: string; sourceNote: string; rubricVersion: string; allowedMoves: string[]; }
export interface Mission { missionId: string; conceptId: string; kind: "initial" | "transfer" | "counterexample"; title: string; prompt: string; audience: string; audienceLabel: string; timeLimitSeconds: number; requiredMoves: string[]; scaffold: string; changedFields: string[]; memoryReason?: string; sourceEventId?: string; }
export interface QuestMission { questId: string; label: string; description: string; mission: Mission; }
export interface EvidenceItem { id: string; kind: EvidenceKind; label: string; detail: string; quote?: string; present: boolean; }
export interface GapProposal { gapId: string; type: "missing_third_variable" | "causal_link_not_explained" | "transfer_not_attempted" | "missing_evidence" | "core_idea_unclear"; label: string; plainLanguage: string; confidence: "low" | "medium" | "high"; evidenceEventId: string; status: GapStatus; }
export interface GapCandidate extends GapProposal { candidateId: string; criterionId: string; rationale: string; }
export interface Attempt { eventId: string; sessionId: string; learnerId: string; conceptId: string; missionId: string; promptVersion: string; responseText: string; confidence: number; createdAt: string; observations: Record<string, boolean>; evidence: EvidenceItem[]; gapProposal?: GapProposal; gapProposals: GapCandidate[]; peerQuestion: string; peerResponse?: string; }
export interface GapConnection { evidenceIds: string[]; relationship: string; explanation: string; }
export interface GapRecord extends GapProposal { firstObservedAt: string; lastObservedAt: string; correctedValue?: string; connection?: GapConnection; interventionId: string; embeddingId: string; searchable: boolean; }
export interface Intervention { interventionId: string; gapId: string; type: "counterexample_and_peer_question" | "transfer_prompt" | "reduced_scaffold"; title: string; prompt: string; peerQuestion: string; version: string; outcome: "pending" | "helpful" | "needs_more_practice"; }
export interface RetrievalCandidate { candidateId: string; eventId: string; summary: string; similarity: number; filters: { learnerId: string; conceptId: string; status: GapStatus; consent: "allowed" | "blocked"; }; }
export interface MemoryTrace { traceId: string; retrievedAt: string; source: "cockroachdb-managed-mcp" | "local-replay" | "local-mock" | "none"; relationalLookup: string; vectorLookup: string; toolCalls: Array<{ name: string; status: "simulated" | "complete" | "skipped"; detail: string; }>; candidates: RetrievalCandidate[]; selectedEventId?: string; }
export interface ArtifactManifest { passportVersion: number; artifactId: string; sourceEventIds: string[]; s3Key: string; versionId: string; checksum: string; createdAt: string; status: "created" | "pending" | "failed"; storageLabel: "S3 artifact layer (simulated)" | "LocalStack artifact layer" | "S3 artifact layer"; failureMessage?: string; }
export interface Passport { manifest: ArtifactManifest; title: string; summary: string; mission: Mission; evidence: EvidenceItem[]; gap: GapProposal; intervention: Intervention; learnerTakeaway: string; }
export interface OperationStatus { state: "idle" | "pending" | "success" | "error"; label: string; detail?: string; /** Domain validation errors can be resolved in the current workspace; transport failures cannot. */ recoverable?: boolean; /** Durable backend job used while live AI evaluation completes asynchronously. */ jobId?: string; /** Suggested delay before polling the durable backend job. */ pollAfterMs?: number; }
export interface CounterfactualResult { sameSeed: string; memoryAvailable: boolean; memoryPresent: Mission; memoryDeleted: Mission; deletedRecords: string[]; projectionRebuilt: boolean; conclusion: string; }
export interface LearningGoalInput { topic: string; outcome: string; audience: string; background?: string; displayName?: string; }
export interface LearnerProfile { displayName: string; }
export interface AgentProposalMetadata { proposalId: string; mode: AgentMode; sourceRefs: string[]; sourceEventIds: string[]; confidence: number; approvalState: ProposalApprovalState; source: LearningMapSource; agentVersion: string; rubricVersion: string; provider?: AgentProvider; modelId?: string; region?: string; requestId?: string; latencyMs?: number; }
export interface RubricObservation { criterionId: string; result: "present" | "partial" | "missing" | "uncertain"; evidenceIds: string[]; explanation: string; }
export interface TeachBackResult { scorePercent: number; status: "accepted" | "needs_revision" | "uncertain"; summary: string; nextMove: string | null; }
export interface LearningMapNode { id: string; kind: LearningMapNodeKind; label: string; detail: string; status: LearningMapNodeStatus; source: LearningMapSource; confidence: number; sourceRefs: string[]; }
export interface LearningMapEdge { id: string; from: string; to: string; relation: "supports" | "prerequisite" | "tests" | "evidence-for" | "leads-to" | "repairs"; status: "proposed" | "approved"; }
export interface LearningMap { mapId: string; revision: number; status: LearningMapStatus; goal: LearningGoalInput; starterMission: Mission; quests: QuestMission[]; nodes: LearningMapNode[]; edges: LearningMapEdge[]; metadata: AgentProposalMetadata; }
export interface MapProposal { proposalId: string; map: LearningMap; status: ProposalApprovalState; metadata: AgentProposalMetadata; }
export interface EvaluationProposal { metadata: AgentProposalMetadata; observations: Record<string, boolean>; rubricObservations?: RubricObservation[]; evidence: EvidenceItem[]; gapProposal?: GapProposal; gapProposals: GapCandidate[]; selectedCandidateId?: string; recommendedAction: string; evaluationResult?: TeachBackResult; }
export interface NodeProposal { proposalId: string; node: LearningMapNode; rationale: string; metadata: AgentProposalMetadata; }
export interface Snapshot { mode: ModeInfo; concept: Concept; currentMission: Mission; defaultMission: Mission; adaptedMission: Mission; sessionId: string; learnerId: string; restartCount: number; snapshotVersion?: number; learnerProfile?: LearnerProfile; learningGoal?: LearningGoalInput; learningMap: LearningMap; activeQuestId?: string; mapProposal?: MapProposal; evaluationProposal?: EvaluationProposal; nodeProposals: NodeProposal[]; agentMode: AgentMode; attempt?: Attempt; activeGap?: GapRecord; memoryTrace: MemoryTrace; intervention: Intervention; passport?: Passport; operation: OperationStatus; memoryState: "none" | "hypothesis" | "confirmed" | "repaired" | "dismissed" | "forgotten"; eventLog: Array<{ id: string; label: string; detail: string; state: "complete" | "current" | "upcoming"; }>; }
export interface SubmitAttemptInput { responseText: string; confidence: number; peerResponse?: string; }
export interface GapDecisionInput { decision: GapDecision; correctedValue?: string; connection?: GapConnection; }
