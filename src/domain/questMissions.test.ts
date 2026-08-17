import { describe, expect, it } from "vitest";
import { questMissionsForGoal } from "./questMissions";

const goal = {
  topic: "Photosynthesis",
  outcome: "explain energy conversion with evidence",
  audience: "a curious beginner",
  background: "The learner already knows plants need light.",
};

const legacyStarter = {
  missionId: "provider-starter-mission",
  conceptId: "provider-concept",
  kind: "initial" as const,
  title: "Provider-generated starting mission",
  prompt: "This is provider-owned starter wording.",
  audience: "provider-audience",
  audienceLabel: "Provider audience",
  timeLimitSeconds: 45,
  requiredMoves: ["provider move"],
  scaffold: "Provider-owned scaffold.",
  changedFields: [],
};

describe("goal-specific quest missions", () => {
  it("builds three independent, goal-relevant mission contexts with one shared rubric", () => {
    const quests = questMissionsForGoal(goal, "concept-goal-photosynthesis", legacyStarter);
    const missions = quests.map((quest) => quest.mission);
    const requiredMoves = [
      "state the central idea about Photosynthesis",
      "give one concrete Photosynthesis example for a curious beginner",
      "name evidence that would show progress toward explain energy conversion with evidence",
    ];

    expect(quests).toHaveLength(3);
    for (const values of [
      quests.map((quest) => quest.questId),
      missions.map((mission) => mission.missionId),
      quests.map((quest) => quest.description),
      missions.map((mission) => mission.title),
      missions.map((mission) => mission.prompt),
      missions.map((mission) => mission.scaffold),
    ]) {
      expect(new Set(values).size).toBe(3);
    }

    expect(missions.map((mission) => mission.requiredMoves)).toEqual([requiredMoves, requiredMoves, requiredMoves]);
    expect(missions.every((mission) => mission.conceptId === "concept-goal-photosynthesis")).toBe(true);
    expect(quests.every((quest) => {
      const content = `${quest.description} ${quest.mission.title} ${quest.mission.prompt} ${quest.mission.scaffold}`;
      return content.includes("Photosynthesis") && content.includes("energy conversion") && content.includes("curious beginner");
    })).toBe(true);
    expect(missions[0]).not.toEqual(legacyStarter);
    expect(missions[0]?.title).not.toBe(legacyStarter.title);
    expect(missions[0]?.prompt).not.toBe(legacyStarter.prompt);
    expect(missions[0]?.scaffold).not.toBe(legacyStarter.scaffold);
  });

  it("changes every quest context when the approved goal changes", () => {
    const otherGoal = {
      ...goal,
      topic: "Urban gardening",
      outcome: "plan a water-efficient balcony garden",
      audience: "a first-time gardener",
    };
    const quests = questMissionsForGoal(goal, "concept-goal-photosynthesis");
    const otherQuests = questMissionsForGoal(otherGoal, "concept-goal-urban-gardening");

    expect(otherQuests.map((quest) => quest.mission.missionId)).not.toEqual(quests.map((quest) => quest.mission.missionId));
    expect(otherQuests.every((quest) => {
      const content = JSON.stringify(quest);
      return content.includes("Urban gardening") && content.includes("water-efficient balcony garden") && content.includes("first-time gardener");
    })).toBe(true);
    expect(otherQuests.map((quest) => quest.mission.requiredMoves)).toEqual([
      [
        "state the central idea about Urban gardening",
        "give one concrete Urban gardening example for a first-time gardener",
        "name evidence that would show progress toward plan a water-efficient balcony garden",
      ],
      [
        "state the central idea about Urban gardening",
        "give one concrete Urban gardening example for a first-time gardener",
        "name evidence that would show progress toward plan a water-efficient balcony garden",
      ],
      [
        "state the central idea about Urban gardening",
        "give one concrete Urban gardening example for a first-time gardener",
        "name evidence that would show progress toward plan a water-efficient balcony garden",
      ],
    ]);
  });
});
