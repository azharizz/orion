import type { Concept, Intervention, Mission } from "../domain/types";
import conceptCatalog from "./conceptCatalog.json";
import interventionHistory from "./interventionHistory.json";
import missionBank from "./missionBank.json";

export const conceptFixture: Concept = {
  conceptId: "correlation_vs_causation",
  title: "Correlation versus causation",
  family: "Scientific reasoning",
  description: "Learn to separate two events moving together from evidence that one event causes the other.",
  sourceNote: "Self-authored fixture inspired by the requirements brief; no copyrighted textbook text.",
  rubricVersion: "correlation-rubric-v1",
  allowedMoves: ["identify that correlation does not prove causation", "name a plausible third variable", "explain how the third variable affects both events", "state what evidence would distinguish coincidence from causation"],
};

export const missionFixtures = {
  initial: { missionId: "mission-ice-cream-v1", conceptId: "correlation_vs_causation", kind: "initial", title: "Teach the summer coincidence", prompt: "Ice-cream sales and drowning incidents both increase during summer. Teach a new learner why this does not prove that ice cream causes drowning.", audience: "skeptical_novice", audienceLabel: "A skeptical new learner", timeLimitSeconds: 60, requiredMoves: ["say why correlation is not proof of causation", "name a third variable", "explain how it affects both events"], scaffold: "Start with what the two events have in common, then ask what else changes in summer.", changedFields: [] },
  adapted: { missionId: "mission-umbrella-v2", conceptId: "correlation_vs_causation", kind: "counterexample", title: "Name the missing link", prompt: "Umbrella purchases and traffic accidents both rise on rainy days. What third factor explains both, and what evidence would distinguish coincidence from causation?", audience: "skeptical_novice", audienceLabel: "A skeptical new learner", timeLimitSeconds: 60, requiredMoves: ["name a third variable", "explain how it affects both events", "state what evidence would change the conclusion"], scaffold: "Orion remembers the missing third variable. Start by naming a weather-related factor, then connect both outcomes to it.", changedFields: ["scenario", "required move", "scaffold", "peer challenge"], memoryReason: "Your earlier explanation identified non-causation but did not name or connect a third variable.", sourceEventId: "attempt-001" },
  repaired: { missionId: "mission-rainfall-v3", conceptId: "correlation_vs_causation", kind: "transfer", title: "Transfer the repair", prompt: "After rain, both soup sales and bus delays increase. Teach how a third factor could explain both, and say what evidence you would look for before claiming soup causes delays.", audience: "professional_peer", audienceLabel: "A colleague who wants the evidence", timeLimitSeconds: 60, requiredMoves: ["name a third variable", "connect it to both events", "suggest a way to test the claim"], scaffold: "The third-variable move is now familiar. Focus on transfer and evidence.", changedFields: ["scenario", "audience", "scaffold"], memoryReason: "Your later response showed the targeted third-variable move, so scaffolding is lighter.", sourceEventId: "attempt-002" },
} satisfies Record<string, Mission>;

export const interventionFixtures = interventionHistory as unknown as Intervention[];
export const rawConceptFixture = conceptCatalog;
export const rawMissionFixture = missionBank;

