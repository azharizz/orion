import { readFile } from "node:fs/promises";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("../src/", import.meta.url);

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
  }
  return files;
}

const files = await walk(root.pathname);
const offenders = [];
for (const file of files) {
  const source = await readFile(file, "utf8");
  if (/\buseEffect\b/.test(source)) offenders.push(file);
}

if (offenders.length > 0) {
  console.error("useEffect is prohibited in application code:");
  offenders.forEach((file) => console.error(`- ${file}`));
  process.exit(1);
}

console.log(`No useEffect usage found in ${files.length} source files.`);
