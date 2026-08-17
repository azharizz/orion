/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { GapDecisionInput } from "../../domain/types";
import { createConfiguredMockApi } from "../../test/mockJourney";
import { MissingLinkForge } from "./MissingLinkForge";

let root: Root | undefined;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderForge(onSave?: (input: GapDecisionInput) => unknown) {
  const api = createConfiguredMockApi();
  const snapshot = api.submitAttempt({ responseText: "They move together, but I cannot name what else affects both.", confidence: 4 });
  const inputs: GapDecisionInput[] = [];
  const mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  act(() => {
    root?.render(<MissingLinkForge attempt={snapshot.attempt!} gap={snapshot.activeGap} onSubmit={(input) => { inputs.push(input); return onSave?.(input); }} />);
  });
  return { attempt: snapshot.attempt!, inputs, mount };
}

function setText(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

async function completeDraft(mount: HTMLElement) {
  const checkboxes = [...mount.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
  await click(checkboxes[0]!);
  await click(checkboxes[1]!);

  const select = mount.querySelector<HTMLSelectElement>("#missing-link-relationship");
  expect(select).not.toBeNull();
  act(() => {
    select!.value = "affects both outcomes";
    select!.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const explanation = mount.querySelector<HTMLTextAreaElement>("#missing-link-explanation");
  expect(explanation).not.toBeNull();
  act(() => setText(explanation!, "Rain changes both outcomes, so the two observations can move together without one causing the other."));
  await click(mount.querySelector<HTMLButtonElement>("button[type=submit]")!);
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("MissingLinkForge", () => {
  it("keeps the interaction bounded to the returned evidence objects and exposes native controls", () => {
    const { mount } = renderForge();

    expect(mount.querySelectorAll(".missing-link-forge__object")).toHaveLength(3);
    expect(mount.querySelectorAll("input[type=checkbox]")).toHaveLength(3);
    expect(mount.querySelector("select#missing-link-relationship")).not.toBeNull();
    expect(mount.querySelector("textarea#missing-link-explanation")).not.toBeNull();
    expect(mount.querySelector("button[type=submit]")?.textContent).toContain("Save as hypothesis");
  });

  it("sends an editable hypothesis through the existing decision boundary", async () => {
    const { inputs, mount } = renderForge();
    await completeDraft(mount);

    expect(inputs).toEqual([{
      decision: "defer",
      connection: {
        evidenceIds: ["evidence-core-idea", "evidence-example"],
        relationship: "affects both outcomes",
        explanation: "Rain changes both outcomes, so the two observations can move together without one causing the other.",
      },
    }]);
  });

  it("collapses to selected evidence only and preserves the complete attempt evidence", async () => {
    const { attempt, mount } = renderForge();
    await completeDraft(mount);

    expect(mount.textContent).toContain("Hypothesis saved — editable, not yet used for retrieval.");
    expect(mount.textContent).toContain(attempt.evidence[0]!.label);
    expect(mount.textContent).toContain(attempt.evidence[1]!.label);
    expect(mount.textContent).not.toContain(attempt.evidence[2]!.label);
    expect(mount.querySelector("textarea")).toBeNull();
    expect(mount.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
    expect(attempt.evidence).toHaveLength(3);
  });

  it("reopens the full evidence set through a keyboard-reachable Edit hypothesis button and supports updates", async () => {
    const { attempt, inputs, mount } = renderForge();
    await completeDraft(mount);

    const editButton = mount.querySelector<HTMLButtonElement>("button[aria-label='Edit hypothesis']");
    expect(editButton).not.toBeNull();
    editButton!.focus();
    expect(document.activeElement).toBe(editButton);
    await act(async () => {
      editButton!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      editButton!.click();
      await Promise.resolve();
    });

    expect(mount.querySelectorAll("input[type=checkbox]")).toHaveLength(3);
    expect(mount.textContent).toContain(attempt.evidence[2]!.label);
    const explanation = mount.querySelector<HTMLTextAreaElement>("#missing-link-explanation");
    expect(explanation).not.toBeNull();
    act(() => setText(explanation!, "The updated explanation keeps the relationship precise and avoids treating movement as proof."));
    await click(mount.querySelector<HTMLButtonElement>("button[type=submit]")!);

    expect(inputs).toHaveLength(2);
    expect(inputs[1]?.connection?.explanation).toBe("The updated explanation keeps the relationship precise and avoids treating movement as proof.");
    expect(mount.textContent).toContain("Hypothesis saved — editable, not yet used for retrieval.");
  });

  it("announces pending work and does not collapse until the save resolves", async () => {
    let resolveSave!: () => void;
    const { mount } = renderForge(() => new Promise<void>((resolve) => { resolveSave = resolve; }));
    await completeDraft(mount);

    const form = mount.querySelector<HTMLFormElement>("form");
    const submitButton = mount.querySelector<HTMLButtonElement>("button[type=submit]");
    expect(form?.getAttribute("aria-busy")).toBe("true");
    expect(submitButton?.disabled).toBe(true);
    expect(mount.textContent).toContain("Saving hypothesis…");
    expect(mount.querySelector(".missing-link-forge--saved")).toBeNull();

    await act(async () => {
      resolveSave();
      await Promise.resolve();
    });

    expect(mount.querySelector(".missing-link-forge--saved")).not.toBeNull();
    expect(mount.querySelector("form")).toBeNull();
  });

  it("uses an update-specific busy label when editing a saved hypothesis", async () => {
    let saveCount = 0;
    let resolveUpdate!: () => void;
    const { mount } = renderForge(() => {
      saveCount += 1;
      if (saveCount === 1) return Promise.resolve();
      return new Promise<void>((resolve) => { resolveUpdate = resolve; });
    });
    await completeDraft(mount);

    const editButton = mount.querySelector<HTMLButtonElement>("button[aria-label='Edit hypothesis']");
    expect(editButton).not.toBeNull();
    await click(editButton!);
    const explanation = mount.querySelector<HTMLTextAreaElement>("#missing-link-explanation");
    expect(explanation).not.toBeNull();
    act(() => setText(explanation!, "The updated explanation stays precise and names the relationship without claiming proof."));
    await click(mount.querySelector<HTMLButtonElement>("button[type=submit]")!);

    const submitButton = mount.querySelector<HTMLButtonElement>("button[type=submit]");
    expect(submitButton?.textContent).toContain("Updating hypothesis…");
    expect(submitButton?.getAttribute("aria-label")).toBe("Updating hypothesis…");
    expect(submitButton?.getAttribute("aria-busy")).toBe("true");
    expect(mount.querySelector('[role="status"]')?.textContent).toContain("saving your selected connection");

    await act(async () => {
      resolveUpdate();
      await Promise.resolve();
    });
    expect(mount.querySelector(".missing-link-forge--saved")).not.toBeNull();
  });

  it("keeps the editor open and exposes an alert when saving fails", async () => {
    const { mount } = renderForge(() => Promise.reject(new Error("provider unavailable")));
    await completeDraft(mount);
    await act(async () => { await Promise.resolve(); });

    expect(mount.querySelector(".missing-link-forge--saved")).toBeNull();
    expect(mount.querySelector('[role="alert"]')?.textContent).toContain("Hypothesis could not be saved");
    expect(mount.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled).toBe(false);
  });

  it("keeps an incomplete link local and explains what is missing", async () => {
    const { inputs, mount } = renderForge();

    await act(async () => {
      mount.querySelector<HTMLFormElement>("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(inputs).toHaveLength(0);
    expect(mount.textContent).toContain("Select at least one evidence object.");
    expect(mount.textContent).toContain("Add at least one complete thought");
    expect(mount.querySelector("#missing-link-explanation")?.getAttribute("aria-invalid")).toBe("true");
  });
});
