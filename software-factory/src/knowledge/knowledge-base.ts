import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

// Persistent engineering memory (Part 21). Version-controlled markdown files
// with a JSON front-matter block in docs/software-factory/knowledge/. Each
// entry records provenance and confidence so agents can tell verified facts
// from AI-generated assumptions. Agents read it before starting work;
// writes happen through reviewed commits (no silent self-edits).

export const KNOWLEDGE_KINDS = [
  "product_vision",
  "capability",
  "architecture",
  "convention",
  "cabinetmaking_rule",
  "constraint",
  "defect",
  "improvement",
  "experiment",
  "research",
  "decision",
  "lesson",
  "rejected_idea",
] as const;

export const knowledgeSchema = z.object({
  id: z.string().regex(/^[A-Z]+-[A-Z0-9-]+$/),
  kind: z.enum(KNOWLEDGE_KINDS),
  title: z.string(),
  confidence: z.enum(["verified", "likely", "assumption"]),
  provenance: z.string().min(3), // file:line, commit, URL + date, or "human:<name>"
  version: z.number().int().positive(),
  tags: z.array(z.string()).default([]),
  updated: z.string(),
});

export type KnowledgeEntry = z.infer<typeof knowledgeSchema> & { body: string; file: string };

const FRONT = /^```json\s*\n([\s\S]*?)\n```\s*\n?/;

export async function loadKnowledge(dir: string): Promise<KnowledgeEntry[]> {
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".md") && f !== "README.md");
  const out: KnowledgeEntry[] = [];
  for (const file of files) {
    const text = (await readFile(join(dir, file), "utf8")).replace(/\r\n/g, "\n");
    const m = FRONT.exec(text);
    if (!m) throw new Error(`Knowledge file ${file} is missing its JSON front-matter block`);
    const meta = knowledgeSchema.parse(JSON.parse(m[1]!));
    out.push({ ...meta, body: text.slice(m[0].length).trim(), file });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Simple relevance: tag/keyword overlap. Cheap, deterministic, no model. */
export function relevantKnowledge(entries: KnowledgeEntry[], keywords: string[], limit = 12): KnowledgeEntry[] {
  const kw = keywords.map((k) => k.toLowerCase());
  return entries
    .map((e) => {
      const hay = `${e.title} ${e.tags.join(" ")} ${e.body}`.toLowerCase();
      const score = kw.reduce((s, k) => s + (hay.includes(k) ? 1 : 0), 0) + (e.confidence === "verified" ? 0.5 : 0);
      return { e, score };
    })
    .filter((x) => x.score > 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.e);
}
