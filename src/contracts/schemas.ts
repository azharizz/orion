import { z } from "zod";
import type { LearningGoalInput, Mission, Snapshot } from "../domain/types";
import { questMissionsForGoal } from "../domain/questMissions";

export const gapStatusSchema = z.enum(["OBSERVED", "HYPOTHESIS", "CONFIRMED", "REPAIRED", "DISMISSED", "STALE", "FORGOTTEN"]);
const nullableOptionalStringSchema = z.string().nullish().transform((value) => value ?? undefined);
export const missionSchema = z.object({
  missionId: z.string(),
  conceptId: z.string(),
  kind: z.enum(["initial", "transfer", "counterexample"]),
  title: z.string(),
  prompt: z.string(),
  audience: z.string(),
  audienceLabel: z.string(),
  timeLimitSeconds: z.number().int().positive(),
  requiredMoves: z.array(z.string()),
  scaffold: z.string(),
  changedFields: z.array(z.string()),
  memoryReason: nullableOptionalStringSchema,
  sourceEventId: nullableOptionalStringSchema,
});
export const questMissionSchema = z.object({
  questId: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1),
  mission: missionSchema,
});
export const evidenceSchema = z.object({
  id: z.string(),
  kind: z.enum(["strength", "missing_move", "uncertainty"]),
  label: z.string(),
  detail: z.string(),
  quote: z.string().optional(),
  present: z.boolean(),
});
export const gapConnectionSchema = z.object({ evidenceIds: z.array(z.string()).min(1), relationship: z.string().min(1), explanation: z.string().min(1) });
export const gapProposalSchema = z.object({
  gapId: z.string(),
  type: z.enum(["missing_third_variable", "causal_link_not_explained", "transfer_not_attempted", "missing_evidence", "core_idea_unclear"]),
  label: z.string(),
  plainLanguage: z.string(),
  confidence: z.enum(["low", "medium", "high"]),
  evidenceEventId: z.string(),
  status: gapStatusSchema,
});
export const gapCandidateSchema = gapProposalSchema.extend({
  candidateId: z.string().min(1),
  criterionId: z.string().min(1),
  rationale: z.string().min(1),
});
export const artifactManifestSchema = z.object({
  passportVersion: z.number().int().positive(),
  artifactId: z.string(),
  sourceEventIds: z.array(z.string()),
  s3Key: z.string(),
  versionId: z.string(),
  checksum: z.string(),
  createdAt: z.string(),
  status: z.enum(["created", "pending", "failed"]),
  storageLabel: z.enum(["S3 artifact layer (simulated)", "LocalStack artifact layer", "S3 artifact layer"]),
  failureMessage: z.string().optional(),
});

