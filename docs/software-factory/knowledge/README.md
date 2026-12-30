# Engineering knowledge base

Persistent memory for the Software Factory (Part 21). One markdown file per
entry, starting with a JSON front-matter block validated by
`software-factory/src/knowledge/knowledge-base.ts`:

| field | meaning |
|---|---|
| `id` | `KIND-SLUG`, stable |
| `kind` | product_vision, capability, architecture, convention, cabinetmaking_rule, constraint, defect, improvement, experiment, research, decision, lesson, rejected_idea |
| `confidence` | `verified` (evidence in repo / tests / human) · `likely` · `assumption` (AI-generated, unverified) |
| `provenance` | file:line, commit, URL + date, or `human:<name>` |
| `version` | bump on every material change |

Agents read relevant entries before starting work. Entries change only
through reviewed commits. No secrets, no customer data.

**Cabinetmaking rules** must cite a verified source (an organization's
construction profile, a manufacturer document, or a named human expert).
General AI knowledge is recorded as `assumption`, never `verified`.
