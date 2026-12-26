import { describe, expect, it } from 'vitest'
import { filterModelMenuOptions } from './modelMenuOptions'

const options = [
  { value: 'openai/gpt-5.5-codex', label: 'GPT-5.5 Codex' },
  { value: 'provider-a/fast-model', label: 'Fast coding model' },
  { value: 'provider-b/large-model', label: 'Large coding model' },
]

describe('model menu search', () => {
  it('matches display labels and provider IDs with case-insensitive words', () => {
    expect(filterModelMenuOptions(options, 'ＧＰＴ codex')).toEqual([options[0]])
    expect(filterModelMenuOptions(options, '  PROVIDER-A   coding  ')).toEqual([options[1]])
  })

  it('keeps catalog order for broad searches and returns no unrelated models', () => {
    expect(filterModelMenuOptions(options, 'coding')).toEqual([options[1], options[2]])
    expect(filterModelMenuOptions(options, 'missing-model')).toEqual([])
  })

  it('restores the full list when the filter is cleared', () => {
    expect(filterModelMenuOptions(options, '  ')).toBe(options)
  })
})
