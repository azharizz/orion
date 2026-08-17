import { describe, expect, it } from "vitest";
import { ReplayOrionApi } from "./replayApi";

describe("deterministic replay boundary", () => {
  it("does not allow interactive mutations", () => {
    const api = new ReplayOrionApi("memory-present");
    const before = api.getSnapshot();
    const after = api.submitAttempt({ responseText: "A new response that replay must not persist.", confidence: 3 });

    expect(after.attempt?.eventId).toBe(before.attempt?.eventId);
    expect(after.operation.state).toBe("error");
    expect(after.operation.label).toBe("Replay is read-only");
  });

  it("only exposes eligible memory to the counterfactual view", () => {
    expect(new ReplayOrionApi("dismissed").getCounterfactual().memoryAvailable).toBe(false);
    expect(new ReplayOrionApi("memory-present").getCounterfactual().memoryAvailable).toBe(true);
    expect(new ReplayOrionApi("counterfactual").getCounterfactual().memoryAvailable).toBe(true);
  });
});
