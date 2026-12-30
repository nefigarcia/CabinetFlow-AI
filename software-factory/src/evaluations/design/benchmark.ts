import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { evaluateLayout, type ScenarioResult } from "./evaluator.js";
import { SCENARIOS } from "./scenarios.js";
import { layoutSchema, type DesignLayout, type EvaluationMode } from "./types.js";

// Runs the design benchmark.
//   fixture — hand-authored layouts that exercise the evaluator itself
//   replay  — recorded outputs of a real generator (product Copilot run)
//   live    — generate now (requires a product test environment; not yet wired)
// Every stored result carries its mode; reports never mix them up.

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = resolve(HERE, "../../../fixtures/design");

const recordingSchema = z.object({
  scenarioId: z.string(),
  scenarioVersion: z.number().int(),
  mode: z.enum(["fixture", "replay"]),
  generator: z.string(), // e.g. "hand-authored" or "product-copilot@<sha>"
  recordedAt: z.string(),
  layout: layoutSchema,
});
export type Recording = z.infer<typeof recordingSchema>;

export async function loadRecordings(dir = FIXTURE_DIR, mode: "fixture" | "replay"): Promise<Map<string, Recording>> {
  const out = new Map<string, Recording>();
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"));
  for (const f of files) {
    const rec = recordingSchema.parse(JSON.parse(await readFile(join(dir, f), "utf8")));
    if (rec.mode === mode) out.set(rec.scenarioId, rec);
  }
  return out;
}

export interface LayoutGenerator {
  readonly name: string;
  generate(scenarioId: string): Promise<DesignLayout>;
}

export interface BenchmarkRun {
  mode: EvaluationMode;
  generator: string;
  includeHoldout: boolean;
  results: ScenarioResult[];
  summary: { evaluated: number; notRun: number; passed: number; failed: number; hardFailures: number; meanScore: number | null };
}

export async function runBenchmark(opts: {
  mode: EvaluationMode;
  includeHoldout?: boolean;
  fixtureDir?: string;
  generator?: LayoutGenerator;
}): Promise<BenchmarkRun> {
  const scenarios = SCENARIOS.filter((s) => opts.includeHoldout || !s.holdout);
  const results: ScenarioResult[] = [];
  let generatorName = "none";

  if (opts.mode === "live") {
    if (!opts.generator) {
      throw new Error(
        "Live design evaluation needs a generator bound to the product Copilot in an isolated test environment (see ROADMAP milestone M2). Refusing to substitute another model.",
      );
    }
    generatorName = opts.generator.name;
    for (const s of scenarios) results.push(evaluateLayout(s, await opts.generator.generate(s.id), "live"));
  } else {
    const recordings = await loadRecordings(opts.fixtureDir ?? FIXTURE_DIR, opts.mode);
    const gens = new Set<string>();
    for (const s of scenarios) {
      const rec = recordings.get(s.id);
      if (rec && rec.scenarioVersion !== s.version) {
        // A recording for an older scenario version is not comparable.
        results.push(evaluateLayout(s, null, opts.mode));
        continue;
      }
      if (rec) gens.add(rec.generator);
      results.push(evaluateLayout(s, rec?.layout ?? null, opts.mode));
    }
    generatorName = [...gens].join(", ") || "none";
  }

  const run = results.filter((r) => r.status !== "not_run");
  return {
    mode: opts.mode,
    generator: generatorName,
    includeHoldout: Boolean(opts.includeHoldout),
    results,
    summary: {
      evaluated: run.length,
      notRun: results.length - run.length,
      passed: run.filter((r) => r.status === "pass").length,
      failed: run.filter((r) => r.status === "fail").length,
      hardFailures: run.filter((r) => r.hardFailure).length,
      meanScore: run.length ? Math.round(run.reduce((s, r) => s + r.score, 0) / run.length) : null,
    },
  };
}

/** Appends a run to the history used for release-over-release comparison. */
export async function recordBenchmark(dataDir: string, run: BenchmarkRun, commit: string): Promise<void> {
  const path = join(dataDir, "benchmarks.jsonl");
  await mkdir(dirname(path), { recursive: true });
  await appendFile(
    path,
    JSON.stringify({ at: new Date().toISOString(), commit, mode: run.mode, generator: run.generator, includeHoldout: run.includeHoldout, summary: run.summary, scores: Object.fromEntries(run.results.map((r) => [r.scenarioId, r.status === "not_run" ? null : r.score])) }) + "\n",
  );
}