// Empty displayName remains parseable only for snapshots created before the
// profile field existed. New onboarding validates a non-empty name in the UI
// and the backend service before map generation.
const learningGoalSchema = z.object({ topic: z.string().min(1), outcome: z.string().min(1), audience: z.string().min(1), background: z.string().optional(), displayName: z.string().max(48).optional() });
const learnerProfileSchema = z.object({ displayName: z.string().min(1).max(48) });
const agentMetadataSchema = z.object({
  proposalId: z.string(),
  mode: z.enum(["mock", "live"]),
  sourceRefs: z.array(z.string()),
  sourceEventIds: z.array(z.string()),
  confidence: z.number().min(0).max(1),
  approvalState: z.enum(["pending", "approved", "rejected"]),
  source: z.enum(["learner", "mock-agent", "live-agent", "document"]),
  agentVersion: z.string(),
  rubricVersion: z.string(),
  provider: z.enum(["bedrock", "bedrock-runtime", "openrouter", "openai-compatible"]).optional(),
  modelId: z.string().optional(),
  region: z.string().optional(),
  requestId: z.string().optional(),
  latencyMs: z.number().int().nonnegative().optional(),
});
const rubricObservationSchema = z.object({ criterionId: z.string(), result: z.enum(["present", "partial", "missing", "uncertain"]), evidenceIds: z.array(z.string()), explanation: z.string() });
const teachBackResultSchema = z.object({ scorePercent: z.number().int().min(0).max(100), status: z.enum(["accepted", "needs_revision", "uncertain"]), summary: z.string().min(1), nextMove: z.string().nullable() });
const learningMapNodeSchema = z.object({
  id: z.string(),
  kind: z.enum(["goal", "concept", "skill", "practice", "evidence", "mission", "gap", "artifact"]),
  label: z.string(),
  detail: z.string(),
  status: z.enum(["proposed", "approved", "pending", "rejected"]),
  source: z.enum(["learner", "mock-agent", "live-agent", "document"]),
  confidence: z.number().min(0).max(1),
  sourceRefs: z.array(z.string()),
});
const learningMapEdgeSchema = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  relation: z.enum(["supports", "prerequisite", "tests", "evidence-for", "leads-to", "repairs"]),
  status: z.enum(["proposed", "approved"]),
});
const learningMapSchema = z.object({
  mapId: z.string(),
  revision: z.number().int().nonnegative(),
  status: z.enum(["none", "proposed", "approved"]),
  goal: learningGoalSchema,
  starterMission: missionSchema,
  quests: z.array(questMissionSchema).default([]),
  nodes: z.array(learningMapNodeSchema),
  edges: z.array(learningMapEdgeSchema),
  metadata: agentMetadataSchema,
});
const mapProposalSchema = z.object({ proposalId: z.string(), map: learningMapSchema, status: z.enum(["pending", "approved", "rejected"]), metadata: agentMetadataSchema });
export const evaluationProposalSchema = z.object({
  metadata: agentMetadataSchema,
  observations: z.record(z.boolean()),
  rubricObservations: z.array(rubricObservationSchema).optional(),
  evidence: z.array(evidenceSchema),
  gapProposal: gapProposalSchema.optional(),
  gapProposals: z.array(gapCandidateSchema).default([]),
  selectedCandidateId: z.string().min(1).optional(),
  recommendedAction: z.string(),
  // Optional for snapshots created before AIR-294 introduced the score-led result.
  evaluationResult: teachBackResultSchema.optional(),
});
const nodeProposalSchema = z.object({ proposalId: z.string(), node: learningMapNodeSchema, rationale: z.string(), metadata: agentMetadataSchema });

