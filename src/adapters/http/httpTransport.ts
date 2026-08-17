import { z } from "zod";
import { missionSchema, parseSnapshot } from "../../contracts/schemas";
import type { CounterfactualResult, Snapshot } from "../../domain/types";
import {
  createCommandId,
  type DispatchOptions,
  type OrionCommand,
  type ResetSessionResult,
  type OrionTransport,
  type RuntimeStatus,
} from "../../ports/orionTransport";

const runtimeStatusPayloadSchema = z.object({
  data_mode: z.enum(["mock", "live"]).optional(),
  dataMode: z.enum(["mock", "live"]).optional(),
  agent_mode: z.enum(["mock", "live", "unavailable"]).optional(),
  agentMode: z.enum(["mock", "live", "unavailable"]).optional(),
  database_mode: z.enum(["mock", "cockroach", "unknown", "unavailable"]).optional(),
  databaseMode: z.enum(["mock", "cockroach", "unknown", "unavailable"]).optional(),
  vector_mode: z.enum(["simulated", "cockroach", "unknown", "unavailable"]).optional(),
  vectorMode: z.enum(["simulated", "cockroach", "unknown", "unavailable"]).optional(),
  mcp_mode: z.enum(["simulated", "available", "unknown", "unavailable"]).optional(),
  mcpMode: z.enum(["simulated", "available", "unknown", "unavailable"]).optional(),
  artifact_mode: z.enum(["mock", "localstack", "s3", "unknown", "unavailable"]).optional(),
  artifactMode: z.enum(["mock", "localstack", "s3", "unknown", "unavailable"]).optional(),
  inference_provider: z.enum(["bedrock", "bedrock-runtime", "openrouter", "openai-compatible", "mock"]).optional(),
  inferenceProvider: z.enum(["bedrock", "bedrock-runtime", "openrouter", "openai-compatible", "mock"]).optional(),
  model_id: z.string().optional(),
  modelId: z.string().optional(),
  fallback_model_id: z.string().optional(),
  fallbackModelId: z.string().optional(),
  region: z.string().optional(),
  session_mode: z.enum(["local", "signed"]).optional(),
  sessionMode: z.enum(["local", "signed"]).optional(),
}).passthrough().superRefine((value, context) => {
  if (!value.data_mode && !value.dataMode) context.addIssue({ code: "custom", message: "runtime data mode is missing", path: ["data_mode"] });
});

const defaultFetch = globalThis.fetch;
const ORION_SESSION_TOKEN_KEY = "orion.session.token";
const ORION_SESSION_ID_KEY = "orion.session.id";
const DEFAULT_EVALUATION_POLL_INTERVAL_MS = 1_000;
const DEFAULT_EVALUATION_POLL_TIMEOUT_MS = 90_000;
const DEFAULT_EVALUATION_MAX_POLL_ATTEMPTS = 120;
const TRANSIENT_POLL_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

const sessionEnvelopeSchema = z.object({
  sessionId: z.string().min(1),
  sessionToken: z.string().min(1),
  expiresAt: z.string().min(1),
});

const resetSessionResultSchema = z.object({
  status: z.literal("erased"),
  nextSessionRequired: z.literal(true),
  deletedArtifactCount: z.number().int().nonnegative(),
});

const counterfactualSchema = z.object({
  sameSeed: z.string(),
  memoryAvailable: z.boolean(),
  memoryPresent: missionSchema,
  memoryDeleted: missionSchema,
  deletedRecords: z.array(z.string()),
  projectionRebuilt: z.boolean(),
  conclusion: z.string(),
});

const errorEnvelopeSchema = z.union([
  z.object({
    error: z.union([
      z.object({ code: z.string().optional(), message: z.string(), detail: z.string().optional() }).passthrough(),
      z.string(),
    ]),
  }).passthrough(),
  z.object({ detail: z.string() }).passthrough(),
]);

export class HttpOrionResponseError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "HttpOrionResponseError";
  }
}

export interface HttpOrionTransportOptions {
  fetchImpl?: typeof fetch;
  sessionStorage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  evaluationPollIntervalMs?: number;
  evaluationPollTimeoutMs?: number;
  evaluationMaxPollAttempts?: number;
  sleepImpl?: (milliseconds: number) => Promise<void>;
}

function unwrapData(value: unknown): unknown {
  if (typeof value === "object" && value !== null && "data" in value) {
    return (value as { data: unknown }).data;
  }
  return value;
}

function parseJson(text: string): unknown {
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Backend returned invalid JSON.");
  }
}

