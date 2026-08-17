import { describe, expect, it } from "vitest";
import { createMockArtifact } from "./mockArtifacts";

describe("mock artifact boundary", () => {
  it("returns a replaceable dummy payload reference", () => {
    const artifact = createMockArtifact("v2");

    expect(artifact.manifest.status).toBe("created");
    expect(artifact.sourceFile).toContain("src/fixtures/artifacts/passport-v2.md");
    expect(artifact.payload).toContain("Teach-Back Passport v2");
    expect(artifact.manifest.storageLabel).toBe("S3 artifact layer (simulated)");
  });

  it("returns an explicit failure fixture without a success payload", () => {
    const artifact = createMockArtifact("v2", true);

    expect(artifact.manifest.status).toBe("failed");
    expect(artifact.payload).toBeUndefined();
    expect(artifact.manifest.failureMessage).toContain("object store");
  });
});
