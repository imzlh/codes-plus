import { describe, expect, it } from 'vitest'
import { goalBudgetResumeMinimum } from '../../api/threadGoal'
import { parseGoalBudgetIncrease } from './goalBudgetResume'

describe('goal budget resume choices', () => {
  it('requires an explicit amount and revalidates the draft as usage changes', () => {
    const goal = { tokenBudget: 12_000, tokensUsed: 2_137_865 }
    const parse = (draft: string) => parseGoalBudgetIncrease(draft, goalBudgetResumeMinimum(goal))
    expect(parse('  ')).toBeNull()
    expect(parse('2137866')).toBe(2_137_866)
    goal.tokensUsed++
    expect(parse('2137866')).toBeNull()
  })

  it.each(['12000', '12001', '2100000', 'NaN', 'Infinity', '2200000.5', '2200000.0', '3e8', '0x400000', '', '-1', '9007199254740992'])('rejects invalid or spent budgets: %s', (value) => {
    expect(parseGoalBudgetIncrease(value, 2_100_001)).toBeNull()
  })

  it('accepts a larger integer above both budget and usage', () => {
    expect(parseGoalBudgetIncrease('2100001', 2_100_001)).toBe(2_100_001)
    expect(parseGoalBudgetIncrease(' 2200000 ', 2_100_001)).toBe(2_200_000)
  })
})
