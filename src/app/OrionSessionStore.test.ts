import { describe, expect, it } from "vitest";
import { createFixtureSnapshot, createMockApi } from "../adapters/mock/mockApi";
import { HttpOrionResponseError } from "../adapters/http/httpTransport";
import type { CounterfactualResult, Snapshot } from "../domain/types";
import type { OrionApi } from "../ports/orionApi";
import type { OrionTransport, RuntimeStatus } from "../ports/orionTransport";
import { LocalOrionTransport } from "../ports/orionTransport";
import { createOrionSessionStore } from "./OrionSessionStore";
import { createRuntimeBindings } from "./runtime";

const localRuntimeStatus: RuntimeStatus = {
  dataMode: "mock",
  agentMode: "mock",
  databaseMode: "mock",
  vectorMode: "simulated",
  mcpMode: "simulated",
  artifactMode: "mock",
  runtimeMode: "mock",
  transport: "local",
  source: "local",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function counterfactual(snapshot: Snapshot): CounterfactualResult {
  return {
    sameSeed: "test-seed",
    memoryAvailable: false,
    memoryPresent: snapshot.adaptedMission,
    memoryDeleted: snapshot.defaultMission,
    deletedRecords: [],
    projectionRebuilt: true,
    conclusion: "test",
  };
}

function apiForSnapshot(snapshot: Snapshot): OrionApi {
  return { getSnapshot: () => snapshot } as OrionApi;
}

describe("Orion transports and session store", () => {
  it("keeps the synchronous API behavior behind the local async transport", async () => {
    const api = createMockApi({ persist: false, reset: true, setup: false });
    const transport = new LocalOrionTransport(api, localRuntimeStatus);

    await expect(transport.bootstrap()).resolves.toEqual(api.getSnapshot());
    await expect(transport.dispatch({ type: "restart", input: {} })).resolves.toEqual(api.getSnapshot());
    await expect(transport.getRuntimeStatus()).resolves.toEqual(localRuntimeStatus);
  });

  it("does not let an older response overwrite the newest command response", async () => {
    const api = createMockApi({ persist: false, reset: true, setup: false });
    const first = deferred<Snapshot>();
    const second = deferred<Snapshot>();
    let dispatchCount = 0;
    const transport: OrionTransport = {
      bootstrap: () => Promise.resolve(api.getSnapshot()),
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => Promise.resolve(counterfactual(api.getSnapshot())),
      dispatch: () => {
        dispatchCount += 1;
        return dispatchCount === 1 ? first.promise : second.promise;
      },
    };
    const store = createOrionSessionStore({ api, transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const firstCommand = store.dispatch({ type: "restart", input: {}, commandId: "first" });
    const secondCommand = store.dispatch({ type: "restart", input: {}, commandId: "second" });
    const newestSnapshot = { ...api.getSnapshot(), operation: { state: "success" as const, label: "newest response" } };
    const staleSnapshot = { ...api.getSnapshot(), operation: { state: "success" as const, label: "stale response" } };

    second.resolve(newestSnapshot);
    await secondCommand;
    first.resolve(staleSnapshot);
    await firstCommand;

    expect(store.getState().snapshot.operation.label).toBe("newest response");
    expect(store.getState().pendingCommandCount).toBe(0);
  });

  it("single-flights rapid duplicate quest selections", async () => {
    const initialSnapshot = { ...createFixtureSnapshot("baseline"), snapshotVersion: 7 };
    const selectedQuest = initialSnapshot.learningMap.quests[1]!;
    const dispatchRequest = deferred<Snapshot>();
    const dispatches: Array<{ commandId?: string; expectedSnapshotVersion?: number }> = [];
    const transport: OrionTransport = {
      bootstrap: () => Promise.resolve(initialSnapshot),
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => Promise.resolve(counterfactual(initialSnapshot)),
      dispatch: (command, options) => {
        dispatches.push({ commandId: command.commandId, expectedSnapshotVersion: options?.expectedSnapshotVersion });
        return dispatchRequest.promise;
      },
    };
    const store = createOrionSessionStore({ api: apiForSnapshot(initialSnapshot), transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const first = store.dispatch({ type: "select-quest", input: { questId: selectedQuest.questId }, commandId: "quest-first" });
    const duplicate = store.dispatch({ type: "select-quest", input: { questId: selectedQuest.questId }, commandId: "quest-duplicate" });

    expect(duplicate).toBe(first);
    expect(dispatches).toEqual([{ commandId: "quest-first", expectedSnapshotVersion: 7 }]);
    expect(store.getState().pendingCommandCount).toBe(1);

    const selectedSnapshot = {
      ...initialSnapshot,
      snapshotVersion: 8,
      activeQuestId: selectedQuest.questId,
      currentMission: selectedQuest.mission,
      operation: { state: "success" as const, label: "Quest selected" },
    };
    dispatchRequest.resolve(selectedSnapshot);

    await expect(first).resolves.toEqual(selectedSnapshot);
    expect(store.getState().snapshot).toEqual(selectedSnapshot);
    expect(store.getState().pendingCommandCount).toBe(0);
  });

  it("serializes rapid quest switching and uses the advanced snapshot version for the second write", async () => {
    const initialSnapshot = { ...createFixtureSnapshot("baseline"), snapshotVersion: 7 };
    const firstQuest = initialSnapshot.learningMap.quests[0]!;
    const secondQuest = initialSnapshot.learningMap.quests[1]!;
    const firstRequest = deferred<Snapshot>();
    const secondRequest = deferred<Snapshot>();
    const dispatches: Array<{ questId: string; commandId?: string; expectedSnapshotVersion?: number }> = [];
    const transport: OrionTransport = {
      bootstrap: () => Promise.resolve(initialSnapshot),
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => Promise.resolve(counterfactual(initialSnapshot)),
      dispatch: (command, options) => {
        if (command.type !== "select-quest") throw new Error("expected a quest selection");
        dispatches.push({ questId: command.input.questId, commandId: command.commandId, expectedSnapshotVersion: options?.expectedSnapshotVersion });
        return dispatches.length === 1 ? firstRequest.promise : secondRequest.promise;
      },
    };
    const store = createOrionSessionStore({ api: apiForSnapshot(initialSnapshot), transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const first = store.dispatch({ type: "select-quest", input: { questId: firstQuest.questId }, commandId: "quest-a" });
    const second = store.dispatch({ type: "select-quest", input: { questId: secondQuest.questId }, commandId: "quest-b" });

    expect(first).not.toBe(second);
    expect(dispatches).toEqual([{ questId: firstQuest.questId, commandId: "quest-a", expectedSnapshotVersion: 7 }]);
    expect(store.getState().pendingCommandCount).toBe(2);

    const firstSnapshot = {
      ...initialSnapshot,
      snapshotVersion: 8,
      activeQuestId: firstQuest.questId,
      currentMission: firstQuest.mission,
      operation: { state: "success" as const, label: "Quest A selected" },
    };
    firstRequest.resolve(firstSnapshot);
    await first;
    await Promise.resolve();

    expect(dispatches).toEqual([
      { questId: firstQuest.questId, commandId: "quest-a", expectedSnapshotVersion: 7 },
      { questId: secondQuest.questId, commandId: "quest-b", expectedSnapshotVersion: 8 },
    ]);
    expect(store.getState().pendingCommandCount).toBe(1);

    const secondSnapshot = {
      ...firstSnapshot,
      snapshotVersion: 9,
      activeQuestId: secondQuest.questId,
      currentMission: secondQuest.mission,
      operation: { state: "success" as const, label: "Quest B selected" },
    };
    secondRequest.resolve(secondSnapshot);

    await expect(second).resolves.toEqual(secondSnapshot);
    expect(store.getState().snapshot).toEqual(secondSnapshot);
    expect(store.getState().pendingCommandCount).toBe(0);
  });

  it("re-bootstraps after a stale quest response and returns the canonical selected quest", async () => {
    const initialSnapshot = { ...createFixtureSnapshot("baseline"), snapshotVersion: 7 };
    const selectedQuest = initialSnapshot.learningMap.quests[1]!;
    const staleQuestRequest = deferred<Snapshot>();
    const recoverySnapshot = deferred<Snapshot>();
    let bootstrapCount = 0;
    const advancedSnapshot = {
      ...initialSnapshot,
      snapshotVersion: 8,
      activeQuestId: selectedQuest.questId,
      currentMission: selectedQuest.mission,
      operation: { state: "success" as const, label: "Restart completed" },
    };
    const dispatches: string[] = [];
    const transport: OrionTransport = {
      bootstrap: () => {
        bootstrapCount += 1;
        return bootstrapCount === 1 ? Promise.resolve(initialSnapshot) : recoverySnapshot.promise;
      },
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => Promise.resolve(counterfactual(initialSnapshot)),
      dispatch: (command) => {
        dispatches.push(command.type);
        return command.type === "select-quest" ? staleQuestRequest.promise : Promise.resolve(advancedSnapshot);
      },
    };
    const store = createOrionSessionStore({ api: apiForSnapshot(initialSnapshot), transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const questSelection = store.dispatch({ type: "select-quest", input: { questId: selectedQuest.questId }, commandId: "quest-raced" });
    await expect(store.dispatch({ type: "restart", input: {}, commandId: "restart-wins" })).resolves.toEqual(advancedSnapshot);

    const staleError = new HttpOrionResponseError("Snapshot version is stale.", 409, "STALE_SNAPSHOT");
    staleQuestRequest.reject(staleError);
    await Promise.resolve();

    expect(dispatches).toEqual(["select-quest", "restart"]);
    expect(bootstrapCount).toBe(2);
    expect(store.getState().pendingCommandCount).toBe(1);

    recoverySnapshot.resolve(advancedSnapshot);

    await expect(questSelection).resolves.toEqual(advancedSnapshot);
    expect(store.getState().snapshot).toEqual(advancedSnapshot);
    expect(store.getState().pendingCommandCount).toBe(0);
    expect(store.getState().error).toBeUndefined();
  });

  it("retries quest selection once after recovery when another quest is active", async () => {
    const initialSnapshot = { ...createFixtureSnapshot("baseline"), snapshotVersion: 7 };
    const requestedQuest = initialSnapshot.learningMap.quests[1]!;
    const otherQuest = initialSnapshot.learningMap.quests[0]!;
    const staleRequest = deferred<Snapshot>();
    const retryRequest = deferred<Snapshot>();
    const recoveredSnapshot = {
      ...initialSnapshot,
      snapshotVersion: 8,
      activeQuestId: otherQuest.questId,
      currentMission: otherQuest.mission,
      operation: { state: "success" as const, label: "Another quest is active" },
    };
    const retrySnapshot = {
      ...recoveredSnapshot,
      snapshotVersion: 9,
      activeQuestId: requestedQuest.questId,
      currentMission: requestedQuest.mission,
      operation: { state: "success" as const, label: "Requested quest selected" },
    };
    let bootstrapCount = 0;
    let dispatchCount = 0;
    const dispatches: Array<{ commandId?: string; questId: string; expectedSnapshotVersion?: number }> = [];
    const transport: OrionTransport = {
      bootstrap: () => {
        bootstrapCount += 1;
        return bootstrapCount === 1 ? Promise.resolve(initialSnapshot) : Promise.resolve(recoveredSnapshot);
      },
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => Promise.resolve(counterfactual(initialSnapshot)),
      dispatch: (command, options) => {
        if (command.type !== "select-quest") throw new Error("expected a quest selection");
        dispatchCount += 1;
        dispatches.push({ commandId: command.commandId, questId: command.input.questId, expectedSnapshotVersion: options?.expectedSnapshotVersion });
        if (dispatchCount === 1) return staleRequest.promise;
        if (dispatchCount === 2) return retryRequest.promise;
        return Promise.reject(new Error("unexpected third quest write"));
      },
    };
    const store = createOrionSessionStore({ api: apiForSnapshot(initialSnapshot), transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const selection = store.dispatch({ type: "select-quest", input: { questId: requestedQuest.questId }, commandId: "quest-original" });
    staleRequest.reject(new HttpOrionResponseError("Snapshot version is stale.", 409, "STALE_SNAPSHOT"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bootstrapCount).toBe(2);
    expect(dispatches).toHaveLength(2);
    expect(dispatches[0]).toEqual({ commandId: "quest-original", questId: requestedQuest.questId, expectedSnapshotVersion: 7 });
    expect(dispatches[1].questId).toBe(requestedQuest.questId);
    expect(dispatches[1].expectedSnapshotVersion).toBe(8);
    expect(dispatches[1].commandId).not.toBe("quest-original");
    expect(dispatches[1].commandId).toMatch(/^orion-quest-retry-/);
    expect(store.getState().pendingCommandCount).toBe(1);

    retryRequest.resolve(retrySnapshot);

    await expect(selection).resolves.toEqual(retrySnapshot);
    expect(store.getState().snapshot).toEqual(retrySnapshot);
    expect(store.getState().pendingCommandCount).toBe(0);
  });

  it("surfaces a failed quest retry without issuing a second retry", async () => {
    const initialSnapshot = { ...createFixtureSnapshot("baseline"), snapshotVersion: 7 };
    const requestedQuest = initialSnapshot.learningMap.quests[1]!;
    const otherQuest = initialSnapshot.learningMap.quests[0]!;
    const staleRequest = deferred<Snapshot>();
    const retryStaleRequest = deferred<Snapshot>();
    const firstRecoverySnapshot = {
      ...initialSnapshot,
      snapshotVersion: 8,
      activeQuestId: otherQuest.questId,
      currentMission: otherQuest.mission,
      operation: { state: "success" as const, label: "First recovery" },
    };
    const secondRecoverySnapshot = {
      ...firstRecoverySnapshot,
      snapshotVersion: 9,
      operation: { state: "success" as const, label: "Retry recovery" },
    };
    let bootstrapCount = 0;
    let dispatchCount = 0;
    const dispatches: Array<{ commandId?: string; expectedSnapshotVersion?: number }> = [];
    const transport: OrionTransport = {
      bootstrap: () => {
        bootstrapCount += 1;
        if (bootstrapCount === 1) return Promise.resolve(initialSnapshot);
        return Promise.resolve(bootstrapCount === 2 ? firstRecoverySnapshot : secondRecoverySnapshot);
      },
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => Promise.resolve(counterfactual(initialSnapshot)),
      dispatch: (command, options) => {
        if (command.type !== "select-quest") throw new Error("expected a quest selection");
        dispatchCount += 1;
        dispatches.push({ commandId: command.commandId, expectedSnapshotVersion: options?.expectedSnapshotVersion });
        if (dispatchCount === 1) return staleRequest.promise;
        if (dispatchCount === 2) return retryStaleRequest.promise;
        return Promise.reject(new Error("unexpected third quest write"));
      },
    };
    const store = createOrionSessionStore({ api: apiForSnapshot(initialSnapshot), transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const selection = store.dispatch({ type: "select-quest", input: { questId: requestedQuest.questId }, commandId: "quest-original" });
    const firstStaleError = new HttpOrionResponseError("Initial snapshot is stale.", 409, "STALE_SNAPSHOT");
    staleRequest.reject(firstStaleError);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dispatchCount).toBe(2);
    expect(bootstrapCount).toBe(2);
    expect(dispatches[1].expectedSnapshotVersion).toBe(8);
    expect(dispatches[1].commandId).not.toBe("quest-original");
    expect(store.getState().pendingCommandCount).toBe(1);

    const retryStaleError = new HttpOrionResponseError("Retry snapshot is stale.", 409, "STALE_SNAPSHOT");
    retryStaleRequest.reject(retryStaleError);

    await expect(selection).rejects.toBe(retryStaleError);
    expect(dispatchCount).toBe(2);
    expect(bootstrapCount).toBe(3);
    expect(store.getState().snapshot).toEqual(secondRecoverySnapshot);
    expect(store.getState().error).toContain("out of date");
    expect(store.getState().pendingCommandCount).toBe(0);
  });

  it("does not let an older stale recovery overwrite a newer command snapshot", async () => {
    const initialSnapshot = { ...createFixtureSnapshot("baseline"), snapshotVersion: 7 };
    const newerSnapshot = { ...initialSnapshot, snapshotVersion: 8, operation: { state: "success" as const, label: "Newer command" } };
    const olderRecoverySnapshot = { ...initialSnapshot, snapshotVersion: 8, operation: { state: "success" as const, label: "Older recovery" } };
    const staleRequest = deferred<Snapshot>();
    const recoveryRequest = deferred<Snapshot>();
    let bootstrapCount = 0;
    let dispatchCount = 0;
    const transport: OrionTransport = {
      bootstrap: () => {
        bootstrapCount += 1;
        return bootstrapCount === 1 ? Promise.resolve(initialSnapshot) : recoveryRequest.promise;
      },
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => Promise.resolve(counterfactual(initialSnapshot)),
      dispatch: () => {
        dispatchCount += 1;
        return dispatchCount === 1 ? staleRequest.promise : Promise.resolve(newerSnapshot);
      },
    };
    const store = createOrionSessionStore({ api: apiForSnapshot(initialSnapshot), transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const staleCommand = store.dispatch({ type: "restart", input: {}, commandId: "stale-command" });
    const newerCommand = store.dispatch({ type: "restart", input: {}, commandId: "newer-command" });
    await expect(newerCommand).resolves.toEqual(newerSnapshot);
    expect(store.getState().snapshot.operation.label).toBe("Newer command");

    const staleError = new HttpOrionResponseError("Snapshot version is stale.", 409, "STALE_SNAPSHOT");
    staleRequest.reject(staleError);
    await Promise.resolve();
    expect(bootstrapCount).toBe(2);

    recoveryRequest.resolve(olderRecoverySnapshot);

    await expect(staleCommand).rejects.toBe(staleError);
    expect(store.getState().snapshot.operation.label).toBe("Newer command");
    expect(store.getState().pendingCommandCount).toBe(0);
  });

  it("re-bootstraps but still rejects a stale non-quest command", async () => {
    const initialSnapshot = { ...createFixtureSnapshot("baseline"), snapshotVersion: 7 };
    const latestSnapshot = { ...initialSnapshot, snapshotVersion: 8, operation: { state: "success" as const, label: "Latest state" } };
    const staleRequest = deferred<Snapshot>();
    let bootstrapCount = 0;
    const transport: OrionTransport = {
      bootstrap: () => {
        bootstrapCount += 1;
        return bootstrapCount === 1 ? Promise.resolve(initialSnapshot) : Promise.resolve(latestSnapshot);
      },
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => Promise.resolve(counterfactual(initialSnapshot)),
      dispatch: () => staleRequest.promise,
    };
    const store = createOrionSessionStore({ api: apiForSnapshot(initialSnapshot), transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const restart = store.dispatch({ type: "restart", input: {}, commandId: "restart-stale" });
    const staleError = new HttpOrionResponseError("Snapshot version is stale.", 409, "STALE_SNAPSHOT");
    staleRequest.reject(staleError);

    await expect(restart).rejects.toBe(staleError);
    expect(bootstrapCount).toBe(2);
    expect(store.getState().snapshot).toEqual(latestSnapshot);
    expect(store.getState().error).toContain("out of date");
    expect(store.getState().pendingCommandCount).toBe(0);
  });

  it("caches counterfactual loading and result state", async () => {
    const api = createMockApi({ persist: false, reset: true, setup: false });
    const counterfactualRequest = deferred<CounterfactualResult>();
    const transport: OrionTransport = {
      bootstrap: () => Promise.resolve(api.getSnapshot()),
      getRuntimeStatus: () => Promise.resolve(localRuntimeStatus),
      getCounterfactual: () => counterfactualRequest.promise,
      dispatch: () => Promise.resolve(api.getSnapshot()),
    };
    const store = createOrionSessionStore({ api, transport, runtimeStatus: localRuntimeStatus });
    await Promise.resolve();

    const first = store.loadCounterfactual();
    const second = store.loadCounterfactual();
    expect(first).toBe(second);
    expect(store.getState().counterfactual.status).toBe("loading");

    const result = counterfactual(api.getSnapshot());
    counterfactualRequest.resolve(result);
    await expect(first).resolves.toEqual(result);
    expect(store.getState().counterfactual).toEqual({ status: "ready", result });
  });

  it("restores the live snapshot before probing runtime status", async () => {
    const api = createMockApi({ persist: false, reset: true, setup: false });
    const snapshotRequest = deferred<Snapshot>();
    const events: string[] = [];
    const runtimeStatus: RuntimeStatus = {
      ...localRuntimeStatus,
      dataMode: "live",
      agentMode: "live",
      databaseMode: "cockroach",
      vectorMode: "cockroach",
      mcpMode: "available",
      artifactMode: "s3",
      runtimeMode: "live",
      transport: "http",
      source: "backend",
    };
    const transport: OrionTransport = {
      bootstrap: () => {
        events.push("snapshot");
        return snapshotRequest.promise;
      },
      getRuntimeStatus: () => {
        events.push("runtime");
        return Promise.resolve(runtimeStatus);
      },
      getCounterfactual: () => Promise.resolve(counterfactual(api.getSnapshot())),
      dispatch: () => Promise.resolve(api.getSnapshot()),
    };
    const store = createOrionSessionStore({ api, transport, runtimeStatus });

    expect(events).toEqual(["snapshot"]);
    expect(store.getState().bootstrapStage).toBe("starting");
    expect(store.getState().isBootstrapping).toBe(true);

    snapshotRequest.resolve(api.getSnapshot());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toEqual(["snapshot", "runtime"]);
    expect(store.getState().bootstrapStage).toBe("ready");
    expect(store.getState().isBootstrapping).toBe(false);
    expect(store.getState().runtimeStatus).toEqual(runtimeStatus);
  });

  it("keeps live bootstrap failure on the explicit unavailable snapshot", async () => {
    const bindings = createRuntimeBindings({ pathname: "/app", search: "?mode=live" } as Location);
    const transport: OrionTransport = {
      bootstrap: () => Promise.reject(new Error("live backend offline")),
      getRuntimeStatus: () => Promise.reject(new Error("runtime endpoint offline")),
      getCounterfactual: () => Promise.reject(new Error("live backend offline")),
      dispatch: () => Promise.reject(new Error("live backend offline")),
    };
    const store = createOrionSessionStore({ ...bindings, transport });

    await new Promise((resolve) => setTimeout(resolve, 0));

    const state = store.getState();
    expect(state.isBootstrapping).toBe(false);
    expect(state.snapshot.mode.mode).toBe("live");
    expect(state.snapshot.mode.label).toBe("LIVE BACKEND · UNAVAILABLE");
    expect(state.snapshot.operation.state).toBe("error");
    expect(state.snapshot.learningMap.status).toBe("none");
    expect(state.snapshot.learningMap.nodes).toHaveLength(0);
    expect(state.snapshot.currentMission.title).toBe("Live mission unavailable");
    expect(JSON.stringify(state.snapshot)).not.toContain("Ice-cream");
    expect(state.error).toContain("offline");
  });
});
