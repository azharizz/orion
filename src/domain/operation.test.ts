import { describe, expect, it } from "vitest";
import { isBlockingOperationError, isRecoverableOperationError } from "./operation";
import type { Snapshot } from "./types";

function snapshotWithOperation(operation: Snapshot["operation"], overrides: Partial<Snapshot> = {}): Pick<Snapshot, "operation" | "attempt" | "memoryState"> {
  return {
    operation,
    attempt: overrides.attempt,
    memoryState: overrides.memoryState ?? "none",
  };
}

describe("operation error classification", () => {
  it("keeps an explicit recoverable domain error actionable", () => {
    const snapshot = snapshotWithOperation(
      { state: "error", label: "Review needed", recoverable: true },
      { attempt: {} as Snapshot["attempt"], memoryState: "hypothesis" },
    );

    expect(isRecoverableOperationError(snapshot)).toBe(true);
    expect(isBlockingOperationError(snapshot)).toBe(false);
  });

  it("recognizes the persisted pre-flag hypothesis snapshot", () => {
    const snapshot = snapshotWithOperation(
      { state: "error", label: "Review the current hypotheses first", detail: "Resolve the current teach-back." },
      { attempt: {} as Snapshot["attempt"], memoryState: "hypothesis" },
    );

    expect(isRecoverableOperationError(snapshot)).toBe(true);
    expect(isBlockingOperationError(snapshot)).toBe(false);
  });

  it("keeps an explicit transport failure blocking", () => {
    const snapshot = snapshotWithOperation(
      { state: "error", label: "Live backend unavailable", recoverable: false },
      { memoryState: "none" },
    );

    expect(isRecoverableOperationError(snapshot)).toBe(false);
    expect(isBlockingOperationError(snapshot)).toBe(true);
  });
});
