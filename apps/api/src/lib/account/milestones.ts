import { log, sanitizeError } from "@/lib/log";
import { prismaAccountStore } from "./prisma-store";
import type { AccountStore } from "./store";

// Server-side product milestones recorded by existing design routes after a
// SUCCESSFUL write. Lightweight on purpose (no email / Google imports) and
// never throws — analytics must not affect cabinet or project creation.

interface MilestoneDeps {
  store: Pick<AccountStore, "markOrgActivated" | "recordProductEvent">;
  now(): Date;
}

const defaultDeps: MilestoneDeps = { store: prismaAccountStore, now: () => new Date() };

/** Org-level activation: the first PERSISTED cabinet. Sets
 *  organizations.activated_at once and records `first_cabinet_persisted`. */
export async function recordFirstCabinetMilestone(
  orgId: string,
  userId: string | null,
  deps: MilestoneDeps = defaultDeps,
): Promise<void> {
  try {
    const now = deps.now();
    if (await deps.store.markOrgActivated(orgId, now)) {
      await deps.store.recordProductEvent({
        type: "first_cabinet_persisted",
        orgId,
        userId,
        dedupeKey: `first_cabinet:${orgId}`,
        createdAt: now,
      });
    }
  } catch (err) {
    log.warn("product.first_cabinet_failed", { error: sanitizeError(err) });
  }
}

/** First project in an organization (Quick Start or New Project). */
export async function recordFirstProjectMilestone(
  orgId: string,
  userId: string | null,
  deps: MilestoneDeps = defaultDeps,
): Promise<void> {
  try {
    await deps.store.recordProductEvent({
      type: "first_project_created",
      orgId,
      userId,
      dedupeKey: `first_project:${orgId}`,
      createdAt: deps.now(),
    });
  } catch (err) {
    log.warn("product.first_project_failed", { error: sanitizeError(err) });
  }
}
