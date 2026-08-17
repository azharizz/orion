import type { LearningGoalInput, Mission, QuestMission } from "./types";

function slug(value: string) {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 42) || "learning-goal";
}

function requiredMovesFor(goal: LearningGoalInput) {
  const topic = goal.topic.trim();
  const outcome = goal.outcome.trim();
  const audience = goal.audience.trim();
  return [
    `state the central idea about ${topic}`,
    `give one concrete ${topic} example for ${audience}`,
    `name evidence that would show progress toward ${outcome}`,
  ];
}

/**
 * Build the three stable quest contexts without asking an agent for another
 * response. Every quest keeps the same goal rubric, but each mission is built
 * independently from the approved goal. The optional starter argument remains
 * accepted for legacy callers, but is intentionally not used as quest content.
 */
export function questMissionsForGoal(goal: LearningGoalInput, conceptId: string, _starterMission?: Mission): QuestMission[] {
  const topic = goal.topic.trim();
  const audience = goal.audience.trim();
  const outcome = goal.outcome.trim();
  const background = goal.background?.trim() ?? "";
  const moves = requiredMovesFor(goal);

  return [
    {
      questId: `quest-${slug(topic)}-explain`,
      label: "Explain the idea",
      description: `Translate ${topic} into a clear starting explanation for ${audience} that serves ${outcome}.`,
      mission: {
        missionId: `mission-goal-${slug(topic)}-explain`,
        conceptId,
        kind: "initial",
        title: `Explain ${topic} for ${audience}`,
        prompt: `Teach ${topic} to ${audience} in plain language. State the central idea, connect it to ${outcome}, and give one concrete example.`,
        audience: slug(audience),
        audienceLabel: audience,
        timeLimitSeconds: 90,
        requiredMoves: [...moves],
        scaffold: background
          ? `Start with the learner's context: ${background}. Name the central idea, then connect it to ${outcome}.`
          : `Start with the central idea of ${topic}, then connect it to ${outcome} before adding detail.`,
        changedFields: ["quest focus", "plain-language explanation", "goal context"],
      },
    },
    {
      questId: `quest-${slug(topic)}-example`,
      label: "Make it concrete",
      description: `Turn ${topic} into a concrete case for ${audience}, showing what ${outcome} looks like in practice.`,
      mission: {
        missionId: `mission-goal-${slug(topic)}-example`,
        conceptId,
        kind: "transfer",
        title: `Demonstrate ${topic} with a concrete case`,
        prompt: `Give ${audience} one concrete example of ${topic}. Walk through how the example supports ${outcome}, then identify what the example makes easier to understand.`,
        audience: slug(audience),
        audienceLabel: audience,
        timeLimitSeconds: 90,
        requiredMoves: [...moves],
        scaffold: `Choose one familiar case, label its parts, and connect each part back to ${topic} and ${outcome}.`,
        changedFields: ["quest focus", "concrete example", "transfer scaffold"],
      },
    },
    {
      questId: `quest-${slug(topic)}-evidence`,
      label: "Test with evidence",
      description: `Test the ${topic} explanation with evidence that could support or challenge ${outcome} for ${audience}.`,
      mission: {
        missionId: `mission-goal-${slug(topic)}-evidence`,
        conceptId,
        kind: "counterexample",
        title: `Test whether ${topic} holds up`,
        prompt: `Design a quick check for your explanation of ${topic}: tell ${audience} what you would observe, compare, or source to decide whether it supports ${outcome}.`,
        audience: slug(audience),
        audienceLabel: audience,
        timeLimitSeconds: 90,
        requiredMoves: [...moves],
        scaffold: `Name the ${topic} claim, choose a comparison or observation, and say what result would make you keep or revise the explanation.`,
        changedFields: ["quest focus", "evidence test", "counterexample scaffold"],
      },
    },
  ];
}
