import { parseSnapshot } from "../../contracts/schemas";
import { conceptFixture, interventionFixtures, missionFixtures } from "../../fixtures";
import { LARGE_GALAXY_NODE_COUNT } from "../../fixtures/largeGalaxy";
import {
  boundMockPracticeProposals,
  MAX_APPROVED_PRACTICE_NODES,
  MockLearningAgent,
  mockEvidenceFor,
} from "./mockLearningAgent";
import { createMockArtifact } from "./mockArtifacts";
import { questMissionsForGoal } from "../../domain/questMissions";
import type {
  Attempt,
  Concept,
  CounterfactualResult,
  GapDecisionInput,
  GapRecord,
  GapProposal,
  LearningGoalInput,
  LearningMap,
  LearningMapNode,
  MemoryTrace,
  ModeInfo,
  Mission,
  Intervention,
  Passport,
  ReplayScenario,
  Snapshot,
  SubmitAttemptInput,
} from "../../domain/types";
import type { OrionApi } from "../../ports/orionApi";
import type { LearningAgentPort } from "../../ports/learningAgent";

const STORAGE_KEY = "orion.mock.snapshot.v2";
const LEGACY_STORAGE_KEY = "orion.mock.snapshot.v1";
const DEMO_TIME = "2026-08-11T13:37:00.000Z";
const LEARNER_ID = "learner-demo-001";
const CONCEPT_ID = "correlation_vs_causation";
const DEFAULT_GOAL: LearningGoalInput = {
  topic: "Your learning topic",
  outcome: "explain the central idea clearly",
  audience: "a curious new learner",
  background: "",
};

const ONBOARDING_CONCEPT: Concept = {
  conceptId: "concept-onboarding",
  title: "Choose your learning topic",
  family: "Learner-defined topic",
  description: "Choose a topic, outcome, audience, and starting context to open a goal-specific constellation.",
  sourceNote: "Onboarding placeholder; no seeded example is used.",
  rubricVersion: "onboarding-v1",
  allowedMoves: [],
};

const ONBOARDING_MISSION: Mission = {
  missionId: "mission-onboarding-topic",
  conceptId: "concept-onboarding",
  kind: "initial",
  title: "Choose your first learning signal",
  prompt: "Set a topic, desired outcome, audience, and optional starting context to generate your first goal-specific mission.",
  audience: "new_learner",
  audienceLabel: "A new learner",
  timeLimitSeconds: 60,
  requiredMoves: [],
  scaffold: "Your registration details shape the mission, evidence checks, and future Passport.",
  changedFields: [],
};

const ONBOARDING_INTERVENTION: Intervention = {
  interventionId: "intervention-onboarding",
  gapId: "gap-onboarding",
  type: "counterexample_and_peer_question",
  title: "Choose a learning direction",
  prompt: "Set a topic, outcome, and audience before Orion proposes a focused practice step.",
  peerQuestion: "What would you like a new learner to understand?",
  version: "onboarding-v1",
  outcome: "pending",
};

const CORRELATION_GOAL_TERMS = /\b(?:correlat\w*|caus\w*|association\w*|confound\w*|third variable)\b/i;
const LEGACY_CORRELATION_TERMS = /\b(?:correlation|causation|drowning)\b|ice[ -]?cream/i;

function replayFixtureContentAllowed(mode: "mock" | "replay") {
  return mode === "replay";
}

function disallowedLegacyContentForGoal(goal: LearningGoalInput, value: unknown) {
  const serialized = JSON.stringify(value).toLowerCase();
  const goalText = `${goal.topic} ${goal.outcome}`;
  if (/ice[ -]?cream|drowning/i.test(serialized) && !/ice[ -]?cream|drowning/i.test(goalText)) return true;
  return LEGACY_CORRELATION_TERMS.test(serialized) && !CORRELATION_GOAL_TERMS.test(goalText);
}

function containsLegacyFixtureContent(value: unknown) {
  return LEGACY_CORRELATION_TERMS.test(JSON.stringify(value).toLowerCase());
}

function slug(value: string) {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 42) || "learning-goal";
}

function conceptForGoal(goal: LearningGoalInput): Concept {
  const topic = goal.topic.trim();
  const outcome = goal.outcome.trim();
  const audience = goal.audience.trim();
  const background = goal.background?.trim() ?? "";
  return {
    conceptId: `concept-goal-${slug(topic)}`,
    title: topic,
    family: "Learner-defined topic",
    description: `Build an explanation of ${topic} for ${audience} that helps them ${outcome}.`,
    sourceNote: background ? `Learner-defined context: ${background}` : "Learner-defined topic; no external learner data is used.",
    rubricVersion: "goal-rubric-v1",
    allowedMoves: [
      `state the central idea about ${topic}`,
      `give one concrete ${topic} example for ${audience}`,
      `name evidence that would show progress toward ${outcome}`,
    ],
  };
}

function emptyLearningMap(): LearningMap {
  return {
    mapId: "learning-map-empty",
    revision: 0,
    status: "none",
    goal: DEFAULT_GOAL,
    starterMission: ONBOARDING_MISSION,
    quests: [],
    nodes: [],
    edges: [],
    metadata: {
      proposalId: "map-none",
      mode: "mock",
      sourceRefs: [],
      sourceEventIds: [],
      confidence: 0,
      approvalState: "rejected",
      source: "learner",
      agentVersion: "none",
      rubricVersion: "goal-map-rubric-v1",
    },
  };
}

function seededLearningMap(): LearningMap {
  const agent = new MockLearningAgent();
  const empty = emptyLearningMap();
  const goal: LearningGoalInput = {
    displayName: "Replay learner",
    topic: "Correlation versus causation",
    outcome: "separate a correlation from evidence of causation",
    audience: "a skeptical new learner",
    background: "Ice-cream sales and drowning incidents both increase during summer.",
  };
  const proposal = agent.proposeLearningMap(goal, {
    learnerId: LEARNER_ID,
    sessionId: "orion-session-001",
    concept: conceptFixture,
    currentMission: missionFixtures.initial,
    learningMap: empty,
  });
  return {
    ...proposal.map,
    status: "approved",
    starterMission: missionFixtures.initial,
    quests: questMissionsForGoal(goal, conceptFixture.conceptId, missionFixtures.initial),
    nodes: proposal.map.nodes.map((item) => ({ ...item, status: "approved" as const })),
    edges: proposal.map.edges.map((item) => ({ ...item, status: "approved" as const })),
    metadata: { ...proposal.map.metadata, approvalState: "approved" },
  };
}

