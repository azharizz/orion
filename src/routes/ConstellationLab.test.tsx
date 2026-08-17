/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ConstellationLab } from "./ConstellationLab";

let root: Root | undefined;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderLab() {
  const mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  act(() => {
    root?.render(<ConstellationLab />);
  });
  return mount;
}

async function clickButton(mount: HTMLElement, label: string) {
  const button = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  window.localStorage?.clear();
});

describe("constellation lab renderer contract", () => {
  it("discloses a complete default fixture and relationship graph", () => {
    const mount = renderLab();

    expect(mount.querySelector("main.constellation-lab")?.getAttribute("class")).toContain("constellation-lab");
    expect(mount.textContent).toContain("Dataset nodes");
    expect(mount.textContent).toContain("Graph-state nodes");
    expect(mount.textContent).toContain("Dataset relationships");
    expect(mount.textContent).toContain("Graph-state relationships");
    expect(mount.textContent).toContain("Missing nodes");
    expect(mount.textContent).toContain("Missing relationships");
    expect(mount.textContent).toContain("Orphan relationships");
    expect(mount.textContent).toContain("128");
    expect(mount.textContent).toContain("182");
    expect(mount.textContent).toContain("Drag the sky to travel.");
  });

  it("advances and dismisses the first-use guide without changing graph completeness", async () => {
    const mount = renderLab();

    await clickButton(mount, "Next");
    expect(mount.textContent).toContain("Select a star to inspect it.");
    await clickButton(mount, "Next");
    expect(mount.textContent).toContain("Follow a relationship line.");
    await clickButton(mount, "Start exploring");
    expect(mount.textContent).not.toContain("Drag the sky to travel.");
    expect(mount.textContent).toContain("Graph-state nodes");
    expect(mount.textContent).toContain("Missing nodes");
    expect(mount.textContent).toContain("0");
  });

  it("keeps the complete 1,000-node fixture in the shared graph state", async () => {
    const mount = renderLab();
    const fixture = mount.querySelector<HTMLSelectElement>('select[aria-label="Fixture size"]');
    expect(fixture).not.toBeNull();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(fixture!, "1000");
      fixture!.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });

    expect(mount.querySelector(".constellation-graph")?.getAttribute("data-graph-nodes")).toBe("1000");
    expect(mount.querySelector(".constellation-graph")?.getAttribute("data-graph-relationships")).toBe("1427");
    expect(mount.textContent).toContain("1000 glyphs and 1427 relationships");
  });
});
