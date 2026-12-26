<template>
  <img
    class="agent-avatar"
    :src="avatarUrl"
    alt=""
    aria-hidden="true"
    draggable="false"
  />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{ seed: string }>()

/**
 * Codex's agent avatar catalog is deterministic: the same thread id always
 * gets the same one of the 28 illustrations. Keep the hash in sync with the
 * official renderer so rows remain recognizable across CodeS and Codex.
 */
const hash = computed(() => {
  let value = 0
  for (let index = 0; index < props.seed.length; index += 1) {
    value = (31 * value + props.seed.charCodeAt(index)) % 0x7fffffff
  }
  return value
})

// Preserve the catalog order used by Codex's avatar renderer.
const avatarNames = [
  'apricot', 'bloom', 'clear-sky', 'coral-pop', 'lagoon', 'lilac-mist',
  'seafoam', 'sprout', 'sunbeam', 'wisteria', 'sunbeam-rays',
  'apricot-pinwheel', 'coral-pop-knot', 'bloom-rosette', 'wisteria-compass',
  'clear-sky-vortex', 'sprout-wheel', 'lagoon-prism', 'lilac-mist-weave',
  'sunbeam-halo', 'coral-pop-clover', 'bloom-orbit', 'wisteria-lattice',
  'clear-sky-swell', 'sprout-bud', 'seafoam-tide', 'lagoon-cross-tide',
  'lilac-mist-grid',
] as const
const avatarName = computed(() => avatarNames[hash.value % avatarNames.length])
const isDark = ref(typeof document !== 'undefined' && document.documentElement.classList.contains('dark'))
let themeObserver: MutationObserver | undefined

function syncTheme(): void {
  isDark.value = typeof document !== 'undefined'
    && document.documentElement.classList.contains('dark')
}

const avatarUrl = computed(() =>
  import.meta.env.BASE_URL + 'agent-avatars/' + avatarName.value + '-' + (isDark.value ? 'dark' : 'light') + '.svg',
)

onMounted(() => {
  syncTheme()
  if (typeof MutationObserver === 'undefined') return
  themeObserver = new MutationObserver(syncTheme)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
})

onBeforeUnmount(() => {
  themeObserver?.disconnect()
  themeObserver = undefined
})
</script>

<style scoped>
.agent-avatar {
  display: block;
  flex: 0 0 14px;
  width: 14px;
  height: 14px;
}
</style>
