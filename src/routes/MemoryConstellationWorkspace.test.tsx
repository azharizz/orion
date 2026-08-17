/** @vitest-environment jsdom */

import { act, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { createMockApi } from "../adapters/mock/mockApi";
import { AppProvider } from "../app/AppContext";
import { createReplayApi } from "../adapters/replay/replayApi";
import type { Snapshot } from "../domain/types";
import { useMissionClock } from "./ProductPages";
import { MapProposalOverlay, MemoryOverlay, MissionOverlay, ReviewOverlay } from "./MemoryConstellationWorkspace";

let root: Root | undefined;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderNode(node: ReactNode) {
  const mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  act(() => {
    root?.render(node);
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

function MissionOverlayHarness({ snapshot, onOpenReview }: { snapshot: Snapshot; onOpenReview?: () => void }) {
  const [responseText, setResponseText] = useState("");
  const [confidence, setConfidence] = useState(3);
  const [peerResponse, setPeerResponse] = useState("");
  const [hintOpen, setHintOpen] = useState(false);
  const clock = useMissionClock(snapshot.currentMission.timeLimitSeconds);
  const speechDisposeRef = useRef<(() => void) | null>(null);
  return <MissionOverlay clock={clock} confidence={confidence} controlsDisabled={false} hintOpen={hintOpen} isPending={false} isStarted onOpenReview={onOpenReview} onSubmit={(event) => event.preventDefault()} peerResponse={peerResponse} responseText={responseText} setConfidence={setConfidence} setHintOpen={setHintOpen} setPeerResponse={setPeerResponse} setResponseText={setResponseText} snapshot={snapshot} speechDisposeRef={speechDisposeRef} />;
}

function MissionPreviewHarness({ snapshot, onOpenReview }: { snapshot: Snapshot; onOpenReview?: () => void }) {
  const [started, setStarted] = useState(false);
  const [responseText, setResponseText] = useState("");
  const [confidence, setConfidence] = useState(3);
  const [peerResponse, setPeerResponse] = useState("");
  const [hintOpen, setHintOpen] = useState(false);
  const clock = useMissionClock(snapshot.currentMission.timeLimitSeconds);
  const speechDisposeRef = useRef<(() => void) | null>(null);
  return <MissionOverlay clock={clock} confidence={confidence} controlsDisabled={false} hintOpen={hintOpen} isPending={false} isStarted={started} onBegin={() => setStarted(true)} onOpenReview={onOpenReview} onSubmit={(event) => event.preventDefault()} peerResponse={peerResponse} responseText={responseText} setConfidence={setConfidence} setHintOpen={setHintOpen} setPeerResponse={setPeerResponse} setResponseText={setResponseText} snapshot={snapshot} speechDisposeRef={speechDisposeRef} />;
}

function approvedGoalSnapshot() {
  const api = createMockApi({ persist: false, reset: true, setup: true });
  const proposed = api.proposeLearningMap({
    displayName: "Azhar",
    topic: "Photosynthesis",
    outcome: "explain the energy conversion with evidence",
    audience: "a curious beginner",
    background: "The learner already knows plants need light.",
  });
  const approved = api.approveLearningMap({ proposalId: proposed.mapProposal!.proposalId, nodes: proposed.mapProposal!.map.nodes });
  return { api, snapshot: approved };
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("workspace mutation safeguards", () => {
  it("keeps quest details read-only until the learner begins teach-back", async () => {
    const { api, snapshot: approved } = approvedGoalSnapshot();
    const selected = api.selectQuest(approved.learningMap.quests[1]!.questId);
    const mount = renderNode(<MissionPreviewHarness snapshot={selected} />);

    expect(mount.querySelector(".constellation-workspace__mission-summary")?.textContent).toContain("Make it concrete");
    expect(mount.textContent).toContain("Preview · not started");
    expect(mount.textContent).toContain("no timer, recording, or attempt is started");
    expect(mount.textContent).toContain(selected.learningMap.quests[1]!.mission.scaffold);
    expect(mount.querySelector("form.teach-back-form")).toBeNull();
    expect(mount.querySelector("textarea")).toBeNull();
    expect([...mount.querySelectorAll<HTMLButtonElement>("button")].some((button) => button.textContent?.trim() === "Use voice")).toBe(false);

    await click(mount, "Begin teach-back");
    expect(mount.querySelector("form.teach-back-form")).not.toBeNull();
    expect(mount.querySelector("textarea")).not.toBeNull();
  });

  it("renders distinct canonical summary content for all three selected quests", async () => {
    const { api, snapshot: approved } = approvedGoalSnapshot();
    const quests = approved.learningMap.quests;
    const firstQuest = quests[0]!;
    const mount = renderNode(<MissionOverlayHarness snapshot={api.selectQuest(firstQuest.questId)} />);
    const titles = new Set<string>();
    const prompts = new Set<string>();

    for (const quest of quests) {
      const selected = api.selectQuest(quest.questId);
      await act(async () => {
        root?.render(<MissionOverlayHarness key={quest.questId} snapshot={selected} />);
      });

      const summary = mount.querySelector<HTMLElement>(".constellation-workspace__mission-summary");
      expect(summary).not.toBeNull();
      expect(summary?.getAttribute("data-quest-id")).toBe(quest.questId);
      expect(summary?.getAttribute("data-mission-id")).toBe(quest.mission.missionId);
      expect(summary?.textContent).toContain(`Quest / ${quest.label}`);
      expect(summary?.textContent).toContain(quest.description);
      expect(summary?.querySelector("h2")?.textContent).toBe(quest.mission.title);
      expect(summary?.textContent).toContain(quest.mission.prompt);
      expect(summary?.textContent).toContain(quest.mission.audienceLabel);
      titles.add(quest.mission.title);
      prompts.add(quest.mission.prompt);

      await click(mount, "Need a hint");
      expect(mount.querySelector(".hint-row")?.textContent).toContain(quest.mission.scaffold);
    }

    expect(quests).toHaveLength(3);
    expect(titles.size).toBe(3);
    expect(prompts.size).toBe(3);
  });

  it("fails closed when the selected quest and current mission disagree", () => {
    const { api, snapshot: approved } = approvedGoalSnapshot();
    const selected = api.selectQuest(approved.learningMap.quests[0]!.questId);
    const conflictingMission = approved.learningMap.quests[1]!.mission;
    const mismatch: Snapshot = { ...selected, currentMission: conflictingMission };
    const mount = renderNode(<MissionOverlayHarness snapshot={mismatch} />);

    expect(mount.querySelector('[role="alert"]')?.textContent).toContain("Teach-back unavailable");
    expect(mount.querySelector('[role="alert"]')?.textContent).toContain(selected.activeQuestId);
    expect(mount.querySelector('[role="alert"]')?.textContent).toContain(conflictingMission.missionId);
    expect(mount.querySelector(".constellation-workspace__mission-summary")).toBeNull();
    expect(mount.querySelector("form.teach-back-form")).toBeNull();
    expect(mount.textContent).not.toContain(conflictingMission.title);
  });

  it("keeps a retrieved non-quest mission available after the restart boundary", async () => {
    const mount = document.createElement("div");
    document.body.append(mount);
    root = createRoot(mount);

    for (const scenario of ["memory-present", "repaired"] as const) {
      const source = createReplayApi(scenario).getSnapshot();
      const retrieved: Snapshot = { ...source, activeQuestId: undefined };
      act(() => {
        root?.render(<MissionOverlayHarness key={scenario} snapshot={retrieved} />);
      });

      const summary = mount.querySelector<HTMLElement>(".constellation-workspace__mission-summary");
      expect(summary).not.toBeNull();
      expect(summary?.getAttribute("data-quest-id")).toBeNull();
      expect(summary?.getAttribute("data-mission-id")).toBe(retrieved.currentMission.missionId);
      expect(summary?.textContent).toContain(`Retrieved mission / ${retrieved.currentMission.kind}`);
      expect(summary?.textContent).toContain(retrieved.currentMission.memoryReason);
      expect(summary?.textContent).not.toContain("Quest focus");
      expect(mount.querySelector("form.teach-back-form")).not.toBeNull();
    }
  });

  it("blocks another teach-back while a hypothesis awaits review", async () => {
    const { api } = approvedGoalSnapshot();
    const submitted = api.submitAttempt({ responseText: "The main idea is clear, but I cannot explain a concrete example yet.", confidence: 2 });
    let reviewOpened = false;
    const mount = renderNode(<MissionOverlayHarness onOpenReview={() => { reviewOpened = true; }} snapshot={submitted} />);

    expect(mount.textContent).toContain("Review your current hypothesis first.");
    expect(mount.textContent).toContain("Choose Confirm, Correct, Not sure yet, or Dismiss");
    expect(mount.querySelector<HTMLTextAreaElement>("#workspace-response")?.disabled).toBe(true);
    expect([...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Submit teach-back"))?.disabled).toBe(true);

    await click(mount, "Open Review");
    expect(reviewOpened).toBe(true);
  });

  it("shows bounded hypothesis candidates before allowing one to become active", async () => {
    const api = createMockApi({ persist: false, reset: true, setup: true });
    const proposed = api.proposeLearningMap({
      displayName: "Azhar",
      topic: "Photosynthesis",
      outcome: "explain the energy conversion with evidence",
      audience: "a curious beginner",
      background: "",
    });
    const approved = api.approveLearningMap({ proposalId: proposed.mapProposal!.proposalId, nodes: proposed.mapProposal!.map.nodes });
    const submitted = api.submitAttempt({ responseText: "The idea is clear, but I cannot explain it further yet.", confidence: 2 });
    const commands: string[] = [];
    const mount = renderNode(
      <ReviewOverlay
        agentLabel="MOCK AGENT"
        correction=""
        dispatch={async (command) => {
          commands.push(command.type);
          return approved;
        }}
        isPending={false}
        onOpen={() => undefined}
        setCorrection={() => undefined}
        snapshot={submitted}
      />,
    );

    expect(mount.querySelectorAll(".workspace-hypothesis-card")).toHaveLength(2);
    expect(mount.querySelector(".workspace-decision-card")).toBeNull();
    await click(mount, "Use this hypothesis");
    expect(commands).toEqual(["select-hypothesis"]);
  });

  it("keeps a live hypothesis review actionable after a persisted domain error", () => {
    const { api, snapshot: approved } = approvedGoalSnapshot();
    const submitted = api.submitAttempt({ responseText: "The main idea is clear, but I cannot explain a concrete example yet.", confidence: 2 });
    const candidate = submitted.evaluationProposal?.gapProposals[0];
    expect(candidate).toBeDefined();
    const selected = api.selectHypothesis(candidate!.candidateId);
    const persistedError: Snapshot = {
      ...selected,
      mode: { ...selected.mode, mode: "live", source: "backend" },
      agentMode: "live",
      // This deliberately omits `recoverable` to cover the already-persisted
      // CockroachDB snapshot created before the new operation field existed.
      operation: { state: "error", label: "Review the current hypotheses first", detail: "Select or dismiss the current teach-back hypothesis before starting another attempt." },
    };
    const mount = renderNode(
      <ReviewOverlay
        agentLabel="LIVE AGENT"
        correction=""
        dispatch={async () => persistedError}
        isPending={false}
        onOpen={() => undefined}
        setCorrection={() => undefined}
        snapshot={persistedError}
      />,
    );

    const confirmButton = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Confirm gap"));
    expect(confirmButton?.disabled).toBe(false);
    expect(mount.textContent).not.toContain("Live backend unavailable");
    expect(approved.learningMap.status).toBe("approved");
  });

  it("disables proposal node removal while a map mutation is pending", () => {
    const api = createMockApi({ persist: false, reset: true, setup: true });
    const snapshot = api.proposeLearningMap({
      displayName: "Azhar",
      topic: "Photosynthesis",
      outcome: "explain the energy conversion with evidence",
      audience: "a curious beginner",
      background: "",
    });
    const mount = renderNode(
      <MapProposalOverlay isPending onApprove={() => undefined} onReject={() => undefined} snapshot={snapshot} />,
    );

    const removeButtons = [...mount.querySelectorAll<HTMLButtonElement>(".constellation-workspace__proposal-remove")];
    expect(removeButtons.length).toBeGreaterThan(0);
    expect(removeButtons.every((button) => button.disabled)).toBe(true);
    expect(removeButtons.every((button) => button.classList.contains("processing-button"))).toBe(true);
    expect(removeButtons.every((button) => button.getAttribute("aria-busy") === "false")).toBe(true);
  });

  it("uses a removable-node processing state and blocks duplicate edits during the local update", async () => {
    const api = createMockApi({ persist: false, reset: true, setup: true });
    const snapshot = api.proposeLearningMap({
      displayName: "Azhar",
      topic: "Photosynthesis",
      outcome: "explain the energy conversion with evidence",
      audience: "a curious beginner",
      background: "",
    });
    const mount = renderNode(
      <MapProposalOverlay isPending={false} onApprove={() => undefined} onReject={() => undefined} snapshot={snapshot} />,
    );
    const removeButtons = [...mount.querySelectorAll<HTMLButtonElement>(".constellation-workspace__proposal-remove")];
    expect(removeButtons).toHaveLength(6);

    await act(async () => {
      removeButtons[0]?.click();
      await Promise.resolve();
    });

    expect(removeButtons[0]?.getAttribute("aria-busy")).toBe("true");
    expect(removeButtons[0]?.getAttribute("aria-label")).toBe("Removing node…");
    expect(removeButtons[0]?.disabled).toBe(true);

    await act(async () => {
      removeButtons[0]?.click();
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    });

    expect(mount.querySelectorAll<HTMLInputElement>(".constellation-workspace__proposal-nodes input")).toHaveLength(5);
    expect([...mount.querySelectorAll<HTMLButtonElement>(".constellation-workspace__proposal-remove")].every((button) => button.getAttribute("aria-busy") === "false")).toBe(true);
  });

  it("shows the accepted no-gap result even when an older confirmed gap exists", () => {
    const source = createReplayApi("memory-present").getSnapshot();
    expect(source.activeGap).toBeDefined();
    const snapshot: Snapshot = {
      ...source,
      evaluationProposal: {
        metadata: { ...source.learningMap.metadata, proposalId: "evaluation-repeat-001", approvalState: "pending" },
        observations: source.attempt?.observations ?? {},
        evidence: source.attempt?.evidence ?? [],
        gapProposals: [],
        recommendedAction: "No additional practice gap is needed.",
        evaluationResult: {
          scorePercent: 100,
          status: "accepted",
          summary: "All required moves are present.",
          nextMove: null,
        },
      },
    };
    const mount = renderNode(
      <ReviewOverlay
        agentLabel="MOCK AGENT"
        correction=""
        dispatch={async () => snapshot}
        isPending={false}
        onOpen={() => undefined}
        setCorrection={() => undefined}
        snapshot={snapshot}
      />,
    );

    expect(mount.querySelector(".workspace-accepted-result")).not.toBeNull();
    expect(mount.textContent).toContain("Accepted — no practice gap created.");
    expect(mount.querySelector(".workspace-decision-card")).toBeNull();
    expect(mount.querySelector(".missing-link-forge")).toBeNull();
  });

  it("keeps the forget confirmation mounted and announces progress until the request settles", async () => {
    const snapshot = createReplayApi("memory-present").getSnapshot();
    let resolveDispatch: ((value: Snapshot) => void) | undefined;
    let dispatchCount = 0;
    const pendingDispatch = new Promise<Snapshot>((resolve) => { resolveDispatch = resolve; });

    function Harness() {
      const [pending, setPending] = useState(false);
      return (
        <MemoryOverlay
          dispatch={() => {
            dispatchCount += 1;
            setPending(true);
            return pendingDispatch.finally(() => setPending(false));
          }}
          isPending={pending}
          snapshot={snapshot}
        />
      );
    }

    const mount = renderNode(<AppProvider><Harness /></AppProvider>);
    await click(mount, "Forget this gap");
    expect(mount.textContent).toContain("Stop using this gap?");

    await click(mount, "Forget this gap");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const confirmation = mount.querySelector(".confirm-delete");
    const forgetButton = mount.querySelector<HTMLButtonElement>('.confirm-delete button[aria-busy="true"]');
    expect(confirmation).not.toBeNull();
    expect(forgetButton?.disabled).toBe(true);
    expect(forgetButton?.getAttribute("aria-busy")).toBe("true");
    expect(mount.querySelector(".processing-feedback")?.textContent).toContain("Forgetting");
    expect([...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Keep it"))?.disabled).toBe(true);
    expect(dispatchCount).toBe(1);

    resolveDispatch?.(snapshot);
    await act(async () => {
      await pendingDispatch;
      await Promise.resolve();
    });
    expect(mount.querySelector(".confirm-delete")).toBeNull();
  });
});
