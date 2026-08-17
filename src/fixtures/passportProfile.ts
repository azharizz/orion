import type { LearningGoalInput, Snapshot } from "../domain/types";
import type { PassportAvatarOption, PassportProfile, PassportStar } from "../domain/passport";

const loreleiVariationParams = {
  frecklesProbability: "40",
  hairVariant: Array.from({ length: 48 }, (_, index) => `variant${String(index + 1).padStart(2, "0")}`),
} as const;

export const passportAvatarOptions: PassportAvatarOption[] = [
  {
    id: "lorelei-girl",
    label: "Nebula Navigator",
    src: "/assets/avatars/lorelei-girl.svg",
    sourceUrl: "https://api.dicebear.com/10.x/lorelei/svg?seed=p7ss8su0",
    license: "CC0 1.0",
    variationParams: loreleiVariationParams,
  },
  {
    id: "lorelei-boy",
    label: "Star Mapper",
    src: "/assets/avatars/lorelei-boy.svg",
    sourceUrl: "https://api.dicebear.com/10.x/lorelei/svg?seed=aeutprvz",
    license: "CC0 1.0",
    variationParams: loreleiVariationParams,
  },
  {
    id: "lorelei-random",
    label: "Dawn Seeker",
    src: "/assets/avatars/lorelei-random.svg",
    sourceUrl: "https://api.dicebear.com/10.x/lorelei/svg?seed=fctejvfp",
    license: "CC0 1.0",
    variationParams: loreleiVariationParams,
  },
];

const PASSPORT_STAR_POSITIONS = [
  { x: 12, y: 57 },
  { x: 35, y: 28 },
  { x: 63, y: 61 },
  { x: 86, y: 30 },
  { x: 61, y: 83 },
] as const;

const STAR_LABELS: Record<string, string> = {
  explain: "The explanation",
  confirm: "The decision",
  persist: "The memory",
  return: "The return",
};

const DEFAULT_TOPIC = "your learning topic";

function meaningfulGoal(snapshot: Snapshot): LearningGoalInput | undefined {
  const candidate = snapshot.learningGoal ?? snapshot.learningMap.goal;
  if (!candidate?.topic.trim() || candidate.topic.trim().toLowerCase() === DEFAULT_TOPIC) return undefined;
  return candidate;
}

function eventState(snapshot: Snapshot, eventId: string): Snapshot["eventLog"][number]["state"] | undefined {
  return snapshot.eventLog.find((event) => event.id === eventId)?.state;
}

function milestoneState(state: Snapshot["eventLog"][number]["state"] | undefined): "complete" | "next" | "locked" {
  if (state === "complete") return "complete";
  if (state === "current") return "next";
  return "locked";
}

function passportStarState(state: Snapshot["eventLog"][number]["state"]): PassportStar["state"] {
  if (state === "complete") return "visited";
  if (state === "current") return "next";
  return "locked";
}

function starDetail(event: Snapshot["eventLog"][number], goal?: LearningGoalInput): string {
  if (!goal) return event.detail;
  const topic = goal.topic.trim();
  if (event.id === "explain") return event.state === "complete" ? `A teach-back about ${topic} was recorded.` : `Explain ${topic} in your own words.`;
  if (event.id === "confirm") return event.state === "complete" ? `You decided what ${topic} evidence belongs in memory.` : `Review the ${topic} evidence and decide what to remember.`;
  if (event.id === "persist") return event.state === "complete" ? `A selected ${topic} learning event was saved for retrieval.` : `Confirm a ${topic} learning gap to create a saved memory.`;
  if (event.id === "return") return event.state === "complete" ? `A later ${topic} mission tested whether memory changed the path.` : `Restart to test whether ${topic} memory changes the next mission.`;
  return event.detail;
}

function starsFromEvents(snapshot: Snapshot, goal: LearningGoalInput | undefined, started: boolean): PassportStar[] {
  if (!started) return [];
  const stars = snapshot.eventLog.map((event, index) => {
    const position = PASSPORT_STAR_POSITIONS[index % PASSPORT_STAR_POSITIONS.length];
    return {
      id: `star-${event.id}`,
      label: STAR_LABELS[event.id] ?? event.label,
      detail: starDetail(event, goal),
      state: passportStarState(event.state),
      ...position,
    };
  });
  const repaired = snapshot.memoryState === "repaired" || snapshot.activeGap?.status === "REPAIRED";
  if (repaired) {
    const position = PASSPORT_STAR_POSITIONS[stars.length % PASSPORT_STAR_POSITIONS.length];
    stars.push({
      id: "star-repair",
      label: "The repair",
      detail: goal ? `A repaired ${goal.topic.trim()} connection was carried into a new situation.` : "A repaired connection was carried into a new situation.",
      state: "visited",
      ...position,
    });
  }
  return stars;
}

function topicsFromSnapshot(goal: LearningGoalInput | undefined, started: boolean): string[] {
  if (!started || !goal) return [];
  return [goal.topic.trim()];
}

