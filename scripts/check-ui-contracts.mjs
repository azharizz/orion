import { readFile } from "node:fs/promises";

const appStyles = await readFile(new URL("../src/styles/app.css", import.meta.url), "utf8");
const globalStyles = await readFile(new URL("../src/styles/globals.css", import.meta.url), "utf8");

const checks = [
  ["desktop landing hero has explicit columns", appStyles.includes("grid-template-columns: minmax(0, 1.08fr) minmax(18rem, .92fr)")],
  ["landing decoration is clipped at the section boundary", appStyles.includes(".landing-page { background: var(--orion-black); color: var(--orion-white); min-height: 100vh; overflow-x: clip; }")],
  ["mobile workspace navigation wraps instead of forcing a nested scroller", appStyles.includes(".workspace-nav { display: grid; gap: .3rem; grid-template-columns: repeat(2, minmax(0, 1fr));")],
  ["mobile provenance candidates stack", appStyles.includes(".candidate-table__candidate { grid-template-columns: 1fr; }")],
  ["mobile confidence controls retain readable labels", appStyles.includes(".confidence-options { gap: .45rem; grid-template-columns: repeat(3, minmax(0, 1fr));")],
  ["interactive controls have visible focus styling", globalStyles.includes(":where(button, a, input, textarea, select, summary, [tabindex]):focus-visible")],
  ["reduced motion is represented in the global stylesheet", globalStyles.includes("@media (prefers-reduced-motion: reduce)")],
];

const failures = checks.filter(([, passed]) => !passed).map(([label]) => label);
if (failures.length > 0) {
  console.error("UI contract checks failed:");
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log(`UI contract checks passed (${checks.length} responsive/accessibility assertions).`);
