import { describe, expect, it } from "vitest";
import { createFixtureSnapshot } from "../adapters/mock/mockApi";
import { mockPassportProfileFor } from "./passportProfile";

describe("Passport profile truthfulness", () => {
  it("derives replay counts from the recorded event log and active goal", () => {
    const profile = mockPassportProfileFor(createFixtureSnapshot("memory-present"));

    expect(profile.source).toBe("illustrative-replay");
    expect(profile.stats).toEqual({ starsVisited: 4, topicsExplored: 1, teachBacks: 1, connectionsRepaired: 0 });
    expect(profile.topics).toEqual(["Correlation versus causation"]);
    expect(profile.stars).toHaveLength(4);
    expect(profile.stars.every((star) => star.state === "visited")).toBe(true);
    expect(profile.shareDescription).toContain("Illustrative replay");
  });

  it("does not mark decision or return milestones complete before their events complete", () => {
    const snapshot = createFixtureSnapshot("memory-present");
    snapshot.eventLog = snapshot.eventLog.map((event) => event.id === "confirm"
      ? { ...event, state: "current" as const }
      : event.id === "persist" || event.id === "return"
        ? { ...event, state: "upcoming" as const }
        : event);

    const profile = mockPassportProfileFor(snapshot);

    expect(profile.stats.starsVisited).toBe(1);
    expect(profile.stars.map((star) => star.state)).toEqual(["visited", "next", "locked", "locked"]);
    expect(profile.milestones.find((item) => item.id === "first-signal")?.state).toBe("complete");
    expect(profile.milestones.find((item) => item.id === "link-finder")?.state).toBe("next");
    expect(profile.milestones.find((item) => item.id === "return-path")?.state).toBe("locked");
    expect(profile.nextUnlock).toBe("Review the evidence and decide what to remember.");
  });

  it("adds one repair star only when the snapshot records a repaired connection", () => {
    const profile = mockPassportProfileFor(createFixtureSnapshot("repaired"));

    expect(profile.stats.starsVisited).toBe(5);
    expect(profile.stats.connectionsRepaired).toBe(1);
    expect(profile.stars.find((star) => star.id === "star-repair")).toMatchObject({ state: "visited", label: "The repair" });
  });
});
