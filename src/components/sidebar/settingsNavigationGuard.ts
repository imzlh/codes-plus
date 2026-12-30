import { computed, inject, onBeforeUnmount, provide, shallowReactive, shallowRef, watch, type InjectionKey, type Ref } from 'vue'

type SettingsDraft = { dirty: boolean; saving: boolean }
type DraftRegistry = { register: (draft: Readonly<Ref<SettingsDraft>>) => () => void }
const settingsDraftsKey: InjectionKey<DraftRegistry> = Symbol('settings-drafts')

/** Only manually saved forms register; immediate preferences never delay navigation. */
export function useSettingsNavigationGuard() {
  const drafts = shallowReactive(new Set<Readonly<Ref<SettingsDraft>>>())
  const pending = shallowRef<(() => void) | null>(null)
  const dirty = computed(() => [...drafts].some(draft => draft.value.dirty))
  const saving = computed(() => [...drafts].some(draft => draft.value.saving))
  provide(settingsDraftsKey, { register(draft) { drafts.add(draft); return () => { drafts.delete(draft) } } })

  function request(navigate: () => void): void {
    if (pending.value) return
    if (!dirty.value && !saving.value) navigate()
    else pending.value = navigate
  }
  function cancel(): void { pending.value = null }
  function proceed(): void {
    const navigate = pending.value
    pending.value = null
    navigate?.()
  }
  // A requested departure may wait for an in-flight Save. Do not unmount a
  // multi-field write midway without confirmation; a confirmed successful save
  // can then depart. Explicit Discard still allows leaving a delayed request.
  watch([dirty, saving], ([hasChanges, inFlight]) => {
    if (pending.value && !hasChanges && !inFlight) proceed()
  })
  onBeforeUnmount(cancel)
  return { pending, saving, request, cancel, proceed }
}

export function useSettingsDraft(dirty: Readonly<Ref<boolean>>, saving: Readonly<Ref<boolean>>): void {
  const registry = inject(settingsDraftsKey, null)
  if (!registry) return
  const unregister = registry.register(computed(() => ({ dirty: dirty.value, saving: saving.value })))
  onBeforeUnmount(unregister)
}
