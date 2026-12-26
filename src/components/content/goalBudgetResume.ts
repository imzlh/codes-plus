/** Reject unchanged, already-spent, fractional, and unsafe budget values. */
export function parseGoalBudgetIncrease(value: string, minimum: number): number | null {
  const draft = value.trim()
  if (!/^\d+$/.test(draft)) return null
  const budget = Number(draft)
  return Number.isSafeInteger(budget) && budget >= minimum ? budget : null
}
