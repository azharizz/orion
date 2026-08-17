import { parseSnapshot } from "../contracts/schemas";
import type { CounterfactualResult, Snapshot } from "../domain/types";
import { HttpOrionResponseError } from "../adapters/http/httpTransport";
import {
  createCommandId,
  LocalOrionTransport,
  withCommandId,
  type OrionCommand,
  type OrionTransport,
  type RuntimeStatus,
} from "../ports/orionTransport";
import type { OrionApi } from "../ports/orionApi";

export interface CounterfactualState {
  status: "idle" | "loading" | "ready" | "error";
  result?: CounterfactualResult;
  error?: string;
}

export type BootstrapStage = "starting" | "checking" | "ready" | "error";

export interface OrionSessionState {
  snapshot: Snapshot;
  runtimeStatus: RuntimeStatus;
  isBootstrapping: boolean;
  bootstrapStage: BootstrapStage;
  pendingCommandCount: number;
  error?: string;
  counterfactual: CounterfactualState;
}

export interface OrionSessionStore {
  getState(): OrionSessionState;
  subscribe(listener: () => void): () => void;
  setSnapshot(snapshot: Snapshot): void;
  dispatch(command: OrionCommand): Promise<Snapshot>;
  loadCounterfactual(): Promise<CounterfactualResult>;
}

interface SessionStoreOptions {
  api: OrionApi;
  transport: OrionTransport;
  runtimeStatus: RuntimeStatus;
  unavailableSnapshot?: Snapshot;
}

function errorMessage(error: unknown): string {
  if (error instanceof HttpOrionResponseError) {
    if (error.code === "STALE_SNAPSHOT" || error.status === 409) {
      return `This Orion session is out of date. Refresh the workspace before trying again. (${error.message})`;
    }
    if (error.status === 401 || error.status === 403) {
      return `The live backend rejected this request. Check the session access configuration. (${error.message})`;
    }
    if (error.status >= 500) {
      return `The live backend is unavailable right now. No local fallback was used. (${error.message})`;
    }
  }
  return error instanceof Error ? error.message : "The Orion backend request failed.";
}

function isStaleSnapshotError(error: unknown): boolean {
  return error instanceof HttpOrionResponseError && (error.code === "STALE_SNAPSHOT" || error.status === 409);
}

function isAgentPollTimeout(error: unknown): boolean {
  return error instanceof HttpOrionResponseError && error.code === "EVALUATION_POLL_TIMEOUT";
}

function timeoutSnapshot(snapshot: Snapshot, command: OrionCommand): Snapshot {
  const mapGeneration = command.type === "propose-learning-map";
  return parseSnapshot({
    ...snapshot,
    operation: {
      state: "error",
      label: mapGeneration ? "Learning map needs a retry" : "Live AI operation needs a retry",
      detail: mapGeneration
        ? "The live agent did not finish this map in time. Your goal is still here; retry the map generation."
        : "The live agent did not finish this operation in time. You can safely retry it.",
      recoverable: true,
    },
  });
}

function questIdFor(command: OrionCommand): string | undefined {
  return command.type === "select-quest" ? command.input.questId : undefined;
}

