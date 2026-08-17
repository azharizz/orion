import type { ArtifactManifest } from "../../domain/types";
import { artifactFailureFixture, artifactFixtures } from "../../fixtures/artifacts";

export interface MockArtifactRecord {
  manifest: Pick<ArtifactManifest, "artifactId" | "versionId" | "checksum" | "status" | "storageLabel" | "failureMessage">;
  sourceFile: string;
  payload?: string;
}

export function createMockArtifact(version: "v2" | "v3", failed = false): MockArtifactRecord {
  if (failed) {
    return {
      manifest: {
        artifactId: artifactFailureFixture.artifactId,
        versionId: "pending",
        checksum: "pending",
        status: "failed",
        storageLabel: "S3 artifact layer (simulated)",
        failureMessage: artifactFailureFixture.failureMessage,
      },
      sourceFile: artifactFailureFixture.sourceFile,
    };
  }

  const fixture = artifactFixtures[version];
  return {
    manifest: {
      artifactId: fixture.artifactId,
      versionId: fixture.versionId,
      checksum: fixture.checksum,
      status: "created",
      storageLabel: "S3 artifact layer (simulated)",
    },
    sourceFile: fixture.sourceFile,
    payload: fixture.payload,
  };
}
