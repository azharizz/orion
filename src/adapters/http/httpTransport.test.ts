import { describe, expect, it } from "vitest";
import { createFixtureSnapshot } from "../mock/mockApi";
import { HttpOrionTransport, ORION_SESSION_TOKEN_KEY } from "./httpTransport";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sessionResponse() {
  return jsonResponse({
    sessionId: "session-live-001",
    sessionToken: "signed-session-token",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

describe("HttpOrionTransport", () => {
  it("parses snapshot envelopes and validates the snapshot through the domain schema", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    snapshot.learningMap = {
      ...snapshot.learningMap,
      metadata: {
        ...snapshot.learningMap.metadata,
        provider: "bedrock",
        modelId: "openai.gpt-5.6-luna",
        region: "us-east-1",
        requestId: "req-orion-test",
        latencyMs: 42,
      }
    };
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async (input) => String(input).endsWith("/api/v1/sessions") ? sessionResponse() : jsonResponse({ data: snapshot }),
      sessionStorage: memoryStorage(),
    });

    await expect(transport.bootstrap()).resolves.toEqual(snapshot);
    expect(snapshot.learningMap.metadata).toMatchObject({
      provider: "bedrock",
      modelId: "openai.gpt-5.6-luna",
      region: "us-east-1",
      requestId: "req-orion-test",
      latencyMs: 42,
    });
  });

  it("sends the command id as an idempotency header and includes the expected version", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    let request: { url: string; init?: RequestInit } | undefined;
    const storage = memoryStorage();
    const transport = new HttpOrionTransport("http://backend.test/", snapshot.sessionId, {
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/api/v1/sessions")) return sessionResponse();
        request = { url: String(input), init };
        return jsonResponse(snapshot);
      },
      sessionStorage: storage,
    });

    await transport.dispatch({ type: "restart", input: {}, commandId: "command-fixed-001" }, { expectedSnapshotVersion: 7 });

    expect(request?.url).toBe("http://backend.test/api/v1/sessions/session-live-001/commands");
    const headers = new Headers(request?.init?.headers);
    expect(headers.get("X-Orion-Session-Token")).toBe("signed-session-token");
    expect(headers.get("Idempotency-Key")).toBe("command-fixed-001");
    expect(headers.get("X-Command-Id")).toBe("command-fixed-001");
    expect(JSON.parse(String(request?.init?.body))).toEqual({
      commandId: "command-fixed-001",
      type: "restart",
      payload: {},
      expectedSnapshotVersion: 7,
    });
  });

  it("polls a pending teach-back evaluation until the backend returns the completed snapshot", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const pendingSnapshot = {
      ...snapshot,
      operation: { state: "pending" as const, label: "Evaluating teach-back", jobId: "evaluation-job-001", pollAfterMs: 1 },
    };
    const completedSnapshot = {
      ...snapshot,
      snapshotVersion: (snapshot.snapshotVersion ?? 0) + 1,
      operation: { state: "success" as const, label: "Teach-back evaluated" },
    };
    const evaluationRequests: string[] = [];
    let evaluationPolls = 0;
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/api/v1/sessions")) return sessionResponse();
        if (url.endsWith("/commands")) return jsonResponse({ data: pendingSnapshot });
        if (url.endsWith("/evaluations/evaluation-job-001")) {
          evaluationRequests.push(url);
          evaluationPolls += 1;
          return jsonResponse({ data: evaluationPolls === 1 ? pendingSnapshot : completedSnapshot });
        }
        throw new Error(`Unexpected request: ${url}`);
      },
      evaluationPollIntervalMs: 0,
      evaluationPollTimeoutMs: 100,
      sleepImpl: async () => undefined,
    });

    await expect(transport.dispatch({ type: "submit-attempt", input: { responseText: "I explained it.", confidence: 3 }, commandId: "command-evaluation-001" })).resolves.toEqual(completedSnapshot);
    expect(evaluationRequests).toHaveLength(2);
  });

  it("polls a pending live learning-map proposal through the same job boundary", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const pendingSnapshot = {
      ...snapshot,
      learningMap: { ...snapshot.learningMap, status: "none" as const, nodes: [], edges: [] },
      operation: { state: "pending" as const, label: "Generating learning map", jobId: "learning-map-job-001", pollAfterMs: 1 },
    };
    const completedSnapshot = {
      ...snapshot,
      operation: { state: "success" as const, label: "Learning map proposed" },
    };
    let polls = 0;
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/api/v1/sessions")) return sessionResponse();
        if (url.endsWith("/commands")) return jsonResponse({ data: pendingSnapshot });
        if (url.endsWith("/evaluations/learning-map-job-001")) {
          polls += 1;
          return jsonResponse({ data: polls === 1 ? pendingSnapshot : completedSnapshot });
        }
        throw new Error(`Unexpected request: ${url}`);
      },
      evaluationPollIntervalMs: 0,
      evaluationPollTimeoutMs: 100,
      sleepImpl: async () => undefined,
    });

    await expect(transport.dispatch({
      type: "propose-learning-map",
      input: { displayName: "Learner", topic: "Photosynthesis", outcome: "explain it", audience: "a peer" },
      commandId: "command-map-001",
    })).resolves.toEqual(completedSnapshot);
    expect(polls).toBe(2);
  });

  it("retries transient evaluation polling failures", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const pendingSnapshot = {
      ...snapshot,
      operation: { state: "pending" as const, label: "Evaluating teach-back", jobId: "evaluation-job-002", pollAfterMs: 1 },
    };
    const completedSnapshot = {
      ...snapshot,
      operation: { state: "success" as const, label: "Teach-back evaluated" },
    };
    let evaluationPolls = 0;
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/api/v1/sessions")) return sessionResponse();
        if (url.endsWith("/commands")) return jsonResponse({ data: pendingSnapshot });
        if (url.endsWith("/evaluations/evaluation-job-002")) {
          evaluationPolls += 1;
          return evaluationPolls === 1
            ? jsonResponse({ detail: "Worker is warming up." }, 503)
            : jsonResponse({ data: completedSnapshot });
        }
        throw new Error(`Unexpected request: ${url}`);
      },
      evaluationPollIntervalMs: 0,
      evaluationPollTimeoutMs: 100,
      sleepImpl: async () => undefined,
    });

    await expect(transport.dispatch({ type: "submit-attempt", input: { responseText: "I explained it.", confidence: 3 }, commandId: "command-evaluation-002" })).resolves.toEqual(completedSnapshot);
    expect(evaluationPolls).toBe(2);
  });

  it("fails with a bounded error when evaluation stays pending", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const pendingSnapshot = {
      ...snapshot,
      operation: { state: "pending" as const, label: "Evaluating teach-back", jobId: "evaluation-job-003", pollAfterMs: 1 },
    };
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/api/v1/sessions")) return sessionResponse();
        if (url.endsWith("/commands") || url.endsWith("/evaluations/evaluation-job-003")) return jsonResponse({ data: pendingSnapshot });
        throw new Error(`Unexpected request: ${url}`);
      },
      evaluationPollIntervalMs: 0,
      evaluationPollTimeoutMs: 1,
      evaluationMaxPollAttempts: 2,
      sleepImpl: async () => undefined,
    });

    await expect(transport.dispatch({ type: "submit-attempt", input: { responseText: "I explained it.", confidence: 3 }, commandId: "command-evaluation-003" })).rejects.toMatchObject({ status: 408, code: "EVALUATION_POLL_TIMEOUT" });
  });

  it("maps backend runtime status into the frontend runtime contract", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async () => jsonResponse({
        data: {
          data_mode: "live",
          agent_mode: "live",
          database_mode: "cockroach",
          vector_mode: "cockroach",
          mcp_mode: "available",
          artifact_mode: "localstack",
        },
      }),
    });

    await expect(transport.getRuntimeStatus()).resolves.toEqual({
      dataMode: "live",
      agentMode: "live",
      databaseMode: "cockroach",
      vectorMode: "cockroach",
      mcpMode: "available",
      artifactMode: "localstack",
      runtimeMode: "live",
      transport: "http",
      source: "backend",
    });
  });

  it("creates one signed session and sends its token on every session-scoped request", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const storage = memoryStorage();
    const requests: Array<{ url: string; method: string; headers: Headers }> = [];
    const transport = new HttpOrionTransport("http://backend.test", "placeholder-session", {
      sessionStorage: storage,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        requests.push({ url, method: init?.method ?? "GET", headers });
        if (url.endsWith("/api/v1/sessions")) return sessionResponse();
        if (url.endsWith("/snapshot")) return jsonResponse(snapshot);
        if (url.endsWith("/counterfactual")) {
          return jsonResponse({
            sameSeed: "same-seed",
            memoryAvailable: false,
            memoryPresent: snapshot.defaultMission,
            memoryDeleted: snapshot.defaultMission,
            deletedRecords: [],
            projectionRebuilt: true,
            conclusion: "No confirmed memory exists.",
          });
        }
        if (url.endsWith("/passports/passport-live-001")) return jsonResponse({ passportId: "passport-live-001" });
        return jsonResponse({ data: {
          data_mode: "live",
          agent_mode: "live",
          database_mode: "cockroach",
          vector_mode: "cockroach",
          mcp_mode: "available",
          artifact_mode: "s3",
        } });
      },
    });

    await transport.bootstrap();
    await transport.getCounterfactual();
    await transport.getPassport("passport-live-001");
    expect(storage.getItem(ORION_SESSION_TOKEN_KEY)).toBe("signed-session-token");
    expect(storage.getItem("orion.session.id")).toBe("session-live-001");

    const sessionRequest = requests.find((request) => request.url.endsWith("/api/v1/sessions"));
    const scopedRequests = requests.filter((request) => !request.url.endsWith("/api/v1/sessions"));
    expect(sessionRequest?.method).toBe("POST");
    expect(sessionRequest?.headers.get("X-Orion-Session-Token")).toBeNull();
    expect(scopedRequests).toHaveLength(3);
    expect(scopedRequests.every((request) => request.headers.get("X-Orion-Session-Token") === "signed-session-token")).toBe(true);
  });

  it("does not retain a rejected token or retry as a local transport", async () => {
    const storage = memoryStorage();
    const transport = new HttpOrionTransport("http://backend.test", "placeholder-session", {
      sessionStorage: storage,
      fetchImpl: async (input) => String(input).endsWith("/api/v1/sessions")
        ? sessionResponse()
        : jsonResponse({ detail: "Session expired." }, 401),
    });

    await expect(transport.bootstrap()).rejects.toMatchObject({ status: 401 });
    expect(storage.getItem(ORION_SESSION_TOKEN_KEY)).toBeNull();
  });

  it("normalizes nullable optional mission fields in counterfactual responses", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const counterfactual = {
      sameSeed: "orion-seed-01",
      memoryAvailable: false,
      memoryPresent: { ...snapshot.defaultMission, memoryReason: null, sourceEventId: null },
      memoryDeleted: { ...snapshot.defaultMission, memoryReason: null, sourceEventId: null },
      deletedRecords: [],
      projectionRebuilt: true,
      conclusion: "No confirmed memory exists in this snapshot.",
    };
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async (input) => String(input).endsWith("/api/v1/sessions") ? sessionResponse() : jsonResponse(counterfactual),
    });

    const result = await transport.getCounterfactual();

    expect(result.memoryPresent.memoryReason).toBeUndefined();
    expect(result.memoryPresent.sourceEventId).toBeUndefined();
    expect(result.memoryDeleted.memoryReason).toBeUndefined();
    expect(result.memoryDeleted.sourceEventId).toBeUndefined();
  });

  it("surfaces structured backend errors without falling back to local data", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async () => jsonResponse({ error: { code: "STALE_SNAPSHOT", message: "Snapshot version is stale." } }, 409),
    });

    await expect(transport.bootstrap()).rejects.toMatchObject({
      status: 409,
      code: "STALE_SNAPSHOT",
      message: "Snapshot version is stale.",
    });
  });

  it("surfaces FastAPI detail errors without falling back to local data", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const transport = new HttpOrionTransport("http://backend.test", snapshot.sessionId, {
      fetchImpl: async () => jsonResponse({ detail: "Live provider is unavailable." }, 503),
    });

    await expect(transport.bootstrap()).rejects.toMatchObject({
      status: 503,
      message: "Live provider is unavailable.",
    });
  });

  it("fails before issuing a relative request when the live URL is missing", async () => {
    const snapshot = createFixtureSnapshot("baseline");
    const transport = new HttpOrionTransport("  ", snapshot.sessionId);

    await expect(transport.bootstrap()).rejects.toMatchObject({
      code: "BACKEND_NOT_CONFIGURED",
      status: 0,
    });
  });
});
