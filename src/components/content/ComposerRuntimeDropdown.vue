<template>
  <ComposerDropdown
    v-if="allowWorktree"
    :model-value="modelValue"
    :options="options"
    :placeholder="t('Continue in')"
    :selected-prefix-icon="modelValue === 'worktree' ? IconCodexWorktree : IconCodexLaptop"
    open-direction="up"
    @update:model-value="emit('update:modelValue', $event === 'worktree' ? 'worktree' : 'local')"
  />
  <span v-else class="runtime-local">
    <IconCodexLaptop />
    <span>{{ t('This computer') }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexLaptop, IconCodexWorktree } from '../icons/codex'
import ComposerDropdown from './ComposerDropdown.vue'

type RuntimeMode = 'local' | 'worktree'

defineProps<{
  modelValue: RuntimeMode
  allowWorktree: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: RuntimeMode]
}>()
const { t } = useUiLanguage()
const options = computed(() => [
  { value: 'local', label: t('This computer') },
  { value: 'worktree', label: t('New worktree') },
])
</script>
