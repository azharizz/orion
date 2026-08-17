import type {
  AgentProposalMetadata,
  GapCandidate,
  EvidenceItem,
  EvaluationProposal,
  GapProposal,
  LearningGoalInput,
  LearningMap,
  LearningMapEdge,
  LearningMapNode,
  MapProposal,
  NodeProposal,
  RubricObservation,
  TeachBackResult,
} from "../../domain/types";
import type { LearningAgentContext, LearningAgentPort } from "../../ports/learningAgent";
import { questMissionsForGoal } from "../../domain/questMissions";

export const MAX_APPROVED_PRACTICE_NODES = 3;
const HIGH_SCORE_THRESHOLD = 90;

function slug(value: string) {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 42) || "learning-goal";
}

function metadata(proposalId: string, source: AgentProposalMetadata["source"], confidence: number, sourceRefs: string[], sourceEventIds: string[] = []): AgentProposalMetadata {
  return {
    proposalId,
    mode: "mock",
    sourceRefs,
    sourceEventIds,
    confidence,
    approvalState: "pending",
    source,
    agentVersion: "orion-mock-agent-v1",
    rubricVersion: "goal-map-rubric-v1",
  };
}

function node(id: string, kind: LearningMapNode["kind"], label: string, detail: string, confidence: number, sourceRefs: string[]): LearningMapNode {
  return { id, kind, label, detail, status: "proposed", source: "mock-agent", confidence, sourceRefs };
}

function edge(id: string, from: string, to: string, relation: LearningMapEdge["relation"]): LearningMapEdge {
  return { id, from, to, relation, status: "proposed" };
}

function starterMission(input: LearningGoalInput, conceptId: string) {
  const topic = input.topic.trim();
  const outcome = input.outcome.trim();
  const audience = input.audience.trim();
  return {
    missionId: `mission-goal-${slug(topic)}`,
    conceptId,
    kind: "initial" as const,
    title: `Teach ${topic} clearly`,
    prompt: `Explain ${topic} to ${audience} so they can ${outcome}. Use one concrete example and name what evidence would make your explanation stronger.`,
    audience: slug(audience),
    audienceLabel: audience,
    timeLimitSeconds: 90,
    requiredMoves: goalRequiredMoves(input),
    scaffold: input.background?.trim() ? `Use this starting context: ${input.background.trim()}` : "Start with the simplest explanation you would give to a new learner.",
    changedFields: [],
  };
}

function goalRequiredMoves(input: LearningGoalInput) {
  const topic = input.topic.trim();
  const outcome = input.outcome.trim();
  const audience = input.audience.trim();
  return [
    `state the central idea about ${topic}`,
    `give one concrete ${topic} example for ${audience}`,
    `name evidence that would show progress toward ${outcome}`,
  ];
}

function scoreRubric(requiredMoves: string[], flags: boolean[]): { rubricObservations: RubricObservation[]; evaluationResult: TeachBackResult } {
  const rubricObservations = requiredMoves.map((criterionId, index) => ({
    criterionId,
    result: flags[index] ? "present" as const : "missing" as const,
    evidenceIds: [],
    explanation: flags[index] ? "The deterministic mock found this required move." : "The deterministic mock did not find this required move.",
  }));
  const present = rubricObservations.filter((item) => item.result === "present").length;
  const scorePercent = rubricObservations.length === 0 ? 0 : Math.round((present / rubricObservations.length) * 100);
  const nextMove = rubricObservations.find((item) => item.result !== "present")?.criterionId ?? null;
  return {
    rubricObservations,
    evaluationResult: {
      scorePercent,
      status: rubricObservations.length > 0 && present === rubricObservations.length ? "accepted" : "needs_revision",
      summary: `${present} of ${rubricObservations.length} required moves are present (${scorePercent}% rubric score).`,
      nextMove,
    },
  };
}

/**
 * Turn unresolved rubric moves into review-only hypotheses. The mock follows
 * the same bounded policy as the live service: complete answers produce none,
 * and a learner can see no more than three independent candidates before
 * choosing the one that may become active memory.
 */
