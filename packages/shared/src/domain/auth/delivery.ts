// Email delivery-status ordering. Provider webhooks can arrive late, be
// retried, or arrive out of order (e.g. `delivered` after `delivery_delayed`,
// or a duplicate `sent` after `bounced`). A job's stored status only ever
// moves FORWARD in this ranking; terminal outcomes are never overwritten by
// an earlier-stage event.

export type DeliveryStatus =
  | "sent"
  | "delivery_delayed"
  | "delivered"
  | "opened"
  | "clicked"
  | "bounced"
  | "complained"
  | "failed"
  | "suppressed";

const RANK: Record<DeliveryStatus, number> = {
  sent: 1,
  delivery_delayed: 2,
  delivered: 3,
  opened: 4,
  clicked: 5,
  // Terminal / negative outcomes outrank everything.
  failed: 8,
  suppressed: 8,
  bounced: 9,
  complained: 10,
};

export function deliveryStatusFromEventType(type: string): DeliveryStatus | null {
  switch (type) {
    case "email.sent":
      return "sent";
    case "email.delivered":
      return "delivered";
    case "email.delivery_delayed":
      return "delivery_delayed";
    case "email.bounced":
      return "bounced";
    case "email.complained":
      return "complained";
    case "email.failed":
      return "failed";
    case "email.suppressed":
      return "suppressed";
    case "email.opened":
      return "opened";
    case "email.clicked":
      return "clicked";
    default:
      return null;
  }
}

/** Returns the status to store, or null when `incoming` must not replace
 *  `current` (older stage, or same status re-delivered). */
export function nextDeliveryStatus(
  current: DeliveryStatus | null,
  incoming: DeliveryStatus,
): DeliveryStatus | null {
  if (current === null) return incoming;
  return RANK[incoming] > RANK[current] ? incoming : null;
}

/** A bounce is permanent unless the provider explicitly labels it
 *  transient/temporary. Unknown shapes are treated as permanent — the
 *  safer choice for sender reputation. */
export function isPermanentBounce(bounce: { type?: string | null; subType?: string | null } | null | undefined): boolean {
  const t = `${bounce?.type ?? ""} ${bounce?.subType ?? ""}`.toLowerCase();
  if (/transient|temporary|soft|mailboxfull|mailbox_full/.test(t)) return false;
  return true;
}
