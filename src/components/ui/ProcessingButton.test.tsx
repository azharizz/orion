/** @vitest-environment jsdom */

import { Save } from "lucide-react";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessingButton, ProcessingFeedback } from "./ProcessingButton";

let root: Root | undefined;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(element: ReactElement) {
  const mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  act(() => {
    root?.render(element);
  });
  return mount;
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("ProcessingButton", () => {
  it("keeps the idle button native and uses the supplied Orion icon", () => {
    const onClick = vi.fn();
    const mount = render(<ProcessingButton icon={<Save size={15} />} onClick={onClick}>Save hypothesis</ProcessingButton>);
    const button = mount.querySelector<HTMLButtonElement>("button");

    expect(button?.textContent).toContain("Save hypothesis");
    expect(button?.querySelector("svg")).not.toBeNull();
    expect(button?.disabled).toBe(false);
    expect(button?.getAttribute("aria-busy")).toBe("false");
    expect(mount.querySelector('[role="status"]')).toBeNull();

    act(() => button?.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("announces busy work, disables duplicate activation, and links the status to the button", () => {
    const mount = render(
      <ProcessingButton busy busyLabel="Saving hypothesis…" statusText="Saving your hypothesis…" aria-describedby="hypothesis-help">
        Save hypothesis
      </ProcessingButton>,
    );
    const button = mount.querySelector<HTMLButtonElement>("button");
    const status = mount.querySelector<HTMLElement>('[role="status"]');

    expect(button?.textContent).toContain("Saving hypothesis…");
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute("aria-busy")).toBe("true");
    expect(button?.getAttribute("aria-label")).toBe("Saving hypothesis…");
    expect(button?.getAttribute("aria-describedby")).toContain("hypothesis-help");
    expect(button?.getAttribute("aria-describedby")).toContain(status?.id ?? "missing-status-id");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("aria-busy")).toBe("true");
    expect(status?.textContent).toContain("Saving your hypothesis…");
    expect(mount.querySelector(".processing-button__spinner")).not.toBeNull();
    expect(mount.querySelector('[role="progressbar"]')).not.toBeNull();
  });

  it("exposes determinate progress with an accessible value and label", () => {
    const mount = render(
      <ProcessingButton busy progress={67.4} progressLabel="Saving evidence — 67 percent" statusText="Saving evidence…">
        Save evidence
      </ProcessingButton>,
    );
    const progress = mount.querySelector<HTMLElement>('[role="progressbar"]');

    expect(progress?.getAttribute("aria-valuenow")).toBe("67");
    expect(progress?.getAttribute("aria-valuemin")).toBe("0");
    expect(progress?.getAttribute("aria-valuemax")).toBe("100");
    expect(progress?.getAttribute("aria-valuetext")).toBe("Saving evidence — 67 percent");
    expect(progress?.getAttribute("aria-label")).toBe("Saving evidence — 67 percent");
    expect(mount.querySelector<HTMLElement>(".processing-feedback__progress-fill")?.getAttribute("style")).toContain("width: 67.4%");
  });

  it("supports a standalone indeterminate feedback message", () => {
    const mount = render(<ProcessingFeedback busy statusText="Waking the Orion backend…" />);
    const status = mount.querySelector<HTMLElement>('[role="status"]');
    const progress = mount.querySelector<HTMLElement>('[role="progressbar"]');

    expect(status?.textContent).toContain("Waking the Orion backend…");
    expect(progress?.getAttribute("aria-label")).toBe("Processing progress");
    expect(progress?.hasAttribute("aria-valuenow")).toBe(false);
    expect(mount.querySelector(".processing-feedback__progress-fill--indeterminate")).not.toBeNull();
  });
});