export function buildGapCandidates(
  requiredMoves: string[],
  observations: RubricObservation[],
  eventId: string,
  providerGap?: GapProposal,
): GapCandidate[] {
  const allowedMoves = new Set(requiredMoves);
  const unresolved = observations.filter((item) => allowedMoves.has(item.criterionId) && item.result !== "present").slice(0, 3);
  return unresolved.map((item, index) => {
    const singleProviderGap = unresolved.length === 1 ? providerGap : undefined;
    const criterionKey = slug(item.criterionId).slice(0, 64) || `move-${index + 1}`;
    const type: GapCandidate["type"] = /evidence|test|measure|proof/i.test(item.criterionId)
      ? "missing_evidence"
      : /example|scenario|transfer|case/i.test(item.criterionId)
        ? "transfer_not_attempted"
        : /cause|causal|connect|relationship/i.test(item.criterionId)
          ? "causal_link_not_explained"
          : singleProviderGap?.type ?? "core_idea_unclear";
    const rationale = item.explanation.trim() || `The required move “${item.criterionId}” is not fully demonstrated yet.`;
    return {
      candidateId: `hypothesis-${slug(eventId)}-${criterionKey}`,
      criterionId: item.criterionId,
      rationale,
      gapId: `gap-${slug(eventId)}-${criterionKey}`,
      type,
      label: singleProviderGap?.label?.trim() || `Review: ${item.criterionId}`,
      plainLanguage: singleProviderGap?.plainLanguage?.trim() || rationale,
      confidence: singleProviderGap?.confidence ?? (item.result === "missing" ? "high" : item.result === "partial" ? "medium" : "low"),
      evidenceEventId: eventId,
      status: "HYPOTHESIS",
    };
  });
}

type PracticePolicyAction = "proposed" | "reused" | "suppressed";

interface PracticePolicyResult {
  proposals: NodeProposal[];
  action: PracticePolicyAction;
  reason: string;
}

function practiceSignal(evaluation: EvaluationProposal | undefined) {
  const rubric = evaluation?.rubricObservations ?? [];
  if (rubric.length > 0) {
    const weights: Record<RubricObservation["result"], number> = {
      present: 1,
      partial: 0.5,
      uncertain: 0.25,
      missing: 0,
    };
    const scorePercent = Math.round((100 * rubric.reduce((sum, item) => sum + weights[item.result], 0)) / rubric.length);
    return {
      scorePercent,
      complete: rubric.every((item) => item.result === "present"),
      requiredMoveMissing: rubric.some((item) => item.result !== "present"),
    };
  }

  const result = evaluation?.evaluationResult;
  if (result) {
    return {
      scorePercent: result.scorePercent,
      complete: result.status === "accepted" && result.nextMove === null,
      requiredMoveMissing: result.nextMove !== null || result.status !== "accepted",
    };
  }

  const observations = Object.values(evaluation?.observations ?? {});
  return {
    scorePercent: observations.length > 0 ? Math.round((100 * observations.filter(Boolean).length) / observations.length) : undefined,
    complete: observations.length > 0 && observations.every(Boolean),
    requiredMoveMissing: observations.length === 0 || observations.some((item) => !item),
  };
}

function approvedPracticeNodeCount(learningMap: LearningMap) {
  return learningMap.nodes.filter((item) => item.kind === "practice" && item.status === "approved").length;
}

/**
 * Keep the browser mock on the same bounded practice policy as the backend.
 * Terminal proposal history is retained, but there is only one replaceable
 * pending practice slot and no new slot after mastery.
 */
export function boundMockPracticeProposals(input: {
  learningMap: LearningMap;
  evaluation?: EvaluationProposal;
  existingProposals: NodeProposal[];
  incomingProposals: NodeProposal[];
}): PracticePolicyResult {
  const uniqueExisting = input.existingProposals.filter(
    (proposal, index, proposals) => proposals.findIndex((item) => item.proposalId === proposal.proposalId) === index,
  );
  const pendingPractice = uniqueExisting.filter(
    (proposal) => proposal.node.kind === "practice" && proposal.metadata.approvalState === "pending",
  );
  const terminal = uniqueExisting.filter(
    (proposal) => !(proposal.node.kind === "practice" && proposal.metadata.approvalState === "pending"),
  );
  const candidate = input.incomingProposals.find((proposal) => proposal.node.kind === "practice");
  const activeNodeIds = new Set(input.learningMap.nodes.map((item) => item.id));
  const knownProposalIds = new Set(uniqueExisting.map((item) => item.proposalId));
  const knownNodeIds = new Set(uniqueExisting.map((item) => item.node.id));
  const usableCandidate = candidate && !knownProposalIds.has(candidate.proposalId) && !knownNodeIds.has(candidate.node.id) && !activeNodeIds.has(candidate.node.id)
    ? candidate
    : undefined;
  const signal = practiceSignal(input.evaluation);

  if (approvedPracticeNodeCount(input.learningMap) >= MAX_APPROVED_PRACTICE_NODES) {
    return { proposals: terminal, action: "suppressed", reason: "The active map already has three approved practice nodes." };
  }
  if (signal.complete) {
    return { proposals: terminal, action: "suppressed", reason: "All evaluated required moves are present; no new practice star is needed." };
  }
  if (signal.scorePercent !== undefined && signal.scorePercent >= HIGH_SCORE_THRESHOLD && signal.requiredMoveMissing && pendingPractice.length === 0) {
    return { proposals: terminal, action: "suppressed", reason: "A high-score answer still has an open move, so Orion reuses an existing practice slot instead of adding a star." };
  }
  if (pendingPractice.length > 0) {
    const slot = pendingPractice[0];
    const replacement = usableCandidate
      ? {
          ...usableCandidate,
          proposalId: slot.proposalId,
          metadata: { ...usableCandidate.metadata, proposalId: slot.proposalId },
        }
      : slot;
    return { proposals: [...terminal, replacement], action: "reused", reason: "One pending practice slot was reused instead of adding another proposal." };
  }
  if (usableCandidate) {
    return { proposals: [...terminal, usableCandidate], action: "proposed", reason: "One focused practice proposal was added for the unresolved teach-back." };
  }
  return { proposals: terminal, action: "suppressed", reason: "The mock agent returned no new usable practice proposal." };
}