export function mockPassportProfileFor(snapshot: Snapshot): PassportProfile {
  const explainEventState = eventState(snapshot, "explain");
  const confirmEventState = eventState(snapshot, "confirm");
  const persistEventState = eventState(snapshot, "persist");
  const returnEventState = eventState(snapshot, "return");
  const started = Boolean(snapshot.attempt || snapshot.passport || explainEventState === "complete");
  const repaired = snapshot.memoryState === "repaired" || snapshot.activeGap?.status === "REPAIRED";
  const source = snapshot.mode.mode === "replay" && snapshot.mode.source === "fixture" ? "illustrative-replay" as const : "learner" as const;
  const goal = meaningfulGoal(snapshot);
  const persistedName = snapshot.learnerProfile?.displayName?.trim() || goal?.displayName?.trim();
  const displayName = persistedName || (snapshot.mode.mode === "replay" ? "Replay learner" : snapshot.mode.mode === "mock" ? "Local learner" : "Live learner");
  const topic = goal?.topic.trim() ?? "a learning idea";
  const outcome = goal?.outcome.trim() ?? "the central idea clearly";
  const audience = goal?.audience.trim() ?? "a curious new learner";
  const stars = starsFromEvents(snapshot, goal, started);
  const topics = topicsFromSnapshot(goal, started);
  const visitedStars = stars.filter((star) => star.state === "visited").length;
  const milestones = [
    {
      id: "first-signal",
      title: explainEventState === "complete" ? "First signal" : "First light",
      detail: explainEventState === "complete" ? goal ? `Completed your first ${topic} teach-back and made the idea visible.` : "Completed your first teach-back and made an idea visible." : "Complete your first teach-back to light the first star.",
      state: milestoneState(explainEventState),
      source: "first teach-back",
    },
    {
      id: "link-finder",
      title: "Missing-link finder",
      detail: confirmEventState === "complete" ? goal ? `Confirmed what still needs work while moving toward ${outcome}.` : "Confirmed the gap instead of letting an agent guess your learning state." : "Review the evidence and decide what you want Orion to remember.",
      state: milestoneState(confirmEventState),
      source: "learner decision",
    },
    {
      id: "return-path",
      title: "Return path",
      detail: returnEventState === "complete" ? goal ? `Returned to a different ${topic} mission because the memory was retrieved.` : "Returned to a different mission because the memory was retrieved." : "Restart after saving a memory to test whether the mission changes.",
      state: milestoneState(returnEventState),
      source: "restart checkpoint",
    },
    {
      id: "transfer-flare",
      title: "Transfer flare",
      detail: repaired ? goal ? `Applied the repaired ${topic} connection to a new situation for ${audience}.` : "Applied the repaired connection to a new situation." : returnEventState === "complete" ? goal ? `Complete a transfer teach-back to apply ${topic} toward ${outcome}.` : "Complete a transfer teach-back to carry the idea into a new situation." : "Return to a saved memory before attempting transfer.",
      state: repaired ? "complete" as const : returnEventState === "complete" ? "next" as const : "locked" as const,
      source: repaired ? "repaired connection" : returnEventState === "complete" ? "next mission" : "future transfer",
    },
  ];
  const shareDescription = !started
    ? `${displayName}'s Passport is ready for its first learning star.`
    : repaired
      ? goal ? `${displayName} repaired an explanation link in ${topic} and carried it toward ${outcome}.` : `${displayName} repaired a missing link and carried ${topic} into a new situation.`
      : goal ? `${displayName} explored ${topic} for ${audience} and worked toward ${outcome}.` : `${displayName} explored ${topic} and made the missing link visible.`;
  const nextUnlock = !started
    ? "Complete a teach-back to light the first star in your Passport."
    : repaired
      ? "Your current constellation is lit. Start a new topic to grow the atlas."
      : confirmEventState !== "complete"
        ? "Review the evidence and decide what to remember."
        : persistEventState !== "complete"
          ? "Confirm the learning gap to save a retrieval-ready memory."
          : returnEventState !== "complete"
            ? "Restart to test whether the saved memory changes the next mission."
            : goal ? `Start a transfer teach-back to apply ${topic} toward ${outcome}.` : "Start a transfer teach-back to carry the idea into a new situation.";

  return {
    profileId: "profile-demo-001",
    source,
    displayName,
    handle: started ? goal ? `${topic} learner` : "constellation learner" : "profile ready",
    descriptor: started ? goal ? `${topic} explorer` : "Causal reasoning explorer" : "Waiting for your first learning event",
    shareDescription: source === "illustrative-replay" ? `Illustrative replay — ${shareDescription}` : shareDescription,
    avatarOptions: passportAvatarOptions,
    selectedAvatarId: "lorelei-girl",
    stats: {
      starsVisited: visitedStars,
      topicsExplored: topics.length,
      teachBacks: snapshot.attempt ? 1 : 0,
      connectionsRepaired: repaired ? 1 : 0,
    },
    topics,
    milestones,
    stars,
    nextUnlock,
  };
}
