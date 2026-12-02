interface BotballCupStackRow {
  state?: unknown;
  cups?: unknown;
}

function numericSelection(value: unknown): number {
  return typeof value === 'number' || typeof value === 'string'
    ? Number(value)
    : NaN;
}

export function scoreBotballCupStacks(rows: BotballCupStackRow[]) {
  const scoredRows = rows.map((row) => {
    const state = numericSelection(row.state);
    const cups = numericSelection(row.cups);
    const validState = state === 200 || state === 300 || state === 600;
    const validCount = Number.isInteger(cups) && cups >= 2 && cups <= 6;
    return { subtotal: validState && validCount ? state * cups : null };
  });

  return {
    rows: scoredRows,
    subtotal: scoredRows.reduce((sum, row) => sum + (row.subtotal ?? 0), 0),
  };
}
