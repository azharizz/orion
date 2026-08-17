/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { TeachBackResult } from "./TeachBackResult";

let root: Root | undefined;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderResult(status: "accepted" | "needs_revision" | "uncertain" = "needs_revision") {
  const mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  act(() => {
    root?.render(
      <TeachBackResult
        agentProposalConfidence={0.74}
        evaluationResult={{
          scorePercent: status === "accepted" ? 100 : status === "uncertain" ? 25 : 50,
          status,
          summary: status === "accepted" ? "3 of 3 required moves are present (100% rubric score)." : "1 of 3 required moves are present (50% rubric score).",
          nextMove: status === "accepted" ? null : "Name the evidence",
        }}
        learnerConfidence={4}
      />,
    );
  });
  return mount;
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("TeachBackResult", () => {
  it("separates rubric, learner, and agent confidence signals", () => {
    const mount = renderResult();

    expect(mount.textContent).toContain("Orion rubric score");
    expect(mount.textContent).toContain("50%");
    expect(mount.textContent).toContain("Learner confidence");
    expect(mount.textContent).toContain("4/5");
    expect(mount.textContent).toContain("Agent proposal confidence");
    expect(mount.textContent).toContain("74%");
    expect(mount.textContent).toContain("Model signal · not a mastery score");
  });

  it("makes a revision result actionable without implying memory approval", () => {
    const mount = renderResult("needs_revision");

    expect(mount.textContent).toContain("Needs revision");
    expect(mount.textContent).toContain("Next move");
    expect(mount.textContent).toContain("Name the evidence");
    expect(mount.textContent).not.toContain("Memory approved");
  });

  it("makes a complete result explicit without creating another gap", () => {
    const mount = renderResult("accepted");

    expect(mount.textContent).toContain("Accepted");
    expect(mount.textContent).toContain("100%");
    expect(mount.textContent).toContain("No practice gap or extra star was created.");
  });

  it("labels an uncertain provider signal without treating it as mastery", () => {
    const mount = renderResult("uncertain");

    expect(mount.textContent).toContain("Uncertain");
    expect(mount.textContent).toContain("25%");
    expect(mount.textContent).toContain("Model signal · not a mastery score");
  });
});
