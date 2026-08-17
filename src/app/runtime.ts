import type { ReplayScenario, RuntimeMode, Snapshot } from "../domain/types";
import type { OrionApi } from "../ports/orionApi";
import type { OrionTransport, RuntimeStatus } from "../ports/orionTransport";
import { createMockApi } from "../adapters/mock/mockApi";
import { createReplayApi } from "../adapters/replay/replayApi";
import { HttpOrionApi } from "../adapters/http/httpApi";
import { HttpOrionTransport } from "../adapters/http/httpTransport";
import { createLocalTransport } from "../ports/orionTransport";

const scenarios: ReplayScenario[] = ["baseline", "memory-present", "repaired", "dismissed", "counterfactual", "artifact-failure", "large-galaxy"];
const LIVE_UNAVAILABLE_SESSION_ID = "orion-session-001";
const LIVE_UNAVAILABLE_CONCEPT_ID = "live-unavailable-concept";
const LIVE_UNAVAILABLE_MISSION_ID = "live-unavailable-mission";

function isScenario(value: string | null): value is ReplayScenario {
  return value !== null && scenarios.includes(value as ReplayScenario);
}

function scenarioFromLocation(params: URLSearchParams): ReplayScenario {
  const requestedScenario = params.get("scenario");
  if (isScenario(requestedScenario)) return requestedScenario;

  return "baseline";
}

export function runtimeFromLocation(location: Location = window.location): { mode: RuntimeMode; scenario: ReplayScenario; reset: boolean; setup: boolean } {
  const params = new URLSearchParams(location.search);
  const envMode = import.meta.env.VITE_ORION_MODE as string | undefined;
  const requestedMode = params.get("mode") ?? envMode ?? "replay";
  const mode: RuntimeMode = requestedMode === "live" || requestedMode === "mock" ? requestedMode : "replay";
  return {
    mode,
    scenario: scenarioFromLocation(params),
    reset: params.get("reset") === "1",
    setup: mode === "mock" && (params.get("panel") === null) && location.pathname === "/app",
  };
}

export function createRuntimeApi(location: Location = window.location): OrionApi {
  return createRuntimeBindings(location).api;
}

function localRuntimeStatus(mode: RuntimeMode): RuntimeStatus {
  return {
    dataMode: "mock",
    agentMode: mode === "replay" ? "mock" : mode,
    databaseMode: "mock",
    vectorMode: "simulated",
    mcpMode: "simulated",
    artifactMode: "mock",
    runtimeMode: mode,
    transport: "local",
    source: "local",
  };
}

export function createUnavailableLiveSnapshot(): Snapshot {
  const mission = {
    missionId: LIVE_UNAVAILABLE_MISSION_ID,
    conceptId: LIVE_UNAVAILABLE_CONCEPT_ID,
    kind: "initial" as const,
    title: "Live mission unavailable",
    prompt: "Connect Orion to the live backend to load a learning mission.",
    audience: "live_learner",
    audienceLabel: "Live learner",
    timeLimitSeconds: 60,
    requiredMoves: [],
    scaffold: "No local mission is shown in live mode.",
    changedFields: [],
  };
  const adaptedMission = {
    ...mission,
    missionId: "live-unavailable-transfer",
    kind: "counterexample" as const,
  };
  const goal = {
    topic: "Live goal unavailable",
    outcome: "Live goal unavailable",
    audience: "Live learner",
    background: "",
  };

  return {
    mode: {
      mode: "live",
      label: "LIVE BACKEND · UNAVAILABLE",
      description: "No live session snapshot is available. No replay or mock content is shown.",
      scenario: "baseline",
      source: "backend",
    },
    concept: {
      conceptId: LIVE_UNAVAILABLE_CONCEPT_ID,
      title: "Live concept unavailable",
      family: "Live backend",
      description: "Connect Orion to load the learner's live concept.",
      sourceNote: "No local fixture is used in live mode.",
      rubricVersion: "unavailable",
      allowedMoves: [],
    },
    currentMission: mission,
    defaultMission: mission,
    adaptedMission,
    sessionId: LIVE_UNAVAILABLE_SESSION_ID,
    learnerId: "live-learner-unavailable",
    restartCount: 0,
    snapshotVersion: 0,
    learningMap: {
      mapId: "live-unavailable-map",
      revision: 0,
      status: "none",
      goal,
      starterMission: mission,
      quests: [],
      nodes: [],
      edges: [],
      metadata: {
        proposalId: "live-unavailable-proposal",
        mode: "live",
        sourceRefs: [],
        sourceEventIds: [],
        confidence: 0,
        approvalState: "rejected",
        source: "live-agent",
        agentVersion: "unavailable",
        rubricVersion: "unavailable",
      },
    },
    nodeProposals: [],
    agentMode: "live",
    memoryTrace: {
      traceId: "live-unavailable-trace",
      retrievedAt: "1970-01-01T00:00:00.000Z",
      source: "none",
      relationalLookup: "No live snapshot retrieved.",
      vectorLookup: "No live snapshot retrieved.",
      toolCalls: [],
      candidates: [],
    },
    intervention: {
      interventionId: "live-unavailable-intervention",
      gapId: "live-unavailable-gap",
      type: "counterexample_and_peer_question",
      title: "Waiting for the live session",
      prompt: "Connect Orion to load the next practice step.",
      peerQuestion: "No live question is available.",
      version: "unavailable",
      outcome: "pending",
    },
    operation: {
      state: "error",
      label: "Live backend unavailable",
      detail: "No live session snapshot has been loaded.",
    },
    memoryState: "none",
    eventLog: [{ id: "live-connection", label: "Connect", detail: "Waiting for a live backend snapshot.", state: "current" }],
  };
}

export interface RuntimeBindings {
  api: OrionApi;
  transport: OrionTransport;
  runtimeStatus: RuntimeStatus;
  unavailableSnapshot?: Snapshot;
}

export function createRuntimeBindings(location: Location = window.location): RuntimeBindings {
  const runtime = runtimeFromLocation(location);
  if (runtime.mode === "mock") {
    const api = createMockApi({ reset: runtime.reset, scenario: runtime.scenario, setup: runtime.setup });
    const runtimeStatus = localRuntimeStatus(runtime.mode);
    return { api, runtimeStatus, transport: createLocalTransport(api, runtimeStatus) };
  }
  if (runtime.mode === "live") {
    const unavailableSnapshot = createUnavailableLiveSnapshot();
    const baseUrl = import.meta.env.VITE_ORION_API_BASE_URL ?? "";
    const api = new HttpOrionApi(baseUrl, unavailableSnapshot);
    const runtimeStatus: RuntimeStatus = {
      dataMode: "live",
      agentMode: "live",
      databaseMode: "unknown",
      vectorMode: "unknown",
      mcpMode: "unknown",
      artifactMode: "unknown",
      runtimeMode: "live",
      transport: "http",
      source: "backend",
    };
    return { api, runtimeStatus, transport: new HttpOrionTransport(baseUrl, unavailableSnapshot.sessionId), unavailableSnapshot };
  }
  const api = createReplayApi(runtime.scenario);
  const runtimeStatus = localRuntimeStatus(runtime.mode);
  return { api, runtimeStatus, transport: createLocalTransport(api, runtimeStatus) };
}
