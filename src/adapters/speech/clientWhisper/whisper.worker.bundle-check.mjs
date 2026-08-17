import { build } from "vite";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workerDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(workerDirectory, "../../../..");
const outputDirectory = await mkdtemp(join(tmpdir(), "orion-whisper-worker-"));

async function javascriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await javascriptFiles(path));
    else if (entry.isFile() && path.endsWith(".js")) files.push(path);
  }
  return files;
}

try {
  await build({
    configFile: false,
    root: projectRoot,
    build: {
      outDir: outputDirectory,
      emptyOutDir: true,
      rollupOptions: {
        input: resolve(projectRoot, "src/adapters/speech/clientWhisper/whisper.worker.ts"),
        output: {
          format: "es",
          entryFileNames: "whisper-worker.js",
          chunkFileNames: "chunks/[name]-[hash].js",
        },
      },
    },
  });

  const files = await javascriptFiles(outputDirectory);
  if (files.length === 0) throw new Error("Whisper Worker production build emitted no JavaScript chunks.");

  const unresolvedImport = /(?:\bimport\s*\(\s*|\bfrom\s*["'])@huggingface\/transformers["']/;
  const unresolvedFiles = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    if (unresolvedImport.test(source)) unresolvedFiles.push(file);
  }

  if (unresolvedFiles.length > 0) {
    throw new Error(`Whisper Worker contains an unresolved @huggingface/transformers import:\n${unresolvedFiles.join("\n")}`);
  }

  console.log(`Whisper Worker bundle check passed (${files.length} JavaScript chunks; no bare Transformers.js import).`);
} finally {
  await rm(outputDirectory, { recursive: true, force: true });
}
