import { describe, expect, it } from "vitest";
import { createRuntimeBindings, runtimeFromLocation } from "./runtime";

function location(search: string): Location {
  return { pathname: "/app", search } as Location;
}

describe("runtimeFromLocation", () => {
  it("keeps the short Passport URL on the real baseline snapshot", () => {
    expect(runtimeFromLocation(location("?panel=passport")).scenario).toBe("baseline");
  });

  it("keeps the legacy Passport shortcut on the real baseline snapshot", () => {
    expect(runtimeFromLocation({ pathname: "/app/passport", search: "" } as Location).scenario).toBe("baseline");
  });

  it("keeps an explicitly requested baseline empty", () => {
    expect(runtimeFromLocation(location("?scenario=baseline&panel=passport")).scenario).toBe("baseline");
  });

  it("keeps other unqualified app routes on the baseline fixture", () => {
    expect(runtimeFromLocation(location("?panel=mission")).scenario).toBe("baseline");
    expect(runtimeFromLocation(location("")).scenario).toBe("baseline");
  });

  it("starts live mode with an explicit empty snapshot instead of replay content", () => {
    const bindings = createRuntimeBindings(location("?mode=live"));
    const snapshot = bindings.api.getSnapshot();

    expect(snapshot.mode.mode).toBe("live");
    expect(snapshot.mode.source).toBe("backend");
    expect(snapshot.learningMap.status).toBe("none");
    expect(snapshot.learningMap.nodes).toHaveLength(0);
    expect(snapshot.attempt).toBeUndefined();
    expect(snapshot.currentMission.title).toBe("Live mission unavailable");
    expect(JSON.stringify(snapshot)).not.toContain("Ice-cream");
    expect(bindings.unavailableSnapshot?.mode.mode).toBe("live");
  });
});
