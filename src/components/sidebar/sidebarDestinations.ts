export const destinationLabels = {
  plugins: 'Plugins',
  scheduled: 'Scheduled',
  skills: 'Skills',
} as const

export type Destination = keyof typeof destinationLabels
export type SidebarDestination = { id: Destination; pinned: boolean }

export function sidebarDestinations(stored?: unknown): SidebarDestination[] {
  const defaults: SidebarDestination[] = [
    { id: 'plugins', pinned: true },
    { id: 'scheduled', pinned: false },
    { id: 'skills', pinned: false },
  ]
  if (!Array.isArray(stored)) return defaults
  const remaining = new Map(defaults.map(item => [item.id, item]))
  const result: SidebarDestination[] = []
  for (const entry of stored) {
    if (!entry || typeof entry !== 'object') continue
    const candidate = entry as { id?: unknown; pinned?: unknown }
    if (typeof candidate.id !== 'string' || typeof candidate.pinned !== 'boolean') continue
    const existing = remaining.get(candidate.id as Destination)
    if (!existing) continue
    remaining.delete(candidate.id as Destination)
    result.push({ id: existing.id, pinned: candidate.pinned })
  }
  return [...result, ...remaining.values()]
}