function correlationObservations(responseText: string) {
  const text = responseText.toLowerCase();
  const associationCue = /\b(?:correlation|correlated|association|associated|move together|rise together)\b/.test(text);
  const nonCausalCue = /\b(?:not|does not|doesn't|cannot|can't|no)\b[^.!?]{0,70}\b(?:cause|causal|prove|proof)\b/.test(text);
  const hasConcreteFactor = /\b(?:rain|rainfall|weather|season|summer|temperature|traffic|workload|stress|deadline|shared cause|outside factor|confounder|confounding)\b/.test(text);
  const explicitlyNeedsFactor = /\b(?:need(?:s)? to|cannot|can't|do not|don't|not sure|unsure|haven't|have not)\b[^.!?]{0,45}\b(?:name|identify|explain|connect)\b/.test(text);
  const negatedFactorCue = /\b(?:not|does not|doesn't|is not|isn't|cannot|can't)\b[^.!?]{0,45}\b(?:factor|explain|affect|cause|connect)\b/.test(text);
  const namesThirdVariable = hasConcreteFactor && !explicitlyNeedsFactor && !negatedFactorCue;
  const relationshipCue = /\b(?:affect(?:s|ed)?|explain(?:s|ed)?|cause(?:s|d)?|influence(?:s|d)?|drive(?:s|n)?|lead(?:s|ing)?|account(?:s|ed)? for)\b/.test(text);
  const connectsVariableToBoth = namesThirdVariable && relationshipCue && (/\b(?:both|each|shared|same)\b/.test(text) || /\b(?:affect|explain|cause|influence|drive|lead|account)\w*\b[^.!?]{0,90}\band\b/.test(text));
  const comparisonCue = /\b(?:compare|comparison|control(?:ling)? for|experiment|test)\b[^.!?]{0,90}\b(?:and|with|against|versus|vs\.?|whether|if|groups?|days?|outcomes?)\b/.test(text);
  const proposesTest = connectsVariableToBoth && comparisonCue;
  return { identifiesNonCausation: associationCue && nonCausalCue, namesThirdVariable, connectsVariableToBoth, proposesTest };
}

export function mockEvidenceFor(responseText: string, strong = false, proposesTest = strong, identifiesNonCausation = true): EvidenceItem[] {
  const quote = responseText.trim().slice(0, 150);
  return [
    { id: "evidence-non-causation", kind: identifiesNonCausation ? "strength" : "missing_move", label: identifiesNonCausation ? "Identifies non-causation" : "Causal distinction is not yet explicit", detail: identifiesNonCausation ? "The explanation separates two events moving together from proof that one causes the other." : "The response has not yet separated an observed association from a causal claim.", quote, present: identifiesNonCausation },
    { id: "evidence-third-variable", kind: strong ? "strength" : "missing_move", label: strong ? "Names a third variable" : "Third variable is not yet connected", detail: strong ? "The response names an outside factor and links it to both outcomes." : "The next intervention will practice naming an outside factor and explaining both links.", quote, present: strong },
    { id: "evidence-test", kind: proposesTest ? "strength" : "uncertainty", label: "Evidence plan", detail: proposesTest ? "The response proposes a comparison or control that could change the conclusion." : "The learner has not yet described what evidence would distinguish coincidence from causation.", quote, present: proposesTest },
  ];
}

function genericEvaluation(responseText: string, context: LearningAgentContext): EvaluationProposal {
  const trimmed = responseText.trim();
  const topic = context.learningGoal?.topic.trim() || context.currentMission.title;
  const outcome = context.learningGoal?.outcome.trim() || "the intended outcome";
  const audience = context.learningGoal?.audience.trim() || "the learner";
  const background = context.learningGoal?.background?.trim() || "";
  const contextHint = background ? ` Starting context: ${background}.` : "";
  const hasExample = /\b(?:example|for instance|such as|because|case|scenario)\b/i.test(trimmed);
  const hasEvidence = /\b(?:evidence|test|compare|measure|observe|check|source|data)\b/i.test(trimmed);
  const clearEnough = trimmed.length >= 42;
  const proposalId = `evaluation-${context.attemptId ?? "draft"}`;
  const evidence: EvidenceItem[] = [
    { id: "evidence-core-idea", kind: clearEnough ? "strength" : "missing_move", label: clearEnough ? "States a teachable idea" : "Core idea needs more detail", detail: clearEnough ? `The response contains a central idea about ${topic} for ${audience}.` : `Add one sentence that names the central idea about ${topic} in language ${audience} can use.`, quote: trimmed.slice(0, 150), present: clearEnough },
    { id: "evidence-example", kind: hasExample ? "strength" : "missing_move", label: hasExample ? "Uses an example" : "Example is still missing", detail: hasExample ? `A concrete ${topic} example gives ${audience} something observable to inspect.` : `Add a concrete ${topic} example that helps ${audience} understand the idea.`, quote: trimmed.slice(0, 150), present: hasExample },
    { id: "evidence-grounding", kind: hasEvidence ? "strength" : "uncertainty", label: hasEvidence ? "Names an evidence check" : "Evidence check is open", detail: hasEvidence ? `The response names a way to inspect whether the explanation supports ${outcome}.` : `Name what evidence would strengthen the explanation of ${topic} toward ${outcome}.${contextHint}`, quote: trimmed.slice(0, 150), present: hasEvidence },
  ];
  const gap: GapProposal = {
    gapId: `gap-${slug(topic)}`,
    type: !clearEnough ? "core_idea_unclear" : "missing_evidence",
    label: !clearEnough ? "Clarify the core idea" : "Add an evidence check",
    plainLanguage: !clearEnough ? `The explanation of ${topic} needs one clearer sentence for ${audience}.` : `The explanation of ${topic} is understandable, but it needs a concrete example or evidence check before it can support ${outcome}.`,
    confidence: clearEnough && (hasExample || hasEvidence) ? "medium" : "high",
    evidenceEventId: context.attemptId ?? "attempt-pending",
    status: "HYPOTHESIS",
  };
  const rubric = scoreRubric(context.currentMission.requiredMoves, [clearEnough, hasExample, hasEvidence]);
  const gapProposals = buildGapCandidates(context.currentMission.requiredMoves, rubric.rubricObservations, context.attemptId ?? "attempt-pending", gap);
  return {
    metadata: metadata(proposalId, "mock-agent", .74, [`goal:${slug(topic)}`], context.attemptId ? [context.attemptId] : []),
    observations: { clearEnough, hasExample, hasEvidence },
    rubricObservations: rubric.rubricObservations,
    evidence,
    gapProposal: gapProposals.length === 1 ? gapProposals[0] : undefined,
    gapProposals,
    recommendedAction: hasExample && hasEvidence ? `Confirm the proposed ${topic} gap or correct its wording.` : `Try one more ${topic} example and say what evidence would strengthen the explanation for ${audience}.`,
    evaluationResult: rubric.evaluationResult,
  };
}

export class MockLearningAgent implements LearningAgentPort {
  proposeLearningMap(input: LearningGoalInput, context: LearningAgentContext): MapProposal {
    const mapId = `learning-map-${slug(input.topic)}`;
    const proposalId = `map-proposal-${slug(input.topic)}`;
    const refs = [`goal:${slug(input.topic)}`];
    const nodes: LearningMapNode[] = [
      node("goal", "goal", input.outcome.trim(), `The outcome you want to reach while learning ${input.topic.trim()}.`, .95, refs),
      node("concept", "concept", input.topic.trim(), "The central idea to understand and explain.", .86, refs),
      node("skill", "skill", "Make the idea teachable", "Turn the topic into a plain-language explanation for the chosen audience.", .82, refs),
      node("evidence", "evidence", "Choose an evidence check", `Name an observation, comparison, or source that could strengthen ${input.outcome.trim()}.`, .76, refs),
      node("practice", "practice", "Practice with an example", `Use a concrete ${input.topic.trim()} case to reveal what is clear for ${input.audience.trim()} and what is still missing.`, .78, refs),
      node("mission", "mission", `Teach ${input.topic.trim()}`, `A first teach-back for ${input.audience.trim()}.`, .8, refs),
    ];
    const edges: LearningMapEdge[] = [
      edge("edge-goal-concept", "goal", "concept", "supports"),
      edge("edge-concept-skill", "concept", "skill", "leads-to"),
      edge("edge-skill-practice", "skill", "practice", "tests"),
      edge("edge-practice-evidence", "practice", "evidence", "evidence-for"),
      edge("edge-evidence-goal", "evidence", "goal", "supports"),
      edge("edge-skill-mission", "skill", "mission", "leads-to"),
    ];
    const mapMetadata = metadata(proposalId, "mock-agent", .81, refs);
    const mapStarterMission = starterMission(input, context.concept.conceptId);
    const map: LearningMap = {
      mapId,
      revision: 1,
      status: "proposed",
      goal: input,
      starterMission: mapStarterMission,
      quests: questMissionsForGoal(input, context.concept.conceptId, mapStarterMission),
      nodes,
      edges,
      metadata: mapMetadata,
    };
    return { proposalId, map, status: "pending", metadata: mapMetadata };
  }

  evaluateTeachBack(input: { responseText: string; confidence: number }, context: LearningAgentContext): EvaluationProposal {
    const isSeededCorrelation = context.concept.conceptId === "correlation_vs_causation" && !context.learningGoal;
    if (!isSeededCorrelation) return genericEvaluation(input.responseText, context);
    const observations = correlationObservations(input.responseText);
    const strong = observations.namesThirdVariable && observations.connectsVariableToBoth;
    const proposalId = `evaluation-${context.attemptId ?? "draft"}`;
    const gap: GapProposal = {
      gapId: "gap-missing-third-variable",
      type: "missing_third_variable",
      label: "Missing third variable",
      plainLanguage: "You can identify that correlation does not prove causation, but you need more practice naming a third factor and connecting it to both events.",
      confidence: "high",
      evidenceEventId: context.attemptId ?? "attempt-pending",
      status: "HYPOTHESIS",
    };
    const rubric = scoreRubric(context.currentMission.requiredMoves, [observations.identifiesNonCausation, observations.namesThirdVariable, observations.connectsVariableToBoth]);
    const gapProposals = buildGapCandidates(context.currentMission.requiredMoves, rubric.rubricObservations, context.attemptId ?? "attempt-pending", gap);
    return {
      metadata: metadata(proposalId, "mock-agent", .9, ["fixture:correlation-vs-causation"], context.attemptId ? [context.attemptId] : []),
      observations,
      rubricObservations: rubric.rubricObservations,
      evidence: mockEvidenceFor(input.responseText, strong, observations.proposesTest, observations.identifiesNonCausation),
      gapProposal: gapProposals.length === 1 ? gapProposals[0] : undefined,
      gapProposals,
      recommendedAction: strong ? "Confirm the gap wording or add your own connection." : "Review the evidence and decide whether the missing third-variable move describes your explanation.",
      evaluationResult: rubric.evaluationResult,
    };
  }

  proposeNextNodes(input: { reason?: string }, context: LearningAgentContext): NodeProposal[] {
    const proposalId = `node-proposal-${context.learningMap.mapId}-${context.attemptId ?? "practice"}`;
    const sourceRefs = [`map:${context.learningMap.mapId}`];
    const topic = context.learningGoal?.topic.trim() || context.currentMission.title;
    const audience = context.learningGoal?.audience.trim() || "the learner";
    const outcome = context.learningGoal?.outcome.trim() || "the intended outcome";
    const nodeRecord: LearningMapNode = {
      id: `pending-practice-${context.attemptId ?? "next"}`,
      kind: "practice",
      label: `Practice ${topic} with a new example`,
      detail: input.reason ?? `Use a focused ${topic} example to test whether the explanation helps ${audience} reach ${outcome}.`,
      status: "pending",
      source: "mock-agent",
      confidence: .72,
      sourceRefs,
    };
    const proposalMetadata = metadata(proposalId, "mock-agent", .72, sourceRefs, context.attemptId ? [context.attemptId] : []);
    return [{ proposalId, node: nodeRecord, rationale: "The learner asked for another practice step; this proposal stays inactive until approved.", metadata: proposalMetadata }];
  }
}
