import { mkdir, open, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

/** Cross-process exclusive lock via an O_EXCL lock file. Stale locks (a
 *  crashed holder) are broken after `staleMs`. */
export async function withFileLock<T>(path: string, fn: () => Promise<T>, staleMs = 30_000, timeoutMs = 10_000): Promise<T> {
  const lock = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      const h = await open(lock, "wx");
      await h.writeFile(String(process.pid));
      await h.close();
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const s = await stat(lock).catch(() => null);
      if (s && Date.now() - s.mtimeMs > staleMs) await rm(lock, { force: true });
      if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for lock ${lock}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lock, { force: true });
  }
}
