/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { createMockApi } from "../adapters/mock/mockApi";
import App from "./App";

let root: Root | undefined;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderAt(path: string) {
  window.history.replaceState({}, "", path);
  const mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  act(() => {
    root?.render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    );
  });
  return mount;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

function setFieldValue(element: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function setInputValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function configureLocalGoal(mount: HTMLElement) {
  const displayName = mount.querySelector<HTMLInputElement>("#goal-display-name");
  const topic = mount.querySelector<HTMLInputElement>("#goal-topic");
  const outcome = mount.querySelector<HTMLInputElement>("#goal-outcome");
  const audience = mount.querySelector<HTMLInputElement>("#goal-audience");
  expect(displayName).not.toBeNull();
  expect(topic).not.toBeNull();
  expect(outcome).not.toBeNull();
  expect(audience).not.toBeNull();
  act(() => {
    setInputValue(displayName!, "Azhar");
    setInputValue(topic!, "Rainfall patterns");
    setInputValue(outcome!, "explain shared factors with evidence");
    setInputValue(audience!, "a curious beginner");
  });
  const generate = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Generate learning map"));
  expect(generate).toBeDefined();
  await click(generate!);
  const approve = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Approve this map"));
  expect(approve).toBeDefined();
  await click(approve!);
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  window.localStorage?.clear();
  window.history.replaceState({}, "", "/");
});

