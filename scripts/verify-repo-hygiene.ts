import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

let pass = 0;
let fail = 0;
const findings: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    findings.push(name);
  }
  console.log(`${ok ? "✓ PASS" : "✗ FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const mimosa = files.filter((file) => file.split("/").includes(".mimosa"));
check("H1: no Mimosa runtime state tracked at any depth", mimosa.length === 0, `${mimosa.length} files still tracked`);

const artifacts = files.filter((file) => file.startsWith("artifacts/"));
check("H2: historical acceptance documents remain tracked (≥60 files)", artifacts.length >= 60, `${artifacts.length} files`);

const probes = [".mimosa/hook-state/example.json", "src/.mimosa/hook-state/example.json", "src/app/.mimosa/hook-state/example.json"];
const ignored = spawnSync("git", ["check-ignore", "--no-index", ...probes], { cwd: ROOT, encoding: "utf8" });
check("H3: Git ignores Mimosa runtime state at each nesting depth",
  ignored.status === 0 && probes.every((probe) => ignored.stdout.split(/\r?\n/).includes(probe)));

const envish = files.filter((file) =>
  (/^\.env/.test(file) || file.endsWith(".env") || /credentials|secret/i.test(file)) &&
  !file.endsWith(".example"));
check("H4: no .env / credentials-named file is tracked", envish.length === 0, envish.join(","));

const ciLines = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8").split(/\r?\n/);
const gateLine = ciLines.findIndex((l) => l.includes("npm run verify:all"));
const buildLine = ciLines.findIndex((l) => l.trim() === "run: npm run build");
check("H5: CI runs the production build after the full gate", gateLine >= 0 && buildLine > gateLine,
  `gate at line ${gateLine + 1}, build at line ${buildLine + 1}`);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log("\nFAILURES:");
  for (const f of findings) console.log(`  ✗ ${f}`);
  process.exit(1);
}
process.exit(0);