function errorFromPayload(payload: unknown, status: number): HttpOrionResponseError {
  const parsed = errorEnvelopeSchema.safeParse(payload);
  if (!parsed.success) return new HttpOrionResponseError(`Backend request failed with HTTP ${status}.`, status);
  if ("detail" in parsed.data && typeof parsed.data.detail === "string") return new HttpOrionResponseError(parsed.data.detail, status);
  if (!("error" in parsed.data)) return new HttpOrionResponseError(`Backend request failed with HTTP ${status}.`, status);
  const errorValue: unknown = parsed.data.error;
  if (typeof errorValue === "string") return new HttpOrionResponseError(errorValue, status);
  if (typeof errorValue === "object" && errorValue !== null && "message" in errorValue && typeof errorValue.message === "string") {
    return new HttpOrionResponseError(errorValue.message, status, "code" in errorValue && typeof errorValue.code === "string" ? errorValue.code : undefined);
  }
  return new HttpOrionResponseError(`Backend request failed with HTTP ${status}.`, status);
}

function parseRuntimeStatus(payload: unknown): RuntimeStatus {
  const parsed = runtimeStatusPayloadSchema.parse(unwrapData(payload));
  const fallbackModelId = parsed.fallback_model_id ?? parsed.fallbackModelId;
  return {
    dataMode: parsed.data_mode ?? parsed.dataMode!,
    agentMode: parsed.agent_mode ?? parsed.agentMode ?? "unavailable",
    databaseMode: parsed.database_mode ?? parsed.databaseMode ?? "unknown",
    vectorMode: parsed.vector_mode ?? parsed.vectorMode ?? "unknown",
    mcpMode: parsed.mcp_mode ?? parsed.mcpMode ?? "unknown",
    artifactMode: parsed.artifact_mode ?? parsed.artifactMode ?? "unknown",
    runtimeMode: (parsed.data_mode ?? parsed.dataMode) === "live" ? "live" : "mock",
    transport: "http",
    source: "backend",
    inferenceProvider: parsed.inference_provider ?? parsed.inferenceProvider,
    modelId: parsed.model_id ?? parsed.modelId,
    ...(fallbackModelId ? { fallbackModelId } : {}),
    region: parsed.region,
    sessionMode: parsed.session_mode ?? parsed.sessionMode,
  };
}

function parseCounterfactual(payload: unknown): CounterfactualResult {
  return counterfactualSchema.parse(unwrapData(payload)) as CounterfactualResult;
}

function urlFor(baseUrl: string, path: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return `${base}${path}`;
}

export class HttpOrionTransport implements OrionTransport {
  private readonly fetchImpl: typeof fetch;
  private readonly hasCustomFetch: boolean;
  private readonly sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  private readonly evaluationPollIntervalMs: number;
  private readonly evaluationPollTimeoutMs: number;
  private readonly evaluationMaxPollAttempts: number;
  private readonly sleepImpl: (milliseconds: number) => Promise<void>;
  private sessionToken: string | undefined;
  private sessionRequest: Promise<void> | undefined;

  constructor(
    private readonly baseUrl: string,
    private sessionId: string,
    options: HttpOrionTransportOptions = {},
  ) {
    this.hasCustomFetch = Boolean(options.fetchImpl) || globalThis.fetch !== defaultFetch;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.sessionStorage = options.sessionStorage === undefined
      ? getSessionStorage()
      : options.sessionStorage;
    this.evaluationPollIntervalMs = Math.max(0, options.evaluationPollIntervalMs ?? DEFAULT_EVALUATION_POLL_INTERVAL_MS);
    this.evaluationPollTimeoutMs = Math.max(1, options.evaluationPollTimeoutMs ?? DEFAULT_EVALUATION_POLL_TIMEOUT_MS);
    this.evaluationMaxPollAttempts = Math.max(1, options.evaluationMaxPollAttempts ?? DEFAULT_EVALUATION_MAX_POLL_ATTEMPTS);
    this.sleepImpl = options.sleepImpl ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    const storedSessionId = this.sessionStorage?.getItem(ORION_SESSION_ID_KEY);
    const storedSessionToken = this.sessionStorage?.getItem(ORION_SESSION_TOKEN_KEY);
    if (storedSessionId && storedSessionToken) {
      this.sessionId = storedSessionId;
      this.sessionToken = storedSessionToken;
    }
  }

  async bootstrap(): Promise<Snapshot> {
    await this.ensureSession();
    const payload = await this.request(`/api/v1/sessions/${encodeURIComponent(this.sessionId)}/snapshot`);
    return parseSnapshot(unwrapData(payload));
  }

  private async pollAgentJob(jobId: string, initialDelayMs: number): Promise<Snapshot> {
    const deadline = Date.now() + this.evaluationPollTimeoutMs;
    let delayMs = Math.max(0, initialDelayMs);
    let attempts = 0;

    while (attempts < this.evaluationMaxPollAttempts && Date.now() < deadline) {
      const remainingMs = Math.max(0, deadline - Date.now());
      await this.sleepImpl(Math.min(delayMs, remainingMs));
      if (Date.now() >= deadline) break;
      attempts += 1;

      try {
        const payload = await this.request(`/api/v1/sessions/${encodeURIComponent(this.sessionId)}/evaluations/${encodeURIComponent(jobId)}`);
        const snapshot = parseSnapshot(unwrapData(payload));
        if (snapshot.operation.state !== "pending") return snapshot;
        delayMs = Math.max(0, snapshot.operation.pollAfterMs ?? this.evaluationPollIntervalMs);
      } catch (error) {
        if (!(error instanceof HttpOrionResponseError) || !TRANSIENT_POLL_STATUSES.has(error.status)) throw error;
        // A transient status means the job may still be healthy. Back off without
        // hiding permanent auth, validation, or backend contract failures.
        delayMs = Math.min(Math.max(delayMs * 2, 250), 4_000);
      }
    }

    throw new HttpOrionResponseError("Timed out waiting for the live AI operation to complete.", 408, "EVALUATION_POLL_TIMEOUT");
  }

