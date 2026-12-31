type CacheEntry = {
  key: string
  weight: number
  remove: (key: string) => void
}

export function createTextCacheBudget(limit: number) {
  const recent = new Set<CacheEntry>()
  let used = 0

  function createCache<Value>(maxEntries: number, estimate: (key: string, value: Value) => number) {
    const values = new Map<string, Value>()
    const entries = new Map<string, CacheEntry>()

    function remove(key: string): void {
      const entry = entries.get(key)
      if (!entry) return
      used -= entry.weight
      recent.delete(entry)
      entries.delete(key)
      values.delete(key)
    }

    function touch(entry: CacheEntry): void {
      entries.delete(entry.key)
      entries.set(entry.key, entry)
      recent.delete(entry)
      recent.add(entry)
    }

    return {
      get(key: string): Value | undefined {
        const entry = entries.get(key)
        if (entry) touch(entry)
        return values.get(key)
      },
      set(key: string, value: Value): Value {
        remove(key)
        const weight = estimate(key, value)
        if (weight > limit) return value
        values.set(key, value)
        touch({ key, weight, remove })
        used += weight
        if (entries.size > maxEntries) remove(entries.keys().next().value!)
        while (used > limit) {
          const oldest = recent.values().next().value!
          oldest.remove(oldest.key)
        }
        return value
      },
      delete: remove,
      clear(): void {
        for (const key of entries.keys()) remove(key)
      },
    }
  }

  return { createCache, get usedCharacterWeight() { return used } }
}