function modeInfo(mode: "mock" | "replay", scenario: ReplayScenario, source: "fixture" | "local-storage"): ModeInfo {
  if (scenario === "large-galaxy") {
    return {
      mode,
      label: "LARGE GALAXY / " + LARGE_GALAXY_NODE_COUNT + " NODES",
      description: "Synthetic XYFlow performance fixture. Motion is atmospheric only; no learner data or backend request is used.",
      scenario,
      source: "fixture",
    };
  }
  if (mode === "replay") {
    return {
      mode,
      label: "DETERMINISTIC REPLAY",
      description: "Fixture playback. No learner text or external service is persisted.",
      scenario,
      source: "fixture",
    };
  }
  return {
    mode,
    label: "LOCAL MOCK",
    description: "Interactive local adapter. Deterministic text heuristics and browser-local persistence; replace this port with the backend later.",
    scenario,
    source,
  };
}

function blankTrace(mode: "mock" | "replay", scenario: ReplayScenario): MemoryTrace {
  return {
    traceId: `trace-${scenario}-001`,
    retrievedAt: DEMO_TIME,
    source: mode === "replay" ? "local-replay" : "none",
    relationalLookup: "No confirmed learning gap selected yet.",
    vectorLookup: "Waiting for a confirmed explanation gap.",
    toolCalls: [
      { name: "CockroachDB Managed MCP", status: "skipped", detail: "No memory is eligible before learner confirmation." },
      { name: "Distributed Vector Index", status: "skipped", detail: "No embedding is queried for a new learner." },
    ],
    candidates: [],
  };
}

function activeGap(status: GapRecord["status"] = "CONFIRMED", sourceEventId = "attempt-001"): GapRecord {
  return {
    gapId: "gap-missing-third-variable",
    type: "missing_third_variable",
    label: "Missing third variable",
    plainLanguage: "You can identify that correlation does not prove causation, but you need more practice naming a third factor and connecting it to both events.",
    confidence: "high",
    evidenceEventId: sourceEventId,
    status,
    firstObservedAt: DEMO_TIME,
    lastObservedAt: DEMO_TIME,
    interventionId: "intervention-001",
    embeddingId: "embedding-attempt-001",
    searchable: status === "CONFIRMED" || status === "REPAIRED",
  };
}

function connectionSummary(gap: Pick<GapRecord, "connection">) {
  const connection = gap.connection;
  if (!connection) return "";
  return `; learner connection [${connection.evidenceIds.join(", ")}] = ${connection.relationship}: ${connection.explanation}`;
}

export function isEligibleMemory(snapshot: Pick<Snapshot, "activeGap" | "memoryState">) {
  return Boolean(
    snapshot.activeGap?.searchable
      && (snapshot.activeGap.status === "CONFIRMED" || snapshot.activeGap.status === "REPAIRED")
      && (snapshot.memoryState === "confirmed" || snapshot.memoryState === "repaired"),
  );
}

function interventionFor(memoryState: Snapshot["memoryState"], goal?: LearningGoalInput, allowReplayFixture = false): Intervention {
  return interventionForGoal(memoryState, goal, allowReplayFixture);
}

function interventionForGoal(memoryState: Snapshot["memoryState"], goal?: LearningGoalInput, allowReplayFixture = false): Intervention {
  if (goal) {
    const topic = goal.topic.trim();
    const outcome = goal.outcome.trim();
    const audience = goal.audience.trim();
    const background = goal.background?.trim() ?? "";
    const active = memoryState === "confirmed" || memoryState === "repaired";
    const repaired = memoryState === "repaired";
    const context = background ? ` Starting context: ${background}.` : "";
    return {
      interventionId: `intervention-${slug(topic)}`,
      gapId: `gap-${slug(topic)}`,
      type: repaired ? "reduced_scaffold" : "counterexample_and_peer_question",
      title: repaired ? `Transfer ${topic} with lighter scaffolding` : active ? `Apply ${topic} to a new case` : `Make ${topic} teachable`,
      prompt: repaired
        ? `Use ${topic} in a new situation for ${audience}. Show how it helps them ${outcome}, then name one check that would make the explanation stronger.`
        : active
          ? `Return to ${topic} in a different example for ${audience}. Connect the idea to ${outcome} and explain what evidence you would inspect.${context}`
          : `Explain ${topic} to ${audience} so they can ${outcome}. Use one concrete example and name what you would check next.${context}`,
      peerQuestion: repaired
        ? `What evidence would convince ${audience} that your explanation of ${topic} achieves ${outcome}?`
        : `What would you ask or observe to decide whether your explanation of ${topic} is strong enough for ${audience}?`,
      version: repaired ? "goal-intervention-v2" : "goal-intervention-v1",
      outcome: repaired ? "needs_more_practice" as const : active ? "helpful" as const : "pending" as const,
    };
  }
  if (!allowReplayFixture) return { ...ONBOARDING_INTERVENTION, outcome: memoryState === "none" ? "pending" : "helpful" };
  const repaired = memoryState === "repaired";
  const adapted = memoryState === "confirmed" || repaired;
  return {
    ...interventionFixtures[repaired ? 1 : 0],
    outcome: repaired ? "needs_more_practice" : adapted ? "helpful" : interventionFixtures[0].outcome,
  } as Intervention;
}

function retrievalTrace(snapshot: Snapshot): MemoryTrace {
  const gap = snapshot.activeGap;
  const attempt = snapshot.attempt;
  if (!gap || !attempt || !isEligibleMemory(snapshot)) {
    return { ...blankTrace(snapshot.mode.mode === "replay" ? "replay" : "mock", snapshot.mode.scenario), traceId: "trace-restart-default-001" };
  }

  const correction = gap.correctedValue ? `; learner correction = ${gap.correctedValue}` : "";
  const connection = connectionSummary(gap);
  return {
    traceId: `trace-retrieval-${attempt.eventId}-001`,
    retrievedAt: DEMO_TIME,
    source: snapshot.mode.mode === "replay" ? "local-replay" : "local-mock",
    relationalLookup: `SELECT active gap WHERE learner_id = ${snapshot.learnerId} AND concept_id = ${snapshot.concept.conceptId} AND status = ${gap.status} AND searchable = true`,
    vectorLookup: `DVI cosine search (simulated): ${gap.embeddingId} from ${attempt.eventId} → ${gap.label}${correction}${connection}`,
    toolCalls: [
      { name: "CockroachDB Managed MCP", status: "simulated", detail: "Local adapter projected the confirmed gap; no CockroachDB request was made." },
      { name: "Distributed Vector Index", status: "simulated", detail: "Local deterministic match returned similarity 0.91; no external vector index was queried." },
    ],
    candidates: [{
      candidateId: "candidate-001",
      eventId: gap.evidenceEventId,
      summary: gap.connection
        ? `Learner connection: ${gap.connection.relationship}. ${gap.connection.explanation}`
        : gap.correctedValue
          ? `Learner correction: ${gap.correctedValue}`
          : gap.plainLanguage,
      similarity: 0.91,
      filters: {
        learnerId: snapshot.learnerId,
        conceptId: snapshot.concept.conceptId,
        status: gap.status,
        consent: "allowed",
      },
    }],
    selectedEventId: gap.evidenceEventId,
  };
}

