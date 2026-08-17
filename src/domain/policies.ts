import type { Attempt, GapDecision, GapStatus, Mission } from "./types";

export const gapStatusLabel: Record<GapStatus, string> = {
  OBSERVED: "Observed", HYPOTHESIS: "Hypothesis", CONFIRMED: "Confirmed", REPAIRED: "Repaired", DISMISSED: "Dismissed", STALE: "Stale", FORGOTTEN: "Forgotten",
};

export function validateTeachBack(responseText: string, confidence: number) {
  return { responseOk: responseText.trim().length >= 12, confidenceOk: Number.isInteger(confidence) && confidence >= 1 && confidence <= 5 };
}

export function gapDecisionLabel(decision: GapDecision) {
  return { accept: "Confirm this gap", correct: "Correct the wording", defer: "Not sure yet", dismiss: "Dismiss this interpretation" }[decision];
}

export function missionDiff(mission: Mission) {
  return mission.changedFields.length > 0 ? mission.changedFields : ["none — this is the default mission"];
}

export function responseHasTargetedMove(attempt?: Attempt) {
  return Boolean(attempt?.observations.namesThirdVariable && attempt.observations.connectsVariableToBoth);
}

export function confidenceLabel(value: number) {
  return ["", "still forming", "uncertain", "getting there", "confident", "ready to teach"][value] ?? "not recorded";
}