export const snapshotSchema = z.object({
  mode: z.object({
    mode: z.enum(["replay", "mock", "live"]),
    label: z.string(),
    description: z.string(),
    scenario: z.enum(["baseline", "memory-present", "repaired", "dismissed", "counterfactual", "artifact-failure", "large-galaxy"]),
    source: z.enum(["fixture", "local-storage", "backend"]),
  }),
  concept: z.object({ conceptId: z.string(), title: z.string(), family: z.string(), description: z.string(), sourceNote: z.string(), rubricVersion: z.string(), allowedMoves: z.array(z.string()) }),
  currentMission: missionSchema,
  defaultMission: missionSchema,
  adaptedMission: missionSchema,
  sessionId: z.string(),
  learnerId: z.string(),
  restartCount: z.number().int().nonnegative(),
  snapshotVersion: z.number().int().nonnegative().optional(),
  learnerProfile: learnerProfileSchema.optional(),
  learningGoal: learningGoalSchema.optional(),
  learningMap: learningMapSchema,
  activeQuestId: z.string().min(1).optional(),
  mapProposal: mapProposalSchema.optional(),
  evaluationProposal: evaluationProposalSchema.optional(),
  nodeProposals: z.array(nodeProposalSchema),
  agentMode: z.enum(["mock", "live"]),
  attempt: z.object({
    eventId: z.string(),
    sessionId: z.string(),
    learnerId: z.string(),
    conceptId: z.string(),
    missionId: z.string(),
    promptVersion: z.string(),
    responseText: z.string(),
    confidence: z.number().int().min(1).max(5),
    createdAt: z.string(),
    observations: z.record(z.boolean()),
    evidence: z.array(evidenceSchema),
    gapProposal: gapProposalSchema.optional(),
    gapProposals: z.array(gapCandidateSchema).default([]),
    peerQuestion: z.string(),
    peerResponse: z.string().optional(),
  }).optional(),
  activeGap: z.object({ ...gapProposalSchema.shape, firstObservedAt: z.string(), lastObservedAt: z.string(), correctedValue: z.string().optional(), connection: gapConnectionSchema.optional(), interventionId: z.string(), embeddingId: z.string(), searchable: z.boolean() }).optional(),
  memoryTrace: z.object({
    traceId: z.string(),
    retrievedAt: z.string(),
    source: z.enum(["cockroachdb-managed-mcp", "local-replay", "local-mock", "none"]),
    relationalLookup: z.string(),
    vectorLookup: z.string(),
    toolCalls: z.array(z.object({ name: z.string(), status: z.enum(["simulated", "complete", "skipped"]), detail: z.string() })),
    candidates: z.array(z.object({ candidateId: z.string(), eventId: z.string(), summary: z.string(), similarity: z.number(), filters: z.object({ learnerId: z.string(), conceptId: z.string(), status: gapStatusSchema, consent: z.enum(["allowed", "blocked"]) }) })),
    selectedEventId: z.string().optional(),
  }),
  intervention: z.object({ interventionId: z.string(), gapId: z.string(), type: z.enum(["counterexample_and_peer_question", "transfer_prompt", "reduced_scaffold"]), title: z.string(), prompt: z.string(), peerQuestion: z.string(), version: z.string(), outcome: z.enum(["pending", "helpful", "needs_more_practice"]) }),
  passport: z.object({ manifest: artifactManifestSchema, title: z.string(), summary: z.string(), mission: missionSchema, evidence: z.array(evidenceSchema), gap: gapProposalSchema, intervention: z.object({ interventionId: z.string(), gapId: z.string(), type: z.enum(["counterexample_and_peer_question", "transfer_prompt", "reduced_scaffold"]), title: z.string(), prompt: z.string(), peerQuestion: z.string(), version: z.string(), outcome: z.enum(["pending", "helpful", "needs_more_practice"]) }), learnerTakeaway: z.string() }).optional(),
  operation: z.object({ state: z.enum(["idle", "pending", "success", "error"]), label: z.string(), detail: z.string().optional(), recoverable: z.boolean().optional(), jobId: z.string().min(1).optional(), pollAfterMs: z.number().int().positive().optional() }),
  memoryState: z.enum(["none", "hypothesis", "confirmed", "repaired", "dismissed", "forgotten"]),
  eventLog: z.array(z.object({ id: z.string(), label: z.string(), detail: z.string(), state: z.enum(["complete", "current", "upcoming"]) })),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Add AIR-308 quest data to snapshots written before quests existed. */
export function hydrateLegacyQuestContext(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.learningMap)) return value;
  const learningMap = value.learningMap;
  const rawQuests = learningMap.quests;
  const mapStatus = learningMap.status;
  const hasQuests = Array.isArray(rawQuests) && rawQuests.length > 0;
  const hydratedMap = !hasQuests && mapStatus !== "none"
    ? {
      ...learningMap,
      quests: isRecord(learningMap.goal) && isRecord(learningMap.starterMission)
        ? questMissionsForGoal(
          learningMap.goal as unknown as LearningGoalInput,
          String(learningMap.starterMission.conceptId ?? "concept-goal"),
          learningMap.starterMission as unknown as Mission,
        )
        : [],
    }
    : learningMap;
  const quests = Array.isArray(hydratedMap.quests) ? hydratedMap.quests : [];
  const activeQuestId = typeof value.activeQuestId === "string" && quests.some((quest) => isRecord(quest) && quest.questId === value.activeQuestId)
    ? value.activeQuestId
    : mapStatus === "approved"
      ? (quests.find((quest) => isRecord(quest) && isRecord(quest.mission) && isRecord(value.currentMission) && quest.mission.missionId === value.currentMission.missionId)?.questId
        ?? (isRecord(quests[0]) && typeof quests[0].questId === "string" ? quests[0].questId : undefined))
      : undefined;
  return {
    ...value,
    learningMap: hydratedMap,
    ...(activeQuestId ? { activeQuestId } : {}),
  };
}

export function parseSnapshot(value: unknown): Snapshot { return snapshotSchema.parse(hydrateLegacyQuestContext(value)) as Snapshot; }
