export interface DummyArtifactFixture {
  artifactId: string;
  sourceFile: string;
  versionId: string;
  checksum: string;
  payload: string;
}

export const artifactFixtures: Record<"v2" | "v3", DummyArtifactFixture> = {
  v2: {
    artifactId: "artifact-passport-v2",
    sourceFile: "src/fixtures/artifacts/passport-v2.md",
    versionId: "3Lg-orion-demo-v2",
    checksum: "sha256:7e1d1b8f8d4c0a1b",
    payload: "Teach-Back Passport v2 · missing third variable · source attempt-001",
  },
  v3: {
    artifactId: "artifact-passport-v3",
    sourceFile: "src/fixtures/artifacts/passport-v3.md",
    versionId: "4Mn-orion-demo-v3",
    checksum: "sha256:9a2e3c4d5f6a7b8c",
    payload: "Teach-Back Passport v3 · repaired third-variable move · source attempt-002",
  },
};

export const artifactFailureFixture = {
  artifactId: "artifact-passport-v2-failed",
  sourceFile: "src/fixtures/artifacts/artifact-failure.json",
  failureMessage: "S3 simulator returned an unavailable object store. Learning memory remains intact.",
} as const;
