<template>
  <div :inert="!expanded" :aria-hidden="!expanded">
    <Transition name="transcript-disclosure" :css="animate">
      <div v-if="expanded" class="transcript-disclosure-body">
        <div class="transcript-disclosure-clip">
          <slot />
        </div>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ expanded: boolean; animate?: boolean }>(), { animate: true })
</script>

<style scoped>
/* Keep the control target mounted, but only build potentially large tool
   outputs on demand. The grid follows changes in the streaming content. */
.transcript-disclosure-body {
  display: grid;
  grid-template-rows: 1fr;
}

.transcript-disclosure-clip {
  display: flow-root;
  min-height: 0;
  min-width: 0;
}

@media (prefers-reduced-motion: no-preference) {
  .transcript-disclosure-enter-active,
  .transcript-disclosure-leave-active {
    /* Focusing a child must not scroll this shrinking clip. Otherwise the
       command under the pointer can move between pointerdown and click. */
    overflow: clip;
    transition: grid-template-rows 170ms cubic-bezier(.2, .75, .25, 1), opacity 130ms ease-out;
  }

  .transcript-disclosure-leave-active {
    transition: grid-template-rows 130ms ease-in-out, opacity 95ms ease-in;
  }

  .transcript-disclosure-enter-from,
  .transcript-disclosure-leave-to {
    grid-template-rows: 0fr;
    opacity: 0;
  }
}
</style>
