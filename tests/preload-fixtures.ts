// Builds the fixture projects' generated outputs when they are missing.
//
// `input.json` / `sheet.html` are gitignored build outputs, yet several suites
// (recipe equivalence, the markdown set, goldens' neighbours) read them. A fresh
// checkout therefore failed twenty tests that said nothing about the code, and
// the cure lived in a README nobody reads before running `bun test`.
//
// Only what is MISSING is built: regenerating on every run would cost seconds
// each time and rewrite `generated_at` under whatever a developer is diffing. The
// price is that a stale output is not noticed — delete the file to rebuild it.
// A build that fails stops the run here, naming the project, rather than letting
// twenty downstream failures stand in for one.

import { existsSync, readdirSync } from "fs";
import { join, resolve } from "path";

const ROOT = resolve(import.meta.dir, "..");
const PROJECTS = join(ROOT, "tests", "fixtures", "projects");
const CLI = join(ROOT, "src", "cli.ts");

function run(project: string, args: string[]): void {
  const r = Bun.spawnSync(["bun", "run", CLI, ...args], { cwd: join(PROJECTS, project) });
  if (r.exitCode !== 0) {
    throw new Error(`fixture build failed in ${project}: bun run cli ${args.join(" ")}\n${r.stderr.toString().slice(0, 800)}`);
  }
}

for (const project of readdirSync(PROJECTS).sort()) {
  const dir = join(PROJECTS, project);
  if (!existsSync(join(dir, "review-sheet", "build.yml"))) continue;
  if (!existsSync(join(dir, "input.json"))) run(project, ["import", "--spec", "review-sheet/build.yml", "-o", "input.json"]);
  if (!existsSync(join(dir, "sheet.html"))) run(project, ["generate", "-i", "input.json", "-o", "sheet.html"]);
}
