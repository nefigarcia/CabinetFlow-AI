import { createHash } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { redactDeep } from "../security/redact.js";
import { withFileLock } from "./file-lock.js";

// Append-only, hash-chained audit log of every policy decision and agent
// action. Each record includes the previous record's hash, so any edit or
// deletion breaks verification. (Tamper-EVIDENT, not tamper-proof: ship the
// file to the VPS backup / CI artifacts for an off-host copy.)

export interface AuditRecord {
  seq: number;
  at: string;
  actor: string; // agent id, "human:<name>", or "system"
  action: string;
  detail: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

const GENESIS = "0".repeat(64);

function hashOf(r: Omit<AuditRecord, "hash">): string {
  return createHash("sha256").update(JSON.stringify([r.seq, r.at, r.actor, r.action, r.detail, r.prevHash])).digest("hex");
}

export class AuditLog {
  readonly path: string;

  constructor(dataDir: string, private readonly now: () => Date = () => new Date()) {
    this.path = join(dataDir, "audit.jsonl");
  }

  private async read(): Promise<AuditRecord[]> {
    const text = await readFile(this.path, "utf8").catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? "" : Promise.reject(e)));
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as AuditRecord);
  }

  async append(actor: string, action: string, detail: Record<string, unknown> = {}): Promise<AuditRecord> {
    return withFileLock(this.path, async () => {
      const records = await this.read();
      const last = records[records.length - 1];
      const base = {
        seq: (last?.seq ?? 0) + 1,
        at: this.now().toISOString(),
        actor,
        action,
        detail: redactDeep(detail),
        prevHash: last?.hash ?? GENESIS,
      };
      const record: AuditRecord = { ...base, hash: hashOf(base) };
      await appendFile(this.path, JSON.stringify(record) + "\n");
      return record;
    });
  }

  /** Returns the first broken sequence number, or null when intact. */
  async verify(): Promise<number | null> {
    const records = await this.read();
    let prev = GENESIS;
    for (const [i, r] of records.entries()) {
      const { hash, ...rest } = r;
      if (r.seq !== i + 1 || r.prevHash !== prev || hashOf(rest) !== hash) return r.seq;
      prev = hash;
    }
    return null;
  }

  async tail(n = 50): Promise<AuditRecord[]> {
    return (await this.read()).slice(-n);
  }
}
