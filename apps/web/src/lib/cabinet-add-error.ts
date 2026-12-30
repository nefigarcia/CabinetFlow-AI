// Raised when a batch of AI / sketch / DXF cabinets is only partly (or not
// at all) persisted. Callers must never show "✓ Added N" unless every
// cabinet in the batch was saved by the API. `added` tells the UI whether a
// blind retry would duplicate cabinets that were already saved.

export class CabinetAddError extends Error {
  constructor(
    public readonly added: number,
    public readonly total: number,
  ) {
    super(
      added === 0
        ? `None of the ${total} cabinets could be saved. Nothing was added — you can retry.`
        : `Added ${added} of ${total} cabinets; ${total - added} could not be saved. ` +
          "Check the room before adding again to avoid duplicates.",
    );
    this.name = "CabinetAddError";
  }
}

/** Human message + whether retrying the whole batch is safe. */
export function describeAddFailure(err: unknown, total: number): { message: string; canRetry: boolean } {
  if (err instanceof CabinetAddError) return { message: err.message, canRetry: err.added === 0 };
  return {
    message: `Couldn't confirm the ${total} cabinets were saved. Check the room before adding again.`,
    canRetry: false,
  };
}