function fixtureAttempt(status: "CONFIRMED" | "REPAIRED" | "DISMISSED" = "CONFIRMED"): Attempt {
  const responseText = status === "REPAIRED"
    ? "Rain changes travel and visibility, which can affect both umbrella purchases and accidents. I would compare rainy and dry days while controlling for traffic volume."
    : "They are correlated because they happen at the same time, but ice cream does not directly cause drowning. I am not sure what else explains both.";
  const gap = activeGap(status, status === "REPAIRED" ? "attempt-002" : "attempt-001");
  const gapProposal: GapProposal = { ...gap, status };
  return {
    eventId: status === "REPAIRED" ? "attempt-002" : "attempt-001",
    sessionId: "orion-session-001",
    learnerId: LEARNER_ID,
    conceptId: CONCEPT_ID,
    missionId: status === "REPAIRED" ? missionFixtures.adapted.missionId : missionFixtures.initial.missionId,
    promptVersion: "mission-v1",
    responseText,
    confidence: status === "REPAIRED" ? 3 : 4,
    createdAt: DEMO_TIME,
    observations: {
      identifiesNonCausation: true,
      namesThirdVariable: status === "REPAIRED",
      connectsVariableToBoth: status === "REPAIRED",
      proposesTest: status === "REPAIRED",
    },
    evidence: mockEvidenceFor(responseText, status === "REPAIRED"),
    gapProposal,
    gapProposals: [],
    peerQuestion: status === "REPAIRED" ? "What evidence would change your mind?" : "What else could explain both events?",
  };
}

function passportFor(
  attempt: Attempt,
  gap: GapRecord,
  scenario: ReplayScenario,
  missionOverride?: Mission,
  goal?: LearningGoalInput,
  allowReplayFixture = false,
): Passport {
  const mission = missionOverride ?? (allowReplayFixture ? scenario === "repaired" ? missionFixtures.repaired : missionFixtures.adapted : ONBOARDING_MISSION);
  const failed = scenario === "artifact-failure";
  const artifact = createMockArtifact(scenario === "repaired" ? "v3" : "v2", failed);
  const topic = goal?.topic.trim();
  const outcome = goal?.outcome.trim();
  const audience = goal?.audience.trim();
  const background = goal?.background?.trim() ?? "";
  const contextText = background ? ` Grounded in ${background}.` : "";
  const goalIntervention = goal ? interventionFor(scenario === "repaired" ? "repaired" : "confirmed", goal) : undefined;
  return {
    manifest: {
      passportVersion: scenario === "repaired" ? 3 : 2,
      artifactId: artifact.manifest.artifactId,
      sourceEventIds: [attempt.eventId],
      s3Key: `passports/${LEARNER_ID}/${attempt.eventId}.md`,
      versionId: artifact.manifest.versionId,
      checksum: artifact.manifest.checksum,
      createdAt: DEMO_TIME,
      status: artifact.manifest.status,
      storageLabel: artifact.manifest.storageLabel,
      failureMessage: artifact.manifest.failureMessage,
    },
    title: goal ? `Teach-Back Passport / ${topic}` : allowReplayFixture ? "Teach-Back Passport / Correlation and causation" : "Teach-Back Passport",
    summary: goal
      ? `A compact record of how ${topic} was explained for ${audience}, connected to ${outcome}.${contextText}`
      : allowReplayFixture ? "A compact record of the explanation move Orion noticed, the intervention it selected, and the next mission." : "A learner-controlled record will appear after a goal-specific teach-back.",
    mission,
    evidence: attempt.evidence,
    gap: { ...gap, status: gap.status },
    intervention: goalIntervention ?? {
      ...interventionFor(scenario === "repaired" ? "repaired" : "confirmed", undefined, allowReplayFixture),
      outcome: scenario === "repaired" ? "needs_more_practice" : "helpful",
    },
    learnerTakeaway: goal
      ? `To help ${audience} ${outcome}, explain ${topic} with a concrete example and name the evidence you would inspect next.${contextText}`
      : scenario === "repaired"
        ? "A third variable is useful only when you connect it to both outcomes and say how you would test the claim."
        : "When two events rise together, ask what else changed and how that factor affects both.",
  };
}

function eventLog(snapshot: Partial<Snapshot> & { memoryState: Snapshot["memoryState"] }): Snapshot["eventLog"] {
  const hasAttempt = Boolean(snapshot.attempt);
  const confirmed = snapshot.memoryState === "confirmed" || snapshot.memoryState === "repaired";
  const hasPassport = Boolean(snapshot.passport);
  const hasReturn = snapshot.restartCount !== undefined && snapshot.restartCount > 0;
  return [
    { id: "explain", label: "Explain", detail: hasAttempt ? "Teach-back response captured." : "Waiting for the learner's explanation.", state: hasAttempt ? "complete" : "current" },
    { id: "confirm", label: "Confirm", detail: confirmed ? "Learner-controlled gap decision recorded." : "Review the evidence and decide what to remember.", state: confirmed ? "complete" : hasAttempt ? "current" : "upcoming" },
    { id: "persist", label: "Persist", detail: hasPassport ? "Passport artifact manifest created in the adapter." : "Artifact is created after a confirmed gap.", state: hasPassport ? "complete" : "upcoming" },
    { id: "return", label: "Return differently", detail: hasReturn ? "Restart boundary completed; mission selected from memory state." : "Restart to test whether memory changes the next mission.", state: hasReturn ? "complete" : "upcoming" },
  ];
}