  async dispatch(command: OrionCommand, options: DispatchOptions = {}): Promise<Snapshot> {
    await this.ensureSession();
    const commandId = command.commandId ?? createCommandId();
    const payload = await this.request(`/api/v1/sessions/${encodeURIComponent(this.sessionId)}/commands`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": commandId,
        "X-Command-Id": commandId,
      },
      body: JSON.stringify({
        commandId,
        type: command.type,
        payload: command.input,
        ...(options.expectedSnapshotVersion === undefined ? {} : { expectedSnapshotVersion: options.expectedSnapshotVersion }),
      }),
    });
    const snapshot = parseSnapshot(unwrapData(payload));
    if (snapshot.operation.state !== "pending" || !snapshot.operation.jobId) return snapshot;
    return this.pollAgentJob(snapshot.operation.jobId, snapshot.operation.pollAfterMs ?? this.evaluationPollIntervalMs);
  }

  async getCounterfactual(): Promise<CounterfactualResult> {
    await this.ensureSession();
    const payload = await this.request(`/api/v1/sessions/${encodeURIComponent(this.sessionId)}/counterfactual`);
    return parseCounterfactual(payload);
  }

  async resetSession(): Promise<ResetSessionResult> {
    await this.ensureSession();
    const payload = await this.request(`/api/v1/sessions/${encodeURIComponent(this.sessionId)}`, {
      method: "DELETE",
    });
    const result = resetSessionResultSchema.parse(unwrapData(payload));
    this.sessionId = "";
    this.sessionToken = undefined;
    this.sessionStorage?.removeItem(ORION_SESSION_ID_KEY);
    this.sessionStorage?.removeItem(ORION_SESSION_TOKEN_KEY);
    return result;
  }

  async getPassport(passportId: string): Promise<unknown> {
    await this.ensureSession();
    return unwrapData(await this.request(`/api/v1/sessions/${encodeURIComponent(this.sessionId)}/passports/${encodeURIComponent(passportId)}`));
  }

  async getRuntimeStatus(): Promise<RuntimeStatus> {
    return parseRuntimeStatus(await this.request("/api/v1/runtime"));
  }

  private async ensureSession(): Promise<void> {
    if (this.sessionId && this.sessionToken) return;
    if (this.sessionRequest) return this.sessionRequest;

    this.sessionRequest = this.createSession().finally(() => {
      this.sessionRequest = undefined;
    });
    return this.sessionRequest;
  }

  private async createSession(): Promise<void> {
    const payload = await this.request("/api/v1/sessions", { method: "POST" }, false);
    const session = sessionEnvelopeSchema.parse(unwrapData(payload));
    this.sessionId = session.sessionId;
    this.sessionToken = session.sessionToken;
    this.sessionStorage?.setItem(ORION_SESSION_ID_KEY, session.sessionId);
    this.sessionStorage?.setItem(ORION_SESSION_TOKEN_KEY, session.sessionToken);
  }

  private async request(path: string, init: RequestInit = {}, includeSessionToken = true): Promise<unknown> {
    if (!this.baseUrl.trim() && !this.hasCustomFetch) {
      throw new HttpOrionResponseError("No live backend URL is configured. Set VITE_ORION_API_BASE_URL or choose replay/mock mode.", 0, "BACKEND_NOT_CONFIGURED");
    }
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    if (includeSessionToken && this.sessionToken) {
      headers.set("X-Orion-Session-Token", this.sessionToken);
    }
    const response = await this.fetchImpl(urlFor(this.baseUrl, path), {
      ...init,
      headers,
    });
    const payload = parseJson(await response.text());
    if (!response.ok) {
      if (includeSessionToken && (response.status === 401 || response.status === 403)) {
        this.sessionId = "";
        this.sessionToken = undefined;
        this.sessionStorage?.removeItem(ORION_SESSION_ID_KEY);
        this.sessionStorage?.removeItem(ORION_SESSION_TOKEN_KEY);
      }
      throw errorFromPayload(payload, response.status);
    }
    return payload;
  }
}

function getSessionStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export { ORION_SESSION_ID_KEY, ORION_SESSION_TOKEN_KEY, parseCounterfactual, parseRuntimeStatus, runtimeStatusPayloadSchema, sessionEnvelopeSchema };