export function createOrionSessionStore(options: SessionStoreOptions): OrionSessionStore {
  const listeners = new Set<() => void>();
  const initialSnapshot = parseSnapshot(options.api.getSnapshot());
  const initialCounterfactual = options.transport instanceof LocalOrionTransport ? options.api.getCounterfactual() : undefined;
  let state: OrionSessionState = {
    snapshot: initialSnapshot,
    runtimeStatus: options.runtimeStatus,
    isBootstrapping: true,
    bootstrapStage: "starting",
    pendingCommandCount: 0,
    counterfactual: initialCounterfactual ? { status: "ready", result: initialCounterfactual } : { status: "idle" },
  };
  let snapshotVersion = initialSnapshot.snapshotVersion ?? 0;
  let snapshotMutationSequence = 0;
  let latestAppliedCommandSequence = 0;
  let commandSequence = 0;
  const questSelectionFlights = new Map<string, Promise<Snapshot>>();
  let questSelectionTail: Promise<void> | undefined;
  let counterfactualPromise: Promise<CounterfactualResult> | undefined = initialCounterfactual
    ? Promise.resolve(initialCounterfactual)
    : undefined;

  function notify() {
    listeners.forEach((listener) => listener());
  }

  function update(next: Partial<OrionSessionState>) {
    state = { ...state, ...next };
    notify();
  }

  function applyRecoveredSnapshot(snapshot: Snapshot, requestedAtVersion: number, requestedAtMutation: number, recoverySequence: number): Snapshot {
    const parsed = parseSnapshot(snapshot);
    const recoveredVersion = parsed.snapshotVersion;
    const hasNewerVersion = recoveredVersion !== undefined && recoveredVersion > snapshotVersion;
    const canApplySameVersion = (recoveredVersion === undefined || recoveredVersion >= requestedAtVersion)
      && (recoveredVersion === undefined || recoveredVersion >= snapshotVersion);
    const noNewerAcceptedSnapshot = snapshotMutationSequence === requestedAtMutation && latestAppliedCommandSequence <= recoverySequence;
    if (hasNewerVersion || (canApplySameVersion && noNewerAcceptedSnapshot)) {
      snapshotVersion = recoveredVersion ?? snapshotVersion;
      snapshotMutationSequence += 1;
      counterfactualPromise = undefined;
      update({ snapshot: parsed, counterfactual: { status: "idle" }, error: undefined });
      return parsed;
    }
    return state.snapshot;
  }

  function rebootstrapLatestSnapshot(recoverySequence: number): Promise<Snapshot> {
    const requestedAtVersion = snapshotVersion;
    const requestedAtMutation = snapshotMutationSequence;
    return options.transport.bootstrap().then((snapshot) => applyRecoveredSnapshot(snapshot, requestedAtVersion, requestedAtMutation, recoverySequence));
  }

  function bootstrap() {
    const requestedAtVersion = snapshotVersion;
    const requestedAtMutation = snapshotMutationSequence;
    const bootstrapRequest = options.transport.bootstrap();
    bootstrapRequest.then(
      (snapshot) => {
        if (snapshotVersion === requestedAtVersion && snapshotMutationSequence === requestedAtMutation) {
          const parsed = parseSnapshot(snapshot);
          snapshotVersion = parsed.snapshotVersion ?? snapshotVersion;
          snapshotMutationSequence += 1;
          update({ snapshot: parsed, bootstrapStage: "checking", error: undefined });
        } else {
          update({ bootstrapStage: "checking", error: undefined });
        }

        // Keep startup requests sequential. On Lambda, parallel session,
        // snapshot, and runtime requests can wake separate cold-start paths.
        // The runtime check is cheap, but it should not compete with the
        // session restoration that enables the live workspace.
        options.transport.getRuntimeStatus().then(
          (runtimeStatus) => update({ runtimeStatus, isBootstrapping: false, bootstrapStage: "ready", error: undefined }),
          (error: unknown) => update({ isBootstrapping: false, bootstrapStage: "error", error: errorMessage(error) }),
        );
      },
      (error: unknown) => {
        const message = errorMessage(error);
        const unavailableSnapshot = options.runtimeStatus.runtimeMode === "live" && options.unavailableSnapshot
          ? parseSnapshot({
              ...options.unavailableSnapshot,
              mode: {
                ...options.unavailableSnapshot.mode,
                label: "LIVE BACKEND · UNAVAILABLE",
                description: "The live backend did not return a usable session. No replay or mock content is shown.",
              },
              operation: {
                state: "error",
                label: "Live backend unavailable",
                detail: message,
              },
            })
          : state.snapshot;
        update({ snapshot: unavailableSnapshot, isBootstrapping: false, bootstrapStage: "error", error: message });
      },
    );
  }

  function settlePendingCommand(error?: unknown, suppressError = false) {
    update({
      pendingCommandCount: Math.max(0, state.pendingCommandCount - 1),
      ...(error && !suppressError ? { error: errorMessage(error) } : {}),
    });
  }

  function dispatchNow(command: OrionCommand, pendingAlreadyCounted = false, questRetryCount = 0): Promise<Snapshot> {
    const preparedCommand = withCommandId(command);
    const sequence = ++commandSequence;
    const expectedSnapshotVersion = snapshotVersion;
    if (!pendingAlreadyCounted) {
      update({ pendingCommandCount: state.pendingCommandCount + 1, error: undefined });
    }

    const questId = questIdFor(command);
    return options.transport.dispatch(preparedCommand, { expectedSnapshotVersion }).then(
      (snapshot) => {
        const isStale = sequence < commandSequence;
        const parsed = parseSnapshot(snapshot);
        const responseVersionIsCurrent = parsed.snapshotVersion === undefined || parsed.snapshotVersion >= snapshotVersion;
        if (!isStale && responseVersionIsCurrent) {
          snapshotVersion = parsed.snapshotVersion ?? snapshotVersion + 1;
          snapshotMutationSequence += 1;
          latestAppliedCommandSequence = sequence;
          counterfactualPromise = undefined;
          update({ snapshot: parsed, counterfactual: { status: "idle" } });
        }
        settlePendingCommand();
        return isStale || !responseVersionIsCurrent ? state.snapshot : parsed;
      },
      (error: unknown) => {
        if (!isStaleSnapshotError(error)) {
          const isStale = sequence < commandSequence;
          if (isAgentPollTimeout(error)) {
            return rebootstrapLatestSnapshot(sequence).then(
              (latestSnapshot) => {
                const latestIsTerminal = latestSnapshot.operation.state !== "pending";
                if (!isStale && latestIsTerminal) {
                  settlePendingCommand();
                  return latestSnapshot;
                }
                if (!isStale) {
                  snapshotMutationSequence += 1;
                  update({ snapshot: timeoutSnapshot(state.snapshot, command), counterfactual: { status: "idle" } });
                }
                settlePendingCommand(error, isStale);
                throw error;
              },
              () => {
                if (!isStale) {
                  snapshotMutationSequence += 1;
                  update({ snapshot: timeoutSnapshot(state.snapshot, command), counterfactual: { status: "idle" } });
                }
                settlePendingCommand(error, isStale);
                throw error;
              },
            );
          }
          settlePendingCommand(error, isStale);
          throw error;
        }

        return rebootstrapLatestSnapshot(sequence).then(
          (latestSnapshot) => {
            const isStale = sequence < commandSequence;
            const questSelectionSucceeded = questId !== undefined && latestSnapshot.activeQuestId === questId;
            if (questSelectionSucceeded) {
              settlePendingCommand();
              return latestSnapshot;
            }
            if (questId !== undefined && questRetryCount === 0) {
              const retryCommand: OrionCommand = { ...command, commandId: createCommandId("orion-quest-retry") };
              return dispatchNow(retryCommand, true, 1);
            }
            settlePendingCommand(!isStale ? error : undefined);
            throw error;
          },
          () => {
            const isStale = sequence < commandSequence;
            settlePendingCommand(error, isStale);
            throw error;
          },
        );
      },
    );
  }

  function enqueueQuestSelection(command: OrionCommand, questId: string): Promise<Snapshot> {
    const existingQuestSelection = questSelectionFlights.get(questId);
    if (existingQuestSelection) return existingQuestSelection;

    update({ pendingCommandCount: state.pendingCommandCount + 1, error: undefined });
    const start = () => dispatchNow(command, true);
    const request = questSelectionTail ? questSelectionTail.then(start, start) : start();
    const queueTail = request.then(
      () => undefined,
      () => undefined,
    );
    questSelectionTail = queueTail;
    questSelectionFlights.set(questId, request);
    request.then(
      () => {
        if (questSelectionFlights.get(questId) === request) questSelectionFlights.delete(questId);
        if (questSelectionTail === queueTail) questSelectionTail = undefined;
      },
      () => {
        if (questSelectionFlights.get(questId) === request) questSelectionFlights.delete(questId);
        if (questSelectionTail === queueTail) questSelectionTail = undefined;
      },
    );
    return request;
  }

  const store: OrionSessionStore = {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    setSnapshot(snapshot) {
      const parsed = parseSnapshot(snapshot);
      snapshotVersion = parsed.snapshotVersion ?? snapshotVersion + 1;
      snapshotMutationSequence += 1;
      update({ snapshot: parsed, error: undefined });
    },

    dispatch(command) {
      const questId = questIdFor(command);
      return questId === undefined ? dispatchNow(command) : enqueueQuestSelection(command, questId);
    },

    loadCounterfactual() {
      if (state.counterfactual.status === "ready" && state.counterfactual.result) {
        return counterfactualPromise ?? (counterfactualPromise = Promise.resolve(state.counterfactual.result));
      }
      if (counterfactualPromise) return counterfactualPromise;

      update({ counterfactual: { status: "loading" }, error: undefined });
      counterfactualPromise = options.transport.getCounterfactual().then(
        (result) => {
          counterfactualPromise = undefined;
          update({ counterfactual: { status: "ready", result } });
          return result;
        },
        (error: unknown) => {
          counterfactualPromise = undefined;
          update({ counterfactual: { status: "error", error: errorMessage(error) }, error: errorMessage(error) });
          throw error;
        },
      );
      return counterfactualPromise;
    },
  };

  bootstrap();
  return store;
}
