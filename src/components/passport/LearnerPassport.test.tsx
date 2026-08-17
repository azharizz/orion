/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReplayApi } from "../../adapters/replay/replayApi";
import { mockPassportProfileFor } from "../../fixtures/passportProfile";
import { LearnerPassport } from "./LearnerPassport";

let root: Root | undefined;
const testStorage = new Map<string, string>();

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  testStorage.clear();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      clear: () => testStorage.clear(),
      getItem: (key: string) => testStorage.get(key) ?? null,
      setItem: (key: string, value: string) => testStorage.set(key, value),
    },
  });
});

function renderPassport(scenario: "baseline" | "memory-present" = "memory-present", onReset?: () => Promise<void>) {
  const snapshot = createReplayApi(scenario).getSnapshot();
  const mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  act(() => {
    root?.render(<LearnerPassport onOpenMission={() => undefined} onReset={onReset} passport={snapshot.passport} profile={mockPassportProfileFor(snapshot)} />);
  });
  return mount;
}

async function click(mount: HTMLElement, label: string) {
  const button = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(label));
  expect(button, `button containing ${label}`).toBeDefined();
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  window.localStorage?.clear();
  document.body.innerHTML = "";
});

describe("LearnerPassport", () => {
  it("labels replay counts as illustrative and avoids presenting a rank or ability score", () => {
    const mount = renderPassport();
    const profile = mockPassportProfileFor(createReplayApi("memory-present").getSnapshot());

    expect(mount.textContent).toContain("4 stars visited");
    expect(mount.textContent).toContain("1 topics explored");
    expect(mount.textContent).toContain("Illustrative replay · not learner data");
    expect(mount.textContent).toContain("Illustrative replay only");
    expect(profile.source).toBe("illustrative-replay");
    expect(mount.textContent).toContain("Missing-link finder");
    expect(mount.textContent).not.toContain("Private until you share");
    expect(profile.avatarOptions).toHaveLength(3);
    expect(profile.avatarOptions.map((option) => option.label)).toEqual(["Nebula Navigator", "Star Mapper", "Dawn Seeker"]);
    expect(profile.avatarOptions.every((option) => option.sourceUrl.includes("/lorelei/svg"))).toBe(true);
    expect(profile.avatarOptions[2]?.sourceUrl).not.toContain("glassesProbability");
    expect(profile.avatarOptions.every((option) => option.variationParams?.hairVariant?.includes("variant48"))).toBe(true);
    expect(mount.textContent).not.toContain("leaderboard");
    expect(mount.textContent).not.toContain("mastery");
  });

  it("shows a real zero-state Passport before the first teach-back", () => {
    const mount = renderPassport("baseline");
    const profile = mockPassportProfileFor(createReplayApi("baseline").getSnapshot());

    expect(profile.stats).toEqual({ starsVisited: 0, topicsExplored: 0, teachBacks: 0, connectionsRepaired: 0 });
    expect(profile.topics).toEqual([]);
    expect(profile.stars).toEqual([]);
    expect(mount.textContent).toContain("Illustrative replay · not learner data");
    expect(mount.textContent).toContain("0 stars visited");
    expect(mount.textContent).toContain("0 topics explored");
    expect(mount.textContent).toContain("teach-backs");
    expect(profile.stats.teachBacks).toBe(0);
    expect(mount.textContent).toContain("Illustrative replay constellation");
    expect(mount.textContent).toContain("No topics yet");
    expect(mount.textContent).toContain("No learning evidence has been saved yet");
    expect(mount.textContent).toContain("No stars lit yet");
    expect(mount.textContent).not.toContain("Your Passport is waiting");
    expect(mount.textContent).not.toContain("Mira");
    expect(mount.textContent).not.toContain("Correlation is not proof of causation");
  });

  it("uses the persisted learner name instead of a hard-coded passport identity", () => {
    const snapshot = createReplayApi("memory-present").getSnapshot();
    snapshot.learnerProfile = { displayName: "Azhar" };
    const profile = mockPassportProfileFor(snapshot);

    expect(profile.displayName).toBe("Azhar");
    expect(profile.shareDescription).toContain("Azhar");
    expect(profile.shareDescription).not.toContain("Mira");
  });

  it("keeps legacy empty profile names readable", () => {
    const snapshot = createReplayApi("baseline").getSnapshot();
    snapshot.learnerProfile = undefined;
    snapshot.learningGoal = { ...snapshot.learningMap.goal, displayName: "" };
    const profile = mockPassportProfileFor(snapshot);

    expect(profile.displayName).toBe("Replay learner");
  });

  it("lights the transfer milestone only after the repaired scenario", () => {
    const snapshot = createReplayApi("repaired").getSnapshot();
    const profile = mockPassportProfileFor(snapshot);

    expect(profile.stats.connectionsRepaired).toBe(1);
    expect(profile.milestones.find((item) => item.id === "transfer-flare")?.state).toBe("complete");
    expect(profile.stars.find((star) => star.id === "star-repair")?.state).toBe("visited");
  });

  it("persists only an allowlisted portrait selection", async () => {
    const mount = renderPassport();

    await click(mount, "Star Mapper");
    const stored = JSON.parse(window.localStorage.getItem("orion.passport.avatar.v2") ?? "{}") as { selectedAvatarId?: string; seeds?: unknown };
    expect(stored).toEqual({ selectedAvatarId: "lorelei-boy" });
    expect(stored.seeds).toBeUndefined();
    expect(mount.querySelector('[aria-label="Use Star Mapper portrait"]')?.getAttribute("aria-pressed")).toBe("true");

    act(() => root?.unmount());
    root = undefined;
    const nextMount = renderPassport();
    expect(nextMount.querySelector('[aria-label="Use Star Mapper portrait"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("refreshes all three Lorelei portraits once per page", async () => {
    const mount = renderPassport();
    const initialSources = [...mount.querySelectorAll<HTMLImageElement>(".passport-avatar-option__image img")].map((image) => image.src);
    const refreshButton = mount.querySelector<HTMLButtonElement>(".passport-avatar-options__regenerate");

    expect(refreshButton?.disabled).toBe(false);
    expect(refreshButton?.getAttribute("aria-label")).toBe("Refresh all three portraits");
    expect(initialSources).toHaveLength(3);
    expect(initialSources.every((source) => source.includes("api.dicebear.com/10.x/lorelei/svg"))).toBe(true);
    expect(initialSources.every((source) => source.includes("hairVariant="))).toBe(true);
    expect(initialSources.every((source) => new URL(source).searchParams.getAll("hairVariant").length === 48)).toBe(true);

    await click(mount, "Refresh portraits");

    const regeneratedSources = [...mount.querySelectorAll<HTMLImageElement>(".passport-avatar-option__image img")].map((image) => image.src);
    expect(regeneratedSources).toHaveLength(3);
    expect(regeneratedSources.every((source) => source.includes("api.dicebear.com/10.x/lorelei/svg"))).toBe(true);
    expect(regeneratedSources.every((source) => source.includes("seed="))).toBe(true);
    expect(regeneratedSources).not.toEqual(initialSources);
    const lockedRefreshButton = mount.querySelector<HTMLButtonElement>(".passport-avatar-options__regenerate");
    expect(lockedRefreshButton?.disabled).toBe(true);
    expect(lockedRefreshButton?.getAttribute("aria-label")).toBe("Portrait refresh used; reload the page to refresh again");
    expect(mount.textContent).toContain("All three portraits refreshed. Reload the page to refresh again.");

    await click(mount, "Refreshed");
    expect([...mount.querySelectorAll<HTMLImageElement>(".passport-avatar-option__image img")].map((image) => image.src)).toEqual(regeneratedSources);

    act(() => root?.unmount());
    root = undefined;
    const remounted = renderPassport();
    expect(remounted.querySelector<HTMLButtonElement>(".passport-avatar-options__regenerate")?.disabled).toBe(true);
  });

  it("shares a redacted celebration summary instead of private evidence", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { copied = value; } } });
    const mount = renderPassport();

    await click(mount, "Share card");

    expect(copied).toContain("Illustrative Orion replay: 1 topic");
    expect(copied).not.toContain("learner-demo-001");
    expect(copied).not.toContain("attempt-001");
    expect(copied).not.toContain("passports/");
    expect(mount.textContent).toContain("Share card copied");
  });

  it("uses the shared processing state while learner reset is running", async () => {
    let resolveReset: (() => void) | undefined;
    const reset = new Promise<void>((resolve) => { resolveReset = resolve; });
    const mount = renderPassport("baseline", () => reset);

    await click(mount, "Delete all learner data");
    expect(mount.textContent).toContain("This cannot be undone.");

    await click(mount, "Yes, delete everything");

    const confirm = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Erasing learner data"));
    expect(confirm).toBeDefined();
    expect(confirm?.disabled).toBe(true);
    expect(confirm?.getAttribute("aria-busy")).toBe("true");
    expect(confirm?.querySelector(".processing-button__spinner")).not.toBeNull();
    expect(mount.querySelector(".processing-feedback")?.textContent).toContain("Erasing learner data and preparing a fresh registration");
    expect([...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Keep my data"))?.disabled).toBe(true);

    resolveReset?.();
    await act(async () => { await reset; });
  });
});
