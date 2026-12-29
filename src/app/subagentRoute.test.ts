import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { canonicalSubagentRoute } from './subagentRoute'

describe('subagent route canonicalization', () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ name: 'thread', path: '/thread/:threadId', component: { render: () => null } }],
  })

  it('keeps a child deep link on its parent while retaining the selected child', () => {
    const location = canonicalSubagentRoute('child-thread', 'parent-thread', 'child-thread', 'parent-thread')

    expect(location).not.toBeNull()
    expect(router.resolve(location!).fullPath).toBe('/thread/parent-thread?agent=child-thread')
  })

  it('opens the child inspector when a child URL has no agent query', () => {
    const location = canonicalSubagentRoute('child-thread', 'parent-thread', undefined, '')

    expect(location).not.toBeNull()
    expect(router.resolve(location!).fullPath).toBe('/thread/parent-thread?agent=child-thread')
  })

  it('ignores an agent query that is the parent instead of a sibling child', () => {
    const location = canonicalSubagentRoute('child-thread', 'parent-thread', 'parent-thread', '')

    expect(location).not.toBeNull()
    expect(router.resolve(location!).fullPath).toBe('/thread/parent-thread?agent=child-thread')
  })

  it('retains a sibling target only when it belongs to the same parent', () => {
    const location = canonicalSubagentRoute('child-thread', 'parent-thread', 'sibling-thread', 'parent-thread')

    expect(location).not.toBeNull()
    expect(router.resolve(location!).fullPath).toBe('/thread/parent-thread?agent=sibling-thread')
  })

  it('leaves a top-level thread route unchanged', () => {
    expect(canonicalSubagentRoute('parent-thread', '', undefined, '')).toBeNull()
  })
})