function initialSnapshot(mode: "mock" | "replay", scenario: ReplayScenario, source: "fixture" | "local-storage", setupRequired = false): Snapshot {
  const allowReplayFixture = replayFixtureContentAllowed(mode);
  const memoryScenario = allowReplayFixture && (scenario === "memory-present" || scenario === "repaired" || scenario === "artifact-failure");
  const repaired = scenario === "repaired";
  const dismissed = scenario === "dismissed";
  const forgotten = scenario === "counterfactual";
  const fixtureAttemptLoaded = allowReplayFixture && (memoryScenario || dismissed || forgotten);
  const attempt = fixtureAttemptLoaded ? fixtureAttempt(repaired ? "REPAIRED" : dismissed ? "DISMISSED" : "CONFIRMED") : undefined;
  const gap = allowReplayFixture && (memoryScenario || dismissed) ? activeGap(repaired ? "REPAIRED" : dismissed ? "DISMISSED" : "CONFIRMED", repaired ? "attempt-002" : "attempt-001") : undefined;
  if (gap) gap.searchable = !dismissed;
  const memoryState: Snapshot["memoryState"] = !allowReplayFixture
    ? "none"
    : repaired ? "repaired" : dismissed ? "dismissed" : forgotten ? "forgotten" : memoryScenario ? "confirmed" : "none";
  const currentMission = setupRequired || !allowReplayFixture ? ONBOARDING_MISSION : repaired ? missionFixtures.repaired : memoryScenario ? missionFixtures.adapted : missionFixtures.initial;
  const defaultMission = setupRequired || !allowReplayFixture ? ONBOARDING_MISSION : missionFixtures.initial;
  const adaptedMission = setupRequired || !allowReplayFixture ? ONBOARDING_MISSION : missionFixtures.adapted;
  const trace = blankTrace(mode, scenario);
  if (memoryScenario) {
    trace.source = mode === "replay" ? "local-replay" : "local-mock";
    trace.relationalLookup = "SELECT active gap WHERE learner_id = learner-demo-001 AND concept_id = correlation_vs_causation";
    trace.vectorLookup = "DVI cosine search: learner explanation → missing third variable";
    trace.toolCalls = [
      { name: "CockroachDB Managed MCP", status: "simulated", detail: "Retrieved active learning gap and source attempt." },
      { name: "Distributed Vector Index", status: "simulated", detail: "Matched a paraphrased explanation with similarity 0.91." },
    ];
    trace.candidates = [{ candidateId: "candidate-001", eventId: repaired ? "attempt-002" : "attempt-001", summary: "Learner can identify non-causation but needs a connected third variable.", similarity: 0.91, filters: { learnerId: LEARNER_ID, conceptId: CONCEPT_ID, status: gap?.status ?? "CONFIRMED", consent: "allowed" } }];
    trace.selectedEventId = repaired ? "attempt-002" : "attempt-001";
  }
  const passport = attempt && gap && memoryScenario ? passportFor(attempt, gap, scenario, undefined, undefined, allowReplayFixture) : undefined;
  const learningMap = setupRequired || !allowReplayFixture ? emptyLearningMap() : seededLearningMap();
  const base: Snapshot = {
    mode: modeInfo(mode, scenario, source),
    concept: setupRequired || !allowReplayFixture ? ONBOARDING_CONCEPT : conceptFixture,
    currentMission,
    defaultMission,
    adaptedMission,
    sessionId: "orion-session-001",
    learnerId: LEARNER_ID,
    restartCount: memoryScenario ? 1 : 0,
    learnerProfile: setupRequired ? undefined : { displayName: "Replay learner" },
    learningMap,
    activeQuestId: learningMap.status === "approved" ? learningMap.quests[0]?.questId : undefined,
    mapProposal: undefined,
    evaluationProposal: undefined,
    nodeProposals: [],
    agentMode: mode === "replay" ? "mock" : mode,
    attempt,
    activeGap: gap,
    memoryTrace: trace,
    intervention: interventionFor(memoryState, undefined, allowReplayFixture),
    passport,
    operation: { state: "idle", label: "Ready" },
    memoryState,
    eventLog: [],
  };
  base.eventLog = eventLog(base);
  return parseSnapshot(base);
}

function canUseStorage() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function agentContext(snapshot: Snapshot, attemptId?: string) {
  return {
    learnerId: snapshot.learnerId,
    sessionId: snapshot.sessionId,
    concept: snapshot.concept,
    currentMission: snapshot.currentMission,
    learningGoal: snapshot.learningGoal,
    learningMap: snapshot.learningMap,
    attemptId,
  };
}

function gapRecordFromProposal(proposal: GapProposal, eventId: string): GapRecord {
  return {
    ...proposal,
    evidenceEventId: eventId,
    firstObservedAt: DEMO_TIME,
    lastObservedAt: DEMO_TIME,
    interventionId: "intervention-001",
    embeddingId: `embedding-${eventId}`,
    searchable: false,
  };
}

function adaptedMissionForGoal(snapshot: Snapshot) {
  const mission = snapshot.learningMap.starterMission;
  const goal = snapshot.learningGoal;
  if (!goal) return mission;
  const topic = goal.topic.trim();
  const outcome = goal.outcome.trim();
  const audience = goal.audience.trim();
  const background = goal.background?.trim() ?? "";
  return {
    ...mission,
    missionId: `${mission.missionId}-adapted`,
    kind: "counterexample" as const,
    title: `Apply ${topic} in a new case`,
    prompt: `Use ${topic} in a new case for ${audience}. Explain what changed, show how the idea helps achieve ${outcome}, then name the evidence you would inspect.`,
    audience: slug(audience),
    audienceLabel: audience,
    requiredMoves: [
      `state the central idea about ${topic}`,
      `give one concrete ${topic} example for ${audience}`,
      `name evidence that would show progress toward ${outcome}`,
    ],
    scaffold: background ? `Return to this context and change one detail: ${background}` : "Start with the simplest explanation you would give to a new learner.",
    changedFields: ["scenario", "outcome connection", "scaffold"],
    memoryReason: `Your confirmed explanation gap changed how ${topic} is practiced for ${audience}.`,
  };
}

function repairedMissionForGoal(snapshot: Snapshot) {
  const mission = adaptedMissionForGoal(snapshot);
  const goal = snapshot.learningGoal;
  if (!goal) return mission;
  const topic = goal.topic.trim();
  const outcome = goal.outcome.trim();
  const audience = goal.audience.trim();
  return {
    ...mission,
    missionId: `${mission.missionId}-transfer`,
    kind: "transfer" as const,
    title: `Transfer ${topic} to a new situation`,
    prompt: `Teach ${topic} to ${audience} in a new situation. Connect the idea to ${outcome}, then explain how you would test or inspect the result.`,
    scaffold: `The core idea is familiar now. Focus on transfer: show how it supports ${outcome} without repeating the original example.`,
    changedFields: ["scenario", "audience", "evidence move"],
    memoryReason: `Your later response showed a stronger ${topic} explanation, so this transfer mission uses lighter scaffolding.`,
  };
}