describe("Orion route and accessibility contract", () => {
  it("uses the Orion book art as the landing brand icon", async () => {
    const previousMatchMedia = window.matchMedia;
    const previousGetContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, media: "", onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }) });
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => null });
    try {
      const mount = renderAt("/");
      await act(async () => { await Promise.resolve(); });

      expect(mount.querySelector(".landing-brand-art.book-art")).not.toBeNull();
      expect(mount.querySelector(".landing-brand-art")?.getAttribute("aria-hidden")).toBe("true");
      expect(mount.textContent).toContain("Orion");
    } finally {
      Object.defineProperty(window, "matchMedia", { configurable: true, value: previousMatchMedia });
      Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: previousGetContext });
    }
  });

  it("passes the automated WCAG A/AA audit on the workspace shell", async () => {
    const mount = renderAt("/app?mode=replay&scenario=baseline");
    let results: axe.AxeResults | undefined;
    await act(async () => {
      results = await axe.run(mount, {
        rules: { "color-contrast": { enabled: false } },
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
      });
    });

    expect(results).toBeDefined();
    expect(results!.violations).toEqual([]);
  });

  it("keeps the full-screen workspace named and exposes one overlay rail", async () => {
    const mount = renderAt("/app?mode=replay&scenario=baseline&panel=home");

    expect(mount.querySelector("main.constellation-workspace")?.getAttribute("aria-label")).toBe("Memory constellation workspace");
    expect(mount.querySelector(".constellation-workspace__brand-art.book-art")).not.toBeNull();
    expect(mount.querySelector(".app-sidebar")).toBeNull();
    expect(mount.querySelector(".app-header")).toBeNull();
    expect(mount.querySelector("nav[aria-label=\"Memory constellation panels\"]")).not.toBeNull();
    expect(mount.textContent).toContain("View quest details");
    const railLabels = [...mount.querySelectorAll<HTMLButtonElement>("nav[aria-label=\"Memory constellation panels\"] > button")].map((button) => button.textContent?.trim());
    expect(railLabels).toEqual(["Now", "Teach-back", "More"]);
    expect(railLabels).not.toContain("Evidence");
    expect(railLabels).not.toContain("Retrieve memory");

    const practice = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Teach-back");
    expect(practice).toBeDefined();
    await click(practice!);

    expect(window.location.pathname).toBe("/app");
    expect(window.location.search).toContain("panel=mission");
    expect(mount.querySelector("[role=\"dialog\"] h1")?.textContent).toContain("Teach it like");
  });

  it("shows a state-derived full-screen constellation and readable overlays", async () => {
    const mount = renderAt("/app?mode=replay&scenario=baseline&panel=home");

    expect(mount.querySelector(".constellation-graph__flow")).not.toBeNull();
    expect(mount.querySelectorAll(".constellation-graph__glyph").length).toBeGreaterThan(5);
    expect(Number(mount.querySelector(".constellation-graph")?.getAttribute("data-graph-relationships"))).toBeGreaterThan(4);
    expect(mount.querySelector(".constellation-graph__controls")).not.toBeNull();
    expect(mount.querySelector(".learning-constellation__minimap")).toBeNull();
    expect(Number(mount.querySelector(".constellation-graph")?.getAttribute("data-graph-nodes"))).toBeGreaterThan(5);

    const more = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.getAttribute("aria-label") === "More workspace panels");
    expect(more).toBeDefined();
    await click(more!);
    const docs = mount.querySelector<HTMLAnchorElement>('a[href="/docs/index.html"]');
    expect(docs?.textContent?.trim()).toBe("Docs");
    expect(docs?.getAttribute("aria-label")).toBe("Open Orion documentation");
    expect(docs?.target).toBe("_blank");
    const text = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Graph in words");
    expect(text).toBeDefined();
    await click(text!);
    expect(mount.querySelector("[role=\"dialog\"] h1")?.textContent).toContain("Read the constellation as text");
    expect(mount.textContent).toContain("Explain the idea");
    expect(mount.textContent).toContain("Twin galaxy portal");
    expect(mount.textContent).toContain("approved plan");

    const closeText = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.getAttribute("aria-label") === "Close Graph in words panel");
    expect(closeText).toBeDefined();
    await click(closeText!);
    const details = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "View quest details");
    expect(details).toBeDefined();
    await click(details!);
    expect(window.location.search).toContain("panel=mission");
    expect(mount.querySelector("form.teach-back-form")).toBeNull();
  });

  it("guides first-time map use and searches without changing the graph", async () => {
    const mount = renderAt("/app?mode=replay&scenario=baseline&panel=home");

    expect(mount.textContent).toContain("Drag the sky to travel.");
    const next = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Next");
    expect(next).toBeDefined();
    await click(next!);
    expect(mount.textContent).toContain("Select a star to inspect it.");
    const back = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Back");
    expect(back).toBeDefined();
    await click(back!);
    const skip = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Skip");
    expect(skip).toBeDefined();
    await click(skip!);
    expect(mount.textContent).not.toContain("Drag the sky to travel.");

    const replay = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Replay guide");
    expect(replay).toBeDefined();
    await click(replay!);
    expect(mount.textContent).toContain("Drag the sky to travel.");
    await click([...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Skip")!);

    const search = mount.querySelector<HTMLInputElement>("#workspace-map-search");
    expect(search).not.toBeNull();
    act(() => setInputValue(search!, "Twin galaxy portal"));
    const result = mount.querySelector<HTMLButtonElement>(".constellation-workspace__map-results button");
    expect(result?.textContent).toContain("Twin galaxy portal");
    await click(result!);
    expect(mount.querySelector(".constellation-workspace__inspector strong")?.textContent).toBe("Twin galaxy portal");
    expect(Number(mount.querySelector(".constellation-graph")?.getAttribute("data-graph-nodes"))).toBeGreaterThan(5);
  });

  it("routes a selected node's explicit action to its workspace panel", async () => {
    const mount = renderAt("/app?mode=replay&scenario=baseline&panel=home");
    const mission = mount.querySelector<HTMLButtonElement>('.constellation-graph__glyph[aria-label*="Mission planet"]');
    expect(mission).not.toBeNull();
    await click(mission!);

    const details = mount.querySelector<HTMLButtonElement>(".constellation-workspace__inspector-actions button");
    expect(details?.textContent).toContain("View quest details");
    await click(details!);
    expect(window.location.search).toContain("panel=mission");
    expect(mount.querySelector("form.teach-back-form")).toBeNull();
  });

  it("keeps quest details viewable even when starting the quest is unavailable", async () => {
    const mount = renderAt("/app?mode=replay&scenario=baseline&panel=home");
    const quest = mount.querySelector<HTMLButtonElement>('.constellation-graph__glyph[aria-label*="Next quest: Explain the idea"]');
    expect(quest).not.toBeNull();
    await click(quest!);

    const details = mount.querySelector<HTMLButtonElement>(".constellation-workspace__inspector-actions button");
    expect(details?.textContent).toContain("View quest details");
    await click(details!);

    expect(window.location.search).toContain("panel=mission");
    expect(mount.querySelector(".constellation-workspace__mission-summary")).not.toBeNull();
    expect(mount.querySelector("form.teach-back-form")).toBeNull();
    const begin = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Begin teach-back");
    expect(begin).toBeDefined();
    await click(begin!);
    expect(mount.querySelector("form.teach-back-form")).toBeNull();
  });

  it("opens Teach Back with the selected quest after selection succeeds", async () => {
    const mount = renderAt("/app?mode=mock&reset=1");
    await configureLocalGoal(mount);
    const quest = mount.querySelector<HTMLButtonElement>('.constellation-graph__glyph[aria-label*="Next quest: Make it concrete"]');
    expect(quest).not.toBeNull();
    await click(quest!);

    const details = mount.querySelector<HTMLButtonElement>(".constellation-workspace__inspector-actions button");
    expect(details?.textContent).toContain("View quest details");
    await click(details!);

    expect(window.location.search).toContain("panel=mission");
    expect(mount.querySelector(".constellation-workspace__mission-summary")?.getAttribute("data-quest-id")).toContain("-example");
    expect(mount.querySelector("form.teach-back-form")).toBeNull();
    const begin = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Begin teach-back");
    expect(begin).toBeDefined();
    await click(begin!);
    expect(mount.querySelector("form.teach-back-form")).not.toBeNull();
  });

  it("opens the selected quest preview from the rail without starting it", async () => {
    const mount = renderAt("/app?mode=mock&reset=1");
    await configureLocalGoal(mount);
    const quest = mount.querySelector<HTMLButtonElement>('.constellation-graph__glyph[aria-label*="Next quest: Test with evidence"]');
    expect(quest).not.toBeNull();
    await click(quest!);

    const railTeachBack = mount.querySelector<HTMLButtonElement>('nav[aria-label="Memory constellation panels"] button[aria-label="Teach-back"]');
    expect(railTeachBack).not.toBeNull();
    await click(railTeachBack!);

    expect(mount.querySelector(".constellation-workspace__mission-summary")?.getAttribute("data-quest-id")).toContain("-evidence");
    expect(mount.querySelector("form.teach-back-form")).toBeNull();
    expect(mount.textContent).toContain("Preview · not started");
  });

  it("starts a first-run goal, reviews a bounded map proposal, and approves it", async () => {
    const mount = renderAt("/app?mode=mock&reset=1");

    expect(mount.textContent).toContain("Give the constellation a reason to exist.");
    const displayName = mount.querySelector<HTMLInputElement>("#goal-display-name");
    const topic = mount.querySelector<HTMLInputElement>("#goal-topic");
    const outcome = mount.querySelector<HTMLInputElement>("#goal-outcome");
    const audience = mount.querySelector<HTMLInputElement>("#goal-audience");
    expect(displayName).not.toBeNull();
    expect(topic).not.toBeNull();
    expect(outcome).not.toBeNull();
    expect(audience).not.toBeNull();
    act(() => {
      setInputValue(displayName!, "Azhar");
      setInputValue(topic!, "Photosynthesis");
      setInputValue(outcome!, "explain the energy conversion with evidence");
      setInputValue(audience!, "a curious beginner");
    });
    const generate = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Generate learning map"));
    expect(generate).toBeDefined();
    await click(generate!);

    expect(mount.textContent).toContain("Shape the first learning map.");
    expect(mount.textContent).toContain("6 proposed nodes");
    const renameFields = mount.querySelectorAll<HTMLInputElement>(".constellation-workspace__proposal-nodes input");
    expect(renameFields).toHaveLength(6);
    act(() => setInputValue(renameFields[0], "Explain photosynthesis clearly"));
    const removeNode = mount.querySelector<HTMLButtonElement>(".constellation-workspace__proposal-remove");
    expect(removeNode).not.toBeNull();
    await click(removeNode!);
    await act(async () => { await new Promise<void>((resolve) => window.setTimeout(resolve, 0)); });
    expect(mount.querySelectorAll<HTMLInputElement>(".constellation-workspace__proposal-nodes input")).toHaveLength(5);
    const approve = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Approve this map"));
    expect(approve).toBeDefined();
    await click(approve!);

    expect(mount.textContent).toContain("Map / 9 nodes");
    expect(mount.textContent).not.toContain("Shape the first learning map.");
    expect(mount.querySelector(".constellation-workspace__onboarding-card")).toBeNull();
    expect(Number(mount.querySelector(".constellation-graph")?.getAttribute("data-graph-nodes"))).toBeGreaterThan(5);
    expect(mount.textContent).toContain("map approved");
  });

  it("shows live map-generation progress and blocks duplicate submissions", async () => {
    const originalFetch = globalThis.fetch;
    const backendApi = createMockApi({ reset: true, setup: true });
    const initial = backendApi.getSnapshot();
    const proposed = backendApi.proposeLearningMap({
      displayName: "Azhar",
      topic: "Photosynthesis",
      outcome: "explain the energy conversion with evidence",
      audience: "a curious beginner",
      background: "",
    });
    let resolveCommand: ((response: Response) => void) | undefined;
    const commandResponse = new Promise<Response>((resolve) => { resolveCommand = resolve; });
    const jsonResponse = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" }, status: 200 });

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/runtime")) return jsonResponse({ data_mode: "live", agent_mode: "live", database_mode: "cockroach", vector_mode: "cockroach", mcp_mode: "available", artifact_mode: "localstack" });
      if (url.endsWith("/api/v1/sessions")) return jsonResponse({ sessionId: "session-live-001", sessionToken: "signed-session-token", expiresAt: "2099-01-01T00:00:00.000Z" });
      if (init?.method === "POST") return commandResponse;
      return jsonResponse(initial);
    }) as typeof fetch;

    try {
      const mount = renderAt("/app?mode=live&reset=1");
      await act(async () => { await Promise.resolve(); });
      const topic = mount.querySelector<HTMLInputElement>("#goal-topic");
      const displayName = mount.querySelector<HTMLInputElement>("#goal-display-name");
      const outcome = mount.querySelector<HTMLInputElement>("#goal-outcome");
      const audience = mount.querySelector<HTMLInputElement>("#goal-audience");
      expect(topic).not.toBeNull();
      expect(displayName).not.toBeNull();
      expect(outcome).not.toBeNull();
      expect(audience).not.toBeNull();
      act(() => {
        setInputValue(displayName!, "Azhar");
        setInputValue(topic!, "Photosynthesis");
        setInputValue(outcome!, "explain the energy conversion with evidence");
        setInputValue(audience!, "a curious beginner");
      });
      const generate = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Generate learning map"));
      expect(generate).toBeDefined();
      await act(async () => {
        generate!.click();
        await Promise.resolve();
      });

      expect(generate!.disabled).toBe(true);
      expect(generate!.textContent).toContain("Generating map");
      expect(mount.querySelector(".constellation-workspace__onboarding-card")?.getAttribute("aria-busy")).toBe("true");
      expect(mount.querySelector(".processing-feedback")?.textContent).toContain("shaping your first map");
      expect(generate!.getAttribute("aria-busy")).toBe("true");
      expect(mount.querySelector('[role="progressbar"]')).not.toBeNull();

      resolveCommand?.(jsonResponse(proposed));
      await act(async () => { await commandResponse; });
      expect(mount.textContent).toContain("Shape the first learning map.");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("explains live startup stages and avoids a parallel runtime probe", async () => {
    const originalFetch = globalThis.fetch;
    const backendApi = createMockApi({ reset: true, setup: true });
    const liveSnapshot = backendApi.getSnapshot();
    liveSnapshot.mode = { ...liveSnapshot.mode, mode: "live", label: "LIVE BACKEND", source: "backend" };
    liveSnapshot.agentMode = "live";
    const snapshotResponse = new Promise<Response>((resolve) => {
      (globalThis as typeof globalThis & { resolveLiveSnapshot?: (response: Response) => void }).resolveLiveSnapshot = resolve;
    });
    const runtimeResponse = new Promise<Response>((resolve) => {
      (globalThis as typeof globalThis & { resolveLiveRuntime?: (response: Response) => void }).resolveLiveRuntime = resolve;
    });
    const events: string[] = [];
    const jsonResponse = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" }, status: 200 });

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/sessions")) {
        events.push("session");
        return jsonResponse({ sessionId: "session-live-001", sessionToken: "signed-session-token", expiresAt: "2099-01-01T00:00:00.000Z" });
      }
      if (url.endsWith("/runtime")) {
        events.push("runtime");
        return runtimeResponse;
      }
      if (init?.method === "POST") return jsonResponse(backendApi.getSnapshot());
      events.push("snapshot");
      return snapshotResponse;
    }) as typeof fetch;

    try {
      window.sessionStorage.clear();
      const mount = renderAt("/app?mode=live&reset=1");
      expect(mount.textContent).toContain("The Lambda backend may be waking from standby (a cold start)");
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(events).toEqual(["session", "snapshot"]);

      (globalThis as typeof globalThis & { resolveLiveSnapshot?: (response: Response) => void }).resolveLiveSnapshot?.(jsonResponse(liveSnapshot));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mount.textContent).toContain("Your signed session is open.");
      expect(events).toEqual(["session", "snapshot", "runtime"]);

      (globalThis as typeof globalThis & { resolveLiveRuntime?: (response: Response) => void }).resolveLiveRuntime?.(jsonResponse({ data_mode: "live", agent_mode: "live", database_mode: "cockroach", vector_mode: "cockroach", mcp_mode: "available", artifact_mode: "s3", inference_provider: "openrouter", model_id: "deepseek/deepseek-v4-flash-0731" }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mount.textContent).not.toContain("Your signed session is open.");
    } finally {
      delete (globalThis as typeof globalThis & { resolveLiveSnapshot?: unknown }).resolveLiveSnapshot;
      delete (globalThis as typeof globalThis & { resolveLiveRuntime?: unknown }).resolveLiveRuntime;
      window.sessionStorage.clear();
      globalThis.fetch = originalFetch;
    }
  });

  it("covers the local mock journey through confirmation and retrieval", async () => {
    const mount = renderAt("/app/mission?mode=mock&reset=1");
    await configureLocalGoal(mount);
    const begin = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Begin teach-back");
    expect(begin).toBeDefined();
    await click(begin!);
    const response = mount.querySelector<HTMLTextAreaElement>("#workspace-response");
    expect(response).not.toBeNull();

    act(() => {
      setFieldValue(response!, "They are correlated, but rainy weather affects both events and I would compare rainy and dry days.");
    });
    const submit = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Submit teach-back"));
    expect(submit).toBeDefined();
    await click(submit!);

    expect(window.location.pathname).toBe("/app");
    expect(window.location.search).toContain("panel=review");
    const hypothesis = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Use this hypothesis"));
    expect(hypothesis).toBeDefined();
    await click(hypothesis!);
    expect(mount.querySelector(".workspace-decision-card h2")?.textContent).toBe("Add an evidence check");

    const confirm = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Confirm gap"));
    expect(confirm).toBeDefined();
    await click(confirm!);
    expect(window.location.pathname).toBe("/app");
    expect(window.location.search).toContain("panel=return");

    const restart = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Restart and retrieve"));
    expect(restart).toBeDefined();
    await click(restart!);
    expect(mount.textContent).toContain("Memory present. Motion changed.");
    expect(mount.textContent).toContain("Retrieved from an earlier attempt.");
    expect(mount.textContent).toContain("Open current mission");
    expect(mount.textContent).toContain("Evidence & provenance");

    const closeReturn = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.getAttribute("aria-label") === "Close Retrieve memory panel");
    expect(closeReturn).toBeDefined();
    await click(closeReturn!);
    const gap = mount.querySelector<HTMLButtonElement>('.constellation-graph__glyph[aria-label*="Practice gap"]');
    expect(gap).not.toBeNull();
    await click(gap!);
    const forget = mount.querySelector<HTMLButtonElement>(".constellation-workspace__inspector-actions button:nth-child(2)");
    expect(forget?.textContent).toContain("Forget memory");
    await click(forget!);
    expect(window.location.search).toContain("panel=memory");
  });

  it("keeps initial no-memory and post-tombstone counterfactual states distinct", async () => {
    const mount = renderAt("/app/counterfactual?mode=mock&reset=1");
    await configureLocalGoal(mount);

    const loadProof = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Load proof"));
    expect(loadProof).toBeDefined();
    await click(loadProof!);
    expect(mount.textContent).toContain("No confirmed memory to delete.");
    expect(mount.textContent).not.toContain("Counterfactual complete.");

    const start = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Start a mission"));
    expect(start).toBeDefined();
    await click(start!);
    const begin = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Begin teach-back");
    expect(begin).toBeDefined();
    await click(begin!);

    const response = mount.querySelector<HTMLTextAreaElement>("#workspace-response");
    expect(response).not.toBeNull();
    act(() => {
      setFieldValue(response!, "Rain affects both umbrella purchases and accidents, and I would compare rainy and dry days.");
    });
    const submit = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Submit teach-back"));
    expect(submit).toBeDefined();
    await click(submit!);

    const hypothesis = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Use this hypothesis"));
    expect(hypothesis).toBeDefined();
    await click(hypothesis!);
    const confirm = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Confirm gap"));
    expect(confirm).toBeDefined();
    await click(confirm!);
    const restart = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Restart and retrieve"));
    expect(restart).toBeDefined();
    await click(restart!);

    const compare = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Twin galaxies"));
    expect(compare).toBeDefined();
    await click(compare!);

    const tombstone = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Tombstone gap + embedding"));
    expect(tombstone).toBeDefined();
    await click(tombstone!);
    expect(mount.textContent).toContain("Remove this memory from retrieval?");
    const confirmTombstone = [...mount.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Confirm tombstone"));
    expect(confirmTombstone).toBeDefined();
    await click(confirmTombstone!);

    expect(window.location.pathname).toBe("/app");
    expect(window.location.search).toContain("panel=counterfactual");
    expect(mount.textContent).toContain("Counterfactual complete.");
    expect(mount.textContent).toContain("default mission is restored");
    expect(mount.textContent).not.toContain("No confirmed memory to delete.");
  });
});
