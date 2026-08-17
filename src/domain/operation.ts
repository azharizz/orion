import type { Snapshot } from "./types";

/**
 * A live snapshot can contain a learner-policy error without the backend being
 * unavailable. Older persisted snapshots do not have `recoverable`, so the
 * unresolved-hypothesis shape is retained as a safe compatibility fallback.
 */
export function isRecoverableOperationError(snapshot: Pick<Snapshot, "operation" | "attempt" | "memoryState">): boolean {
  if (snapshot.operation.state !== "error") return false;
  if (snapshot.operation.recoverable !== undefined) return snapshot.operation.recoverable;
  return snapshot.attempt !== undefined && snapshot.memoryState === "hypothesis";
}

export function isBlockingOperationError(snapshot: Pick<Snapshot, "operation" | "attempt" | "memoryState">): boolean {
  return snapshot.operation.state === "error" && !isRecoverableOperationError(snapshot);
}