export class MockOrionApi implements OrionApi {
  protected snapshot: Snapshot;
  private readonly shouldPersist: boolean;
  private readonly agent: LearningAgentPort;

  constructor(options: { scenario?: ReplayScenario; persist?: boolean; reset?: boolean; setup?: boolean; agent?: LearningAgentPort } = {}) {
    const scenario = options.scenario ?? "baseline";
    this.shouldPersist = options.persist ?? true;
    this.agent = options.agent ?? new MockLearningAgent();
    const reset = options.reset ?? false;
    let loaded: Snapshot | undefined;
    if (this.shouldPersist && canUseStorage() && !reset) {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored) {
        try {
          const parsed = parseSnapshot(JSON.parse(stored));
          const staleNoGoalFixture = !parsed.learningGoal && parsed.mode.mode !== "replay" && containsLegacyFixtureContent(parsed);
          const staleGoalFixture = parsed.learningGoal && disallowedLegacyContentForGoal(parsed.learningGoal, parsed);
          if (staleNoGoalFixture || staleGoalFixture) {
            window.localStorage.removeItem(STORAGE_KEY);
          } else {
            loaded = parsed;
          }
        } catch {
          window.localStorage.removeItem(STORAGE_KEY);
        }
      }
    }
    if (reset && canUseStorage()) window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    this.snapshot = loaded
      ? { ...loaded, mode: modeInfo("mock", scenario, "local-storage") }
      : initialSnapshot("mock", scenario, "local-storage", options.setup ?? (this.shouldPersist && scenario === "baseline"));
    if (!loaded && this.shouldPersist) this.persist();
  }

  getSnapshot() {
    return this.snapshot;
  }

  proposeLearningMap(input: LearningGoalInput) {
    const goal = {
      displayName: input.displayName?.trim() ?? "",
      topic: input.topic.trim(),
      outcome: input.outcome.trim(),
      audience: input.audience.trim(),
      background: input.background?.trim() ?? "",
    };
    if (!goal.displayName || goal.displayName.length > 48 || !goal.topic || !goal.outcome || !goal.audience) {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Complete your learner profile", detail: "Your name, topic, outcome, and audience are required before the mock agent can propose a map." } };
      return this.snapshot;
    }
    const goalConcept = conceptForGoal(goal);
    const goalContextSnapshot = {
      ...this.snapshot,
      concept: goalConcept,
      learningGoal: goal,
      learningMap: { ...this.snapshot.learningMap, goal },
    };
    const proposal = this.agent.proposeLearningMap(goal, agentContext(goalContextSnapshot));
    if (disallowedLegacyContentForGoal(goal, proposal.map)) {
      this.snapshot = {
        ...this.snapshot,
        operation: {
          state: "error",
          label: "Goal-specific mission unavailable",
          detail: "The mock agent returned content unrelated to this learner-defined goal. No seeded replay fixture was substituted.",
        },
      };
      return this.snapshot;
    }
    const goalSnapshot = {
      ...this.snapshot,
      concept: goalConcept,
      learningGoal: goal,
      learningMap: proposal.map,
    };
    this.snapshot = parseSnapshot({
      ...this.snapshot,
      concept: goalConcept,
      learnerProfile: { displayName: goal.displayName },
      learningGoal: goal,
      learningMap: proposal.map,
      activeQuestId: undefined,
      mapProposal: proposal,
      currentMission: proposal.map.starterMission,
      defaultMission: proposal.map.starterMission,
      adaptedMission: adaptedMissionForGoal(goalSnapshot),
      attempt: undefined,
      activeGap: undefined,
      evaluationProposal: undefined,
      nodeProposals: [],
      passport: undefined,
      memoryTrace: blankTrace("mock", this.snapshot.mode.scenario),
      restartCount: 0,
      memoryState: "none" as const,
      agentMode: "mock",
      intervention: interventionFor("none", goal),
      operation: { state: "success", label: "Learning map proposed", detail: "Review the small map, edit its wording, and approve it before the first mission begins." },
    });
    this.persist();
    return this.snapshot;
  }

  approveLearningMap(input: { proposalId: string; nodes: LearningMapNode[] }) {
    const proposal = this.snapshot.mapProposal;
    if (!proposal || proposal.status !== "pending" || proposal.proposalId !== input.proposalId) {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Map proposal is no longer current", detail: "Generate a fresh proposal before approving it." } };
      return this.snapshot;
    }
    const editedById = new Map(input.nodes.map((item) => [item.id, item]));
    const approvedNodes = proposal.map.nodes
      .filter((item) => editedById.has(item.id))
      .map((item) => {
        const edited = editedById.get(item.id);
        const label = edited?.label.trim() || item.label;
        return { ...item, label, status: "approved" as const };
      })
      .filter((item) => item.label.trim().length > 0);
    if (approvedNodes.length < 4 || approvedNodes.length > 8) {
      this.snapshot = {
        ...this.snapshot,
        operation: { state: "error", label: "Keep the map focused", detail: "A learning map needs between 4 and 8 approved nodes. Restore a removed node or generate a new proposal." },
      };
      return this.snapshot;
    }
    const approvedNodeIds = new Set(approvedNodes.map((item) => item.id));
    const approvedEdges = proposal.map.edges
      .filter((item) => approvedNodeIds.has(item.from) && approvedNodeIds.has(item.to))
      .map((item) => ({ ...item, status: "approved" as const }));
    const approvedMap = {
      ...proposal.map,
      revision: proposal.map.revision + 1,
      status: "approved" as const,
      nodes: approvedNodes,
      edges: approvedEdges,
      metadata: { ...proposal.map.metadata, approvalState: "approved" as const },
    };
    const adaptedMission = adaptedMissionForGoal({ ...this.snapshot, learningMap: approvedMap });
    const firstMission = approvedMap.quests[0]?.mission ?? approvedMap.starterMission;
    const next = {
      ...this.snapshot,
      concept: conceptForGoal(proposal.map.goal),
      learningMap: approvedMap,
      mapProposal: { ...proposal, map: approvedMap, status: "approved" as const, metadata: { ...proposal.metadata, approvalState: "approved" as const } },
      activeQuestId: approvedMap.quests[0]?.questId,
      currentMission: firstMission,
      defaultMission: firstMission,
      adaptedMission,
      intervention: interventionFor("none", this.snapshot.learningGoal),
      operation: { state: "success" as const, label: "Learning map approved", detail: "The approved map is now the learner-controlled starting structure. No gap is searchable yet." },
    };
    this.snapshot = parseSnapshot(next);
    this.persist();
    return this.snapshot;
  }

  rejectLearningMap(proposalId: string) {
    const proposal = this.snapshot.mapProposal;
    if (!proposal || proposal.proposalId !== proposalId) return this.snapshot;
    this.snapshot = parseSnapshot({
      ...this.snapshot,
      learningMap: { ...emptyLearningMap(), goal: proposal.map.goal },
      activeQuestId: undefined,
      mapProposal: { ...proposal, status: "rejected", metadata: { ...proposal.metadata, approvalState: "rejected" } },
      operation: { state: "success", label: "Map proposal set aside", detail: "The proposal will not shape memory. You can define the goal again." },
    });
    this.persist();
    return this.snapshot;
  }

  selectQuest(questId: string) {
    if (this.snapshot.learningMap.status !== "approved") {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Approve a learning map first", detail: "A quest can only be selected from an approved learning map." } };
      return this.snapshot;
    }
    if (this.snapshot.operation.state === "pending" || (this.snapshot.attempt && this.snapshot.memoryState === "hypothesis")) {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Finish the current teach-back first", detail: "Resolve the current teach-back before changing its mission context." } };
      return this.snapshot;
    }
    const quest = this.snapshot.learningMap.quests.find((item) => item.questId === questId);
    if (!quest) {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Quest is not available", detail: "That quest does not belong to this learner's approved map." } };
      return this.snapshot;
    }
    this.snapshot = parseSnapshot({
      ...this.snapshot,
      activeQuestId: quest.questId,
      currentMission: quest.mission,
      operation: { state: "success", label: "Quest selected", detail: `Teach-back is now using the ${quest.label.toLowerCase()} mission.` },
    });
    this.persist();
    return this.snapshot;
  }

  submitAttempt(input: SubmitAttemptInput) {
    const responseText = input.responseText.trim();
    if (responseText.length < 12) {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Add a little more explanation", detail: "A teach-back needs at least one complete thought so Orion can inspect the reasoning." } };
      return this.snapshot;
    }
    const returningToMemory = isEligibleMemory(this.snapshot);
    const eventId = returningToMemory ? "attempt-mock-002" : "attempt-mock-001";
    const evaluation = this.agent.evaluateTeachBack(input, agentContext(this.snapshot, eventId));
    const observations = evaluation.observations;
    const accepted = evaluation.evaluationResult?.status === "accepted";
    if (accepted) {
      const acceptedAttempt: Attempt = {
        eventId,
        sessionId: this.snapshot.sessionId,
        learnerId: this.snapshot.learnerId,
        conceptId: this.snapshot.concept.conceptId,
        missionId: this.snapshot.currentMission.missionId,
        promptVersion: "mission-v1",
        responseText,
        confidence: input.confidence,
        createdAt: DEMO_TIME,
        observations,
        evidence: evaluation.evidence,
        gapProposal: undefined,
        gapProposals: [],
        peerQuestion: this.snapshot.intervention.peerQuestion,
        peerResponse: input.peerResponse,
      };
      const retainedMemory = isEligibleMemory(this.snapshot);
      const acceptedNext: Snapshot = {
        ...this.snapshot,
        attempt: acceptedAttempt,
        activeGap: retainedMemory ? this.snapshot.activeGap : undefined,
        nodeProposals: this.snapshot.nodeProposals.filter(
          (proposal) => !(proposal.node.kind === "practice" && proposal.metadata.approvalState === "pending"),
        ),
        evaluationProposal: { ...evaluation, metadata: { ...evaluation.metadata, approvalState: "pending" } },
        memoryState: retainedMemory ? this.snapshot.memoryState : "none",
        operation: { state: "success", label: "Teach-back accepted", detail: "All required moves are present. No practice gap or additional star was created." },
      };
      acceptedNext.eventLog = eventLog(acceptedNext);
      this.snapshot = parseSnapshot(acceptedNext);
      this.persist();
      return this.snapshot;
    }
    const candidates = evaluation.gapProposals;
    if (candidates.length === 0) {
      this.snapshot = {
        ...this.snapshot,
        operation: { state: "error", label: "Teach-back needs review", detail: "The rubric did not produce a bounded hypothesis candidate." },
      };
      return this.snapshot;
    }
    const attempt: Attempt = {
      eventId,
      sessionId: this.snapshot.sessionId,
      learnerId: this.snapshot.learnerId,
      conceptId: this.snapshot.concept.conceptId,
      missionId: this.snapshot.currentMission.missionId,
      promptVersion: "mission-v1",
      responseText,
      confidence: input.confidence,
      createdAt: DEMO_TIME,
      observations,
      evidence: evaluation.evidence,
      gapProposal: undefined,
      gapProposals: candidates,
      peerQuestion: this.snapshot.intervention.peerQuestion,
      peerResponse: input.peerResponse,
    };
    const evaluationProposal = {
      ...evaluation,
      metadata: { ...evaluation.metadata, approvalState: "pending" as const },
      selectedCandidateId: undefined,
    };
    const next: Snapshot = {
      ...this.snapshot,
      attempt,
      activeGap: undefined,
      evaluationProposal,
      memoryState: "hypothesis",
      operation: {
        state: "success",
        label: "Teach-back needs review",
        detail: `${candidates.length} bounded hypothesis candidate${candidates.length === 1 ? "" : "s"} await your selection before any memory becomes active.`,
      },
    };
    next.eventLog = eventLog(next);
    this.snapshot = parseSnapshot(next);
    this.persist();
    return this.snapshot;
  }

  selectHypothesis(candidateId: string) {
    const evaluation = this.snapshot.evaluationProposal;
    if (!this.snapshot.attempt || !evaluation || evaluation.gapProposals.length === 0) {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "No hypothesis candidates", detail: "Submit a teach-back before selecting a hypothesis." } };
      return this.snapshot;
    }
    const candidate = evaluation.gapProposals.find((item) => item.candidateId === candidateId);
    if (!candidate) {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Hypothesis is not available", detail: "Select one of the candidates from this teach-back." } };
      return this.snapshot;
    }
    if (this.snapshot.activeGap) {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "One hypothesis is already active", detail: "Resolve the selected hypothesis before choosing another." } };
      return this.snapshot;
    }
    const gap = gapRecordFromProposal(candidate, candidate.evidenceEventId);
    const attempt = { ...this.snapshot.attempt, gapProposal: candidate };
    const selectedEvaluation = { ...evaluation, selectedCandidateId: candidate.candidateId };
    this.snapshot = parseSnapshot({
      ...this.snapshot,
      attempt,
      activeGap: gap,
      evaluationProposal: selectedEvaluation,
      intervention: interventionFor("hypothesis", this.snapshot.learningGoal),
      memoryState: "hypothesis",
      operation: { state: "success", label: "Hypothesis selected", detail: "Only this learner-selected hypothesis is active; it is still not searchable." },
    });
    this.persist();
    return this.snapshot;
  }

  decideGap(input: GapDecisionInput) {
    if (
      !this.snapshot.attempt
      || !this.snapshot.activeGap
      || this.snapshot.memoryState === "forgotten"
      || this.snapshot.activeGap.status === "FORGOTTEN"
    ) return this.snapshot;
    if (this.snapshot.evaluationProposal?.gapProposals.length) {
      const selectedId = this.snapshot.evaluationProposal.selectedCandidateId;
      const selected = this.snapshot.evaluationProposal.gapProposals.find((item) => item.candidateId === selectedId);
      if (!selected || selected.gapId !== this.snapshot.activeGap.gapId) {
        this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Select one hypothesis first", detail: "Only the learner-selected hypothesis can be confirmed or dismissed." } };
        return this.snapshot;
      }
    }
    const previousGap = this.snapshot.activeGap;
    const status = input.decision === "accept" || input.decision === "correct" ? "CONFIRMED" : input.decision === "dismiss" ? "DISMISSED" : "HYPOTHESIS";
    const correctedValue = input.decision === "correct"
      ? input.correctedValue?.trim() || previousGap.correctedValue
      : previousGap.correctedValue;
    const connection = input.connection ?? previousGap.connection;
    const gap: GapRecord = { ...previousGap, status, correctedValue, connection, searchable: status === "CONFIRMED" };
    const passport = status === "CONFIRMED" ? passportFor(this.snapshot.attempt, gap, this.snapshot.mode.scenario === "artifact-failure" ? "artifact-failure" : "memory-present", this.snapshot.learningGoal ? this.snapshot.adaptedMission : undefined, this.snapshot.learningGoal) : undefined;
    const next: Snapshot = {
      ...this.snapshot,
      activeGap: gap,
      passport,
      evaluationProposal: this.snapshot.evaluationProposal
        ? { ...this.snapshot.evaluationProposal, metadata: { ...this.snapshot.evaluationProposal.metadata, approvalState: status === "CONFIRMED" ? "approved" as const : status === "DISMISSED" ? "rejected" as const : "pending" as const } }
        : undefined,
      intervention: status === "CONFIRMED" ? interventionFor("confirmed", this.snapshot.learningGoal) : interventionFor("none", this.snapshot.learningGoal),
      memoryTrace: { ...blankTrace(this.snapshot.mode.mode === "replay" ? "replay" : "mock", this.snapshot.mode.scenario) },
      memoryState: status === "CONFIRMED" ? "confirmed" : status === "DISMISSED" ? "dismissed" : "hypothesis",
      operation: {
        state: "success",
        label: status === "CONFIRMED" ? "Gap confirmed" : status === "DISMISSED" ? "Gap dismissed" : "Gap held for later",
        detail: status === "CONFIRMED"
          ? correctedValue && input.decision === "correct" ? `Correction saved with the confirmed gap: ${correctedValue}.` : "This bounded gap can now guide the next mission."
          : "This interpretation will not silently become active memory.",
      },
    };
    next.eventLog = eventLog(next);
    this.snapshot = parseSnapshot(next);
    this.persist();
    return this.snapshot;
  }

  requestNodeProposals(input: { reason?: string } = {}) {
    if (this.snapshot.learningMap.status !== "approved") {
      this.snapshot = { ...this.snapshot, operation: { state: "error", label: "Approve a learning map first", detail: "A recommendation needs an approved map and a learner-controlled practice context." } };
      return this.snapshot;
    }
    const proposals = this.agent.proposeNextNodes(input, agentContext(this.snapshot, this.snapshot.attempt?.eventId));
    const bounded = boundMockPracticeProposals({
      learningMap: this.snapshot.learningMap,
      evaluation: this.snapshot.evaluationProposal,
      existingProposals: this.snapshot.nodeProposals,
      incomingProposals: proposals,
    });
    this.snapshot = parseSnapshot({
      ...this.snapshot,
      nodeProposals: bounded.proposals,
      operation: {
        state: "success",
        label: bounded.action === "suppressed" ? "Practice node not added" : bounded.action === "reused" ? "Practice node refreshed" : "Practice node proposed",
        detail: bounded.reason,
      },
    });
    this.persist();
    return this.snapshot;
  }

  approveNodeProposal(proposalId: string) {
    const proposal = this.snapshot.nodeProposals.find((item) => item.proposalId === proposalId);
    if (!proposal || proposal.metadata.approvalState !== "pending") return this.snapshot;
    if (
      proposal.node.kind === "practice"
      && !this.snapshot.learningMap.nodes.some((item) => item.id === proposal.node.id)
      && this.snapshot.learningMap.nodes.filter((item) => item.kind === "practice" && item.status === "approved").length >= MAX_APPROVED_PRACTICE_NODES
    ) {
      this.snapshot = {
        ...this.snapshot,
        operation: {
          state: "error",
          label: "Practice limit reached",
          detail: "Orion keeps at most three approved practice nodes in the active map.",
        },
      };
      return this.snapshot;
    }
    const node = { ...proposal.node, status: "approved" as const };
    const existingNodeIds = new Set(this.snapshot.learningMap.nodes.map((item) => item.id));
    const nodes = existingNodeIds.has(node.id)
      ? this.snapshot.learningMap.nodes.map((item) => item.id === node.id ? node : item)
      : [...this.snapshot.learningMap.nodes, node];
    const missionNode = nodes.find((item) => item.kind === "mission") ?? nodes[0];
    const edgeId = `edge-${missionNode?.id ?? "map"}-${node.id}`;
    const edges = missionNode && missionNode.id !== node.id && !this.snapshot.learningMap.edges.some((item) => item.id === edgeId)
      ? [...this.snapshot.learningMap.edges, { id: edgeId, from: missionNode.id, to: node.id, relation: "leads-to" as const, status: "approved" as const }]
      : this.snapshot.learningMap.edges;
    const selectedSet = proposal.metadata.sourceEventIds[0] ?? proposal.metadata.proposalId;
    this.snapshot = parseSnapshot({
      ...this.snapshot,
      learningMap: { ...this.snapshot.learningMap, revision: this.snapshot.learningMap.revision + 1, nodes, edges },
      nodeProposals: this.snapshot.nodeProposals.map((item) => {
        if (item.proposalId === proposalId) return { ...item, node, metadata: { ...item.metadata, approvalState: "approved" as const } };
        if (item.node.kind === "practice" && item.metadata.approvalState === "pending" && (item.metadata.sourceEventIds[0] ?? item.metadata.proposalId) === selectedSet) {
          return { ...item, node: { ...item.node, status: "rejected" as const }, metadata: { ...item.metadata, approvalState: "rejected" as const } };
        }
        return item;
      }),
      operation: { state: "success", label: "Practice node approved", detail: "The new practice node is now part of the learner-controlled map." },
    });
    this.persist();
    return this.snapshot;
  }

  rejectNodeProposal(proposalId: string) {
    const proposal = this.snapshot.nodeProposals.find((item) => item.proposalId === proposalId);
    if (!proposal || proposal.metadata.approvalState !== "pending") return this.snapshot;
    this.snapshot = parseSnapshot({
      ...this.snapshot,
      nodeProposals: this.snapshot.nodeProposals.map((item) => item.proposalId === proposalId ? { ...item, node: { ...item.node, status: "rejected" as const }, metadata: { ...item.metadata, approvalState: "rejected" as const } } : item),
      operation: { state: "success", label: "Practice node dismissed", detail: "The recommendation stays outside the active map." },
    });
    this.persist();
    return this.snapshot;
  }

  restart() {
    const hasActiveMemory = isEligibleMemory(this.snapshot);
    const adaptedMission = this.snapshot.learningGoal || this.snapshot.mode.mode === "replay" ? this.snapshot.adaptedMission : ONBOARDING_MISSION;
    const repairedMission = this.snapshot.learningGoal
      ? repairedMissionForGoal(this.snapshot)
      : this.snapshot.mode.mode === "replay" ? missionFixtures.repaired : ONBOARDING_MISSION;
    const next: Snapshot = {
      ...this.snapshot,
      restartCount: this.snapshot.restartCount + 1,
      activeQuestId: hasActiveMemory ? undefined : this.snapshot.learningMap.quests[0]?.questId,
      currentMission: hasActiveMemory ? (this.snapshot.memoryState === "repaired" ? repairedMission : adaptedMission) : this.snapshot.defaultMission,
      intervention: hasActiveMemory ? interventionFor(this.snapshot.memoryState, this.snapshot.learningGoal) : interventionFor("none", this.snapshot.learningGoal),
      operation: { state: "success", label: "Application restarted", detail: hasActiveMemory ? "Loaded from the adapter's durable memory projection; browser chat state was not used." : "No active gap was eligible, so the default mission returned." },
      memoryTrace: hasActiveMemory ? retrievalTrace(this.snapshot) : { ...blankTrace(this.snapshot.mode.mode === "replay" ? "replay" : "mock", this.snapshot.mode.scenario), traceId: "trace-restart-default-001" },
    };
    next.eventLog = eventLog(next);
    this.snapshot = parseSnapshot(next);
    this.persist();
    return this.snapshot;
  }

  forgetGap() {
    const gap = this.snapshot.activeGap ? { ...this.snapshot.activeGap, status: "FORGOTTEN" as const, searchable: false } : undefined;
    const next: Snapshot = {
      ...this.snapshot,
      activeGap: gap,
      memoryState: "forgotten",
      activeQuestId: this.snapshot.learningMap.quests[0]?.questId,
      currentMission: this.snapshot.defaultMission,
      intervention: interventionFor("none", this.snapshot.learningGoal),
      memoryTrace: { ...blankTrace(this.snapshot.mode.mode === "replay" ? "replay" : "mock", "counterfactual"), traceId: "trace-delete-001" },
      operation: { state: "success", label: "Memory forgotten", detail: "The gap and its searchable embedding are tombstoned in this adapter; the default mission is restored." },
    };
    next.eventLog = eventLog(next);
    this.snapshot = next;
    this.persist();
    return this.snapshot;
  }

  getCounterfactual(): CounterfactualResult {
    const memoryAvailable = isEligibleMemory(this.snapshot) || this.snapshot.mode.scenario === "counterfactual";
    const present = memoryAvailable
      ? this.snapshot.memoryState === "repaired" ? this.snapshot.learningGoal ? repairedMissionForGoal(this.snapshot) : missionFixtures.repaired : this.snapshot.adaptedMission
      : this.snapshot.learningGoal || this.snapshot.mode.mode === "replay" ? this.snapshot.defaultMission : ONBOARDING_MISSION;
    const deleted = this.snapshot.learningGoal || this.snapshot.mode.mode === "replay" ? this.snapshot.defaultMission : ONBOARDING_MISSION;
    return {
      sameSeed: "orion-seed-01",
      memoryAvailable,
      memoryPresent: present,
      memoryDeleted: deleted,
      deletedRecords: memoryAvailable ? [this.snapshot.activeGap?.gapId ?? "gap-missing-third-variable", this.snapshot.activeGap?.embeddingId ?? "embedding-attempt-001"] : [],
      projectionRebuilt: true,
      conclusion: memoryAvailable
        ? this.snapshot.learningGoal
          ? `With the gap removed under the same learner, topic, and seed, Orion returns to the default ${this.snapshot.learningGoal.topic} mission.`
          : this.snapshot.mode.mode === "replay"
            ? "With the gap removed under the same learner, concept, and seed, Orion returns to the replay fixture's default mission."
            : "With no learner goal selected, Orion returns to onboarding instead of substituting a replay fixture."
        : "No confirmed memory exists in this snapshot, so there is no deletion counterfactual to run yet.",
    };
  }

  protected persist() {
    if (this.shouldPersist && canUseStorage()) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.snapshot));
  }
}

export function createMockApi(options?: { scenario?: ReplayScenario; persist?: boolean; reset?: boolean; setup?: boolean; agent?: LearningAgentPort }) {
  return new MockOrionApi(options);
}

export function createFixtureSnapshot(scenario: ReplayScenario): Snapshot {
  return initialSnapshot("replay", scenario, "fixture");
}
